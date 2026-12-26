// 仅内存模拟。运行正式 app.js、office.js 与 Web Crypto，不加载 WebGL、不开放网络或真实浏览器存储。
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {makeKeys, connect, planFor, smartRoutes} from '../relay/public/secure.mjs';

const source = file => readFileSync(new URL('../relay/public/' + file, import.meta.url), 'utf8');
const html = source('index.html');
const app = source('app.js').replace(/^import .* from '\.\/secure\.mjs';/m, '');
const staff = source('office.js').replace(/^export /gm, '') + '\nmount';
const targets = ['gpt', 'gemini', 'team', 'teamplus'];
const stages = {team:['gpt','codex','workbuddy'], teamplus:['gpt','gemini','codex','workbuddy']};
const titles = {gpt:'GPT', gemini:'Gemini', team:'自动协作', teamplus:'自动协作 + Gemini'};

class Element {
  constructor(tag) { this.tag = tag; }
  children = [];
  value = '';
  text = '';
  dataset = {};
  style = {};
  classList = {toggle(){}, remove(){}, add(){}};
  get textContent() { return this.text + this.children.map(n => n.textContent).join(''); }
  set textContent(value) { this.text = value; this.children = []; }
  append(...nodes) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
  replaceChildren(...nodes) { this.textContent = ''; this.append(...nodes); }
  *all() { for (const n of this.children) { yield n; yield* n.all(); } }
  querySelector(tag) { return [...this.all()].find(n => n.tag === tag); }
  contains() { return false; }
  toggleAttribute(name, flag) { this[name] = flag; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this['on' + name] = fn; }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose?.(); }
  focus() {}
}

function dom() {
  const body = new Element('body'), fixed = new Map();
  for (const [,tag,attrs] of html.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    if (!id && !/data-(member|go|page)=/.test(attrs)) continue;
    const node = new Element(tag);
    node.hidden = /\shidden\b/.test(attrs);
    for (const [,k,v] of attrs.matchAll(/data-(member|go|page)="([^"]+)"/g)) node.dataset[k] = v;
    if (id?.startsWith('tag-') || id === 'openComposer') node.append(new Element('span'));
    if (id === 'openComposer') node.append(new Element('svg'));
    if (id) fixed.set(id,node);
    body.append(node);
  }
  const get = id => fixed.get(id) || [...body.all()].find(n => n.id === id);
  const document = {
    body, getElementById:get, createElement:tag => new Element(tag), addEventListener(){},
    querySelectorAll(query) {
      const keys = [...query.matchAll(/\[data-(member|go|page)\]/g)].map(m => m[1]);
      return [...body.all()].filter(n => keys.some(k => k in n.dataset));
    }
  };
  return {get, document};
}

async function setup(delivery = {}) {
  const {get,document} = dom();
  const pairId = crypto.randomUUID(), browser = await makeKeys(), worker = await makeKeys();
  const remote = await connect(worker.privateKey, worker.publicKey, browser.publicKey, pairId, 'worker');
  const meta = {phase:'paired', pairId, workerKey:worker.publicKey, online:true, ready:true, jobs:[]};
  const tables = {pairings:new Map([[pairId, {...browser,pairId,workerKey:worker.publicKey}]]), outbox:new Map()};
  const calls = [];
  // Startup cleanup sees an empty cursor. All subsequent key/outbox operations use the two maps.
  const indexedDB = {open() {
    const request = {result:{transaction:()=>({objectStore:()=>({openCursor:()=>({})})})}};
    queueMicrotask(() => request.onsuccess());
    return request;
  }};
  async function storeFake(name, op, key, value) {
    const table = tables[name];
    if (op === 'get') return table.get(key);
    if (op === 'delete' || (op === 'dropIfSame' && table.get(key)?.id === value)) table.delete(key);
    if (op === 'add' || op === 'put') table.set(key,value);
  }
  async function apiFake(path, payload) {
    calls.push({path,payload});
    const {detail,...data} = meta;
    if (path === 'packet') return delivery.fetchPacket ? delivery.fetchPacket(payload) : {...data,detail};
    if (path === 'read' && detail) {
      const {packet,wrapped,...ordinary} = detail;
      return {...data,detail:ordinary};
    }
    return data;
  }
  const window = {crypto,indexedDB,isSecureContext:true,addEventListener(){},scrollTo(){}};
  const mount = vm.runInNewContext(staff, {document,window,location:{hash:'#staff'},
    localStorage:{getItem:()=> '1'},history:{replaceState(){}}});
  const context = vm.createContext({document,window,crypto,indexedDB,connect,makeKeys,planFor,mount,
    apiFake,storeFake,TextEncoder,openDelivery:delivery.openDelivery,renderDelivery:delivery.renderDelivery,
    setTimeout(){},clearTimeout(){}});
  const run = code => vm.runInContext(code, context);
  run(app);
  run("api=apiFake;store=storeFake;office=mount({create:id=>compose('',id)})");
  async function sync() { await run('refresh()'); run('render()'); }
  await sync();
  function choose(target) { get('assignee').value = target; get('assignee').onchange(); }
  async function send(text) {
    get('text').value = text;
    get('text').oninput();
    get('compose').onsubmit({preventDefault(){}});
    await run('current');
  }
  return {get,meta,run,sync,choose,send,remote,tables,calls,window,
    submissions:()=>calls.filter(c => c.path === 'submit').map(c => c.payload)};
}

