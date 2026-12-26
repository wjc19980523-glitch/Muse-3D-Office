// 前端行为测试。仅替代浏览器、传输和 Windows 操作，不加载真实接单程序。
// 密钥、加解密、网页事件与中转状态机使用正式代码；所有测试数据仅在内存中。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createStore } from '../relay/round.mjs';
import { makeKeys, connect } from '../relay/public/secure.mjs';

const html = readFileSync(new URL('../relay/public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../relay/public/app.js', import.meta.url), 'utf8')
  .replace(/^import .* from '\.\/secure\.mjs';/m, '');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);

class Element {
  children = [];
  dataset = {};
  textContent = '';
  value = '';
  classList = {
    toggle(name, yes) { this[name] = yes; },
    remove(name) { delete this[name]; },
    add(name) { this[name] = true; }
  };
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = [...items]; }
  toggleAttribute(name, yes) { this[name] = yes; }
  setAttribute(name, value) { this[name] = value; }
  contains(child) { return this.children.includes(child); }
  addEventListener(name, fn) { this['on' + name] = fn; }
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
}

// 保存 structuredClone 的副本，模拟 IndexedDB 跨刷新读取不可导出的 CryptoKey。
function memoryDatabase(records) {
  const db = {
    transaction(name) {
      const map = records[name];
      const tx = {
        objectStore: () => ({
          openCursor() { return {}; },
          add(value, key) {
            assert.ok(!map.has(key));
            map.set(key, structuredClone(value));
            return {result: key};
          },
          put(value, key) { map.set(key, structuredClone(value)); return {result: key}; },
          get(key) {
            const request = {result: structuredClone(map.get(key))};
            queueMicrotask(() => request.onsuccess?.());
            return request;
          },
          delete(key) { map.delete(key); return {}; }
        })
      };
      setImmediate(() => tx.oncomplete?.());
      return tx;
    }
  };
  return {
    open(name, version) {
      assert.equal(name, 'sj-codex-v1');
      assert.equal(version, 1);
      const request = {result: db};
      queueMicrotask(() => request.onsuccess());
      return request;
    }
  };
}

