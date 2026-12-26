import { makeKeys, connect, planFor, openDelivery, renderDelivery } from './secure.mjs';

const UI_VERSION='4.3.0';
const $ = id => document.getElementById(id);
const put = (id, value = '') => {
  if ($(id).textContent !== value) $(id).textContent = value;
};
const show = (id, yes) => $(id).toggleAttribute('hidden', !yes);
const day = 86400000;
const labels = {queued: '排队中', running: '执行中', done: '已完成', failed: '失败', uncertain: '状态待核对', cancelled: '已取消'};
const active = job => ['queued', 'running'].includes(job.status);
const targetOf = job => job?.target === undefined ? 'codex' : job.target;
const names = new Map([['codex','Codex'], ['workbuddy','WorkBuddy'], ['gpt','GPT'], ['gemini','Gemini'],
  ['team','自动协作'], ['teamplus','自动协作 + Gemini']]);
const smartName = 'Muse 智能调度';
const roleByLetter = {g:'gpt',m:'gemini',c:'codex',b:'workbuddy'};
const smartRoutes = new Map(['g','m','c','b','gm','gc','mb','gb','gmb','mcb','gcb','gmcb'].map(s =>
  ['smart'+s,[...s].map(x=>roleByLetter[x])]));
const smart = target => smartRoutes.has(target);
const known = target => names.has(target) || smart(target);
const nameOf = target => smart(target) || target === 'smart' ? smartName : names.get(target) ?? '未知员工';
const route = target => target === 'codex' ? {} : {target};
const workflows = new Map([['team',['gpt','codex','workbuddy']], ['teamplus',['gpt','gemini','codex','workbuddy']], ...smartRoutes]);
const stageTitle = {gpt:'方案', gemini:'复核', codex:'技术复核', workbuddy:'整理'};
const stageOf = job => {
  const stage = job.stage ?? job.progress?.stage;
  return job.status === 'running' && workflows.get(targetOf(job))?.includes(stage) ? stage : '';
};
const sameRoute = (a,b) => Array.isArray(a) && Array.isArray(b) && a.length===b.length && b.every((id,i)=>id===a[i]);
function plan(text, locked = '') {
  const error = '无法核对智能分工，请刷新后重试。';
  if (typeof planFor !== 'function') return {error};
  try {
    const p = planFor(text,locked);
    if (p.error) return {error:p.error};
    if ((locked && p.target !== locked) || !sameRoute(p.members,smartRoutes.get(p.target)) ||
        !Array.isArray(p.steps) || p.steps.length !== p.members.length || !p.steps.every(s=>typeof s==='string')) return {error};
    return p;
  } catch { return {error}; }
}
function showRoute(id, target, stage = '', done = false, completed = 0) {
  const plan = workflows.get(target);
  show(id, plan);
  const el = $(id), key = [target,stage,done,completed].join('/');
  if (el.dataset.route === key) return;
  el.dataset.route = key;
  const items = (plan || []).map(worker => {
    const step = document.createElement('li');
    step.textContent = nameOf(worker) + (smart(target) ? '' : ' · ' + stageTitle[worker]);
    if (worker === stage) step.setAttribute('aria-current','step');
    else if (done || plan.indexOf(worker) < Math.max(completed,plan.indexOf(stage))) step.className = 'passed';
    return step;
  });
  el.replaceChildren(...items);
}
const needsAck = job => !job.ackAt && ['done', 'failed', 'uncertain'].includes(job.status);
const testText = '模拟文件验收';
const testTask = data => data?.target === 'workbuddy' && data.request === testText && !data.parent;
let testSubmitted = '';
$('assignee').value = 'codex';
$('memberFilter').value = 'all';
const timeFmt = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit',
  minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});
const time = date => Number.isFinite(Date.parse(date)) ? timeFmt.format(new Date(date)) : '';
class Message extends Error {}
// Error text is limited to a stage and a known class. Browser exceptions may contain
// private database names, keys or paths. Never log, persist or upload the exception.
const storedFailures = new Map([
  ['SecurityError',['DENIED','浏览器限制了本站存储，请允许本站保存数据。']],
  ['NotAllowedError',['DENIED','浏览器限制了本站存储，请允许本站保存数据。']],
  ['QuotaExceededError',['FULL','浏览器可用空间不足，请释放其他空间，保留本站数据。']],
  ['VersionError',['VERSION','浏览器里已有其他版本的存储，请保留数据并报告此提示。']],
  ['NotFoundError',['SCHEMA','原存储结构不可用，请保留数据并报告此提示。']],
  ['DataCloneError',['FORMAT','当前浏览器无法处理原钥匙格式，请在原浏览器环境核对。']],
  ['BlockedError',['BLOCKED','存储被其他页面占用。请保留当前页，关闭本站多余的旧标签后重查。']],
  ['TimeoutError',['TIMEOUT','浏览器存储响应超时，请保留当前页并关闭本站多余的旧标签。']],
  ['InvalidStateError',['CLOSED','本地存储连接已断开，正在重新连接。']],
  ['TransactionInactiveError',['INACTIVE','浏览器中断了本次存储操作。']],
  ['AbortError',['ABORT','浏览器中断了本次存储操作。']],
  ['KeyMismatch',['MISMATCH','本地记录与当前工作台不匹配，请由本人核对原配对。']],
  ['KeyOpenError',['UNUSABLE','找到了原记录，但浏览器无法使用这把钥匙。请回到原浏览器环境核对。']],
  ['NoRecord',['MISSING','此浏览器没有找到原配对记录，请回到最初配对的浏览器和用户环境。']]
]);
class StorageIssue extends Message {
  constructor(stage, cause) {
    const [kind, hint] = storedFailures.get(cause?.name) || ['IO','浏览器暂时无法访问本站存储。'];
    const step = {OPEN:'打开存储',KEY:'读取钥匙',QUEUE:'核对待发任务',CREATE:'保存配对',SAVE:'保存待发任务',CLEAR:'更新本地记录'}[stage];
    super(step+'未完成。'+hint+'（'+stage+'-'+kind+'）');
    this.retryable = ['CLOSED','ABORT','INACTIVE','IO','TIMEOUT'].includes(kind);
    this.kind = kind;
    this.stage = stage;
  }
}
const noKey = '本浏览器未找到匹配的原配对钥匙。请回到最初配对的浏览器和用户环境，保留本站数据。（KEY-MISSING）';
function browserSupported() {
  try { return !!(window.isSecureContext && window.crypto?.subtle && window.crypto.randomUUID && window.indexedDB); }
  catch { return false; }
}
let supported = browserSupported();

// Keep the original database and non-exportable key. Public views never need to open it.
// Only an explicit first pairing may create a database. Recovery never recreates one.
let db, pendingOpen;
function closeStorage(conn = db) {
  if (db === conn) db = undefined;
  try { conn?.close?.(); } catch {}
}
async function database(create = false) {
  if (db) return db;
  if (pendingOpen) return pendingOpen;
  const opening = new Promise((resolve,reject) => {
    let settled = false, req, problem;
    const rejectOnce = e => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(new StorageIssue('OPEN',e));
    };
    const deadline = setTimeout(()=>rejectOnce({name:'TimeoutError'}), 3200);
    try { req = window.indexedDB.open('sj-codex-v1',1); }
    catch(e) { rejectOnce(e); return; }
    req.onupgradeneeded = event => {
      if (settled || !create || event.oldVersion !== 0) {
        problem={name:'NoRecord'};
        req.transaction.abort();
        return;
      }
      for (const name of ['pairings','outbox']) req.result.createObjectStore(name);
    };
    req.onblocked = () => rejectOnce({name:'BlockedError'});
    req.onerror = () => rejectOnce(problem || req.error);
    req.onsuccess = () => {
      const conn=req.result;
      if (settled || leaving) {
        closeStorage(conn);
        rejectOnce({name:'AbortError'});
        return;
      }
      settled=true;
      clearTimeout(deadline);
      db=conn;
      conn.onversionchange = () => closeStorage(conn);
      conn.onclose = () => { if (db===conn) db=undefined; };
      resolve(conn);
    };
  });
  pendingOpen=opening;
  try { return await opening; }
  finally { if (pendingOpen===opening) pendingOpen=undefined; }
}
function transact(conn,name,op,key,value) {
  return new Promise((resolve,reject) => {
    const tx=conn.transaction(name,op==='get'?'readonly':'readwrite');
    let req,done=false;
    const fail=error=>{
      if(done)return;
      done=true;
      clearTimeout(timer);
      try{ tx.abort(); }catch{}
      reject(error);
    };
    const timer=setTimeout(()=>fail({name:'TimeoutError'}), 3200);
    tx.onabort=()=>fail(tx.error);
    tx.onerror=event=>fail(event.target?.error || tx.error);
    tx.oncomplete=()=>{
      if(done)return;
      clearTimeout(timer);
      try { resolve(req.result); done=true; } catch(e) { fail(e); }
    };
    try {
      const table=tx.objectStore(name);
      if (op==='dropIfSame') {
        req=table.get(key);
        req.onsuccess=()=>{
          if(!done && req.result?.id===value) {
            try { table.delete(key); } catch(e) { fail(e); }
          }
        };
      } else req=op==='add'?table.add(value,key):table[op](key);
    } catch(e) { fail(e); }
  });
}
async function store(name,op,key,value) {
  const read=op==='get';
  const stage=read?(name==='pairings'?'KEY':'QUEUE'):op==='add'?(name==='pairings'?'CREATE':'SAVE'):'CLEAR';
  for(let attempt=0;;attempt++){
    if(leaving)throw new StorageIssue(stage,{name:'AbortError'});
    let conn;
    try {
      conn=await database(stage==='CREATE');
      return await transact(conn,name,op,key,value);
    } catch(e) {
      if (e?.name==='ConstraintError') throw new Message('本浏览器已有待核对任务，请先查收原单。');
      if(conn) closeStorage(conn);
      const issue=e instanceof StorageIssue?e:new StorageIssue(stage,e);
      // Only reopen for idempotent reads. Never repeat add, delete or a submit request.
      if (!read || attempt || !issue.retryable) throw issue;
    }
  }
}
// Sweep unrelated expired rows only after the current pairing is verified. Opening a
// visitor tab or a skewed clock must never delete the live key or unresolved outbox.
let swept;
function cleanup(pairId) {
  if (!db || swept===pairId) return;
  const conn=db;
  try {
    for (const name of ['pairings','outbox']) {
      const tx=conn.transaction(name,'readwrite');
      const cursor=tx.objectStore(name).openCursor();
      cursor.onsuccess=()=>{
        const row=cursor.result;
        if (!row) return;
        if (row.primaryKey!==pairId && row.value?.pairId!==pairId) {
          const limit=name==='pairings'?Date.parse(row.value?.expiresAt):row.value?.createdAt+day;
          if (limit<Date.now()) row.delete();
        }
        row.continue();
      };
    }
    swept=pairId;
  } catch { closeStorage(conn); }
}