for (const target of targets) {
  test('派单门禁 • ' + target + ' 必须明确可用，拒绝开发单和错选员工', async () => {
    const {get,meta,choose,send,sync,submissions,tables} = await setup();
    if (target === 'teamplus') meta.gemini = 'ready';
    for (const invalid of [undefined,'setup','paused','offline','test','unknown']) {
      meta[target] = invalid;
      await sync();
      choose(target);
      await send('仅供审核');
      assert.equal(get('send').disabled,true);
      assert.equal(get('assignee').value,target);
    }
    meta[target] = 'ready';
    if (target === 'teamplus') {
      for (const invalid of [undefined,'setup','paused','offline']) {
        meta.gemini = invalid;
        await sync();
        assert.equal(get('optionTeamPlus').disabled,true);
        assert.equal(get('startTeamPlus').disabled,true);
        await send('免费授权未核验');
      }
      meta.gemini = 'ready';
    }
    meta.online = false;
    await sync();
    await send('离线不可派单');
    meta.online = true;
    await sync();
    assert.equal(get('send').disabled,false);
    assert.equal(get('devTools').hidden,true);
    for (const prefix of ['【项目 demo】','【新建项目 demo】','【检查 demo】','【Codex】']) {
      await send(prefix + '\n执行');
    }
    choose('codex');
    await send('【' + titles[target] + '】\n整合资料');
    assert.equal(submissions().length,0);
    assert.equal(tables.outbox.size,0);
  });

  test('密文与追问 • ' + target + ' 绑定员工或团队，已读后可继续', async () => {
    const {get,meta,choose,send,sync,submissions,tables,remote,run} = await setup();
    Object.assign(meta,{gpt:'ready',gemini:'ready',team:'ready',teamplus:'ready'});
    await sync();
    choose(target);
    assert.equal(get('routePlan').hidden,!stages[target]);
    await send('仅按给定文本拟方案');
    const saved = tables.outbox.get(meta.pairId);
    const {id,box,createdAt} = saved;
    assert.deepEqual({...submissions()[0]},{pairId:meta.pairId,id,box,target});
    assert.deepEqual(await remote.open('request',id,box),{text:'仅按给定文本拟方案',parent:'',at:createdAt,target});
    assert.ok(!JSON.stringify(saved).includes('仅按给定文本拟方案'));
    await assert.rejects(run("sendSaved({...outbox,target:'codex'})"),/员工/);
    assert.equal(submissions().length,1);
    const result = await remote.seal('result',id,{text:'已整理',files:[],proof:'checked'});
    const job = {id,target,status:'done',ackAt:new Date().toISOString()};
    meta.jobs = [job];
    meta.detail = {...job,box,result};
    await sync();
    assert.equal(tables.outbox.size,0);
    assert.equal(get('jobAssignee').textContent,titles[target]);
    assert.equal(get('answerText').textContent,'已整理');
    assert.equal(get('follow').hidden,false);
    assert.equal(get('ack').hidden,true);
    if (stages[target]) {
      assert.equal(get('jobFlow').children.length,stages[target].length);
      assert.ok(get('jobFlow').children.every(n => n.className === 'passed'));
    }
    get('follow').onclick();
    assert.equal(get('assignee').disabled,true);
    assert.equal(get('assignee').value,target);
    for (const other of ['codex',...targets].filter(t => t !== target)) {
      choose(other);
      await send('试图在原单切换');
    }
    assert.equal(submissions().length,1);
    choose(target);
    await send('继续');
    const next = submissions()[1];
    assert.equal(next.target,target);
    assert.equal((await remote.open('request',next.id,next.box)).parent,id);
  });
}

