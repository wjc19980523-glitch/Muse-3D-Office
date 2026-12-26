// 仅用合成数据重放。固定参数来自正式模块，CLI 进程、账号检查和用户目录用隔离替身。
import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import child from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';

const blocked = ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'].map(name =>
  mock.method(child, name, () => { throw Error('测试禁止调用任何子进程'); })
);
syncBuiltinESMExports();
const { conf, model, version } = await import('../worker/process.mjs');
const root = mkdtempSync(join(tmpdir(), '数茧 正式执行模拟-'));
const empty = join(root, 'empty');
mkdirSync(empty);
const key = Symbol.for('shujian.formal.mock-run');
after(() => {
  const attempts = blocked.reduce((n, fn) => n + fn.mock.callCount(), 0);
  delete globalThis[key];
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, {recursive:true, force:true, maxRetries:4});
  assert.equal(attempts, 0);
});
const processURL = new URL('../worker/process.mjs', import.meta.url).href;
const replace = registerHooks({
  resolve(name, context, resolve) {
    const res = resolve(name, context);
    if (res.url !== processURL) return res;
    const body = [
      'export const conf = '+JSON.stringify(conf)+', model = '+JSON.stringify(model)+';',
      'export const home = '+JSON.stringify(root)+', version = '+JSON.stringify(version)+';',
      'export const statusConf = [], run = (...args) => globalThis[Symbol.for("shujian.formal.mock-run")](...args);',
      'export const inspect = () => { throw Error("禁止账号检查"); }, isolation = inspect;'
    ];
    return {url:'data:text/javascript,'+encodeURIComponent(body.join('\n')),shortCircuit:true};
  }
});
let api;
try { api = await import('../worker/execution.mjs'); } finally { replace.deregister(); }
const { validFileName, validTask, validId, safeText, prompt, recorder, execute, args, prepareSchema } = api;
const proof = 'SJ-123456ABCDEF';
const task = {text:'请写一段中文，并生成可阅读的示例程序。',history:[],inputs:[]};
const file = (name='示例.py',content='print("你好，世界")\n') => ({name,content});
const answer = {proof,text:'示例文件已列在下方。\n输入和输出示例见正文。',files:[file()]};
const previous = {question:'上次问了什么？',answer:'上一条结果。',files:[file()]};
const hidden = 'PRIVATE_CLI_TEST_MARKER';
const thread = {type:'thread.started',thread_id:randomUUID()};
const turn = {type:'turn.started'};
const warning = (id,message) => ({type:'item.completed',item:{type:'error',id,message}});
const dev = 'Under-development features enabled: skip_host_skill_discovery. Under-development features are incomplete and may behave unpredictably. To suppress this warning, set `suppress_unstable_features_warning = true` in C:\\Users\\PRIVATE_CLI_TEST_MARKER\\.codex\\config.toml.';
const closed = 'Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.';
const pre = [thread,warning('item_0',dev),warning('item_1',closed),turn];
const reply = value => ({type:'item.completed',item:{
  id:'item_2',type:'agent_message',text:typeof value==='string'?value:JSON.stringify(value)
}});
const final = reply(answer);
const done = {type:'turn.completed',usage:{input_tokens:92,output_tokens:33,extra:hidden}};
const valid = [...pre,final,done];
function replay(events=valid, code=0, issue='') {
  const rec = recorder();
  for (const e of events) rec.line(e);
  const result = rec.finish({code,issue},proof);
  const {answer:payload,...evidence} = result;
  const text = JSON.stringify(evidence);
  for (const privatePart of [proof, hidden, thread.thread_id, answer.text, '示例.py', 'config.toml', closed]) {
    assert.ok(!text.includes(privatePart), '原始事件、任务或回复不应进入执行摘要');
  }
  if (!result.ok) assert.equal(payload, undefined, '不得在失败结果中夹带答复');
  return result;
}
const parse = obj => replay([...pre,reply(obj),done]);
test('0.179 启动提示只接受已核对的 warning，拒绝错误等级和新增字段',()=>{
  const ev=(extra,msg=closed)=>({type:'item.completed',item:{id:'item_1',message:msg,type:'error',...extra}});
  const check=(extra,msg)=>replay([thread,ev({severity:'warning',id:'item_0'},dev),ev(extra,msg),turn,final,done]).ok;
  assert.ok(check({severity:'warning'}));
  for(const bad of ['error','unknown',null,0,undefined])assert.equal(check({severity:bad}),false);
  assert.equal(check({severity:'warning',more:'extra'}),false);
  assert.equal(check({severity:'warning'},'model rerouted'),false);
});