let state = {phase: 'loading', jobs: []}, session, outbox, selected = '', detail;
let resultView, leaving = false, pickupActive = false;
let draftParent = '', busy = '', notice = '', failures = 0, timer, current, modal;
let lastHistory = '', pairNotice = '', keyIssue = '', parentTarget = '';
const lookup = id => state.jobs.find(job => job.id === id);
const paired = () => state.phase === 'paired' && !!session;
function enabled(target) {
  if (smart(target)) return Array.isArray(state.smart) && state.smart.includes(target);
  if (target === 'codex') return !!state.ready;
  if (target === 'workbuddy') return ['ready','test'].includes(state.workbuddy);
  return names.has(target) && state[target] === 'ready' && (target !== 'teamplus' || state.gemini === 'ready');
}
const isReady = target => paired() && state.online && !failures && state.jobs.filter(active).length < 5 && enabled(target);
function availability(target) {
  if (failures) return '待同步';
  if (smart(target) && !enabled(target)) return Array.isArray(state.smart) ? '未就绪' : '未接入';
  if (target === 'teamplus' && state.teamplus === 'ready' && state.gemini !== 'ready') return availability('gemini');
  if (target !== 'codex' && !enabled(target) && !['paused','offline'].includes(state[target]))
    return target === 'workbuddy' ? '待授权' : '未接入';
  if (!state.online || state[target] === 'offline') return '离线';
  if (state[target] === 'paused') return '已暂停';
  if (target === 'workbuddy' && state.workbuddy === 'test') return '测试中';
  return isReady(target) ? '可接单' : '暂不接单';
}
const projectPattern=/^(?:【(持续开发|协作开发|项目需求|新建工程|项目档案|续接项目)\s+([a-z][a-z0-9-]{0,31})】|\[(持续开发|协作开发|项目需求|新建工程|项目档案|续接项目)\s+([a-z][a-z0-9-]{0,31})\])\s*([\s\S]*)$/u;
function projectFields(type='',alias='') {
  $('jobType').value=type;
  $('projectAlias').value=alias;
  $('projectAlias').setCustomValidity?.('');
  $('projectLabel').hidden=$('prefixBtn').hidden=!type;
}
function assignmentError(target, text, parent, retryId) {
  const type=!retryId&&target==='codex'&&$('jobType').value;
  if(type){
    const mark=/^(?:【(\S+)\s+([a-z][a-z0-9-]{0,31})】|\[(\S+)\s+([a-z][a-z0-9-]{0,31})\])/u.exec(text.trim());
    if(!mark||type!==(mark[1]||mark[3])||$('projectAlias').value.trim()!==(mark[2]||mark[4]))
      return '请填好项目别名，再点“插入项目标记”，核对任务首行与所选项目一致。';
  }
  if(/^[【[]\s*(?:持续开发|协作开发|项目需求|新建工程|项目档案|续接项目)/u.test(text.trim())){
    if(target!=='codex')return '项目任务只能明确交给 Codex，当前选择不能执行开发操作。';
    const m=projectPattern.exec(text.trim());
    if(!m)return '请核对项目标记，例如【持续开发 inventory-demo】。';
    const mode=m[1]||m[3];
    if(/^(?:con|aux|prn|nul|com\d|lpt\d)$/.test(m[2]||m[4]))return '请更换项目别名，不能使用系统保留名称。';
    if(!m[5].trim()&&mode!=='项目档案')return '在项目标记下方填写目标或续接任务号。';
    if(mode==='续接项目'&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\s+允许重做未确认步骤)?$/.test(m[5].trim()))return '续接请使用完整的原任务号。';
    if(parent&&['续接项目','新建工程'].includes(mode))return '请用新任务开始新建或续接，不能追问。';
    if(![42,43].includes(state.projects))return 'Windows 持续开发功能待就绪，请稍后检查。';
    if(['协作开发','项目需求'].includes(mode)&&state.projects!==43)return '需要 Windows v4.3 在线后再发送协作开发或项目需求。';
    if(mode==='项目需求'&&m[5].trim().split(/\r?\n/).some(s=>!/^\s*(?:(?:登记|修改)\s+[A-Z][A-Z0-9-]{1,30}\s+P[0-3]\s*\|[^|]+\|[^|]+|(?:暂停|恢复|撤销)\s+[A-Z][A-Z0-9-]{1,30})\s*$/u.test(s)))return '每行写「登记 FIN-01 P1 | 目标 | 验收条件」或「暂停 FIN-01」等需求操作。';
    if(mode==='项目档案'&&m[5].trim()&&!/^需求(?:\s+[A-Z][A-Z0-9-]{1,30}){1,20}$/.test(m[5].trim()))return '档案可留空，或下一行填「需求 FIN-01」查看指定条目。';
  }
  if (!known(target)) return '请重新选择执行员工或团队。';
  if(text.startsWith('【允许退回一次】')&&(!allowsReview(target)||!/^【允许退回一次】\r?\n\s*\S/u.test(text)))return '请在标记下一行写任务正文，选择 GPT 起草、Gemini 复核的协作路线。';
  if (target === 'workbuddy' && state.workbuddy === 'test') {
    if (testSubmitted && testSubmitted !== retryId) return '本次模拟验收已发送，请查看任务记录。';
    if (state.jobs.some(job => targetOf(job) === target && active(job) && job.id !== retryId))
      return 'WorkBuddy 已有任务在处理，请先查看任务记录。';
    if (parent || text !== testText) return '测试期间仅允许新建任务，内容须为“模拟文件验收”。';
  }
  if (parent && (lookup(parent)?.status !== 'done' || targetOf(lookup(parent)) !== target ||
      (parent === draftParent && parentTarget !== target)))
    return '请从原任务重新追问，不能更换员工或团队。';
  if (target === 'codex' && /[【\[]\s*work\s*buddy(?:\s|[】\]:：]|$)/i.test(text))
    return '检测到 WorkBuddy 标记，请选择 WorkBuddy，任务不会发给 Codex。';
  if (target !== 'codex' && /[【\[]\s*(?:新建项目|项目|检查|持续开发|协作开发|项目需求|新建工程|项目档案|续接项目)(?:\s|[】\]:：]|$)/i.test(text))
    return '项目任务只能明确交给 Codex，当前选择不能执行开发操作。';
  for (const match of text.matchAll(/[【\[]\s*(codex|work\s*buddy|(?:chat)?gpt|gemini|teamplus|team|自动协作(?:\s*[+＋]\s*gemini)?)(?=\s|[】\]:：]|$)/gi)) {
    const marker = match[1].toLowerCase().replace(/\s/g,'').replace('chatgpt','gpt')
      .replace(/自动协作[+＋]gemini/,'teamplus').replace('自动协作','team');
    if (marker !== target) return '任务中的员工或团队标记和当前选择不一致，请先核对。';
  }
  if (smart(target)) {
    const p = plan(text,parent ? target : '');
    if (p.error || p.target !== target) return p.error || '智能调度路线已变化，请核对原单。';
  }
  return '';
}
const newId = () => crypto.randomUUID();
const scrollUp = () => window.scrollTo(0, 0);
function clearView() {
  selected = '';
  detail = undefined;
  $('view').hidden = true;
  office?.renderProject?.(null);
  for (const id of ['jobId', 'jobAssignee', 'parentId', 'requestText', 'answerText', 'files', 'proof']) put(id);
  showRoute('jobFlow','');
  resetResult();
}
function cleanSession() {
  clearView();
  session = outbox = undefined;
  $('text').value = '';
  projectFields();
  showSmart(null);
  $('assignee').value = 'codex';
  $('memberFilter').value = 'all';
  draftParent = '';
  $('history').replaceChildren();
  lastHistory = '';
  $('desk').classList.remove('browsing');
  if ($('dialog').open) $('dialog').close();
}
function select(id) {
  if (selected !== id) {
    clearView();
    selected = id;
    $('request').open = true;
  }
  $('desk').classList.remove('browsing');
}