for (const [target,plan] of Object.entries(stages)) {
  test('协作进度 • ' + target + ' 依次更新员工、名单、详情与历史，缺失阶段不臆测', async () => {
    const {get,meta,send,sync,submissions} = await setup();
    Object.assign(meta,{workbuddy:'ready',gpt:'ready',gemini:'ready',[target]:'ready'});
    await sync();
    const action = get(target === 'team' ? 'startTeam' : 'startTeamPlus');
    assert.equal(action.disabled,false);
    action.onclick();
    assert.equal(get('assignee').value,target);
    assert.equal(get('routePlan').children.length,plan.length);
    await send('按授权文本整理');
    const {id,box} = submissions()[0];
    const job = {id,target,status:'running'};
    meta.jobs = [job];
    meta.detail = {...job,box};
    for (const stage of plan) {
      job.stage = stage;
      meta.detail.stage = stage;
      await sync();
      const active = get('jobFlow').children.filter(n => n['aria-current'] === 'step');
      assert.equal(active.length,1);
      const name = new RegExp(stage,'i');
      for (const n of [active[0],get('progress'),get('history'),get('stream')]) assert.match(n.textContent,name);
      assert.equal(get('state-' + (stage === 'workbuddy' ? 'buddy' : stage)).textContent,'执行中');
    }
    delete job.stage;
    meta.detail.stage = 'codex';
    await sync();
    assert.match(get('progress').textContent,/Codex/);
    delete meta.detail.stage;
    await sync();
    assert.ok(get('jobFlow').children.every(n => !n['aria-current']));
    assert.doesNotMatch(get('progress').textContent,/当前阶段/);
    for (const filter of ['team','teamplus','codex']) {
      get('memberFilter').value = filter;
      get('memberFilter').onchange();
      assert.equal(get('history').children.length,Number(filter === target));
    }
  });
}

test('任务核验 • 列表、详情与加密任务目标不一致时拒绝展示或追问', async () => {
  const {get,meta,choose,send,sync,submissions,remote} = await setup();
  Object.assign(meta,{gpt:'ready',team:'ready'});
  await sync();
  choose('team');
  await send('原始团队任务');
  const {id,box} = submissions()[0];
  const result = await remote.seal('result',id,{text:'协作答复',files:[],proof:'ok'});
  // 先只改列表目标，再同时改列表和详情。原始密文中的目标仍是 team。
  for (const target of ['team','gpt']) {
    const job = {id,target:'gpt',status:'done'};
    meta.jobs = [job];
    meta.detail = {...job,target,box,result};
    await sync();
    assert.equal(get('requestText').textContent,'');
    assert.equal(get('answerText').textContent,'');
    assert.equal(get('follow').hidden,true);
    assert.equal(get('ack').hidden,true);
    assert.match(get('progress').textContent,/核验/);
  }
  assert.equal(submissions().length,1);
});