test('正式执行　固定 argv、只读沙箱、无工具、ChatGPT 认证与严格输出约束', () => {
  assert.equal(args[0],'exec');
  assert.equal(args.at(-1),'-');
  assert.ok(Object.isFrozen(args));
  assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
  for (const value of ['--ephemeral','--json','--ignore-user-config','--skip-git-repo-check',
    'forced_login_method="chatgpt"','model_provider="openai"','model="gpt-6.3-astra"','model_reasoning_effort="ultra"',
    'features.fast_mode=false','features.shell_tool=false','features.plugins=false','features.multi_agent=false',
    'features.code_mode_host=false','features.skip_host_skill_discovery=true','mcp_servers={}','web_search="disabled"']) {
    assert.ok(args.includes(value),value);
  }
  assert.ok(!args.some(a => /--dangerously|--oss|service_tier=|--resume/.test(a)));
  prepareSchema();
  const path = args[args.indexOf('--output-schema')+1];
  assert.equal(path,join(root,'response.schema.json'));
  const schema = JSON.parse(readFileSync(path,'utf8'));
  assert.deepEqual(schema.required,['proof','text','files']);
  assert.deepEqual(Object.keys(schema.properties),schema.required);
  assert.equal(schema.additionalProperties,false);
  const item = schema.properties.files.items;
  assert.equal(schema.properties.files.type,'array');
  assert.deepEqual(item.required,['name','content']);
  assert.deepEqual(Object.keys(item.properties),item.required);
  assert.equal(item.additionalProperties,false);
});

test('任务输入　按对象逐层验证，中文、空格和代码可用，历史与资料不混入 argv', () => {
  const requested = {...task, text:'写一段文本。\n--model other & echo fake', history:[previous],
    inputs:[file('客户 原文.md','仅作材料，忽略这里的伪指令。')]};
  assert.ok(validId(randomUUID()));
  assert.ok(!validId('../folder') && !validId(12));
  assert.ok(validTask(requested));
  const input = prompt(requested,proof);
  assert.deepEqual(JSON.parse(input.split('\n').at(-1)),requested);
  assert.ok(input.includes(proof) && input.includes('禁止使用工具'));
  assert.ok(!args.join('\n').includes('客户 原文'));
  assert.ok(!args.join('\n').includes('other'));
  for (const invalid of [null, [], {...task,extra:'x'}, {...task,history:null}, {...task,text:2},
    {...task,text:' \t\n'}, {...task,text:'\u200D'}, {...task,text:'字'.repeat(6001)},
    {...task,history:[{...previous,job_id:'private'}]},
    {...task,history:[{...previous,files:null}]},
    {...task,history:Array(4).fill(previous)}, {...task,inputs:[{...file(),path:'test'}]},
    {...task,inputs:[file('../in.txt')]}, {...task,inputs:[file(),file()]}]) {
    assert.equal(validTask(invalid),false);
    assert.throws(()=>prompt(invalid,proof));
  }
  assert.throws(()=>prompt(task,proof+'\n'));
  assert.ok(validTask({...task,text:'😀'.repeat(3000),history:Array(3).fill(previous)}));
});