async function api(path, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch('./api/' + path, {
      mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      signal: controller.signal,
      ...(body && {
        method: 'POST', headers: {'Content-Type': 'application/json', 'X-CSRF': state.csrf},
        body: JSON.stringify(body)
      })
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status >= 500 || !body) throw new Error();
      const error = new Message(typeof data.error === 'string' ? data.error : '操作未完成，请等待同步。');
      error.status = response.status;
      throw error;
    }
    if (!data.csrf || !['new', 'pending', 'paired', 'occupied'].includes(data.phase)) throw new Error();
    return data;
  } finally { clearTimeout(timeout); }
}

// Drafts stay in this page's memory only, and can return only to the original key.
let heldDraft, storagePaused = false;
function lockBrowser(error) {
  if (session && error instanceof StorageIssue && session.pairId===state.pairId && $('text').value && !outbox) {
    heldDraft={pairId:session.pairId,publicKey:session.publicKey,workerKey:state.workerKey,
      text:$('text').value,choice:$('assignee').value,parent:draftParent,target:parentTarget};
  }
  cleanSession();
  storagePaused = error instanceof StorageIssue;
  keyIssue = storagePaused ? error.message : noKey;
  notice = '';
}
async function update(next) {
  // Browsers without key storage can still follow public activity. Some WebViews
  // enable the storage API only after the page is foregrounded.
  supported=browserSupported();
  if (!supported) {
    if(session)lockBrowser(new StorageIssue('OPEN',{name:'SecurityError'}));
    const {presence,online,progress}=next;
    state={phase:['paired','occupied'].includes(next.phase)?'occupied':'new',presence,online,progress,jobs:[],syncedAt:Date.now()};
    if(heldDraft?.pairId!==next.pairId)heldDraft=undefined;
    closeStorage();
    failures=0;
    return;
  }
  const previous = state;
  const {detail: ignored, ...meta} = next;
  state = {jobs: [], ...meta, syncedAt:Date.now()};
  if (state.workbuddy !== 'test' || previous.pairId !== state.pairId) testSubmitted = '';
  failures = 0;
  if(heldDraft?.pairId!==state.pairId)heldDraft=undefined;
  if (previous.pairId && previous.pairId !== state.pairId) {
    cleanSession();
    // An occupied response is a visitor view, not proof of a revoked pairing.
    if(state.phase==='new'){
      pairNotice = previous.phase === 'pending' ? '原配对申请已失效。' : '原配对已解除或已到期。';
      await store('pairings', 'delete', previous.pairId);
      await store('outbox', 'delete', previous.pairId);
    }
  }
  const {pairId, workerKey, phase} = state;
  if (!['pending', 'paired'].includes(phase)) {
    closeStorage();
    keyIssue='';
    storagePaused=false;
    return;
  }
  pairNotice = '';
  try {
    const record = await store('pairings', 'get', pairId);
    if (!record?.privateKey) throw new Error();
    if (record.workerKey!==workerKey || record.pairId!==pairId) throw new StorageIssue('KEY',{name:'KeyMismatch'});
    let verified=session;
    if (!session || record.publicKey !== session.publicKey || pairId !== session.pairId || session.workerKey!==workerKey) {
      let channel;
      try { channel=await connect(record.privateKey,workerKey,record.publicKey,pairId); }
      catch { closeStorage(); throw new StorageIssue('KEY',{name:'KeyOpenError'}); }
      verified = {...channel, pairId, workerKey, publicKey: record.publicKey};
    }
    // The relay enforces expiry. Do not rewrite an existing CryptoKey on restore.
    // Verify the original pending ciphertext before enabling ANY submit action.
    const pending=phase==='paired'?await store('outbox','get',pairId):undefined;
    if(leaving)return;
    session=verified;
    outbox=pending;
    keyIssue = '';
    storagePaused=false;
    if(phase==='paired' && heldDraft) {
      if(!outbox && heldDraft.workerKey===workerKey && heldDraft.publicKey===record.publicKey) {
        $('text').value=heldDraft.text;
        $('assignee').value=heldDraft.choice;
        draftParent=heldDraft.parent;
        parentTarget=heldDraft.target;
      }
      heldDraft=undefined;
    }
  } catch (error) {
    if(!leaving)lockBrowser(error);
    return;
  }
  if (!paired()) return;
  for(const j of state.jobs){
    delete j.project;
    if(j.status==='running'&&targetOf(j)==='codex'&&typeof j.projectBox==='string'&&j.projectBox.length<=8192){
      try{
        const opened=await session.open('result',j.id,j.projectBox);
        if(!paired()||leaving||state.pairId!==pairId)return;
        if(opened.kind==='continuous-42')j.project=opened.data;
      }catch{ /* 某个在途阶段不可用不能导致配对密钥被清空 */ }
    }
  }
  cleanup(pairId);
  if (outbox && lookup(outbox.id)) {
    const delivered = outbox.id;
    if (state.workbuddy === 'test' && targetOf(outbox) === 'workbuddy' && targetOf(lookup(delivered)) === 'workbuddy')
      testSubmitted = delivered;
    await store('outbox', 'dropIfSame', pairId, delivered);
    outbox = undefined;
    select(delivered);
    notice = '';
  } else if (outbox && Date.now() - outbox.createdAt >= day) {
    await store('outbox', 'dropIfSame', pairId, outbox.id);
    outbox = undefined;
    notice = '待核对任务已超过 24 小时，本地密文已清除。请在 Windows 核对记录。';
  }
  if (selected && !lookup(selected)) {
    clearView();
    notice = '此任务已不在最近记录中，无法继续查看。';
  }
  if (draftParent && !lookup(draftParent)) {
    draftParent = '';
    $('text').value = '';
    notice = '原任务已过期，请新建任务。';
  }
}