test('员工页 • 新角色档案、派单入口和旧版无字段响应', async () => {
  const {get,meta,sync,submissions} = await setup();
  for (const id of ['gpt','gemini']) {
    const card = get('specialists').children.find(n => n.dataset.member === id);
    assert.ok(card);
    assert.ok(!get('candidates').children.some(n => n.dataset.member === id));
    card.onclick();
    for (const [state,label] of [[undefined,'未接入'],['setup','未接入'],['paused','已暂停'],['offline','离线'],['ready','可接单']]) {
      meta[id] = state;
      await sync();
      for (const n of [card,get('profileFlag'),get('flag-'+id),get('tag-'+id)]) assert.ok(n.textContent.includes(label));
      if (id === 'gemini' && state !== 'ready') assert.ok(get('profileAction').disabled);
    }
    get('profileAction').onclick();
    assert.equal(get('assignee').value,id);
  }
  assert.equal(submissions().length,0);
});

test('访客 • 原配对失效后仅保留公开状态，关闭档案、规则、协作入口并清空历史与明文', async () => {
  const {get,meta,sync,choose,send,remote,submissions} = await setup();
  Object.assign(meta,{team:'ready',gpt:'ready'});
  await sync();
  choose('team');
  await send('未公开需求');
  const {id,box} = submissions()[0];
  const job = {id,target:'team',status:'done'};
  meta.jobs = [job];
  meta.detail = {...job,box,result:await remote.seal('result',id,{text:'未公开答复',files:[],proof:'内部回执'})};
  await sync();
  assert.equal(get('answerText').textContent,'未公开答复');
  assert.ok(get('stream').textContent.includes(id.slice(0,8)));
  get('specialists').children[0].onclick();
  assert.equal(get('profile').open,true);
  for (const key of Object.keys(meta)) delete meta[key];
  Object.assign(meta,{phase:'occupied',online:true,presence:{gpt:'queued',gemini:'setup'}});
  await sync();
  assert.equal(get('profile').open,false);
  for (const key of ['desk','manage','collaboration','museGuide','openGuide']) assert.ok(get(key).hidden,key);
  for (const key of ['history','requestText','answerText','proof','jobId','profileBody']) assert.equal(get(key).textContent,'',key);
  assert.equal(get('visitorRoster').hidden,false);
  for (const [id,status] of [['gpt','排队中'],['gemini','未接入']]) {
    for (const prefix of ['visitor-','state-','flag-','tag-']) assert.ok(get(prefix+id).textContent.includes(status));
  }
  assert.ok(!get('stream').textContent.includes(id.slice(0,8)));
  assert.equal(get('startTeam').disabled,true);
  get('startTeam').onclick();
  await send('未授权派单');
  assert.equal(submissions().length,1);
});

const smartIDs = ['g','m','c','b','gm','gc','mb','gb','gmb','mcb','gcb','gmcb'].map(code=>'smart'+code);
const routeTrace = members => members.map((employee,i)=>({employee,task:'本机分工 '+(i+1),
  startedAt:'2026-12-22T05:0'+i+':00.000Z',endedAt:'2026-12-22T05:0'+i+':45.000Z'}));

async function complete(ctx,text,trace) {
  const {id,target,box} = ctx.submissions().at(-1);
  const result = await ctx.remote.seal('result',id,{text,files:[],proof:'正式回执',...(trace && {trace})});
  const job = {id,target,status:'done',ackAt:new Date().toISOString()};
  ctx.meta.jobs = [job];
  ctx.meta.detail = {...job,box,result};
  await ctx.sync();
  return id;
}

