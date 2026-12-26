const $ = id => document.getElementById(id);
const fields = new Set();
const put = (id, text = '') => {
  fields.add(id);
  if ($(id).textContent !== text) $(id).textContent = text;
};
const unknown = '暂无数据';
const number = value => Number.isFinite(value) && value >= 0;
const percent = n => number(n) && n <= 100;
const timestamp = t => number(t) && t > 0 && t <= 8640000000000000;
const fmt = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone:'Asia/Shanghai', month:'2-digit', day:'2-digit', hour:'2-digit',
  minute:'2-digit', second:'2-digit', hourCycle:'h23'
});
const time = t => timestamp(t) ? clock.format(t) : unknown;
const qty = (n, unit) => number(n) ? fmt.format(n) + unit : unknown;
function size(bytes) {
  if (!number(bytes)) return unknown;
  const units = ['B','KiB','MiB','GiB','TiB','PiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index++; }
  return fmt.format(bytes) + ' ' + units[index];
}
const ratio = (v, total) => number(v) && number(total) && total > 0 ? v / total * 100 : null;
const usedPct = (available, total) => number(available) && number(total) && available <= total
  ? ratio(total - available, total) : null;
const capacity = (available, total) => '可用 ' + size(available) + ' / 共 ' + size(total);
function meter(id, value, warning = false) {
  const el = $(id);
  el.hidden = !number(value);
  el.value = number(value) ? Math.min(100, value) : 0;
  el.dataset.warn = String(warning);
  put(id + 'Value', qty(value, '%'));
}
function note(id, text = '', error = false) {
  $(id).hidden = !text;
  $(id).dataset.tone = error ? 'error' : 'ok';
  put(id, text);
}

function renderHealth(data, complete) {
  $('health').hidden = false;
  const alerts = Array.isArray(data.alerts) ? data.alerts.filter(a => typeof a === 'string' && a.trim()) : [];
  const normal = complete && Array.isArray(data.alerts) && !data.alerts.length;
  $('health').dataset.tone = alerts.length ? 'alert' : normal ? 'ok' : 'unknown';
  put('healthTitle', alerts.length ? '资源预警' : normal ? '当前无预警' : '部分指标暂不可用');
  $('alerts').replaceChildren(...alerts.map(text => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
  const last = data.lastAlert;
  const previous = normal && timestamp(last?.at) && Array.isArray(last.alerts)
    ? last.alerts.filter(a => typeof a === 'string' && a.trim()).join(' ') : '';
  $('recovered').hidden = !previous;
  put('recovered', previous ? '上次预警已恢复 · ' + time(last.at) + '　' + previous : '');
}

function render(data) {
  const h = data.host ?? {}, r = data.relay ?? {}, limits = data.limits ?? {};
  const memory = usedPct(h.memAvailable, h.memTotal);
  const relayMemory = ratio(r.memUsed, r.memLimit);
  const stored = ratio(r.dataBytes, limits.dataBytes);
  const lowMemory = number(h.memAvailable) && number(limits.memAvailable) && h.memAvailable < limits.memAvailable;
  const highDisk = percent(h.diskPct) && percent(limits.diskPct) && h.diskPct >= limits.diskPct;
  const highStorage = number(stored) && stored >= 100;

  put('updated', '更新于 ' + time(data.at));
  put('expires', '登录有效至 ' + time(data.expiresAt));
  meter('cpu', percent(h.cpuPct) ? h.cpuPct : null);
  meter('memory', memory, lowMemory);
  put('memoryNote', capacity(h.memAvailable, h.memTotal));
  meter('disk', percent(h.diskPct) ? h.diskPct : null, highDisk);
  put('diskNote', capacity(h.diskAvailable, h.diskTotal));
  put('hostLimits', '可用内存低于 ' + size(limits.memAvailable) + ' 或磁盘使用率达到 ' + qty(limits.diskPct, '%') + ' 时预警。');

  meter('relayCpu', r.cpuPct);
  put('relayCpuNote', '分配上限 ' + qty(r.cpuLimit, ' 核'));
  meter('relayMem', relayMemory);
  put('relayMemNote', '已用 ' + size(r.memUsed) + ' / 上限 ' + size(r.memLimit));
  put('tasks', qty(r.taskCount, ' 项'));
  put('active', qty(r.activeCount, ' 项'));
  $('cleanupBlock').hidden = !(r.activeCount > 0);
  if (!$('cleanupBlock').hidden && $('confirmDialog').open) $('confirmDialog').close();
  meter('storage', stored, highStorage);
  put('storageValue', size(r.dataBytes));
  put('storageNote', '预警线 ' + size(limits.dataBytes) + (number(stored) ? ' · 已达预警线的 ' + qty(stored, '%') : ''));
  put('db', size(r.dbBytes));
  put('free', size(r.freeBytes));
  put('cipher', size(r.cipherBytes));

  const w = data.windows;
  $('fileTotals').hidden = !w;
  put('reported', w ? '上次上报 · ' + time(w.at) : '暂无上报记录');
  put('workSize', size(w?.bytes));
  put('backupSize', size(w?.backupBytes));
  put('workCount', qty(w?.files, ' 个'));
  put('backupCount', qty(w?.backupFiles, ' 个'));

  const c = data.cleanup;
  $('lastCleanup').hidden = !c;
  put('cleanedAt', c ? '上次手动清理 · ' + time(c.at) : '暂无手动清理记录');
  put('expiredJobs', qty(c?.jobs, ' 项'));
  put('expiredSessions', qty(c?.sessions, ' 个'));
  put('removed', size(c?.bytes));

  renderHealth(data, [h.cpuPct,h.diskPct,memory,limits.diskPct].every(percent)
    && [h.diskTotal,h.diskAvailable,r.cpuPct,r.cpuLimit,relayMemory,stored,r.dbBytes,r.freeBytes,
      r.taskCount,r.activeCount,r.cipherBytes,limits.memAvailable].every(number)
    && !lowMemory && !highDisk && !highStorage);
}

let session = false, stale = false, pending, expiry, deadline = 0;
let push, phoneWork, localSubscription, localChecked = false;
const pushWrites = ['subscribe','unsubscribe','push-test','push-tasks'];
const events41 = new Map([['start','任务开始'],['handoff','员工交接'],['return','退回修改'],['done','完成'],['uncertain','状态待核实'],['failed','任务失败']]);
const kinds = new Map([['test','测试通知'],['alert','预警通知'],['recovery','恢复通知']]);
const states = new Map([
  ['queued','正在排队，请等待结果'], ['accepted','推送服务已受理，请在手机上核对'],
  ['delivered','手机已确认显示，不代表本人已读'], ['failed','发送失败，请核对订阅后重试'],
  ['expired','订阅已失效，请重新绑定']
]);
const path = '/resources/';
function standalone() {
  const nav = window.navigator;
  return nav?.standalone === true ||
    (/iPhone/i.test(nav?.userAgent || '') && window.matchMedia?.('(display-mode: standalone)').matches);
}
function canPush() {
  return standalone() && !!window.navigator.serviceWorker && !!window.Notification?.requestPermission;
}
function phoneControls() {
  $('iphone').hidden = !session;
  if (!session) return;
  const enabled = push?.enabled === true, available = push?.available === true;
  const permission = window.Notification?.permission;
  const busy = !!pending || !!phoneWork || stale;
  const last = push?.last;
  let hint = '在 iPhone 上接收资源预警和恢复通知。首次绑定会自动发送一条测试通知。';
  if (enabled) hint = '已绑定一台设备。请在接收通知的 iPhone 上核对，换机时先解绑。';
  else if (standalone()) hint = '点「开启通知」并允许通知。绑定后会自动发送一条测试通知。';
  if (!available) hint = '通知服务暂不可用，请稍后刷新。';
  if (stale) hint = '以下是上次读取的状态，请刷新后再操作。';
  put('pushHint', hint);
  put('pushState', stale ? '待同步' : enabled ? '已绑定' : available ? '未绑定' : '暂不可用');
  $('pushState').dataset.tone = stale || !available ? 'error' : enabled ? 'ok' : 'idle';
  let local = !standalone() ? '请用 iPhone 的 Safari 添加到主屏幕，再从主屏幕打开。'
    : !canPush() ? '当前环境不支持通知，请检查系统和浏览器。'
    : permission === 'denied' ? '通知权限已关闭，请在 iPhone 的「设置」中允许「数茧资源」发送通知。'
    : permission !== 'granted' ? '本机尚未允许通知。'
    : !localChecked ? '本机已允许通知，订阅尚未核对。'
    : localSubscription ? '本机已允许通知，并有本地订阅。' : '本机已允许通知，但没有本地订阅。';
  if (timestamp(push?.updatedAt) && enabled) local += ' 绑定时间 ' + time(push.updatedAt);
  put('pushLocal', local);
  note('pushLast', last ? (kinds.get(last.kind) || '上次通知') + ' · ' +
    (states.get(last.state) || '等待确认') + ' · ' + time(last.at) : '', ['expired','failed'].includes(last?.state));
  $('subscribe').hidden = enabled;
  $('subscribe').disabled = busy || !available || push?.enabled !== false ||
    !canPush() || permission === 'denied' || !push.publicKey;
  $('checkPush').disabled = !!pending || !!phoneWork;
  $('pushTest').hidden = $('unsubscribe').hidden = !enabled;
  $('pushTest').disabled = busy || !enabled || !available || last?.state === 'queued';
  $('unsubscribe').disabled = $('confirmUnbind').disabled = busy || !enabled;
  const prefs=push?.task, latest=prefs?.last;
  $('taskPush').hidden=!enabled||!prefs;
  if(pending?.action!=='push-tasks'){
    $('taskEnabled').checked=!!prefs?.enabled;
    $('taskHandoffs').checked=!!prefs?.handoffs;
  }
  $('taskEnabled').disabled=busy||!enabled||!available||!prefs;
  $('taskHandoffs').disabled=$('taskEnabled').disabled||!prefs?.enabled;
  note('taskLast',latest?'最近任务通知 · '+(events41.get(latest.event)||'任务动态')+' · '+time(latest.at)+' · '+(states.get(latest.state)||'等待确认'):'',
    ['failed','expired'].includes(latest?.state));
}

// 只在原应用的作用域内检查本机订阅，检查操作不会请求通知权限或发送测试。
async function phoneRegistration() {
  const services = window.navigator.serviceWorker;
  const registration = await services.register('/resources/iphone-sw.js', {scope:path, updateViaCache:'none'});
  if (registration.scope !== new URL(path, window.location.origin).href) throw new Error();
  if (!registration.active) {
    const worker = registration.installing || registration.waiting;
    if (!worker) throw new Error();
    await new Promise((resolve,reject) => {
      const finish = success => {
        clearTimeout(timer);
        worker.removeEventListener('statechange', changed);
        if (success) resolve(); else reject(new Error());
      };
      const changed = () => {
        if (worker.state === 'activated') finish(true);
        else if (worker.state === 'redundant') finish(false);
      };
      const timer = setTimeout(() => finish(false), 15000);
      worker.addEventListener('statechange', changed);
      changed();
    });
  }
  if (!registration.pushManager) throw new Error();
  return registration.pushManager;
}
function applicationKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(value)) throw new Error();
  const bytes = Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/') + '='), c => c.charCodeAt(0));
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error();
  return bytes;
}
function subscriptionBody(sub) {
  const endpoint = sub?.endpoint;
  if (typeof endpoint !== 'string' || !/^https:\/\/web\.push\.apple\.com\/[a-zA-Z0-9._~-]{16,1800}$/.test(endpoint))
    throw new Error();
  const keys = sub.toJSON().keys;
  if (typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string') throw new Error();
  return {token:endpoint.slice('https://web.push.apple.com/'.length), p256dh:keys.p256dh, auth:keys.auth};
}
async function phone(action) {
  if (!session || pending || phoneWork) return;
  if (Date.now() >= deadline) return expire();
  const enable = action === 'subscribe';
  if (enable && $('subscribe').disabled) return;
  const task = {};
  phoneWork = task;
  const valid = () => session && phoneWork === task && Date.now() < deadline;
  controls();
  try {
    if (action !== 'init') note('pushNote');
    if (canPush()) {
      // iPhone 必须在用户点击的同一调用中请求许可，之前不能等待网络请求。
      if (enable && window.Notification.permission !== 'granted') {
        const answer = await window.Notification.requestPermission();
        if (!valid()) return;
        if (answer !== 'granted') {
          note('pushNote', '未获通知权限，未绑定设备。', true);
          return;
        }
      }
      const manager = await phoneRegistration();
      if (!valid()) return;
      let sub = await manager.getSubscription();
      if (!valid()) return;
      localChecked = true;
      localSubscription = sub;
      if (enable) {
        const key = applicationKey(push.publicKey);
        const old = sub?.options?.applicationServerKey;
        if (old) {
          const bytes = new Uint8Array(old);
          if (bytes.length !== key.length || !bytes.every((n,i) => n === key[i])) {
            note('pushNote', '本机保留了旧订阅，未覆盖。请移除旧的主屏幕应用后重新添加。', true);
            return;
          }
        }
        if (!sub) sub = await manager.subscribe({userVisibleOnly:true, applicationServerKey:key});
        if (!valid()) return;
        localSubscription = sub;
        await request('subscribe', subscriptionBody(sub));
      }
    }
  } catch {
    if (valid()) {
      localChecked = false;
      note('pushNote', enable ? '未完成绑定，请检查通知权限并从 iPhone 主屏幕再试。'
        : '本机订阅检查未完成，请稍后再检查。', true);
    }
  } finally {
    if (phoneWork === task) {
      phoneWork = undefined;
      controls();
      if (action === 'check' && session) await refresh();
    }
  }
}
function controls() {
  const busy = !!pending || !!phoneWork;
  const signingOut = !$('retryLogout').hidden;
  $('code').disabled = $('login').disabled = busy || session || signingOut;
  $('retryLogout').disabled = busy;
  $('refresh').disabled = busy;
  $('cleanup').disabled = $('confirm').disabled = busy || stale || !session || !$('cleanupBlock').hidden;
  $('logout').disabled = !!pending && pending.action !== 'status';
  put('refreshText', pending?.action === 'status' ? '刷新中' : '立即刷新');
  put('login', pending?.action === 'login' ? '正在验证…' : '验证并进入');
  put('cleanup', pending?.action === 'cleanup' ? '正在清理…' : '安全清理');
  phoneControls();
}
function lock(message = '', error = false, retryLogout = false) {
  clearTimeout(expiry);
  session = false;
  push = phoneWork = localSubscription = undefined;
  $('taskPush').hidden=true;
  $('taskEnabled').checked=$('taskHandoffs').checked=false;
  $('taskEnabled').disabled=$('taskHandoffs').disabled=true;
  localChecked = false;
  if ($('unbindDialog').open) $('unbindDialog').close();
  note('pushNote');
  deadline = 0;
  pending?.controller.abort();
  pending = undefined;
  if ($('confirmDialog').open) $('confirmDialog').close();
  $('panel').hidden = $('logout').hidden = true;
  $('gate').hidden = false;
  $('retryLogout').hidden = !retryLogout;
  $('code').value = '';
  // 锁定时同时清空隐藏面板，不保留上一次登录的统计和告警内容。
  for (const id of fields) $(id).textContent = '';
  fields.clear();
  for (const bar of $('panel').querySelectorAll('progress')) {
    bar.value = 0;
    bar.hidden = true;
    delete bar.dataset.warn;
  }
  $('alerts').replaceChildren();
  note('loginNote', message, error);
  note('notice');
  note('cleanupNote');
  controls();
}
function expire() {
  lock('登录已过期，请在 Windows 重新获取验证码。', true);
}

async function request(action, body) {
  if (pending && !(action === 'logout' && pending.action === 'status')) return;
  if (action === 'logout') lock('正在退出登录…');
  const controller = new AbortController();
  pending = {controller, action};
  controls();
  const timeout = setTimeout(() => controller.abort(), 12000);
  let status, checkPhone = false;
  try {
    const response = await fetch('/api/resources/' + action, {
      method: body ? 'POST' : 'GET',
      mode:'same-origin', credentials:'same-origin', cache:'no-store', redirect:'error',
      headers:{'X-Resource-Panel':'1','X-Task-Notices':'1', ...(body ? {'Content-Type':'application/json'} : {})},
      ...(body ? {body:JSON.stringify(body)} : {}), signal:controller.signal
    });
    if (pending?.controller !== controller) return;
    status = response.status;
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (pending?.controller !== controller) return;
    if (action === 'logout') {
      if (data.ok !== true) throw new Error();
      lock('已退出资源中心。');
      return;
    }
    if (!timestamp(data?.at) || !timestamp(data?.expiresAt)) throw new Error();
    const remaining = data.expiresAt - data.at;
    if (remaining <= 0) return expire();
    const entering = !session;
    render(data);
    session = true;
    stale = false;
    if ($('unbindDialog').open && (!data.push?.enabled || data.push.updatedAt !== push?.updatedAt))
      $('unbindDialog').close();
    if (push?.updatedAt !== data.push?.updatedAt || push?.last?.state !== data.push?.last?.state)
      note('pushNote');
    push = data.push;
    checkPhone = entering && !!push && canPush();
    deadline = Date.now() + remaining;
    clearTimeout(expiry);
    expiry = setTimeout(expire, remaining);
    $('gate').hidden = true;
    $('panel').hidden = $('logout').hidden = false;
    note('notice');
    if (action === 'cleanup') note('cleanupNote', '清理完成，统计已更新。');
    if (action === 'subscribe' && push?.enabled)
      note('pushNote', '已绑定。首次测试会自动发送，无需再点「重新测试」。');
    if (action === 'push-tasks'){
      const ok=push?.task?.enabled===body.enabled&&push.task.handoffs===body.handoffs;
      note('pushNote',ok?'任务提醒设置已保存。':'未确认保存，请刷新核对。',!ok);
    }
    if (action === 'push-test') note('pushNote', '已申请重新测试，请等候通知。');
    if (action === 'unsubscribe' && push?.available && push.enabled === false) {
      note('pushNote', '已关闭通知并解绑。');
      const sub = localSubscription;
      if (sub) {
        try {
          await sub.unsubscribe();
          if (pending?.controller === controller) localSubscription = undefined;
        } catch {
          if (pending?.controller === controller) {
            localChecked = false;
            note('pushNote', '服务器已解绑。本机订阅未能清除，可在系统设置中关闭通知。');
          }
        }
      }
    }
    if (pushWrites.includes(action) && !push?.available)
      note('pushNote', '通知服务暂不可用，请稍后刷新核对操作结果。', true);
    if (entering) $('title').focus({preventScroll:true});
  } catch {
    if (pending?.controller !== controller) return;
    if (action === 'logout') {
      if (status === 403) lock('已退出资源中心。');
      else lock('页面已锁定，尚未确认服务器退出成功。请重试退出登录。', true, true);
    } else if (status === 403) {
      if (action === 'login') lock('验证码无效或已过期，请在 Windows 重新获取。', true);
      else if (session) expire();
      else lock();
    } else if (pushWrites.includes(action) && [400,409,429].includes(status)) {
      const message = status === 429 ? '操作过于频繁。两次测试请至少间隔一分钟。'
        : status === 409 && action === 'subscribe' ? '已有设备绑定。请先检查现有设备，换机前须确认解绑。'
        : status === 409 ? '订阅状态已变化或有通知正在排队，请稍后刷新。'
        : '未能验证订阅，请从 iPhone 主屏幕重新检查。';
      note('pushNote', message, true);
      if (status === 409) stale = true;
    } else if (action === 'cleanup' && (status === 409 || status === 429)) {
      if (status === 409) $('cleanupBlock').hidden = false;
      note('cleanupNote', status === 409 ? '任务处理中，未清理。请稍后刷新。' : '清理过于频繁，请稍后再试。', true);
    } else {
      const message = status === 429 ? '操作过于频繁，请稍后再试。' : '暂时无法连接资源中心。';
      if (!session) lock(message + '请稍后刷新页面。', true);
      else {
        stale = true;
        $('health').hidden = true;
        if ($('confirmDialog').open) $('confirmDialog').close();
        if ($('unbindDialog').open) $('unbindDialog').close();
        note('notice', message + '下方是上次成功读取的数据，请刷新后再操作。', true);
        if (pushWrites.includes(action)) note('pushNote', '操作结果尚未确认，请先刷新核对，避免重复发送。', true);
        if (action === 'cleanup') note('cleanupNote', '未能确认清理结果，请先刷新并核对上次清理时间。', true);
      }
    }
  } finally {
    clearTimeout(timeout);
    if (pending?.controller === controller) {
      pending = undefined;
      controls();
      if (checkPhone) void phone('init');
    }
  }
}

$('loginForm').onsubmit = event => {
  event.preventDefault();
  if (session || pending || !$('retryLogout').hidden) return;
  const code = $('code').value.replace(/\s/g, '');
  if (!/^\d{12}$/.test(code)) {
    note('loginNote', '请输入完整的 12 位数字验证码。', true);
    $('code').focus();
    return;
  }
  $('code').value = '';
  note('loginNote');
  return request('login', {code});
};
$('logout').onclick = $('retryLogout').onclick = () => request('logout', {});
function saveTaskNotices(e){
  if(e.target.disabled||!session||pending||!push?.enabled||!push.task)return;
  if(Date.now()>=deadline)return expire();
  return request('push-tasks',{enabled:$('taskEnabled').checked,handoffs:$('taskHandoffs').checked});
}
$('taskEnabled').onchange=$('taskHandoffs').onchange=saveTaskNotices;
$('subscribe').onclick = () => phone('subscribe');
$('checkPush').onclick = () => phone('check');
$('pushTest').onclick = () => {
  if (!$('pushTest').disabled && session) return request('push-test', {});
};
$('unsubscribe').onclick = () => {
  if (!$('unsubscribe').disabled && session) $('unbindDialog').showModal();
};
$('cancelUnbind').onclick = () => $('unbindDialog').close();
$('confirmUnbind').onclick = () => {
  if (!session || $('confirmUnbind').disabled || !$('unbindDialog').open) return;
  $('unbindDialog').close();
  return request('unsubscribe', {});
};
$('cleanup').onclick = () => {
  if ($('cleanup').disabled) return;
  note('cleanupNote');
  $('confirmDialog').showModal();
};
$('cancel').onclick = () => $('confirmDialog').close();
$('confirm').onclick = () => {
  if ($('confirm').disabled || !$('confirmDialog').open) return;
  $('confirmDialog').close();
  return request('cleanup', {confirm:'expired-only'});
};
function refresh() {
  if (!session || pending || phoneWork || document.hidden) return;
  if (Date.now() >= deadline) return expire();
  return request('status');
}
$('refresh').onclick = refresh;
window.addEventListener('online', refresh);
document.addEventListener('visibilitychange', refresh);
window.addEventListener('pagehide', () => lock());
window.addEventListener('pageshow', event => { if (event.persisted) request('status'); });
// 已允许通知的设备只更新现有通知脚本。无需重新登录、申请权限或再次订阅。
if (canPush() && window.Notification.permission==='granted')
  void phoneRegistration().catch(()=>{});
setInterval(refresh, 30000);
request('status');