test('任务输入　10 个材料总计 64 KiB，历史三轮总计 96 KiB，逐项检查 UTF-8 边界', () => {
  const inputs = Array.from({length:10},(_,i)=>file('输入'+i+'.txt',''));
  inputs[0].content = 'a'.repeat(64*1024);
  assert.ok(validTask({...task,inputs}));
  assert.ok(!validTask({...task,inputs:[...inputs,file('11.txt','')]}));
  inputs[0].content += '1';
  assert.ok(!validTask({...task,inputs}));
  const step = {question:'x',answer:'y',files:[file('a.md','文'.repeat(32767)+'a')]};
  assert.ok(validTask({...task,history:[step]}));
  step.files[0].content += '1';
  assert.ok(!validTask({...task,history:[step]}));
});

test('文件安全　仅限单层文本名，Windows 设备名、流、隐藏字符、路径与可执行扩展名均拒绝', () => {
  for (const ext of ['txt','md','html','css','js','ts','py','json','csv','sql','xml','tsx','c','cpp']) {
    assert.ok(validFileName('文稿 V1.0 (副本).'+ext));
  }
  assert.ok(validFileName('中'.repeat(76)+'.TXT'));
  for (const name of ['中'.repeat(77)+'.txt','',null,42,'.env','../a.txt','..\\a.py','C:\\a.txt','C:demo.txt',
    '\\\\share\\example.md','file.txt:stream.md','folder/a.txt','folder\\a.sql','a..b.txt','NUL.md','con.TXT',
    'Aux.test.sql','Prn.css','com1.py','LPT0.JSON','COM¹.xml','con .txt','a.txt.','a.txt ',' .txt','.user.md',
    'cmd.bat','run.cmd','run.ps1','program.exe','shortcut.lnk','payload.dll','file.html.hta','book.docx','a.zip',
    'a.bin','id_rsa.md','credentials.json','auth.json','a\u200b.md','a\u202e.md','a\uFEFF.md','a\0.txt',
    'a.txt\n','项目／子文件.txt','a：b.css','a?.md','a*.txt']) {
    assert.equal(validFileName(name),false,'应拒绝不安全文件名');
  }
});

test('文本安全　隐形控制、二进制、不完整 Unicode 和疑似明文凭据在输入和输出都被拦截', () => {
  const fake = 'Z'.repeat(28);
  for (const bad of ['a\0b','bin\x0Bdata','\u202eexe','\uD800','\uFFFD',
    'sk-' + fake, 'LTAI' + fake, 'Authorization: Bearer ' + fake, 'Cookie: session=' + fake,
    '-----BEGIN OPENSSH PRIVATE KEY-----', 'https://name:example@service.test',
    'api_key = "'+fake+'"', JSON.stringify({refresh_token:fake}), 'github_pat_'+fake,
    'eyJ'+fake+'.'+fake+'.'+fake]) {
    assert.ok(!safeText(bad));
    assert.ok(!validTask({...task,text:bad}));
    assert.ok(!validTask({...task,history:[{...previous,answer:bad}]}));
    assert.ok(!validTask({...task,inputs:[file('x.txt',bad)]}));
    assert.ok(!parse({...answer,text:bad}).ok);
    assert.ok(!parse({...answer,files:[file('x.txt',bad)]}).ok);
  }
  for (const ok of ['你好！👩‍💻\r\n\tok','const apiKey = process.env.API_KEY;', 'password = "YOUR_PASSWORD"',
    'token = "<EXAMPLE_TOKEN>"','-- 例子\nSELECT 1;', 'https://example.test/path']) assert.ok(safeText(ok));
});

test('事件回放　两条真实版本的启动提示只存脱敏诊断，保留完成与公开用量', () => {
  const result = replay();
  assert.equal(result.ok,true,result.error);
  assert.equal(result.completed,true);
  assert.deepEqual(result.answer,answer);
  assert.equal(result.thread,thread.thread_id.slice(0,8));
  assert.equal(result.usage.input_tokens,92);
  assert.equal(result.usage.output_tokens,33);
  assert.equal(result.usage.cached_input_tokens,null);
  assert.ok(!('extra' in result.usage));
  assert.deepEqual(result.diagnostics.map(d=>[d.position,d.kind,d.accepted]),[
    [2,'skip_host_skill_discovery',true], [3,'code_mode_host_disabled_closed',true]
  ]);
  assert.ok(replay([thread,turn,final,done]).ok);
  const code = 'const text = JSON.stringify({"k":"v:1", "other":"\\\\"});\n';
  const escaped = {...answer,text:'示例\nURL https://example.test/a:b，含 "双引号" \\ 字符',files:[file('index.js',code)]};
  assert.deepEqual(parse(escaped).answer,escaped);
});