async function harness(t) {
  let now = Date.now(), visitor = '', seq = 0, failure = '';
  const store = createStore(':memory:', () => now);
  t.after(() => store.close());
  const keys = await makeKeys();
  const workerKey = keys.publicKey;
  const records = {pairings: new Map(), outbox: new Map()};
  const indexedDB = memoryDatabase(records);
  const worker = (method, body = {}) => store.worker(method, {workerKey, ...body});
  const heartbeat = () => worker('poll', {ready: true});
  heartbeat();
  const submissions = [];
  // 为旧单模拟迟到的附加密文，包括中转返回损坏数据的场景。
  const pathBoxes = new Map();
  async function fetch(path, options) {
    const method = path.slice('./api/'.length);
    const data = options.body ? JSON.parse(options.body) : {};
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    if (options.body) assert.equal(options.headers['X-CSRF'], 'mock-' + visitor);
    if (method === 'submit') {
      submissions.push(data);
      assert.equal(records.outbox.get(data.pairId)?.box, data.box, '先持久化原密文，再发送');
      if (failure === 'before') {
        failure = '';
        throw new Error('模拟请求未送达');
      }
    }
    const replacement = 'session' + ++seq;
    const {renew, state} = store.browser(method, data, visitor, replacement);
    if (renew) visitor = replacement;
    for (const row of state.jobs ?? []) {
      if (pathBoxes.has(row.id)) row.hasPaths = true;
    }
    if (state.detail && pathBoxes.has(state.detail.id)) {
      state.detail.hasPaths = true;
      state.detail.pathBox = pathBoxes.get(state.detail.id);
    }
    if (method === 'submit' && failure === 'after') {
      failure = '';
      throw new Error('模拟写入后断线');
    }
    return {ok: true, json: async () => ({...state, csrf: 'mock-' + visitor})};
  }
  async function open({blocked = false, storage = indexedDB, timers} = {}) {
    const el = Object.fromEntries(ids.map(id => [id, new Element()]));
    const document = {getElementById: id => el[id], createElement: () => new Element(), addEventListener() {}};
    const window = Object.assign(new Element(), {scrollTo() {}, indexedDB:storage, crypto, isSecureContext: true});
    if (blocked) Object.defineProperty(window, 'indexedDB', {get() { throw new Error('禁用站点存储'); }});
    const context = vm.createContext({
      document, window, Date, Intl, AbortController, crypto, indexedDB:storage, makeKeys, connect,
      fetch, setTimeout: () => 1, clearTimeout() {}, ...timers
    });
    const run = code => vm.runInContext(code, context);
    async function wait() {
      await run('current');
      await new Promise(resolve => setImmediate(resolve));
    }
    async function click(id) {
      assert.ok(!el[id].disabled && !el[id].hidden, '可操作 ' + id);
      el[id].onclick();
      await wait();
    }
    const poll = async () => { run('poll()'); await wait(); };
    async function submit(text) {
      el.text.value = text;
      el.text.oninput();
      assert.equal(el.send.disabled, false);
      for (let i = 0; i < 3; i++) el.compose.onsubmit({preventDefault() {}});
      await wait();
    }
    const check = (id, text) => assert.equal(el[id].textContent, text, '检查字段 ' + id);
    run(app);
    await wait();
    return {click, el, poll, submit, check, wait, window};
  }
  async function pair(page) {
    await page.click('pair');
    const {pairId, clientKey} = heartbeat().pending[0];
    const channel = await connect(keys.privateKey, workerKey, clientKey, pairId, 'worker');
    page.check('code', channel.code);
    worker('approve', {pairId, clientKey});
    await page.poll();
    assert.equal(page.el.desk.hidden, false);
    assert.equal(records.pairings.get(pairId).privateKey.extractable, false);
    return {channel, pairId};
  }
  return {
    open, pair, worker, heartbeat, submissions, records, pathBoxes,
    async asGuest(action) {
      const original=visitor;
      visitor='';
      try { await action(); } finally { visitor=original; }
    },
    advance: ms => { now += ms; },
    lose: when => { failure = when; }
  };
}

test('浏览器逻辑 • 配对、6000 字、三连点、收件确认、追问和排队取消', async t => {
  const h = await harness(t);
  const page = await h.open();
  const {channel, pairId} = await h.pair(page);
  const {el, submit, check, click, poll} = page;
  await submit('文稿'.repeat(3000));
  check('status', '排队中');
  assert.equal(h.submissions.length, 1);
  const id = el.jobId.textContent;
  const {claim} = h.worker('claim', {pairId});
  assert.equal(claim.id, id);
  const question = await channel.open('request', id, claim.box);
  assert.equal(question.text.length, 6000);
  assert.equal(question.parent, '');
  await poll();
  check('status', '执行中');
  const result = await channel.seal('result', id, {
    text: '<script>示例文本</script>', proof: 'test', files: ['文稿.md']
  });
  h.worker('finish', {pairId, id, result, status: 'done'});
  await poll();
  check('status', '已完成');
  check('files', '文稿.md');
  check('fileLabel', '电脑文件');
  await click('ack');
  check('answerText', '<script>示例文本</script>');
  assert.equal(el.ack.hidden, true);
  const saved = 'D:\\测试 目录\\成果\\' + id + '\\文件\\文稿.md';
  const pathBox = await channel.seal('result', id, {
    kind: 'saved-paths-v1', proof: 'test', paths: [saved]
  });
  const receipt = h.heartbeat().acknowledged.find(v => v.id === id);
  assert.ok(receipt?.ackAt);
  assert.equal(h.worker('paths', {pairId,id,pathBox}).pathsConfirmed,id);
  assert.deepEqual(h.heartbeat().acknowledged.find(v=>v.id===id),receipt);
  await poll();
  check('fileLabel', '电脑文件 · Windows 实际保存路径');
  check('files', saved);
  check('answerText', '<script>示例文本</script>');
  assert.equal(el.ack.hidden, true);
  await click('follow');
  check('composerTitle', '继续追问');
  await submit('继续');
  const child = h.worker('claim', {pairId}).claim;
  assert.equal((await channel.open('request', child.id, child.box)).parent, id);
  await click('new');
  await submit('取消这单');
  await click('cancel');
  await click('confirm');
  check('status', '已取消');
  assert.equal(h.submissions.length, 3);
});