// 只显示明文，不生成链接。旧任务的附加密文必须逐项绑定原回执、任务号和原文件名。
function filePart(part) {
  return !!part && !/[<>:"/\\|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(part) && !/[. ]$/.test(part);
}
function windowsPath(path) {
  return typeof path === 'string' && /^[A-Za-z]:\\/.test(path) && path.slice(3).split('\\').every(filePart);
}
async function displayFiles(job, answer) {
  const files = answer.files;
  if (!files.length || !job.pathBox || !answer.proof || !files.every(filePart) ||
      new Set(files.map(name => name.toLowerCase())).size !== files.length) return files;
  try {
    const box = await session.open('result', job.id, job.pathBox);
    if (Object.keys(box).length !== 3 || box.kind !== 'saved-paths-v1' || box.proof !== answer.proof ||
        !Array.isArray(box.paths) || box.paths.length !== files.length) return files;
    const folder = '\\成果\\' + job.id + '\\文件\\';
    if (box.paths.every((p, i) => windowsPath(p) && p.endsWith(folder + files[i]))) return box.paths;
  } catch {
    // 附加信息损坏时仍可阅读、确认及追问原答复。
  }
  return files;
}
async function decrypt(job) {
  const data = {id: job.id, status: job.status, target: targetOf(job), stage:stageOf(job), hasPaths: job.hasPaths === true};
  try {
    const request = await session.open('request', job.id, job.box);
    if (!known(data.target) || data.target !== targetOf(lookup(job.id)) ||
        data.target !== targetOf(request) || typeof request.text !== 'string' || typeof request.parent !== 'string' ||
        (request.parent && lookup(request.parent) && targetOf(lookup(request.parent)) !== data.target)) throw new Error();
    data.request = request.text;
    data.parent = request.parent;
    if (job.result) {
      const answer = await session.open('result', job.id, job.result);
      if (typeof answer.text !== 'string' || !Array.isArray(answer.files) ||
          !answer.files.every(f => typeof f === 'string') || typeof answer.proof !== 'string') throw new Error();
      data.answer = {...answer, files: await displayFiles(job, answer)};
      data.trace = verifiedTrace(data.target, answer.trace);
    } else if (job.status === 'done') throw new Error();
  } catch {
    data.error = '无法解密或核验此任务。请在 Windows 核对任务号，不要重复发送。';
  }
  return data;
}

// Reads may be repeated. Writes are only issued by the corresponding user action.
async function refresh(path = 'state', body) {
  if (leaving) return;
  const next = await api(path, body);
  if (leaving) return;
  await update(next);
  const job = lookup(selected);
  // A relay may only include the live stage on the detail endpoint. Never keep a stale stage.
  const needStage = job?.status === 'running' && workflows.has(job.target) && !stageOf(job);
  if (leaving || pickupActive || !paired() || !job || (!needStage && detail?.id === selected && detail.status === job.status &&
      detail.target === targetOf(job) && detail.hasPaths === (job.hasPaths === true))) return;
  render();
  const currentSession = session;
  const data = await api('read', {id: job.id});
  if (leaving || currentSession !== session) return;
  await update(data);
  if (leaving || pickupActive || currentSession !== session || !paired() || selected !== job.id || data.detail?.id !== job.id) return;
  const opened = await decrypt(data.detail);
  if (!leaving && !pickupActive && paired() && currentSession === session && selected === job.id) detail = opened;
}
function operate(label, work) {
  if (leaving || busy || (!label && current)) return;
  clearTimeout(timer);
  const prior = current;
  if (label) {
    busy = label;
    notice = '';
    render();
  }
  const task = (async () => {
    await prior;
    if (leaving) return;
    try {
      await work();
    } catch (error) {
      if (error instanceof StorageIssue && state.phase==='paired' && !['SAVE','CLEAR'].includes(error.stage)) lockBrowser(error);
      else if (error instanceof Message) notice = error.message;
      else failures++;
    }
  })();
  current = task;
  task.finally(() => {
    if (current !== task) return;
    busy = '';
    current = undefined;
    if (leaving) return;
    render();
    if(document.hidden)closeStorage();
    const wait = failures ? Math.min(30000, 2500 * failures) : (state.phase === 'pending' ? 2400 : 4500);
    timer = setTimeout(poll, wait);
  });
}
function poll() { operate('', () => refresh()); }

function gate() {
  const {phase, online, workerKey} = state;
  const pending = phase === 'pending' && session;
  let title = '正在检查配对状态', hint = '请稍候。', note = '';
  if (!supported) {
    title = '浏览器无法安全配对';
    hint = '请使用原配对浏览器的正常窗口，允许本站使用加密和本地存储。';
    note = '请勿清除站点数据或重新配对。检查后可再试。（ENV-STORAGE）';
  } else if (phase === 'new') {
    title = '连接 Windows 工作台';
    hint = online ? '申请配对后，把 8 位核对码发给本人，等待本人在 Windows 接单窗口确认。'
      : '请先让本人在 Windows 打开接单窗口。本页会自动检查连接。';
    note = pairNotice || '配对有效期为 30 天。请保留本浏览器的站点数据。';
  } else if (phase === 'occupied') {
    title = '已有浏览器配对';
    hint = '当前为访客视图。仅原配对的 Muse 浏览器可派单，本人可用取件钥匙查看工作日志和成果。';
  } else if (['paired', 'pending'].includes(phase) && !session) {
    title = storagePaused ? '原配对暂不可用' : '配对钥匙不可用';
    hint = keyIssue || noKey;
    note = '配对检查 v4.1.1 · 将自动重查。请勿清数据、解除配对或重复派单。';
  } else if (pending) {
    title = '等待 Windows 确认';
    hint = '把下方数字完整告诉本人，包括开头的 0。请保留本页，等待本人确认相同的核对码。';
    note = '请勿把配对钥匙、账号或登录信息发给他人。';
  }
  put('gateTitle', title);
  put('gateText', hint);
  put('gateNote', note);
  put('code', pending ? session.code : '');
  put('until', pending ? '有效至 ' + time(state.expiresAt) + '（北京时间）' : '');
  show('check', pending);
  const recover = !supported || (['paired','pending'].includes(phase) && !session);
  if($('recheckKey')){
    show('recheckKey',recover);
    $('recheckKey').disabled=!!busy;
    put('recheckKey',busy==='重新检查原配对'?'检查中…':'重新检查原配对');
  }
  show('art', !recover && !pending && phase !== 'occupied');
  show('pair', supported && phase === 'new');
  $('pair').disabled = !!busy || !!failures || !online || !workerKey;
}

function history() {
  const filter = $('memberFilter').value;
  const key = JSON.stringify([state.jobs, selected, filter]);
  if (key === lastHistory) return;
  lastHistory = key;
  const list = $('history');
  const focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : '';
  const items = [];
  const groups = {
    all: state.jobs,
    codex: state.jobs.filter(j => targetOf(j) === 'codex'),
    workbuddy: state.jobs.filter(j => targetOf(j) === 'workbuddy'),
    gpt: state.jobs.filter(j => j.target === 'gpt'),
    gemini: state.jobs.filter(j => j.target === 'gemini'),
    team: state.jobs.filter(j => j.target === 'team'),
    teamplus: state.jobs.filter(j => j.target === 'teamplus'),
    smart: state.jobs.filter(j => smart(j.target)),
    done: state.jobs.filter(j => j.status === 'done'),
    read: state.jobs.filter(j => !!j.ackAt),
    unread: state.jobs.filter(needsAck)
  };
  put('countAll', '全部员工 · ' + groups.all.length);
  put('countCodex', 'Codex · ' + groups.codex.length);
  put('countBuddy', 'WorkBuddy · ' + groups.workbuddy.length);
  put('countSmart', smartName + ' · ' + groups.smart.length);
  for (const key of ['Gpt','Gemini','Team','TeamPlus']) {
    const target = key.toLowerCase();
    put('count' + key, nameOf(target) + ' · ' + groups[target].length);
  }
  put('countDone', '已完成 · ' + groups.done.length);
  put('countRead', '已读 · ' + groups.read.length);
  put('countUnread', '待收件 · ' + groups.unread.length);
  for (const job of groups[filter] || groups.all) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const meta = document.createElement('span'), short = document.createElement('small');
    const badge = document.createElement('span');
    button.type = 'button';
    button.dataset.id = job.id;
    button.title = job.id;
    button.setAttribute('aria-current', String(selected === job.id));
    meta.textContent = nameOf(targetOf(job));
    short.textContent = (stageOf(job) ? nameOf(job.stage) + ' · ' : '') + '#' + job.id.slice(0, 8) + ' · ' + time(job.createdAt);
    meta.append(short);
    const unread = job.status === 'done' && !job.ackAt;
    badge.className = 'badge ' + (unread ? 'unread' : job.status);
    badge.textContent = labels[job.status] + (job.ackAt ? ' · 已读' : needsAck(job) ? ' · 未读' : '');
    button.append(meta, badge);
    button.addEventListener('click', () => {
      if (busy) return;
      select(job.id);
      render();
      scrollUp();
      operate('读取任务', () => refresh());
    });
    item.append(button);
    items.push(item);
  }
  list.replaceChildren(...items);
  if (focused) [...list.querySelectorAll('button')].find(b => b.dataset.id === focused)?.focus({preventScroll: true});
  show('empty', !items.length);
  put('empty', filter === 'all' ? '最近 24 小时暂无任务' : '没有符合筛选条件的任务');
  put('total', '24 小时 · ' + items.length + ' 项');
}
// Only authenticated worker records supply actual assignments and timestamps.
// A model's prose is never parsed for a completion, task, employee or receipt.
function verifiedTrace(target, trace) {
  const members = workflows.get(target);
  if (!members || !Array.isArray(trace) || trace.length !== members.length) return null;
  const valid = trace.every((s,i) => s?.employee === members[i] && typeof s.task === 'string' &&
    typeof s.startedAt === 'string' && typeof s.endedAt === 'string' && time(s.startedAt) && time(s.endedAt) &&
    Date.parse(s.endedAt) >= Date.parse(s.startedAt));
  return valid ? trace : null;
}
function original(info) {
  if (!info?.answer || info.error) return '';
  const text = info.answer.text;
  if (info.trace && ['team','teamplus'].includes(info.target)) {
    const prefix = '协作完成　' + info.trace.map(s=>nameOf(s.employee)).join(' → ') + '\n\n';
    if (text.startsWith(prefix)) return text.slice(prefix.length);
  }
  return text;
}
function resetResult() {
  const stale = resultView;
  resultView = undefined;
  closePacket(stale);
  show('packetPanel',false);
  $('deliveryGuide').open = false;
  $('fullCheck').open = false;
  $('fullText').value = '';
  for (const id of ['fullCount','fullState','originalSize','originalHash','packetHint']) put(id);
  $('quoteCheck').open = false;
  $('quoteText').value = '';
  $('stepItems').replaceChildren();
  $('stepItems').dataset.steps = '';
  for (const key of ['stepSource','stepCount','previewText','quoteState']) put(key);
  show('jobSteps',false);
  show('resultPreview',false);
}
function canRead(info) {
  return !leaving && !pickupActive && paired() && info && info === detail && !info.error && info.answer && info.id === selected &&
    lookup(selected)?.status === info.status && targetOf(lookup(selected)) === info.target;
}
// Every asynchronous result belongs to one decrypted detail object in one browser pairing.
// Returning to the same id after changing the selection creates a new owner.
function ownsResult(owner) {
  return owner && owner === resultView && owner.channel === session && owner.pairId === state.pairId && canRead(owner.info);
}
// A completed modern order is read only after its own original has been
// opened. Never treat a clipboard or file action as the acknowledgement.
function needsDelivery(job,info){
  return job?.status==='done'&&(job.hasPacket===true||/^SJ-[A-Z0-9]{12}$/.test(info?.answer?.proof||''));
}
function receiptGate(job,info) {
  if(job?.ackAt||!needsDelivery(job,info))return '';
  if(!job.hasPacket)return '等待本单原件同步。请稍后刷新原件状态，不要重发。';
  if(!ownsResult(resultView)||!resultView.opened||!resultView.transferGate)return '请先打开本单原件，核对后再收件。';
  return resultView.transferGate();
}
function updateReceipt(job,info) {
  const reason=receiptGate(job,info);
  put('ackReason',reason);
  show('ackReason',!!reason);
  $('ack').disabled=!!reason||!!busy||!!failures;
}
async function showHash(owner, text) {
  let hex;
  try {
    const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    hex = Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
  } catch { hex = '当前浏览器无法计算校验值'; }
  if (ownsResult(owner)) put('originalHash',hex);
}
$('fullText').oninput = () => {
  const input = $('fullText'), owner = resultView;
  put('fullCount');
  put('fullState');
  if (!ownsResult(owner)) { input.value = ''; return; }
  const text = input.value;
  if (!text) return;
  // Count Unicode code points, including spaces, line breaks and trailing punctuation.
  const source = original(owner.info), expected = Array.from(source), actual = Array.from(text);
  put('fullCount','原文 '+expected.length+' 字 · 待核对 '+actual.length+' 字（含空格与换行）');
  const same = source === text;
  $('fullState').dataset.tone = same ? 'green' : 'amber';
  if (same) return put('fullState','全文逐字一致');
  let row=1, column=1;
  for (let i=0;i<expected.length && expected[i]===actual[i];i++) {
    const ch=expected[i];
    if (ch==='\n' || (ch==='\r' && expected[i+1]!=='\n')) { row++; column=1; }
    else column++;
  }
  put('fullState','首处差异在第 '+row+' 行第 '+column+' 列。不能标为原文，请修改后复核或标为摘要。');
};
function closePacket(owner) {
  if (owner) {
    const release = owner.release;
    owner.transferGate = undefined;
      owner.reportDigest = undefined;
    owner.release = undefined;
    owner.opened = false;
    owner.expanded = false;
    owner.error = '';
    try { release?.(); } catch { /* Still remove all download elements. */ }
  }
  $('packetHost').replaceChildren();
  show('packetHost',false);
}
function packetControls(owner) {
  if (!ownsResult(owner)) return;
  const {opened,expanded,working,error} = owner;
  const ready = lookup(selected)?.hasPacket === true;
  if (!ready && opened) closePacket(owner);
  const loaded = ready && owner.opened;
  show('packetRing',working);
  show('packetHost',loaded && expanded);
  $('packetHost').setAttribute('aria-busy',String(!!working));
  $('openPacket').setAttribute('aria-expanded',String(!!(loaded && expanded)));
  $('openPacket').disabled = !!busy || !!working;
  put('packetAction',working ? '正在核对' : loaded ? expanded ? '收起原件' : '展开原件'
    : !ready ? '刷新原件状态' : error ? '重新读取原件' : '查看并下载原件');
  put('packetHint',working ? '正在读取并核对本单原件…' : error || (loaded ? '原件已核对。可直接发文件。引用时先看完整消息预览，点「填入复查框」免粘贴复查。'
    : ready ? '下载原始文件。转述只能标为摘要，逐字引用须保留出处。' : '本单暂无原件。请等待原件同步，勿把转述标为原文。'));
  $('packetHint').dataset.tone = error ? 'amber' : 'plain';
}
function syncResult(info,job) {
  if (!canRead(info)) { if (resultView) resetResult(); return; }
  if (!ownsResult(resultView)) {
    resetResult();
    resultView = {info,channel:session,pairId:state.pairId};
    const body = original(info);
    if (body) {
      put('originalSize',Array.from(body).length+' 字');
      put('originalHash','计算中…');
      resultView.hash = showHash(resultView,body);
    }
  }
  show('packetPanel',job.status==='done');
  if (job.status==='done') packetControls(resultView);
}
$('openPacket').onclick = () => {
  const owner = resultView;
  if (busy || !ownsResult(owner) || owner.working || owner.info.status!=='done') return;
  if (owner.opened) {
    owner.expanded = !owner.expanded;
    packetControls(owner);
    return;
  }
  owner.working = true;
  owner.error = '';
  operate('核对原件',async()=>{
    try {
      if (!ownsResult(owner)) return;
      if (lookup(selected)?.hasPacket!==true) await refresh();
      if (!ownsResult(owner) || lookup(selected)?.hasPacket!==true) return;
      const {id,answer,target} = owner.info;
      const response = await api('packet',{id});
      if (!ownsResult(owner)) return;
      await update(response);
      if (!ownsResult(owner) || lookup(id)?.hasPacket!==true) return;
      const box = response.detail;
      if (box?.id!==id || box.status!=='done' || targetOf(box)!==target ||
          box.hasPacket!==true || !box.packet || !box.wrapped) throw Error('packet');
      const packet = await openDelivery(owner.channel,id,box.packet,box.wrapped,answer.proof,original(owner.info),owner.info.request);
      if (!ownsResult(owner) || lookup(id)?.hasPacket!==true) return;
      const release = renderDelivery($('packetHost'),packet,{
        paired:true,
        active:()=>ownsResult(owner)&&owner.opened&&owner.expanded&&lookup(id)?.hasPacket===true,
        gate:check=>{
          if(!ownsResult(owner))return;
          owner.transferGate=check;
          if(owner.opened)updateReceipt(lookup(id),owner.info);
        }
      });
      if (typeof release==='function') owner.release = release;
      owner.reportDigest=packet.receipt?.sha256;
      owner.opened = owner.expanded = true;
    } catch (error) {
      if (!ownsResult(owner)) return;
      closePacket(owner);
      owner.error = error?.status===404 ? '本单原件暂不可用，请稍后核对。' : '未能读取或核验原件。请检查连接和原配对，勿重发任务。';
      if (error?.status===403 || error?.status===404) await refresh();
    } finally {
      owner.working = false;
      packetControls(owner);
    }
  });
};
// Paired users copy via the verified source controls only, including for historical deliveries.
$('quoteText').oninput = () => {
  const fragment = $('quoteText').value;
  if (!canRead(detail)) { $('quoteText').value = ''; put('quoteState'); return; }
  const exact = original(detail).includes(fragment);
  put('quoteState',!fragment ? '' : exact ? '逐字一致' : '未匹配，请标为摘要');
  $('quoteState').dataset.tone = exact ? 'green' : 'amber';
};
function item(tag, text) {
  const n = document.createElement(tag);
  n.textContent = text;
  return n;
}
function breakdown(job, info, stage) {
  const target = targetOf(job), members = workflows.get(target);
  const valid = members && info && !info.error;
  show('jobSteps',valid);
  if (!valid) return;
  const trace = info.trace;
  const live = job.progress, count = live?.completed;
  const confirmed = sameRoute(live?.members,members) && Number.isInteger(count) && count>=0 && count<=members.length;
  const finished = job.status === 'done' ? members.length : confirmed ? count : Math.max(0,members.indexOf(stage));
  const root = $('stepItems'), key = [job.id,job.status,stage,finished,!!trace,live?.revisionRound].join('/');
  if (root.dataset.steps === key) return finished;
  root.dataset.steps = key;
  const preview = !info.answer && smart(target) ? plan(info.request,target) : null;
  put('stepHeading',trace ? '本机执行记录' : '分步详情');
  put('stepCount',(live?.revisionRound?'已退回一次 · ':'')+finished + ' / ' + members.length + ' 步完成');
  put('stepSource',trace ? 'Windows 接单程序回传 · 北京时间' :
    info.answer ? '此单没有可核对的完整分步记录，仅展示路线。' : '分工为预计安排，当前进度由工作台同步。');
  const entries = members.map((id,i)=>{
    const row = document.createElement('details');
    const actual = trace?.[i];
    const state = i < finished ? '已完成' : stage === id ? '执行中' :
      ['failed','uncertain','cancelled'].includes(job.status) ? '未确认完成' : '待处理';
    row.open = id === stage;
    row.append(item('summary',(i+1) + '　' + nameOf(id) + ' · ' + state));
    row.append(item('p',actual?.task || (info.answer ? '未附可核对的分步记录。' :
      preview?.steps?.[i] || (smart(target) ? '按任务要求处理文本' : stageTitle[id]))));
    if (actual) row.append(item('small',time(actual.startedAt) + ' 至 ' + time(actual.endedAt)));
    if (members[i+1]) row.append(item('small',(i < finished ? '已交给 ' : '下一步 · ') + nameOf(members[i+1])));
    return row;
  });
  root.replaceChildren(...entries);
  return finished;
}
function view(job) {
  const info = detail?.id === job.id && detail.status === job.status &&
    (detail.error || detail.target === targetOf(job)) ? detail : undefined;
  syncResult(info,job);
  const answer = info?.answer;
  office?.renderProject?.(targetOf(job)==='codex'&&(job.project||answer?.project),job.status,!state.online||!!failures);
  put('status', labels[job.status]);
  put('jobAssignee', nameOf(targetOf(job)));
  const stage = stageOf(job) || (job.stage === undefined && !info?.error && info?.stage) || '';
  const completed = breakdown(job,info,stage);
  showRoute('jobFlow', targetOf(job), stage, job.status === 'done',completed);
  put('when', time(job.completedAt || job.createdAt) + ' 北京时间');
  put('jobId', job.id);
  put('requestText', info?.request);
  put('parentId', info?.parent);
  const body = original(info);
  put('answerText', body);
  show('bodyIdentity',body);
  const legacyChecks=!!body&&!needsDelivery(job,info);
  show('fullCheck',legacyChecks);
  const excerpt = Array.from(body).slice(0,100).join('');
  show('resultPreview',excerpt.length < body.length);
  put('previewText',excerpt.length < body.length ? excerpt + '…' : '');
  show('quoteCheck',legacyChecks);
  put('fileLabel', answer?.files.length && answer.files.every(windowsPath)
    ? '电脑文件 · Windows 实际保存路径' : '电脑文件');
  put('files', answer?.files.join('\n'));
  put('proof', answer?.proof);
  show('parentLabel', info?.parent);
  show('parentId', info?.parent);
  show('request', info?.request);
  show('answer', answer);
  show('fileLabel', answer?.files.length);
  show('files', answer?.files.length);
  show('proofLabel', answer?.proof);
  show('proof', answer?.proof);
  let progress = {
    queued: state.online ? '等待 Windows 领取，可在领取前取消。' : 'Windows 已离线，请等待接单窗口恢复。',
    running: stage ? '当前阶段 · ' + nameOf(stage) + ' 执行中，本页将自动更新。' : 'Windows 正在处理，本页将自动更新。',
    done: '请核对任务号和结果，再确认收到。',
    failed: '请在 Windows 查看失败记录。',
    uncertain: '请先在 Windows 核对执行记录，避免重复发送。',
    cancelled: '此任务已取消。'
  }[job.status];
  if (job.ackAt) progress = '已读 · ' + time(job.ackAt) + '（北京时间）';
  put('progress', !info ? '正在读取任务…' : info.error || progress);
  show('cancel', job.status === 'queued');
  show('follow', info && !info.error && job.status === 'done' && !testTask(info) &&
    !(info.target === 'workbuddy' && state.workbuddy === 'test'));
  show('ack', info && !info.error && ['done', 'failed', 'uncertain'].includes(job.status) && !job.ackAt);
  for (const id of ['cancel', 'ack', 'follow']) $(id).disabled = !!busy || !!failures;
  updateReceipt(job,info);
}
const allowsReview=target=>['teamplus','smartgm','smartgmb','smartgmcb'].includes(target);
const reviseMarker='【允许退回一次】';
const reviewCheck=$('reviewToggle');
if(reviewCheck)reviewCheck.onchange=()=>{
 if(busy||!paired())return;
 const area=$('text'),base=area.value.replace(/^【允许退回一次】(?:\r?\n)?/u,'');
 area.value=(reviewCheck.checked?reviseMarker+'\n':'')+base;
 composer();
};
let previewSignature = '';
// 只推荐中转已核实的智能路线。实际提交始终与原文重新算出的路线完全一致。
const stronger41={g:'gm',m:'gm',b:'mb',gb:'gmb',gc:'gmcb',gcb:'gmcb'};
const fallback41={
  g:['b'],m:['c','g'],c:['g'],b:['g'],gm:['g','m'],gc:['g','c'],gb:['g','b'],mb:['m','b'],
  gmb:['gm','mb','gb','m','g'],mcb:['mb','m','c'],gcb:['gc','gb','g','c'],
  gmcb:['gmb','mcb','gcb','gm','gc','mb','m','c']
};
const manual41=/^自选分工：(?:GPT|Gemini|Codex|WorkBuddy)(?: → (?:GPT|Gemini|Codex|WorkBuddy)){0,3}\r?\n/u;
let edit41=0;
const applyOption41=(target,body,undo)=>undo?body.replace(manual41,''):
  '自选分工：'+smartRoutes.get(target).map(nameOf).join(' → ')+'\n'+body;