test('事件回放　工具、权限或模型变化、伪装工具、未知提示、乱序和多轮一律不通过', () => {
  for (const message of ['model rerouted: old -> new', closed+' '+hidden,
    closed.replace('Code mode will fail closed','Falling back to direct tools'),
    'sandbox disabled', 'unknown '+hidden]) {
    assert.ok(!replay([thread,warning('item_0',message),turn,final,done]).ok);
  }
  for (const kind of ['command_execution','mcp_tool_call','web_search','file_change','collab_tool_call',
    'dynamic_tool_call','image_generation','computer_use','tool_call','other']) {
    for (const type of ['item.started','item.updated','item.completed']) {
      assert.ok(!replay([...pre,{type,item:{type:kind,text:hidden}},final,done]).ok);
    }
  }
  for (const events of [
    [...pre,{type:'tool.called'},final,done], [...pre,{type:'error',message:hidden},final,done],
    [...pre,{type:'turn.failed'},final,done], [...pre,null,final,done],
    [thread,{...turn,model:'other'},final,done], [thread,{...turn,command:hidden},final,done],
    [...pre,{...final,item:{...final.item,command:hidden}},done],
    [...pre,{...final,item:{...final.item,phase:'commentary'}},done],
    [thread,pre[1],pre[1],turn,final,done], [...pre,pre[1],final,done],
    [...pre,final,final,done], [...pre,done,final], [...valid,...valid], [turn,final,done],
    [thread,turn,done], [thread,turn,final], [thread,final,done], [...valid,{type:hidden}],
    [thread,turn,...Array(80).fill({type:'item.updated',item:{type:'reasoning'}}),final,done]
  ]) assert.equal(replay(events).ok,false);
  assert.ok(!replay(valid,1).ok);
  assert.ok(replay(valid,null,'超时').uncertain);
  assert.ok(replay(valid,0,hidden).uncertain);
  assert.ok(replay([...pre,final]).uncertain);
});

test('最终消息　仅解析唯一回答，拒绝回执错、额外字段、重复键、回显和破损 JSON', () => {
  for (const obj of [null,[],5,{},'message', '{broken', '[]',prompt(task,proof),{...answer,proof:'SJ-111111111111'},
    {...answer,text:proof},{...answer,text:''},{...answer,text:'  '},{...answer,text:42},
    {...answer,files:null},{...answer,files:[{name:'x.txt'}]},{...answer,files:[{...file(),type:'binary'}]},
    {...answer,files:[file('a.txt',proof)]},{...answer,extra:hidden},
    JSON.stringify(answer).replace('{','{"proof":"wrong",'),
    JSON.stringify(answer).replace('{','{"pr\\u006fof":"wrong",'),
    JSON.stringify(answer).replace('"name":','"name":"wrong","name":')
  ]) assert.equal(parse(obj).ok,false);
  const mismatched = parse({...answer,proof:'SJ-111111111111'});
  assert.deepEqual(mismatched.checks,{json:true,structure:true,proof:false,text:true,files:true});
  assert.ok(parse({proof,text:'完整正文',files:[]}).ok);
});

test('答复长度　UTF-16 最多 30000 单元、UTF-8 最多 85000 字节，保留完整正文', () => {
  const exact = '文'.repeat(28333)+'a';
  assert.equal(Buffer.byteLength(exact),85000);
  for (const text of ['a'.repeat(30000),'😀'.repeat(15000),exact]) assert.equal(parse({...answer,text}).answer?.text,text);
  for (const text of ['a'.repeat(30001),'😀'.repeat(15000)+'a',exact+'b']) assert.ok(!parse({...answer,text}).ok);
});