test('浏览器逻辑 • 新任务直接展示 Windows 绝对路径，已读后仍可查看和追问', async t => {
  const h = await harness(t);
  const page = await h.open();
  const {channel, pairId} = await h.pair(page);
  await page.submit('保存两份文稿');
  const {id} = h.worker('claim', {pairId}).claim;
  const files = ['甲.md', '乙.txt'].map(name => 'E:\\示例\\成果\\' + id + '\\文件\\' + name);
  const result = await channel.seal('result', id, {text: '已保存。', proof: 'proof', files});
  h.worker('finish', {pairId, id, result, status: 'done'});
  await page.poll();
  page.check('fileLabel', '电脑文件 · Windows 实际保存路径');
  page.check('files', files.join('\n'));
  await page.click('ack');
  page.check('files', files.join('\n'));
  await page.click('follow');
  await page.submit('怎么使用？');
  const child = h.worker('claim', {pairId}).claim;
  assert.equal((await channel.open('request', child.id, child.box)).parent, id);
});

test('浏览器逻辑 • 旧任务附加密文损坏、回执或任务号不匹配时保留原文和原名', async t => {
  const h = await harness(t);
  const page = await h.open();
  const {channel, pairId} = await h.pair(page);
  await page.submit('生成说明和附录');
  const {id} = h.worker('claim', {pairId}).claim;
  const files = ['说明.md', '附录.txt'];
  const result = await channel.seal('result', id, {text: '原答复', proof: 'proof', files});
  h.worker('finish', {pairId, id, result, status: 'done'});
  const paths = files.map(name => 'C:\\示例\\成果\\' + id + '\\文件\\' + name);
  const valid = {kind: 'saved-paths-v1', proof: 'proof', paths};
  const invalid = [
    'invalid',
    await channel.seal('result', crypto.randomUUID(), valid),
    {kind: 'unknown'}, {proof: 'other'}, {paths: []}, {paths: [null, paths[1]]},
    {paths: paths.toReversed()}, {paths: [paths[0], paths[0]]},
    {paths: paths.map(p => p.replace(id, crypto.randomUUID()))},
    {paths: paths.map(p => p.slice(2))},
    {paths: paths.map(p => p.replace('示例', '..'))},
    {paths: paths.map(p => p.replace('文件', '其他'))},
    {paths: [paths[0], paths[1] + '.exe']}
  ];
  for (const entry of invalid) {
    h.pathBoxes.delete(id);
    await page.poll();
    h.pathBoxes.set(id, typeof entry === 'string' ? entry :
      await channel.seal('result', id, {...valid, ...entry}));
    await page.poll();
    page.check('answerText', '原答复');
    page.check('fileLabel', '电脑文件');
    page.check('files', files.join('\n'));
  }
  await page.click('ack');
  await page.click('follow');
  page.check('composerTitle', '继续追问');
});

for (const when of ['before', 'after']) {
  test('浏览器逻辑 • 中转写入' + (when === 'before' ? '前' : '后') + '断线，刷新核对原单', async t => {
    const h = await harness(t);
    const page = await h.open();
    const {pairId} = await h.pair(page);
    h.lose(when);
    await page.submit('原文不能裸存');
    const record = h.records.outbox.get(pairId);
    assert.deepEqual(Object.keys(record).sort(), ['box', 'createdAt', 'id', 'pairId']);
    assert.equal(page.el.pending.hidden, false);
    const next = await h.open();
    assert.equal(h.submissions.length, 1, '重连不自动重发');
    if (when === 'before') {
      assert.equal(next.el.pending.hidden, false);
      await next.click('retry');
      assert.deepEqual(h.submissions[0], h.submissions[1]);
    }
    assert.equal(h.records.outbox.size, 0);
    next.check('jobId', record.id);
    assert.equal(h.worker('claim', {pairId}).claim.id, record.id);
    assert.equal(h.worker('claim', {pairId}).claim, undefined);
  });
}