function option41(p,text){
  if(!p?.target||busy||outbox||draftParent||selected||pickupActive||leaving||!paired()||
     !state.online||failures||!Array.isArray(state.smart)||state.jobs.filter(active).length>=5)return;
  const review=text.startsWith(reviseMarker);
  const body=review?text.replace(/^【允许退回一次】\r?\n/u,''):text;
  if(manual41.test(body)){
    const original=body.replace(manual41,''),target=plan(original).target;
    if(!review&&target)return {target,label:'恢复自动分工',undo:true};
    return;
  }
  if(!p.flexible||review)return;
  const key=p.target.slice(5),available=enabled(p.target);
  const options=available?[stronger41[key]]:fallback41[key]||[];
  for(const code of options){
    const target='smart'+code;
    if(!code||!isReady(target))continue;
    const next=applyOption41(target,body);
    if(plan(next).target===target)return {target,label:available?'加强复核':'备选分工'};
  }
}
function showOption41(opt){
  const host=$('smartOptions');
  if(!host)return;
  host.replaceChildren();host.hidden=!opt;
  if(!opt)return;
  const path=smartRoutes.get(opt.target).map(nameOf).join(' → ');
  const button=item('button',opt.undo?opt.label:'预览'+opt.label);
  button.type='button';button.className='quiet';
  host.append(item('p',opt.label+' · '+path),button);
  button.onclick=()=>{
    const edit=edit41,pair=state.pairId;
    const valid=()=>{
      if($('assignee').value!=='smart'||edit41!==edit||pair!==state.pairId)return false;
      const draft=$('text').value;
      const now=option41(plan(draft),draft);
      return now?.target===opt.target&&now.label===opt.label;
    };
    if(!valid())return composer();
    const note=opt.undo?'将移除首行的自选分工。':'将在草稿首行指定接收人。请确认本人同意这些员工接收本单文字和前稿。';
    confirmAction('调整草稿分工？',path+'\n'+note+'本次只改草稿，核对后仍需点击发送任务。','更新草稿',()=>{
      if(valid()){
        $('text').value=applyOption41(opt.target,$('text').value,opt.undo);
        edit41++;
      }
      composer();
    });
  };
}
function showSmart(p) {
  show('smartPanel',p);
  const members = p?.members || [];
  const parts = p?.parts || [];
  put('smartCount',members.length ? members.length+' 步' : '');
  put('smartReason',p?.error || p?.reason || '');
  show('smartPath',members.length>1);
  put('smartPath',members.length>1 ? members.map(nameOf).join(' → ') : '');
  show('smartParts',parts.length);
  put('partsHeading',parts.length ? '任务要点 · '+parts.length+' 项' : '');
  const review=$('text').value.startsWith(reviseMarker)&&allowsReview(p?.target);
  const option=option41(p,$('text').value);
  const key = JSON.stringify([parts,members,p?.steps,review,option]);
  if (previewSignature === key) return;
  previewSignature = key;
  // Rebuild only the local preview. This state is cleared with the draft and never persisted.
  $('partItems').replaceChildren(...parts.map(s=>item('li',s)));
  if (!parts.length) $('smartParts').open = false;
  $('smartSteps').replaceChildren(...members.map((id,i)=>{
    const row = document.createElement('li');
    row.append(item('strong',nameOf(id)),item('span',p.steps[i]));
    return row;
  }));
  const shared = members.filter(id=>id==='gpt'||id==='codex').length, usage = [];
  if (shared) usage.push('GPT / Codex 共享 '+shared+' 次');
  if (members.includes('gemini')) usage.push('Gemini 免费授权 1 次');
  if (members.includes('workbuddy')) usage.push('WorkBuddy 1 次');
  put('smartCost',members.length ? '本机预计执行 '+members.length+' 次 · '+usage.join(' · ')+
    (review?'。若退回，GPT 和 Gemini 各追加 1 次，最多 '+(members.length+2)+' 次。':'') : '');
  showOption41(option);
}
function unavailable41(p){
  if(state.jobs.filter(active).length>=5)return '队列已满，请等待任务完成。';
  const blocked=p.members.filter(id=>!state.smart.includes('smart'+Object.keys(roleByLetter).find(k=>roleByLetter[k]===id)));
  const why=blocked.length?'当前智能分工中 '+blocked.map(nameOf).join('、')+' 尚未就绪。':'当前分工尚未就绪。';
  return why+'请在 Windows 核对授权及可用额度。不会自动改派。';
}
function composer() {
  const text = $('text').value;
  const choice = $('assignee').value, auto = choice === 'smart';
  const p = auto ? plan(text,draftParent ? parentTarget : '') : null;
  const target = auto ? p.target : choice, buddy = target === 'workbuddy';
  if(reviewCheck){
   reviewCheck.checked=text.startsWith(reviseMarker);
   reviewCheck.disabled=!!busy;
   show('reviewOption',allowsReview(target)||reviewCheck.checked);
  }
  const testing = buddy && state.workbuddy === 'test';
  const badge = auto && !target ? !Array.isArray(state.smart) ? '未接入' : text.trim() ? '请核对' : '待输入' : availability(target);
  const codex = target === 'codex', combined = !auto && workflows.has(target);
  showSmart(p);
  put('optionSmart',smartName + (!Array.isArray(state.smart) ? ' · 未接入' : !state.smart.length ? ' · 未就绪' : ''));
  for (const key of ['Gpt','Gemini','Team','TeamPlus']) {
    const id = key.toLowerCase(), label = availability(id);
    put('option' + key, nameOf(id) + (label === '可接单' ? '' : ' · ' + label));
    $('option' + key).disabled = (id === 'teamplus' || id === 'gemini') && !enabled(id);
  }
  put('employeeState', badge);
  $('employeeState').dataset.tone = badge === '可接单' ? 'green' : badge === '离线' ? 'gray' : 'amber';
  $('assignee').disabled = !!busy || !!draftParent;
  for (const id of ['jobType', 'projectAlias', 'prefixBtn']) $(id).disabled = !codex || !!busy;
  showRoute('routePlan',auto ? '' : target);
  show('employeeHint', !codex && !testing);
  put('employeeHint', auto
    ? '先看分工再发送。任务文本、同路线追问和阶段成果将按顺序交接。只交付文字稿，不读资料夹或项目，不执行代码、联网查询或外发。'
    : combined
    ? '任务文本、同团队追问前文与阶段成果会传给上列成员。不读取资料夹或项目，不执行代码。GPT 和 Codex 合计使用 2 次 ChatGPT 共享额度，WorkBuddy 使用 1 次。' +
      (target === 'teamplus' ? 'Gemini 仅使用本机已核验的免费授权。' : '')
    : buddy ? '正式任务和追问会发送 WorkBuddy资料 文件夹内全部支持文件的名称和提取文本。只读整理，不修改原件，不转给 Codex。'
    : target === 'gpt' ? 'GPT · 产品与文案。通过本机 Codex 通道运行，与 Codex 共享 ChatGPT 套餐，没有独立额度。仅处理任务文本和同角色追问，不读本机资料。'
    : target === 'gemini' ? 'Gemini · 方案复核。仅在本机核验免费授权后接单。只处理任务文本和同角色追问，不读取电脑资料。' : '');
  show('testHint', testing);
  show('devTools', codex && !!office);
  show('codexHelp', codex);
  office?.projectHint?.(codex);
  $('text').placeholder = auto ? '先写目标、分工和交付要求，例如“四人协作，拟定产品方案，核对数据并整理成稿”。另起一行写“资料：”或“原文：”，其后只放材料。'
    : testing ? testText : buddy ? '例如，汇总专属资料中的会议记录，列出结论、负责人和待办事项…'
    : combined ? '写明目标、背景和所需成果。请只填写同意分享给所有参与员工的文本…'
    : target === 'gpt' ? '例如，按下面的需求拟一份产品方案，列出关键卖点与验收标准…'
    : target === 'gemini' ? '贴入待复核的方案，说明希望检查的风险和疑问…'
    : '描述你想完成的事，例如写一份文案、整理资料或生成代码…';
  const restricted = failures ? '正在恢复连接，暂时不能发送。'
    : outbox ? '请先核对待发任务。'
    : auto && !Array.isArray(state.smart) ? '本机尚未接入智能调度，请核对 Windows 工作台版本。'
    : auto && p.error ? ''
    : auto && !state.online ? 'Windows 已离线。请本人启动接单窗口后再发送。'
    : auto && !enabled(target) ? unavailable41(p)
    : assignmentError(target, text, draftParent) || (
      !state.online ? 'Windows 已离线。请本人启动接单窗口后再发送。'
      : buddy && !testing && state.workbuddy !== 'ready' ? (badge === '待授权' ? '请本人在 Windows 完成 WorkBuddy 授权，再发送任务。' : 'WorkBuddy ' + badge + '，请等待恢复。')
      : (target === 'teamplus' || target === 'gemini') && state.gemini !== 'ready' ? 'Gemini 仅在本机核验免费授权且可接单后可用。'
      : !codex && !enabled(target) ? nameOf(target) + ' ' + badge + '，请在 Windows 核对接入状态。'
      : state.jobs.filter(active).length >= 5 ? '队列已满，请等待任务完成。'
      : !isReady(target) ? '本机暂不接单，请本人查看 Windows 窗口。' : '');
  put('restriction', restricted);
  put('count', text.length + ' / 6000');
  put('composerTitle', draftParent ? '继续追问' : '新建任务');
  put('context', draftParent ? nameOf(parentTarget) + ' · 原任务号 ' + draftParent : '');
  show('context', draftParent);
  $('text').readOnly = !!busy;
  $('send').disabled = !!busy || !!restricted || !!p?.error || !text.trim() || text.length > 6000;
}
// Decrypt one requested staff entry without changing selection or read state.
async function profileJob(id){
 const job=lookup(id),current=session,pairId=state.pairId;
 if(!paired()||!current||!job||pickupActive||leaving)return null;
 const valid=()=>!leaving&&!pickupActive&&paired()&&current===session&&state.pairId===pairId&&
   lookup(id)?.status===job.status&&targetOf(lookup(id))===targetOf(job);
 const withPacket=job.status==='done'&&job.hasPacket===true;
 const response=await api(withPacket?'packet':'read',{id});
 if(!valid()||response.pairId!==pairId||response.detail?.id!==id||response.detail.status!==job.status)return null;
 const box=response.detail,info=await decrypt(box);
 if(info.error||!valid())return null;
 const title=Array.from(info.request.replace(/^【允许退回一次】\s*/u,'').replace(/\s+/gu,' ').trim()).slice(0,72).join('');
 const planSteps=smart(info.target)?plan(info.request,info.target)?.steps:null;
 const route=workflows.get(info.target)||[info.target];
 let steps=route.map((employee,i)=>{
   const trace=info.trace?.[i];
   return {employee,task:trace?.task||planSteps?.[i]||stageTitle[employee]||'',startedAt:Date.parse(trace?.startedAt)||null,endedAt:Date.parse(trace?.endedAt)||null};
 });
 if(!withPacket)return {title,steps,...(info.answer?.project?{project:info.answer.project}:{})};
 const p=await openDelivery(current,id,box.packet,box.wrapped,info.answer.proof,original(info));
 if(!valid()||!lookup(id)?.hasPacket)return null;
 if(p.audit?.steps?.length===steps.length&&p.audit.steps.every((s,i)=>s.employee===steps[i].employee))
   steps=steps.map((s,i)=>({...s,...p.audit.steps[i],file:p.files[i]?.name||''}));
 return {title,steps,revision:p.audit?.revision,...(info.answer?.project?{project:info.answer.project}:{})};
}
let office;
function syncOffice(){
  if(!office)return;
  const authorized=paired();
  office.update({syncedAt:state.syncedAt,phase:state.phase,online:!!state.online,ready:!!state.ready,authorized,presence:state.presence,progress:state.progress,workbuddy:authorized?state.workbuddy:undefined,
    ...(authorized && {gpt:state.gpt, gemini:state.gemini, team:state.team, teamplus:state.teamplus, smart:state.smart}),
    jobs:authorized?state.jobs.map(j=>({id:j.id,status:j.status,target:targetOf(j),stage:stageOf(j),progress:j.progress,project:j.project,revisionRound:j.progress?.revisionRound,startedAt:j.startedAt,createdAt:j.createdAt,completedAt:j.completedAt,ackAt:j.ackAt})):[],
    offline:!!failures,locked:!!busy,pending:!!outbox,hasDraft:!!draftParent||!!$('text').value,labels});
}
function render() {
  if (leaving) return;
  if (!paired() && resultView) resetResult();
  syncOffice();
  const online = state.online && !failures;
  $('link').classList.toggle('online', !!online);
  const link = paired() ? (online ? '已配对 · 在线' : '已配对 · 离线') : (online ? '本机在线' : '本机离线');
  put('link', failures ? '重连中' : state.phase === 'loading' ? '连接中' : link);
  const alert = failures ? '与中转的连接暂时中断。正在查原单，请勿重复发送。' : notice;
  put('notice', alert);
  show('notice', alert);
  show('manage', state.phase === 'paired' && (!office || document.body.dataset.page==='tasks'));
  $('manage').disabled = !!busy || !!failures || storagePaused;
  show('gate', !paired());
  show('desk', paired());
  const job = lookup(selected);
  const waiting = busy || (failures ? '等待重新连接' : state.phase === 'pending' && session ? '等待本人确认'
    : job && active(job) ? '自动更新中' : '');
  put('loadingText', waiting);
  show('loading', waiting);
  if (!paired()) return gate();
  if (pickupActive) return;
  put('code');
  history();
  show('pending', outbox);
  put('pendingId', outbox ? nameOf(targetOf(outbox)) + ' · 任务号 ' + outbox.id : '');
  put('pendingInfo', '正在自动核对。重试只发送相同的任务号和原密文，不生成新任务。');
  $('retry').disabled = !!busy || !isReady(targetOf(outbox));
  $('forget').disabled = !!busy || !!failures;
  show('view', job);
  show('compose', !job);
  if (job) view(job);
  else composer();
}

