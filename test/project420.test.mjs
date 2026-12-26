// 只在独立临时目录和内存中转运行。所有模型与会员数据为合成值，不启动外部员工。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID,randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {seedWarehouse,objective} from '../tools/warehouse420.mjs';
import {lab,mockUsage} from '../tools/projects420-lab.mjs';
import {indexProject,registerProject,unregisterProject} from '../worker/dev/project.mjs';
import {describe,repository,focus,verifySuite} from '../worker/dev/scope.mjs';
import {outlineFrom,editFrom} from '../worker/dev/blueprint.mjs';
import {localRollback,journal,inspectLocal} from '../worker/dev/journal.mjs';
import {selectProject} from '../worker/dev/job.mjs';
import {auditJob,usageReport} from '../worker/audit.mjs';
import {DAY} from '../worker/store.mjs';
import {staffEntry} from '../worker/staff.mjs';
import {makeDelivery} from '../worker/delivery.mjs';
import {pickupKeys,openDelivery,planFor} from '../relay/public/secure.mjs';
const alias='warehouse',request='【持续开发 warehouse】\n'+objective,sales='sales/outbound.mjs',stock='inventory/stock.mjs';
const step1={title:'扣减',goal:'发货减少',inputs:['tests/sales.test.mjs'],targets:[sales],after:[]};
const step2={title:'冻结',goal:'库存冻结量',inputs:[sales],targets:[stock],after:[1]};
const plan={architecture:'库存调用采购与销售',acceptance:'合计与可用量',steps:[step1,step2]};
const patch=(name,before,after)=>({summary:'实际修改 '+name,changes:[{name,before,after}],readMore:[]});
const edit1=patch(sales,'balance + outbound','balance - outbound');
const edit2=patch(stock,' - row.reserved;',' - row.reserved - row.frozen;');
const sample=(n=2)=>({code:0,output:'# tests '+n+'\n# pass '+n+'\n# fail 0\n',timedOut:false,truncated:false});
const bad=()=>({code:1,output:'断言不符\n# tests 8\n# pass 4\n# fail 4\n',timedOut:false,truncated:false});
function fixture(t,rows=8){
 const folder=fs.mkdtempSync(join(tmpdir(),'sj42-')),home=join(folder,'工作台'),project=join(folder,'仓库');
 fs.mkdirSync(home);fs.mkdirSync(join(home,'成果'));
 seedWarehouse(project,{count:rows,width:90});registerProject(home,alias,project);
 const read=n=>fs.readFileSync(join(project,n),'utf8');
 const write=(n,s)=>fs.writeFileSync(join(project,n),s,'utf8');
 const initial=read(sales);
 const attach=(n,s)=>{fs.mkdirSync(join(project,n,'..'),{recursive:true});write(n,s)};
 const cleanup=[];
 t.after(()=>{for(const fn of cleanup)fn();if(!folder.startsWith(join(tmpdir(),'sj42-')))throw Error();fs.rmSync(folder,{force:true,recursive:true,maxRetries:3})});
 return {folder,home,project,read,write,attach,initial,cleanup};
}
async function env(t,{respond,run,measure,checkpoint,observe,now=Date.now,base}={}){
 const f=fixture(t),calls=[],invocations=[];
 f.newBase=join(f.folder,'新工程');fs.mkdirSync(f.newBase);
 const engine={checkpoint,observe,base:base||f.newBase,bridge:async({structured,request,started})=>{
   const data=JSON.parse(request);calls.push(data);started(71);
   const value=respond?await respond(data,structured,f,calls):structured==='outline'?plan:data.stage===1?edit1:edit2;
   if(value?.ok===false)return value;
   return {ok:true,completed:true,turnSent:true,code:0,actualModel:'gpt-6.3-astra',summary:JSON.stringify(value),usage:{input_tokens:22,output_tokens:3,total_tokens:25}};
 },run:async ctx=>{invocations.push(ctx);return run?run(ctx,f):sample()}};
 const a=await lab(f.home,{measure,engine,now});
 let open=true;
 const close=()=>{if(open){open=false;a.close()}};
 f.cleanup.push(close);
 return {...f,...a,calls,invocations,engine,close};
}
test('v4.2 只识别显式开发单，不把新模式交给文本协作',()=>{
 for(const m of ['持续开发','新建工程','续接项目','项目档案']){
   const text='【'+m+' warehouse】\n开发';
   assert.equal(selectProject(text).mode,m);assert.ok(planFor(text).error);
   assert.throws(()=>selectProject('【'+m+' ../bad】\n继续'));
 }
 assert.equal(selectProject('【项目档案 warehouse】').alias,alias);
 assert.equal(selectProject('讨论持续开发的建议'),null);
});
test('v4.2 索引突破原 400 文件限制，按实际导入跟到跨目录依赖，忽略密钥与构建产物',async t=>{
 const f=fixture(t,420);
 f.attach('node_modules/mock.js','do not read');f.attach('secret/a.py','do not read');f.write('.env','do not read');
 const p=await indexProject(f.home,alias);
 assert.equal(p.names.length,429);assert.equal(p.loaded(),0);
 const r=repository(p),tree=describe(r,'按库存扣减出库');
 assert.ok(tree.matches.includes(sales));assert.ok(tree.matches.includes(stock));
 assert.equal(tree.partial,true);assert.equal(p.loaded(),0);
 const scope=focus(r,'报表',['tests/summary.test.mjs']);
 for(const file of ['reports/summary.mjs','fixtures/rolls.mjs',sales,stock,'purchasing/receive.mjs'])assert.ok(scope.preview.sources.some(f=>f.name===file));
 assert.ok(p.loaded()<25);assert.ok(!JSON.stringify(scope).includes('do not read'));
 f.write(sales,'manual');await assert.rejects(p.verify());
});
test('v4.2 按需读取时拒绝凭据、硬链接、路径大小写冲突和未授予的文件',async t=>{
 const f=fixture(t);
 f.write('ignored.mjs','const password = "not-a-real-value-987654321";');
 const p=await indexProject(f.home,alias);
 for(const n of ['ignored.mjs','../other.mjs','Sales/outbound.mjs','missing.mjs','C:/outside/a.mjs'])assert.throws(()=>p.readFile(n));
 fs.linkSync(join(f.project,sales),join(f.project,'copy.mjs'));
 await assert.rejects(indexProject(f.home,alias));
});
test('v4.2 依赖循环去重，Python 包支持相对引用与 __init__.py',async t=>{
 const f=fixture(t);
 f.attach('pkg/__init__.py','');f.attach('pkg/a.py','from .b import deliver');f.attach('pkg/b.py','from .a import done');
 f.attach('test_ship.py','from pkg.a import ship');
 const r=repository(await indexProject(f.home,alias));
 assert.deepEqual(new Set(r.closure(['test_ship.py'])),new Set(['test_ship.py','pkg/a.py','pkg/b.py','pkg/__init__.py']));
});
test('v4.2 非法依赖、越界路径、已有测试及重复字段都不能通过计划校验',async t=>{
 const f=fixture(t),r=repository(await indexProject(f.home,alias));
 for(const x of [{after:[1]},{after:[-1]},{targets:['../stock.mjs']},{targets:['tests/stock.test.mjs']},{targets:['a.mjs','A.mjs']},{targets:['.env']}]){
  assert.throws(()=>outlineFrom(JSON.stringify({...plan,steps:[{...step1,...x}]}),r));
 }
 assert.throws(()=>outlineFrom(JSON.stringify(plan).replace('{','{"architecture":"重复",'),r));
 const opts={repo:r,targets:new Set([sales]),sources:new Set([sales]),protectedTests:new Set(r.names.filter(n=>n.startsWith('tests/')))};
 for(const x of [edit2,patch(sales,'','覆盖'),patch(sales,'does not exist','a'),patch('tests/stock.test.mjs','','a'),{summary:'更多',readMore:['../a.js'],changes:[]}]){
   assert.throws(()=>editFrom(JSON.stringify(x),opts));
 }
});
test('v4.2 项目单在中转只显示加密进度，访客、其他订单与非 Codex 路线不可见',async t=>{
 const a=await env(t),{pairId}=a.grant;
 const c=await a.submit(request),id=c.id;
 const progressBox=await a.channel.seal('result',id,{kind:'continuous-42',data:{alias:'仓库标题'}});
 const update=(opts={})=>a.worker('project',{pairId,id,progressBox,...opts});
 assert.equal(update().projectConfirmed,id);
 assert.equal(a.browser().jobs[0].projectBox,progressBox);
 assert.ok(!JSON.stringify(a.browser()).includes('仓库标题'));
 const v=a.visitor();for(const key of ['jobs','projects','projectBox','runningId'])assert.ok(!(key in v));
 assert.ok(!JSON.stringify(v).includes(progressBox));
 for(const x of [{id:randomUUID()},{pairId:randomUUID()},{progressBox:'abc'},{progressBox:randomBytes(6500).toString('base64url')},{other:1}])assert.throws(()=>update(x));
 a.worker('stop');assert.throws(()=>update());
});
test('v4.2 持续执行超过 12 分钟原单仍有效，心跳停止 45 分钟后停止，不影响普通单超时',async t=>{
 let n=Date.now();const a=await env(t,{now:()=>n}),pairId=a.grant.pairId;
 const {id}=await a.submit(request);
 const update=()=>a.worker('project',{pairId,id,progressBox:randomBytes(48).toString('base64url')});
 update();
 for(let i=0;i<6;i++){n+=20*60000;update();assert.equal(a.browser().jobs[0].status,'running')}
 n+=45*60000;assert.equal(a.browser().jobs[0].status,'uncertain');
 const other=await a.submit('普通任务');
 n+=12*60000;assert.equal(a.browser('read',{id:other.id}).detail.status,'uncertain');
});
test('v4.2 同一个订单完成拆解、测试、原件交付和版本存档，会员预留按实际步骤计算',async t=>{
 const a=await env(t);const {job:j,answer}=await a.run(request);
 assert.equal(j.status,'done',j.reason);assert.equal(a.calls.length,3);assert.equal(a.db.count(Date.now()),3);
 assert.equal(usageReport(a.db,a.grant.pairId,Date.now()).today.find(x=>x.employee==='codex').completed,3);
 assert.equal(j.projectStarts,3);assert.equal(j.execution.stepsCompleted,2);
 assert.equal(a.invocations.length,2);assert.equal(a.invocations[0].argv.join(' '),'node --test tests/sales.test.mjs');
 assert.match(a.read(sales),/balance - outbound/);assert.match(a.read(stock),/reserved - row.frozen/);
 const data=a.db.read(j.id,j.pairId,Date.now());const entry=staffEntry(j,data);
 assert.equal(entry.project.completed,2);assert.equal(entry.project.phase,'已写回');
 assert.equal(auditJob(j,data).checks.filter(c=>c.status==='pass').length,5);
 const owner=await pickupKeys(randomBytes(13).toString('hex'),'encrypt');
 const packet=await makeDelivery(a.db,a.home,a.grant,owner,j.id,Date.now());
 const original=await openDelivery(a.channel,j.id,packet.packet,packet.wrapped,j.proof,answer.text);
 assert.deepEqual(original.files.map(f=>f.name),['持续开发执行报告.md','项目计划与记忆.md','版本变更清单.md']);
 assert.equal(answer.project.completed,2);
 await assert.rejects(a.flow.recover(j.id,a.grant));assert.equal(a.calls.length,3);
});