test('浏览器逻辑 • 禁用存储、丢失私钥和手动解除配对', async t => {
  const h = await harness(t);
  const blocked = await h.open({blocked: true});
  blocked.check('gateTitle', '浏览器无法安全配对');
  const page = await h.open();
  const {pairId} = await h.pair(page);
  h.records.pairings.delete(pairId);
  await page.poll();
  page.check('gateTitle', '配对钥匙不可用');
  assert.equal(page.el.desk.hidden, true);
  await page.click('manage');
  await page.click('confirm');
  assert.equal(page.el.pair.hidden, false);
  assert.equal(h.heartbeat().paired, false);
});

test('浏览器逻辑 • 离线禁发，授权到期清除密钥', async t => {
  const h = await harness(t);
  const page = await h.open();
  await h.pair(page);
  h.advance(21000);
  await page.poll();
  page.el.text.value = '不能离线派单';
  page.el.text.oninput();
  assert.equal(page.el.send.disabled, true);
  h.advance(30 * 86400000);
  await page.poll();
  assert.equal(page.el.desk.hidden, true);
  assert.equal(h.records.pairings.size, 0);
  assert.equal(page.el.text.value, '');
});

// Faults affect only synthetic browser storage. The paired cookie, key, encrypted jobs
// and relay are shared across page loads just as they are in one browser profile.
function unreliable(records) {
  const ram=memoryDatabase(records);
  const fault={opens:0,closes:0,mode:'',writes:[],connections:[]};
  const failure=name=>Object.assign(Error('SENSITIVE-DO-NOT-PRINT'),{name});
  fault.open=(...args)=>{
    fault.opens++;
    if(fault.mode==='privacy')throw failure('SecurityError');
    if(fault.mode==='blocked'||fault.mode==='hang'){
      const request={};fault.late=request;
      if(fault.mode==='blocked')queueMicrotask(()=>request.onblocked?.());
      return request;
    }
    const req=ram.open(...args),db=req.result;
    const handle={dead:false,close(){fault.closes++;this.dead=true},transaction(name,access){
      if(handle.dead)throw failure('InvalidStateError');
      if(fault.mode==='aborted'&&name==='pairings'&&access==='readonly'){
        fault.mode='';
        const tx={objectStore:()=>({get:()=>({})}),error:failure('AbortError')};
        queueMicrotask(()=>tx.onabort());return tx;
      }
      if(fault.mode==='inbox'&&name==='outbox')throw failure('UnknownError');
      const tx=db.transaction(name,access),obj=tx.objectStore();
      tx.objectStore=()=>new Proxy(obj,{get(target,key){
        if(!['add','put','delete'].includes(key))return target[key];
        return (...args)=>{
          fault.writes.push([name,key]);
          if(fault.mode==='quota'&&name==='outbox'&&key==='add')throw failure('QuotaExceededError');
          return target[key](...args);
        }
      }});
      return tx;
    }};
    fault.connections.push(handle);
    req.result=handle;
    return req;
  };
  return fault;
}

test('配对恢复 · 原连接已失效但未触发 close，重读原钥匙，保留草稿和旧单',async t=>{
  const h=await harness(t),storage=unreliable(h.records),page=await h.open({storage});
  const {pairId}=await h.pair(page);
  await page.submit('先前已送达的唯一一单');
  const original=h.records.pairings.get(pairId);
  await page.click('new');page.el.text.value='A410-HK 尚未发出';
  const opened=storage.opens;
  storage.connections.at(-1).dead=true;
  await page.poll();await page.poll();
  page.check('link','已配对 · 在线');
  assert.ok(storage.opens>opened);
  assert.equal(page.el.text.value,'A410-HK 尚未发出');
  assert.equal(h.records.pairings.get(pairId),original);
  assert.equal(h.submissions.length,1);
  assert.equal(page.el.history.children.length,1);
});