function confirmAction(title, message, caption, action) {
  modal = action;
  put('dialogTitle', title);
  put('dialogText', message);
  put('confirm', caption);
  $('dialog').showModal();
}
$('back').onclick = () => $('dialog').close();
$('confirm').onclick = () => {
  $('dialog').close();
  modal();
};
if($('recheckKey'))$('recheckKey').onclick = () => {
  if(leaving || busy || paired() || $('recheckKey').hidden) return;
  operate('重新检查原配对',async()=>{
    if(paired())return;
    closeStorage();
    await refresh();
  });
};
$('pair').onclick = () => operate('生成浏览器配对钥匙', async () => {
  if (state.phase !== 'new' || !state.online || !state.workerKey) return;
  const pairId = newId();
  const keys = await makeKeys();
  await store('pairings', 'add', pairId, {pairId, ...keys, workerKey: state.workerKey,
    expiresAt: new Date(Date.now() + 30 * day + 300000).toISOString()});
  await refresh('pair', {pairId, clientKey: keys.publicKey});
});
$('manage').onclick = () => {
  if(storagePaused||state.phase!=='paired'||busy||failures)return;
  const pairId = state.pairId;
  const routes = Array.isArray(state.smart) ? [...smartRoutes.keys()].filter(enabled).length+' 条路线就绪' : '未接入';
  const roster = paired() ? [...names].map(([id,title]) => title + ' · ' + availability(id)).join('\n') + '\n'+smartName+' · '+routes+'\n' : '';
  confirmAction('解除配对？', '已配对，有效至 ' + time(state.expiresAt) + '（北京时间）。\n' + roster + '解除后将删除中转任务记录和本浏览器的配对钥匙。已运行的任务可能继续执行。', '解除配对',
    () => operate('解除配对', () => refresh('revoke', {pairId})));
};
function compose(parent = '', employee) {
  if (busy) return;
  if (parent && (detail?.id !== parent || detail.error || detail.status !== 'done' || testTask(detail) ||
      (detail.target === 'workbuddy' && state.workbuddy === 'test'))) return;
  const target = parent ? detail.target : employee || (draftParent ? 'codex' : $('assignee').value);
  const choice = smart(target) ? 'smart' : target;
  const project=parent&&choice==='codex'&&projectPattern.exec(detail.request.trim());
  const clear = draftParent !== parent || choice !== $('assignee').value;
  const change = () => {
    if (parent && (lookup(parent)?.status !== 'done' || targetOf(lookup(parent)) !== target)) return;
    if (clear) {
      const alias=project?(project[2]||project[4]):'';
      const projectMode=alias?(project[1]||project[3])==='协作开发'?'协作开发':'持续开发':'';
      $('text').value = alias?'【'+projectMode+' '+alias+'】\n':'';
      projectFields(projectMode,alias);
    }
    draftParent = parent;
    parentTarget = parent ? target : '';
    $('assignee').value = choice;
    select('');
    notice = '';
    render();
    scrollUp();
    $('text').focus({preventScroll: true});
  };
  if (clear && $('text').value.trim()) {
    confirmAction('切换任务？', '切换会清除未发送的草稿。', '清除并切换', change);
  } else change();
}
$('new').onclick = $('mobileNew').onclick = () => compose();
$('mobileHistory').onclick = () => { $('desk').classList.add('browsing'); scrollUp(); };
$('follow').onclick = () => compose(selected);
$('assignee').onchange = composer;
for(const field of ['jobType','projectAlias'])$(field).addEventListener(field==='jobType'?'change':'input',composer);
$('memberFilter').onchange = history;
$('text').addEventListener('input',()=>{edit41++;composer()});
async function sendSaved(record) {
  const target = targetOf(record);
  if (!isReady(target) || state.pairId !== record.pairId) return;
  if (Date.now() - record.createdAt >= day) throw new Message('原单已超过 24 小时，不能重试。');
  const {pairId, id, box} = record;
  let request;
  try { request = await session.open('request', id, box); }
  catch { throw new Message('无法核验待发密文，请在 Windows 核对原任务。'); }
  if (targetOf(request) !== target) throw new Message('待发任务的执行员工不一致，已停止发送。');
  const error = assignmentError(target, request.text, request.parent, id);
  if (error) throw new Message(error);
  const testing = target === 'workbuddy' && state.workbuddy === 'test';
  await refresh('submit', {pairId, id, box, ...route(target)});
  if (testing && state.workbuddy === 'test' && state.pairId === pairId) testSubmitted = id;
  scrollUp();
}
$('compose').onsubmit = event => {
  event.preventDefault();
  const choice = $('assignee').value;
  const target = choice === 'smart' ? plan($('text').value,draftParent ? parentTarget : '').target : choice;
  if (busy || outbox || !isReady(target) || selected) return;
  const text = $('text').value, parent = draftParent, pairId = state.pairId;
  if (!text.trim() || text.length > 6000 || assignmentError(target, text, parent)) return;
  operate('加密并发送', async () => {
    if (!isReady(target) || outbox || selected || pairId !== state.pairId || assignmentError(target, text, parent)) return;
    const id = newId(), createdAt = Date.now();
    const box = await session.seal('request', id, {text, parent, at: createdAt, ...route(target)});
    const record = {pairId, id, box, createdAt, ...route(target)};
    await store('outbox', 'add', pairId, record);
    outbox = record;
    $('text').value = '';
    projectFields();
    draftParent = '';
    await sendSaved(record);
  });
};
$('retry').onclick = () => {
  const record = outbox;
  operate('查询原单', async () => {
    await refresh();
    if (outbox && record?.id === outbox.id) await sendSaved(outbox);
  });
};
$('forget').onclick = () => {
  const record = outbox;
  confirmAction('放弃本地重试？', '这只删除本浏览器待发密文，无法取消已抵达 Windows 的任务。请先核对任务号。', '放弃本地重试',
    () => operate('检查原单', async () => {
      await refresh();
      if (!outbox || outbox.id !== record.id) return;
      await store('outbox', 'dropIfSame', record.pairId, record.id);
      outbox = undefined;
    }));
};
$('ack').onclick = () => {
  const id = selected;
  const job=lookup(id);
  if(!canRead(detail)||!job||job.ackAt||busy||failures||!['done','failed','uncertain'].includes(job.status))return;
  if(receiptGate(job,detail)){updateReceipt(job,detail);return}
  const receipt=ownsResult(resultView)?resultView.reportDigest:undefined;
  operate('确认收到', () => refresh('ack', {id,...(receipt?{receipt}:{})}));
};
$('cancel').onclick = () => {
  const id = selected;
  confirmAction('取消排队？', '只能取消尚未被 Windows 领取的任务。', '确认取消排队',
    () => operate('取消排队', () => refresh('cancel', {id})));
};
const atPickup=()=>/^#pickup(?:\/|$)/.test(window.location?.hash??'');
function pickupMode() {
  pickupActive = atPickup();
  document.body?.classList?.toggle('pickupMode',pickupActive);
  if (pickupActive) {
    if ($('dialog').open) $('dialog').close();
    if ($('profile').open) $('profile').close();
    clearView();
  } else if (!leaving) render();
}
if (atPickup()) pickupMode();
window.addEventListener('hashchange', pickupMode);
window.addEventListener('online', poll);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if(!current)closeStorage(); }
  else poll();
});
window.addEventListener('pagehide', () => {
  leaving = true;
  heldDraft=undefined;
  closeStorage();
  clearTimeout(timer);
  cleanSession();
  syncOffice();
  put('code');
  $('desk').hidden = true;
});
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

if (typeof fetch === 'function' && typeof AbortController === 'function') poll();
else render();
if(typeof document.querySelector==='function'){
  const officeUnavailable=()=>{
    show('taskPanel',true);show('office',false);show('staff',false);document.querySelector('.tabs').hidden=true;
    if($('officeVersionNotice'))show('officeVersionNotice',true);
    else {const warning=document.createElement('p');warning.textContent='请在原浏览器刷新一次以同步员工页面。保留站点数据，已发任务请查原单。';document.querySelector('main').prepend(warning)}
  };
  import('./office.js').then(({mount,UI_VERSION:officeVersion})=>{
    if(officeVersion!==UI_VERSION||document.documentElement.dataset.officeVersion!==UI_VERSION)return officeUnavailable();
    office=mount({profileJob,
      open(id){
        if(!paired()||busy||!lookup(id))return;
        select(id);render();scrollUp();operate('读取任务',()=>refresh());
      },
      create(employee){
        if(paired()&&!outbox)compose('', employee);
      }
    });
    syncOffice();
    office.projectHint?.($('assignee').value==='codex');
  }).catch(officeUnavailable);
}