test('v4.2 进程在第一步后中断，保留工作副本，恢复时不重复第一步',async t=>{
 const ctl=new AbortController(),a=await env(t,{checkpoint:p=>{if(p.completed===1&&p.phase==='stageTests')ctl.abort()}});
 const c=await a.submit(request);
 await a.flow.execute(c,a.grant,ctl.signal);
 assert.equal(a.calls.length,2);assert.equal(a.read(sales),a.initial);
 const previous=await a.result(c.id);assert.equal(previous.detail.status,'running');
 await a.setup({projectEngine:{...a.engine,checkpoint:undefined}}).recover(c.id,a.grant);
 assert.equal((await a.result(c.id)).job.status,'done');
 assert.equal(a.calls.length,3);assert.equal(a.calls[2].stage,2);
 assert.equal(a.db.count(Date.now()),3);
});
test('v4.2 已有模型回执但未处理时退出，恢复读取回执而不二次扣用',async t=>{
 const ctl=new AbortController(),a=await env(t,{checkpoint:p=>{if(p.phase==='answered')ctl.abort()}});
 const c=await a.submit(request);
 await a.flow.execute(c,a.grant,ctl.signal);
 assert.equal(a.calls.length,1);
 await a.setup({projectEngine:{...a.engine,checkpoint:undefined}}).recover(c.id,a.grant);
 assert.equal((await a.result(c.id)).job.status,'done');
 assert.equal(a.calls.length,3);assert.equal(a.calls[1].stage,1);
});
test('v4.2 退出并跨日后，明确续接只执行缺失步骤，不改原单',async t=>{
 let n=Date.now();
 const ctl=new AbortController(),a=await env(t,{now:()=>n,checkpoint:p=>{if(p.completed===1&&p.phase==='stageTests')ctl.abort()}});
 const c=await a.submit(request);
 await a.flow.execute(c,a.grant,ctl.signal);
 const before=a.db.job(c.id);a.worker('stop');
 n+=DAY+2000;a.db.clean(n);
 const result=await a.run('【续接项目 warehouse】\n'+c.id);
 assert.equal(result.job.status,'done',result.job.reason);
 assert.equal(a.calls.length,3);
 assert.equal(a.calls[2].stage,2);
 assert.equal(a.db.count(n),1);
 assert.deepEqual({...a.db.job(c.id),projectProgress:before.projectProgress,projectBox:before.projectBox},before);
 const dup=await a.run('【续接项目 warehouse】\n'+c.id);
 assert.notEqual(dup.job.status,'done');assert.equal(a.calls.length,3);
});
test('v4.2 模型已发起而回执不明不会自动重跑，明确确认仅重做未确认步骤',async t=>{
 let failed=false;
 const a=await env(t,{respond:(d,k)=>k==='outline'?plan:d.stage===1?edit1:!failed?(failed=true,{ok:false,turnSent:true,uncertain:true}):edit2});
 const first=await a.run(request);
 assert.equal(first.job.status,'uncertain');assert.equal(a.read(sales),a.initial);
 const retry='【续接项目 warehouse】\n'+first.job.id;
 assert.notEqual((await a.run(retry)).job.status,'done');assert.equal(a.calls.length,3);
 const last=await a.run(retry+' 允许重做未确认步骤');
 assert.equal(last.job.status,'done',last.job.reason);assert.equal(a.calls.length,4);assert.equal(a.calls.at(-1).stage,2);
});
test('v4.2 回归失败把错误反馈给修复轮，校验通过前原项目一直未动',async t=>{
 let repairs=0;
 const a=await env(t,{respond:(d,k)=>{
   if(k==='outline')return plan;
   if(d.stage===1)return edit1;
   if(d.stage===2)return patch(stock,' - row.reserved;',' - row.reserved + row.frozen;');
   assert.match(d.failures.diagnostics,/断言不符/);repairs++;
   return patch(stock,' + row.frozen;',' - row.frozen;');
 },run:({files},f)=>{
   assert.equal(f.read(sales),f.initial);
   return files.find(x=>x.name===stock)?.content.includes('+ row.frozen')?bad():sample(8);
 }});
 const {job:j}=await a.run(request);
 assert.equal(j.status,'done',j.reason);assert.equal(repairs,1);
 assert.equal(j.execution.repairs,1);assert.equal(a.db.count(Date.now()),4);
});
test('v4.2 不可用额度或外部文件改变时，禁止继续推理和覆盖',async t=>{
 let times=0;
 const a=await env(t,{measure:async()=>{
   const m=mockUsage(Date.now());if(++times===4)m.data.credits.hasCredits=true;return m;
 }});
 let first=await a.run(request);
 assert.equal(first.job.status,'failed');assert.equal(a.calls.length,2);assert.equal(a.read(sales),a.initial);
 a.write('README.md','用户另存');
 const resume=await a.run('【续接项目 warehouse】\n'+first.job.id);
 assert.equal(resume.job.status,'failed');assert.equal(a.calls.length,2);assert.equal(a.read('README.md'),'用户另存');
});
test('v4.2 写回每步再次核对目录版本，遇到人工修改不覆盖',async t=>{
 const a=await env(t,{run:(ctx,f)=>{f.write(sales,'用户编辑');return sample()}});
 assert.notEqual((await a.run(request)).job.status,'done');
 assert.equal(a.read(sales),'用户编辑');
 assert.doesNotMatch(a.read(stock),/reserved - row/);
});
test('v4.2 已写回版本的回传中断仅再次交付，不重复调用或重写',async t=>{
 const ctl=new AbortController();
 const a=await env(t,{checkpoint:p=>{if(p.phase==='published')ctl.abort()}});
 const c=await a.submit(request);await a.flow.execute(c,a.grant,ctl.signal);
 const before=fs.statSync(join(a.project,sales),{bigint:true});
 await a.setup().recover(c.id,a.grant);
 assert.equal((await a.result(c.id)).job.status,'done');
 assert.equal(fs.statSync(join(a.project,sales),{bigint:true}).ino,before.ino);assert.equal(a.calls.length,3);
});
test('v4.2 项目记忆跨 24 小时，档案不消耗会员，重新登记不能继承旧内容',async t=>{
 let n=Date.now();
 const a=await env(t,{now:()=>n});
 const first=await a.run(request);
 assert.equal(first.job.status,'done');n+=2*DAY;a.db.clean(n);
 assert.equal(a.db.read(first.job.id,a.grant.pairId,n),null);
 let dossier=await a.run('【项目档案 warehouse】');
 assert.equal(dossier.job.status,'done');assert.ok(dossier.answer.text.includes(first.job.id));
 assert.equal(a.calls.length,3);assert.equal(a.db.count(n),0);
 const future='【持续开发 warehouse】\n新增模块说明';
 a.engine.bridge=async({started,request})=>{
   started(62);a.calls.push(JSON.parse(request));return {ok:false,turnSent:false};
 };
 await a.run(future);
 assert.equal(a.calls.at(-1).memory[0].version,first.job.id);
 unregisterProject(a.home,alias);registerProject(a.home,alias,a.project);
 dossier=await a.run('【项目档案 warehouse】');
 assert.ok(!dossier.answer.text.includes(first.job.id));
});
test('v4.2 仅本人本机可回退，未确认或修改后拒绝，验证通过恢复旧版并备份新版本',async t=>{
 const a=await env(t);
 const {job}=await a.run(request);const id=job.id;
 await assert.rejects(localRollback(a.home,alias,id,async()=>true));
 a.close();
 await assert.rejects(localRollback(a.home,alias,randomUUID(),async()=>true));
 assert.equal(await localRollback(a.home,alias,id,async()=>false),undefined);
 const current=a.read(sales);
 a.write(sales,'外部编辑');await assert.rejects(localRollback(a.home,alias,id,async()=>true));
 assert.equal(a.read(sales),'外部编辑');a.write(sales,current);
 const result=await localRollback(a.home,alias,id,async()=>true);
 assert.equal(a.read(sales),a.initial);
 assert.equal(fs.readFileSync(join(result.backup,sales),'utf8'),current);
 assert.equal((await inspectLocal(a.home,alias)).versions[0].state,'reverted');
 await assert.rejects(localRollback(a.home,alias,id,async()=>true));
});
test('v4.2 新建工程通过后登记，回退只移走该版本新增项，用户额外文件保留',async t=>{
 const file='src/index.mjs',testName='tests/basic.test.mjs';
 const a=await env(t,{respond:(d,k)=>k==='outline'?{...plan,steps:[{...step1,inputs:[],targets:[file,testName]}]}:
  {summary:'实现',readMore:[],changes:[{name:file,before:'',after:'export const n=1;'},{name:testName,before:'',after:"import test from 'node:test';import assert from 'node:assert/strict';import {n} from '../src/index.mjs';test('n',()=>assert.equal(n,1));"}]}});
 const {job:j}=await a.run('【新建工程 order-app】写最小可运行单元');
 assert.equal(j.status,'done',j.reason);
 a.close();const path=join(a.newBase,'order-app');
 fs.writeFileSync(join(path,'manual.txt'),'user');
 const rolled=await localRollback(a.home,'order-app',j.id,async()=>true);
 assert.equal(rolled.changed.length,2);assert.ok(!fs.existsSync(join(path,file)));assert.ok(fs.existsSync(join(rolled.backup,file)));
 assert.equal(fs.readFileSync(join(path,'manual.txt'),'utf8'),'user');
});