test('配对恢复 · 事务中止或异常关闭自动重连，迟到的 close 不影响新连接',async t=>{
  const h=await harness(t),storage=unreliable(h.records),page=await h.open({storage});
  await h.pair(page);
  const old=storage.connections.at(-1);
  storage.mode='aborted';await page.poll();
  page.check('link','已配对 · 在线');
  const n=storage.opens;
  old.onclose();await page.poll();assert.equal(storage.opens,n);
  storage.connections.at(-1).onclose();await page.poll();
  assert.equal(storage.opens,n+1);page.check('link','已配对 · 在线');
  storage.connections.at(-1).onversionchange();await page.poll();
  assert.equal(storage.opens,n+2);assert.deepEqual(h.submissions,[]);
});
for(const [mode,code] of [['blocked','OPEN-BLOCKED'],['privacy','OPEN-DENIED'],['hang','OPEN-TIMEOUT']]){
  test('配对恢复 · '+code+' 仅保留诊断，原页可重查，迟到连接不会覆盖新连接',async t=>{
    const h=await harness(t),origin=await h.open(),{pairId}=await h.pair(origin);
    const prior=h.records.pairings.get(pairId),storage=unreliable(h.records);
    storage.mode=mode;
    const page=await h.open({storage,timers:{
      setTimeout(fn,ms){if(ms===3200)return setTimeout(fn,20)},clearTimeout
    }});
    assert.ok(page.el.gateText.textContent.includes(code));
    assert.doesNotMatch(page.el.gateText.textContent,/SENSITIVE/);
    assert.equal(page.el.desk.hidden,true);assert.equal(page.el.pair.hidden,true);
    assert.equal(page.el.manage.disabled,true);assert.equal(page.el.recheckKey.hidden,false);
    assert.ok(storage.opens<=2);
    storage.mode='';await page.click('recheckKey');
    page.check('link','已配对 · 在线');
    const opens=storage.opens;
    if(storage.late){
      let closed=false;
      storage.late.result={close(){closed=true}};
      storage.late.onsuccess();assert.ok(closed);
    }
    await page.poll();assert.equal(storage.opens,opens);
    assert.equal(h.records.pairings.get(pairId),prior);
    assert.deepEqual(h.submissions,[]);assert.deepEqual(storage.writes,[]);
    assert.equal(h.heartbeat().paired,true);
  });
}
test('配对恢复 · 浏览器临时禁止存储，再允许后不换钥匙、不清除草稿',async t=>{
  const h=await harness(t),storage=unreliable(h.records);
  const p=await h.open({storage}),{pairId}=await h.pair(p);
  p.el.text.value='尚未发送的验收';
  p.window.indexedDB=null;await p.poll();p.check('gateTitle','浏览器无法安全配对');
  assert.equal(p.el.desk.hidden,true);assert.equal(p.el.text.value,'');
  p.window.indexedDB=storage;await p.click('recheckKey');
  p.check('link','已配对 · 在线');assert.equal(p.el.text.value,'尚未发送的验收');
  assert.equal(h.records.pairings.size,1);assert.ok(h.records.pairings.has(pairId));
  assert.deepEqual(h.submissions,[]);
});
for(const when of ['before','after']){
  test('配对恢复 · 发送'+(when==='before'?'前':'后')+'断线且待发区无法读取时禁止派单，恢复仅核对原单',async t=>{
    const h=await harness(t),page=await h.open(),{pairId}=await h.pair(page);
    h.lose(when);await page.submit('A410-HK 唯一任务');
    const box=h.records.outbox.get(pairId),storage=unreliable(h.records);
    storage.mode='inbox';
    const reopened=await h.open({storage});
    assert.match(reopened.el.gateText.textContent,/QUEUE-IO/);
    assert.ok(reopened.el.desk.hidden);
    assert.equal(h.records.outbox.get(pairId),box);
    reopened.el.compose.onsubmit({preventDefault(){}});await reopened.wait();
    assert.equal(h.submissions.length,1);
    storage.mode='';await reopened.click('recheckKey');await reopened.poll();
    reopened.check('link','已配对 · 在线');
    assert.equal(h.submissions.length,1);
    if(when==='before'){
      assert.equal(h.records.outbox.get(pairId),box);
      assert.equal(reopened.el.pending.hidden,false);
    }else{
      reopened.check('jobId',box.id);assert.equal(h.records.outbox.size,0);
    }
  });
}
test('配对恢复 · 写入密文空间不足不派发，自动重查不重试写入',async t=>{
  const h=await harness(t),storage=unreliable(h.records),page=await h.open({storage});
  await h.pair(page);storage.mode='quota';await page.submit('A410-HK 尚未发出');
  assert.match(page.el.notice.textContent,/SAVE-FULL/);
  storage.mode='';await page.poll();
  assert.equal(page.el.text.value,'A410-HK 尚未发出');
  assert.equal(h.records.outbox.size,0);assert.deepEqual(h.submissions,[]);
  assert.equal(storage.writes.filter(([table,op])=>table==='outbox'&&op==='add').length,1);
});
test('配对恢复 · 工作台身份不匹配不能恢复，原钥匙未覆盖',async t=>{
  const h=await harness(t),p=await h.open(),{pairId}=await h.pair(p);
  const record=h.records.pairings.get(pairId),original=record.workerKey;
  record.workerKey='bad';await p.poll();assert.match(p.el.gateText.textContent,/KEY-MISMATCH/);
  assert.ok(p.el.desk.hidden&&p.el.manage.disabled);
  record.workerKey=original;await p.click('recheckKey');
  p.check('link','已配对 · 在线');assert.deepEqual(h.submissions,[]);
});