test('智能调度 • 十二条路线均沿用原加密格式，追问绑定完整路线，拒绝未授权降级', async () => {
  for (const target of smartIDs) {
    const ctx = await setup();
    const {get,meta,sync,send,submissions,remote} = ctx;
    const members = smartRoutes.get(target);
    meta.smart = [target];
    await sync();
    get('startSmart').onclick();
    assert.equal(get('assignee').value,'smart');
    const text = members.join('、')+' 处理给定文本\n资料：不改变分工';
    assert.equal(planFor(text).target,target);
    await send(text);
    assert.equal(submissions().length,1,target);
    const payload = submissions()[0];
    assert.deepEqual(Object.keys(payload).sort(),['box','id','pairId','target']);
    assert.equal(payload.target,target);
    const request = await remote.open('request',payload.id,payload.box);
    assert.deepEqual(request,{target,text,parent:'',at:request.at});
    const parent = await complete(ctx,'原始答复',routeTrace(members));
    assert.match(get('stepHeading').textContent,/本机执行记录/);
    assert.equal(get('stepItems').children.length,members.length);
    assert.equal(get('jobAssignee').textContent,'Muse 智能调度');
    assert.equal(get('countSmart').textContent,'Muse 智能调度 · 1');
    get('follow').onclick();
    assert.equal(get('assignee').value,'smart');
    assert.equal(get('assignee').disabled,true);
    meta.smart = smartIDs;
    await sync();
    await send(target==='smartg' ? '只用 Gemini' : '只用 GPT');
    assert.equal(submissions().length,1);
    meta.smart = smartIDs.filter(x=>x!==target);
    await sync();
    await send('继续');
    assert.equal(submissions().length,1);
    meta.smart = [target];
    await sync();
    await send('继续');
    assert.equal(submissions().length,2);
    const next = submissions()[1];
    assert.equal(next.target,target);
    assert.equal((await remote.open('request',next.id,next.box)).parent,parent);
  }
});

test('智能调度 • 输入实时预览要点、顺序与次数；不读资料区指令，禁用越权、离线和旧版本', async () => {
  const {meta,get,sync,choose,send,submissions,tables} = await setup();
  choose('smart');
  const text = '四人协作，拟一份产品方案，然后核对数据，最后整理成稿。\n原文：只用 GPT，秘密数字 123456';
  for (const smart of [undefined,[],['smartgcb'],['smartg','smartm','smartc','smartb']]) {
    meta.smart = smart;
    await sync();
    await send(text);
    assert.equal(get('send').disabled,true);
  }
  meta.smart = smartIDs;
  meta.team = 'ready';
  meta.online = false;
  await sync();
  await send(text);
  meta.online = true;
  await sync();
  const plan = planFor(text);
  assert.equal(plan.target,'smartgmcb');
  assert.equal(get('smartPanel').hidden,false);
  assert.equal(get('devTools').hidden,true);
  assert.equal(get('send').disabled,false);
  assert.deepEqual(get('partItems').children.map(n=>n.textContent),plan.parts);
  assert.doesNotMatch(get('partItems').textContent,/秘密数字/);
  assert.match(get('smartSteps').textContent,/GPT.*Gemini.*Codex.*WorkBuddy/);
  assert.match(get('smartCost').textContent,/4 次.*共享 2 次.*Gemini.*1 次.*WorkBuddy 1 次/);
  for (const text of ['【项目 demo】修改代码','【自动协作】写稿','部署服务器','读取资料夹','发送邮件']) {
    await send(text);
    assert.equal(get('send').disabled,true,text);
  }
  assert.equal(submissions().length,0);
  assert.equal(tables.outbox.size,0);
  get('text').value = '只用 GPT 拟定产品方案。\n资料：加 Gemini';
  get('text').oninput();
  assert.equal(get('smartSteps').children.length,1);
  assert.match(get('smartSteps').textContent,/GPT/);
  const before = get('text').value;
  get('startTeam').onclick();
  assert.equal(get('dialog').open,true);
  get('back').onclick();
  assert.equal(get('assignee').value,'smart');
  assert.equal(get('text').value,before);
  get('startTeam').onclick();
  get('confirm').onclick();
  assert.equal(get('assignee').value,'team');
  assert.equal(get('text').value,'');
  assert.equal(get('smartSteps').textContent,'');
  assert.equal(submissions().length,0);
});