test('v4.2 空测试文件、仅写注释的依赖、跳过用例和截断报告都不能写成已通过',async t=>{
 const a=fixture(t),p=await indexProject(a.home,alias);
 const name='empty.test.mjs',badData=repository(p,[{name,content:"import assert from 'node:assert';"}]);
 const x=await verifySuite(badData,{changes:[name],run:async()=>assert.fail('不应启动空测试')});
 assert.equal(x.ok,false);assert.match(x.reason,/缺少可核对/);
 const fake='extra.mjs',f=repository(p,[{name:fake,content:'export const n = 1;'},{name,content:"// import {n} from './extra.mjs';\n/* import {n} from './extra.mjs'; */"}]);
 const y=await verifySuite(f,{changes:[fake],run:async()=>sample()});
 assert.equal(y.ok,false);assert.ok(y.failed.includes(fake));
 const only=new Set(['tests/sales.test.mjs']);
 for(const res of [
   {output:'# tests 0\n# pass 0\n'},
   {output:'# tests 1\n# pass 1\n# skipped 1\n'},
   {output:'# Subtest: /work/tests/sales.test.mjs\nok 1 - /work/tests/sales.test.mjs\n# tests 1\n# pass 1\n'},
   {output:'完成'},
   {truncated:true},{timedOut:true},{code:1},{code:null}]){
   const r=await verifySuite(repository(p),{only,changes:[sales],run:async()=>({...sample(1),...res})});
   assert.equal(r.ok,false,JSON.stringify(res));
 }
});
test('v4.2 先纠正第一步阶段失败，再执行后续步骤，失败轮次不会作为独立会员单',async t=>{
 let fixed=false;
 const a=await env(t,{respond:(d,k)=>{
   if(k==='outline')return plan;
   if(d.stage===1)return patch(sales,'balance + outbound','balance - outbound - 1');
   if(d.stage===2){assert.equal(fixed,true);return edit2}
   assert.equal(d.stage,'修复测试');
   assert.deepEqual(d.permitted,[sales]);
   assert.match(d.failures.diagnostics,/断言不符/);fixed=true;
   return patch(sales,'balance - outbound - 1','balance - outbound');
 },run:({files})=>files.find(f=>f.name===sales).content.includes('outbound - 1')?bad():sample()});
 const order=await a.run(request);
 assert.equal(order.job.status,'done',order.job.reason);assert.equal(order.job.execution.repairs,1);
 assert.deepEqual(a.calls.map(c=>c.stage??0),[0,1,'修复测试',2]);
 assert.equal(a.invocations.length,3);assert.equal(a.db.count(Date.now()),4);
 assert.equal(a.browser().jobs.length,1);
});
test('v4.2 未能通过阶段测试时按限停下，拒收无变化的修正，保留所有原件',async t=>{
 let repair=0;
 const a=await env(t,{respond:(d,k)=>{
   if(k==='outline')return plan;
   if(d.stage===1)return edit1;
   assert.equal(d.stage,'修复测试');
   return patch(sales,'balance - outbound','balance - outbound - '+(++repair));
 },run:()=>bad()});
 const order=await a.run(request);
 assert.equal(order.job.status,'failed');
 assert.equal(repair,2);
 assert.equal(a.read(sales),a.initial);
 assert.equal(a.invocations.length,3);
 assert.equal((await a.run('【续接项目 warehouse】\n'+order.job.id)).job.status,'failed');assert.equal(a.calls.length,4);
 assert.equal(fs.existsSync(join(a.home,'project-backups',order.job.id)),false);
});
test('v4.2 两个连续里程碑，第二次增量继承首版约定且只回退第二版',async t=>{
 let first=true;
 const a=await env(t,{respond:(d,k)=>{
   if(first)return k==='outline'?plan:d.stage===1?edit1:edit2;
   if(k==='outline'){
     assert.equal(d.memory[0].architecture,plan.architecture);
     assert.equal(d.memory[0].acceptance,plan.acceptance);assert.ok(d.prior.length);
     return {...plan,steps:[step1]};
   }
   return patch(sales,'balance - outbound;','balance - Number(outbound);');
 }});
 const x=await a.run(request);assert.equal(x.job.status,'done');
 first=false;const before=a.read(sales);
 const y=await a.run('【持续开发 warehouse】\n只增加数值转换',x.job.id);assert.equal(y.job.status,'done',y.job.reason);
 assert.ok(a.read(sales).includes('Number(outbound)'));assert.equal(a.db.count(Date.now()),5);
 const z=await a.run('【项目档案 warehouse】');
 assert.ok(z.answer.text.includes(x.job.id)&&z.answer.text.includes(y.job.id));
 a.close();
 await assert.rejects(localRollback(a.home,alias,x.job.id,async()=>true));
 await localRollback(a.home,alias,y.job.id,async()=>true);
 assert.equal(a.read(sales),before);
 assert.deepEqual((await inspectLocal(a.home,alias)).versions.map(v=>v.state),['reverted','active']);
});