test('配对恢复 · 暂时收到访客状态不删除原钥匙和待发密文，新访客不打开存储',async t=>{
  const h=await harness(t),storage=unreliable(h.records);
  const page=await h.open({storage}),{pairId}=await h.pair(page);
  h.lose('before');
  await page.submit('独立模拟的待发任务');
  const key=h.records.pairings.get(pairId),pending=h.records.outbox.get(pairId);
  storage.writes.length=0;
  await h.asGuest(async()=>{
    await page.poll();page.check('gateTitle','已有浏览器配对');
    assert.ok(page.el.desk.hidden&&page.el.recheckKey.hidden);
    assert.equal(page.el.history.children.length,0);
    const viewerStorage=unreliable(h.records),viewer=await h.open({storage:viewerStorage});
    viewer.check('gateTitle','已有浏览器配对');
    assert.equal(viewerStorage.opens,0);
  });
  assert.deepEqual(storage.writes,[]);
  assert.equal(h.records.pairings.get(pairId),key);
  assert.equal(h.records.outbox.get(pairId),pending);
  await page.poll();page.check('link','已配对 · 在线');
  assert.equal(page.el.pending.hidden,false);assert.equal(h.submissions.length,1);
});
test('配对恢复 · 恢复提示和原验收要求分隔，四人需求逐字不变',()=>{
  const load=name=>readFileSync(new URL('./'+name,import.meta.url),'utf8').replaceAll('\r\n','\n');
  const original=load('发给Muse-v410四人验收.txt'),guide=load('发给Muse-v411恢复后验收.txt');
  const body=text=>text.split('——任务开始——\n')[1].split('\n——任务结束——')[0];
  assert.equal(body(guide),body(original));
  assert.match(guide,/重新检查原配对/);
  assert.doesNotMatch(body(guide),/恢复|配对|低报|197|105|302/);
  for(const label of ['配对修复 v4.1.1','日常派单 · v4.1.0','重新检查原配对'])assert.ok(html.includes(label)&&guide.includes(label));
});