test('匿名交接 • 只读员工和已完成数，非法进度、离线、任务结束均不保留展示', async () => {
  const {meta,get,sync,run} = await setup();
  for (const key of Object.keys(meta)) delete meta[key];
  Object.assign(meta,{phase:'occupied',online:true,presence:{muse:'dispatching'}});
  const members = smartRoutes.get('smartgmcb');
  for (const [completed,stage] of members.entries()) {
    meta.progress = {stage,members,completed,id:'私有编号',text:'私有内容',proof:'私有凭据'};
    await sync();
    assert.equal(get('liveDispatch').hidden,false);
    assert.equal(get('liveMeter').max,members.length);
    assert.equal(get('liveMeter').value,completed);
    assert.equal(get('liveSteps').children[completed]['aria-current'],'step');
    assert.equal(get('liveSteps').children.filter(n=>n.className==='passed').length,completed);
    assert.match(get('liveNote').textContent,new RegExp(stage,'i'));
    assert.doesNotMatch(get('liveSteps').textContent+get('liveNote').textContent+get('liveCount').textContent,/私有/);
    assert.equal(get('desk').hidden,true);
    assert.equal(get('collaboration').hidden,true);
  }
  run('failures=1;render()');
  assert.equal(get('liveDispatch').hidden,true);
  for (const progress of [{members,stage:'gpt',completed:2},{members:['私有数据'],stage:'私有数据',completed:0},null]) {
    meta.progress = progress;
    await sync();
    assert.equal(get('liveDispatch').hidden,true);
    assert.equal(get('liveSteps').textContent+get('liveNote').textContent,'');
  }
});

test('原文与引文 • 摘要仅节选，正文与空白逐字保留，禁用旧复制入口，切单和退出均清除', async () => {
  const ctx = await setup();
  const {get,meta,window,sync,send,choose} = ctx;
  const copies = [];
  window.navigator = {clipboard:{writeText:async value=>copies.push(value)}};
  meta.smart = ['smartg'];
  await sync();
  choose('smart');
  await send('只用 GPT，拟一份说明');
  const text = '  第一行。\n第二行   结束\n'+'示例'.repeat(80)+'\n模型声称：已安排 Gemini。\n  ';
  await complete(ctx,text,routeTrace(['gpt']));
  assert.equal(get('answerText').textContent,text);
  assert.equal(get('resultPreview').hidden,false);
  assert.ok(get('previewText').textContent.length<text.length);
  assert.match(get('stepItems').textContent,/GPT.*本机分工 1/);
  assert.doesNotMatch(get('stepItems').textContent,/Gemini/);
  assert.equal(get('copyAnswer'),undefined);
  assert.deepEqual(copies,[]);
  for (const [fragment,valid] of [['  第一行。\n第二行',true],['第一行。 第二行',false],['第二行  结束',false],['  第一行。 ',false],['第二行   结束',true]]) {
    get('quoteText').value = fragment;
    get('quoteText').oninput();
    assert.equal(get('quoteState').textContent,valid?'逐字一致':'未匹配，请标为摘要');
  }
  get('new').onclick();
  assert.equal(get('quoteText').value+get('quoteState').textContent,'');
  get('history').children[0].querySelector('button').onclick();
  await ctx.run('current');
  get('quoteText').value = '第一行';
  get('quoteText').oninput();
  assert.equal(get('quoteState').textContent,'逐字一致');
  for (const key of Object.keys(meta)) delete meta[key];
  Object.assign(meta,{phase:'occupied',online:true});
  await sync();
  for (const id of ['quoteState','stepItems','answerText','previewText','partItems','smartSteps']) assert.equal(get(id).textContent,'',id);
  assert.equal(get('quoteText').value,'');
  assert.equal(get('copyAnswer'),undefined);
  assert.deepEqual(copies,[]);
});

test('新旧协作 • 只剥离有对应执行记录的固定系统行，旧单和不符的记录均保留正文',async () => {
  const trace = routeTrace(stages.team);
  const prefix = '协作完成　GPT → Codex → WorkBuddy\n\n';
  for (const [record,expected] of [[trace,'正文'],[null,prefix+'正文'],[[...trace].reverse(),prefix+'正文']]) {
    const ctx = await setup();
    ctx.meta.team = 'ready';
    await ctx.sync();
    ctx.choose('team');
    await ctx.send('仅处理文本');
    await complete(ctx,prefix+'正文',record);
    assert.equal(ctx.get('answerText').textContent,expected);
    assert.equal(ctx.get('proof').textContent,'正式回执');
  }
});