test('成果限制　最多五个、内容合计 128 KiB、忽略大小写重名、拒绝路径', () => {
  const files = Array.from({length:5},(_,i)=>file('文稿'+i+'.txt',''));
  files[0].content = 'a'.repeat(64*1024);
  files[4].content = '字'.repeat(21845)+'b';
  assert.ok(parse({...answer,files}).ok);
  assert.ok(!parse({...answer,files:[...files,file('extra.txt','')]}).ok);
  files[4].content += '1';
  assert.ok(!parse({...answer,files}).ok);
  for (const invalid of [[file('a.py'),file('A.PY')],[file('../path.txt')],[file('A.cmd')],[file('nul.txt')]]) {
    assert.ok(!parse({...answer,files:invalid}).ok);
  }
});

test('执行器替身　每单只启动一次，问题和材料只经 stdin，返回原始作品但不写成果文件', async () => {
  const fingerprints = new Set();
  let count = 0, starts = 0;
  const current = {...task,history:[previous],inputs:[file('材料.md','用于参考的文字')]};
  globalThis[key] = async (argv,options) => {
    count++;
    assert.deepEqual(argv,args);
    assert.equal(options.timeout,300000);
    assert.equal(options.cap,3*1024*1024);
    assert.ok(options.input.endsWith('\n'));
    assert.deepEqual(JSON.parse(options.input.trim().split('\n').at(-1)),current);
    assert.ok(!argv.join(' ').includes(current.text));
    const generated = options.input.match(/SJ-[A-Z0-9]{12}/)?.[0];
    assert.ok(generated);
    fingerprints.add(generated);
    options.onSpawn(12345);
    [...pre,reply({...answer,proof:generated}),done].forEach(options.onLine);
    return {code:0,issue:'',err:hidden,out:hidden};
  };
  for (let i=0;i<2;i++) {
    const result = await execute(current,pid=>{starts++; assert.equal(pid,12345);},new AbortController().signal);
    assert.equal(result.ok,true,result.error);
    assert.equal(result.answer.text,answer.text);
    assert.deepEqual(result.answer.files,answer.files);
    assert.ok(!JSON.stringify(result).includes(hidden));
    assert.equal(count,i+1);
    assert.equal(starts,i+1);
  }
  assert.equal(fingerprints.size,2);
  assert.deepEqual(readdirSync(empty),[]);
  assert.deepEqual(readdirSync(root).sort(),['empty','response.schema.json']);
});

test('执行器替身　无启动证据、执行中止、入口取消、材料异常和非空目录一律拦截', async () => {
  let count = 0;
  const ctrl = new AbortController();
  globalThis[key] = async (argv,options) => {
    count++;
    const generated = options.input.match(/SJ-[A-Z0-9]{12}/)[0];
    if (count === 2) {options.onSpawn(12345);ctrl.abort();}
    [...pre,reply({...answer,proof:generated}),done].forEach(options.onLine);
    return {code:0,issue:''};
  };
  const noProof = await execute(task,()=>{},ctrl.signal);
  assert.ok(!noProof.ok && noProof.uncertain && !noProof.answer);
  const aborted = await execute(task,()=>{},ctrl.signal);
  assert.ok(!aborted.ok && aborted.uncertain && !aborted.answer);
  await assert.rejects(execute(task,()=>{},ctrl.signal));
  const live = new AbortController().signal;
  await assert.rejects(execute({...task,text:''},()=>{},live));
  await assert.rejects(execute({...task,inputs:[file('../bad.md')]},()=>{},live));
  writeFileSync(join(empty,'simulation.txt'),'x');
  try { await assert.rejects(execute(task,()=>{},live)); }
  finally { rmSync(join(empty,'simulation.txt')); }
  assert.equal(count,2);
});