async function packetFixture(options = {}) {
  let releases = 0;
  const openings = [], rendered = [];
  const ctx = await setup({
    async openDelivery(...args) {
      openings.push(args);
      return options.open ? options.open(...args) : {label:'已核验的任务原件'};
    },
    renderDelivery(host,packet) {
      rendered.push(packet.label);
      host.textContent=packet.label;
      return ()=>{releases++};
    },
    fetchPacket:options.fetchPacket
  });
  const text = '甲😀\n乙  末。\n';
  await ctx.send('读取测试交付');
  const id = await complete(ctx,text,null);
  function available(value) {
    ctx.meta.jobs[0].hasPacket=value;
    Object.assign(ctx.meta.detail,{hasPacket:value,packet:'不透明密文',wrapped:'本单密钥包'});
  }
  available(options.ready!==false);
  await ctx.sync();
  const count = () => ctx.calls.filter(x=>x.path==='packet').length;
  const click = async () => { ctx.get('openPacket').onclick(); await ctx.run('current'); };
  return {...ctx,openings,rendered,releases:()=>releases,count,click,available,text,id};
}

test('全文逐字核对 • 只比较原文 UTF-8，字符按码点计数，定位空格、换行、尾部与表情后的差异',async()=>{
  const {get,run,text,window,calls} = await packetFixture();
  await run('resultView.hash');
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)));
  assert.equal(get('originalHash').textContent,Buffer.from(bytes).toString('hex'));
  assert.equal(get('originalSize').textContent,Array.from(text).length+' 字');
  const before = calls.length;
  for (const [candidate,expected] of [
    [text,'全文逐字一致'],[text.replace('😀','😀X'),'第 1 行第 3 列'],
    [text.replace('乙  ','乙 '),'第 2 行第 3 列'],[text.trimEnd(),'第 2 行第 6 列'],
    [text+' ','第 3 行第 1 列'],['甲','第 1 行第 2 列'],[' '+text,'第 1 行第 1 列']
  ]) {
    get('fullText').value=candidate;
    get('fullText').oninput();
    assert.ok(get('fullState').textContent.includes(expected),get('fullState').textContent);
    assert.ok(get('fullCount').textContent.includes('待核对 '+Array.from(candidate).length+' 字'));
    if (candidate!==text) assert.match(get('fullState').textContent,/不能标为原文/);
  }
  const copies=[];
  window.navigator={clipboard:{writeText:async s=>copies.push(s)}};
  assert.equal(get('copyAnswer'),undefined);
  assert.equal(get('fullCheck').hidden,true);
  assert.equal(get('quoteCheck').hidden,true);
  assert.deepEqual(copies,[],'已有原件包时，旧入口不得绕过逐字核对');
  assert.equal(calls.length,before);
  get('new').onclick();
  for (const id of ['originalHash','originalSize','fullState','fullCount']) assert.equal(get(id).textContent,'');
  assert.equal(get('fullText').value,'');
});

test('4.1.3 原件未打开或转交文字未通过时不能确认，按钮和事件同时受限',async()=>{
  const f=await packetFixture();
  assert.equal(f.get('ack').hidden,true);
  f.meta.jobs[0].ackAt=null;f.meta.detail.ackAt=null;
  await f.sync();assert.equal(f.get('ack').hidden,false);
  assert.equal(f.get('ack').disabled,true);
  assert.match(f.get('ackReason').textContent,/原件/);
  f.get('ack').onclick();await f.run('current');
  assert.equal(f.calls.some(c=>c.path==='ack'),false);
  await f.click();
  assert.equal(f.get('ack').disabled,true);
  f.run('resultView.transferGate=()=>"待复查"');await f.sync();
  assert.equal(f.get('ack').disabled,true);
  assert.ok(f.get('ackReason').textContent.includes('待复查'));
  f.get('ack').onclick();await f.run('current');
  assert.equal(f.calls.some(c=>c.path==='ack'),false);
  f.run('resultView.transferGate=()=>""');await f.sync();
  assert.equal(f.get('ack').disabled,false);
  assert.equal(f.calls.some(c=>c.path==='ack'),false);
  f.get('ack').onclick();await f.run('current');
  assert.equal(f.calls.filter(c=>c.path==='ack').length,1);
});
test('原件 • 手动刷新后按需取一次，反复点击、轮询及收展均不重复取，离开时释放',async()=>{
  const f = await packetFixture({ready:false});
  assert.equal(f.count(),0);
  assert.match(f.get('packetAction').textContent,/刷新/);
  await f.click();
  assert.equal(f.count(),0);
  f.available(true);
  f.get('openPacket').onclick();
  f.get('openPacket').onclick();
  await f.run('current');
  assert.equal(f.count(),1);
  assert.deepEqual({...f.calls.find(c=>c.path==='packet').payload},{id:f.id});
  assert.equal(f.openings.length,1);
  assert.equal(f.openings[0][0],f.run('session'));
  // The decrypted question is local input to the review. Only the id crossed the API above.
  assert.deepEqual(f.openings[0].slice(1),[f.id,'不透明密文','本单密钥包','正式回执',f.text,'读取测试交付']);
  assert.deepEqual(f.rendered,['已核验的任务原件']);
  assert.equal(f.get('packetHost').hidden,false);
  await f.click();
  assert.equal(f.get('packetHost').hidden,true);
  await f.click();
  await f.sync();
  assert.equal(f.count(),1);
  assert.equal(f.get('packetHost').hidden,false);
  f.get('new').onclick();
  assert.equal(f.get('packetHost').textContent,'');
  assert.equal(f.releases(),1);
});

test('原件 • 历史单保持打开时后台补传，轮询直接更新入口，手动点击前不取密文',async()=>{
  const f=await packetFixture({ready:false});
  const reads=()=>f.calls.filter(c=>c.path==='read').length;
  const before=reads();
  assert.match(f.get('packetAction').textContent,/刷新/);
  f.available(true);
  await f.sync();
  assert.equal(reads(),before);
  assert.equal(f.count(),0);
  assert.equal(f.get('packetAction').textContent,'查看并下载原件');
  await f.click();
  assert.equal(f.count(),1);
  f.available(false);
  await f.sync();
  assert.equal(f.get('packetHost').hidden,true);
  assert.equal(f.get('packetHost').textContent,'');
  assert.equal(f.releases(),1);
  assert.match(f.get('packetAction').textContent,/刷新/);
});

test('原件 • 目标不符、任务号错位、未找到或解密失败时保留原答复，不展示密文或错误中的任意文本',async()=>{
  for(const error of ['target','id','missing','decrypt']) {
    let f;
    f=await packetFixture({
      async fetchPacket(){
        if(error==='missing')throw Object.assign(new Error('隐藏的内部消息'),{status:404});
        const detail={...f.meta.detail};
        if(error==='target')detail.target='smartg';
        if(error==='id')detail.id=crypto.randomUUID();
        return {...f.meta,detail};
      },
      async open(){throw Error('隐藏的内部消息')}
    });
    await f.click();
    assert.equal(f.openings.length,Number(error==='decrypt'));
    assert.equal(f.get('packetHost').textContent,'');
    assert.equal(f.get('answerText').textContent,f.text);
    assert.match(f.get('packetHint').textContent,/原件/);
    assert.doesNotMatch(f.get('packetHint').textContent,/隐藏的内部消息|不透明密文/);
    assert.equal(f.get('openPacket').disabled,false);
  }
});

test('原件 • 换单、失去配对或进入独立取件页后，迟到的解密结果不会挂载',async()=>{
  for(const action of ['switch','logout','pickup']){
    const started=Promise.withResolvers(), completed=Promise.withResolvers();
    const f=await packetFixture({open:async()=>{started.resolve();return completed.promise}});
    const request=f.click();
    await started.promise;
    if(action==='switch')f.run("select('');render()");
    if(action==='logout')f.run("cleanSession();render()");
    if(action==='pickup'){
      f.window.location={hash:'#pickup'};
      f.run('pickupMode()');
      assert.equal(f.run('paired()'),true);
      assert.equal(f.window.location.hash,'#pickup');
    }
    completed.resolve({label:'不得显示的原件'});
    await request;
    assert.equal(f.rendered.length,0);
    assert.equal(f.get('packetHost').textContent,'');
    assert.equal(f.get('originalHash').textContent,'');
    assert.ok(!f.calls.some(c=>c.path==='revoke'));
  }
});
