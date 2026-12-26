// 本文件仅使用临时工作台、合成模型与模拟命令。真实大仓库离线测试在 tools/large430-lab.mjs。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import * as f from '../tools/warehouse430.mjs';
import {lab,mockUsage} from '../tools/projects420-lab.mjs';
import {verifyDemo} from '../tools/verify430.mjs';
import {selectProject} from '../worker/dev/job.mjs';
import {registerProject,indexProject} from '../worker/dev/project.mjs';
import {repository,verifySuite} from '../worker/dev/scope.mjs';
import {journal,restoreTo,tryProjectLock} from '../worker/dev/journal.mjs';
import {center} from '../worker/dev/version-center.mjs';
import {waveSteps,readReview,reviewBatches,collectFacts} from '../worker/dev/team43.mjs';
import {parseBatch,selectRequirements,validateRequirements,applyBatch,queryIds} from '../worker/dev/requirements.mjs';
import {issuedAuditJob} from '../worker/audit.mjs';
import {platformReceipt43,pickupKeys} from '../relay/public/secure.mjs';
import {makeDelivery} from '../worker/delivery.mjs';
const demand='【项目需求 demo】\n',start='【协作开发 demo】\n',develop=start+f.standalone,next='【持续开发 demo】\n'+f.secondGoal;
const passed=(n=3)=>({code:0,output:'# tests '+n+'\n# pass '+n+'\n# fail 0\n',truncated:false,timedOut:false});
const ok=async()=>true;
function empty(t){
 const root=fs.mkdtempSync(join(tmpdir(),'sj43-')),home=join(root,'临时工作台'),project=join(root,'模拟仓库');
 fs.mkdirSync(home);fs.mkdirSync(join(home,'成果'));
 f.seed43(project,true);registerProject(home,'demo',project);
 const clean=[];
 t.after(()=>{for(const close of clean)close();assert.equal(dirname(root),tmpdir());assert.match(root.split(/[\\/]/).pop(),/^sj43-[\w-]{6}$/);fs.rmSync(root,{recursive:true,maxRetries:4})});
 const read=name=>fs.readFileSync(join(project,name),'utf8'),write=(name,s)=>fs.writeFileSync(join(project,name),s);
 const log=journal(home);clean.push(()=>log.close());
 return {home,project,read,write,log,clean};
}
async function env(t,{respond,run,measure,checkpoint,observe,wait=20}={}){
 const box=empty(t),calls=[],commands=[],progress=[],presence=[];
 const engine={checkpoint,observe:data=>{progress.push(data);presence.push(a.visitor());observe?.(data,a)},
 bridge:async({structured,request,started,signal})=>{
   const data=JSON.parse(request);calls.push({kind:structured,data});started(23);
   if(wait)await delay(wait);
   const v=await (respond||f.synthetic)(data,structured,box,signal);
   if(v?.ok===false)return v;
   return {ok:true,completed:true,turnSent:true,code:0,actualModel:'gpt-6.3-astra',summary:JSON.stringify(v)};
 },run:async ctx=>{commands.push(ctx.argv);return run?run(ctx,box):passed()}};
 const a=await lab(box.home,{engine,measure,verifiedReports:true});box.clean.unshift(()=>a.close());
 const p=await indexProject(box.home,'demo'),pair=a.grant.pairId;
 return {...box,...a,engine,calls,commands,progress,presence,pair,generation:p.generation,
 board:()=>box.log.board(pair,p.generation),history:()=>box.log.history(pair,p.generation,-1)};
}
function done(r){assert.equal(r.job.status,'done',r.job.reason);return r}
test('4.3 仅显式项目标记生效，拒绝别名越界、无验收条件、重复、混淆字符或多余参数',()=>{
 for(const op of ['协作开发','项目需求']){
   assert.equal(selectProject('【'+op+' demo】\n开发').mode,op);
   assert.throws(()=>selectProject('【'+op+' ../demo】\n开发'));
   assert.throws(()=>selectProject('【'+op+' demo】'));
 }
 assert.equal(selectProject('协作开发 demo'),null);
 assert.equal(parseBatch(f.demand).length,2);
 for(const r of ['登记 A P2 | 内容 | 验收','登记 AB P4 | 内容 | 条件','登记 AB P0 | 内容 |','登记 AB P1 | 内容 | A | B','登记 AＢ P0 | 内容 | A','登记 AB P1 | 目\u200b标 | A','撤销 AB |','暂停 AB extra',f.demand+'\n暂停 FIN-01', '恢复 AB\n'.repeat(21)])assert.throws(()=>parseBatch(r));
 assert.deepEqual(queryIds('需求 FIN-01 ORD-02'),['FIN-01','ORD-02']);assert.throws(()=>queryIds('修改 FIN-01'));
});
test('4.3 需求批次事务、重复请求、状态迁移、优先级、撤销、跨配对与代次隔离',async t=>{
 const {log}=empty(t),pair=randomUUID(),gen=randomUUID(),id=randomUUID(),at=Date.now();
 const save=(q,i=randomUUID())=>log.registerBatch(pair,gen,i,q,at,'original');
 const board=()=>log.board(pair,gen);
 const e=save(f.demand,id);
 assert.deepEqual(log.registerBatch(pair,gen,id,f.demand,at+1,'other'),e);
 assert.throws(()=>save('暂停 FIN-01',id));assert.throws(()=>save('暂停 FIN-01\n暂停 UNKNOWN'));
 assert.ok(board().every(r=>r.state==='open'));
 const prior=selectRequirements(board(),f.objective);
 assert.throws(()=>selectRequirements(board(),'落实 FIN-01 FIN-01'));
 save('暂停 FIN-01');assert.equal(board()[0].id,'ORD-02');assert.throws(()=>selectRequirements(board(),f.objective));
 assert.throws(()=>applyBatch(board(),'修改 FIN-01 P1 | 不能改 | 暂停'));
 save('恢复 FIN-01');assert.throws(()=>validateRequirements(board(),prior));
 save('修改 ORD-02 P0 | 紧急 | 新条件');assert.equal(board()[0].acceptance,'新条件');
 save('撤销 ORD-02');assert.equal(board().at(-1).state,'cancelled');assert.throws(()=>save('恢复 ORD-02'));
 assert.deepEqual(log.board(randomUUID(),gen),[]);assert.deepEqual(log.board(pair,randomUUID()),[]);
});
test('4.3 材料只登记一次，查询与重复登记均不调用模型，档案显示关联版本，不把模型文字当命令',async t=>{
 const a=await env(t,{respond:(d,k)=>{
   const v=f.synthetic(d,k);return k==='teamEdit'?{...v,summary:'单独测试通过 999 项，已读 13:49。'}:v;
 }});
 const back=done(await a.run(demand+f.demand));
 assert.equal(back.job.projectStarts,0);
 const q=done(await a.run('【项目档案 demo】\n需求 FIN-01',back.job.id));
 assert.ok(q.answer.text.includes('FIN-01')&&!q.answer.text.includes('ORD-02'));
 assert.equal((await a.run(demand+f.demand)).job.status,'failed');
 assert.equal(a.calls.length,0);
 const dev=done(await a.run(start+f.objective,back.job.id));
 const result=await verifyDemo(a,a.home,dev);
 assert.ok(result.record.includes(back.job.id)&&result.record.includes('FIN-01、ORD-02'));
 assert.ok(!result.record.includes('999 项')&&!result.record.includes('已读 13:49'));
 assert.match(result.record,/执行时段重叠/);
 assert.equal(result.checks.length,6);assert.ok(result.checks.every(c=>c.status==='pass'));
 assert.ok(a.board().every(r=>r.version===dev.job.id&&r.state==='done'));
 assert.equal(a.calls.filter(c=>c.kind==='gptEdit'||c.kind==='teamEdit').length,2);
 assert.ok(a.calls.every(c=>c.data.objective.includes('账面302')));
 assert.equal(a.calls.at(-1).kind,'review');
 assert.equal(a.calls.at(-1).data.changes.length,2);
 assert.equal(a.progress.some(p=>p.phase==='独立代码审查'&&p.active[0].role==='gpt'),true);
 assert.equal(a.progress.some(p=>p.phase==='并行开发'&&p.active.length===2),true);
 assert.ok(a.presence.some(p=>p.presence?.gpt==='running'&&p.presence.codex==='running'));
 assert.ok(a.presence.every(p=>!JSON.stringify(p).match(/FIN-01|ORD-02|demo|工作台|A430|\.mjs|SJ-|ChatGPT/)));
 const d=done(await a.run('【项目档案 demo】',dev.job.id));assert.match(d.answer.text,/已交付/);
 assert.ok(d.answer.text.includes(dev.job.id));assert.equal(d.job.projectStarts,0);
});
test('4.3 遇到声明依赖、直接读写或传递读写冲突自动串行；只共享只读文件可并行',async t=>{
 const x=empty(t),p=await indexProject(x.home,'demo'),repo=repository(p);
 const choose=(a,b,r=repo)=>waveSteps({steps:[{...f.plan.steps[0],...a},{...f.plan.steps[1],...b}]},0,r);
 assert.deepEqual(choose({},{}),[0,1]);
 assert.deepEqual(choose({},{after:[1]}),[0]);
 assert.deepEqual(choose({},{inputs:[f.delta]}),[0]);
 assert.deepEqual(choose({inputs:[f.shortTest]},{}),[0]);
 assert.deepEqual(choose({},{targets:[f.delta.toUpperCase()]}),[0]);
 assert.deepEqual(choose({inputs:['fixtures/rolls.mjs']},{inputs:['fixtures/rolls.mjs']}),[0,1]);
 assert.deepEqual(choose({},{},repository(p,[{name:f.short,content:"import {gap} from '../reconcile/gap.mjs';\n"}])),[0]);
});
test('4.3 静态计划里的阶段测试没有命令时不生成已执行声明；依赖串行仍有独立审查',async t=>{
 const a=await env(t,{respond:(d,k)=>k==='teamOutline'?{...f.plan,steps:f.plan.steps.map((s,i)=>({...s,inputs:[],after:i?[1]:[]}))}:f.synthetic(d,k)});
 const r=done(await a.run(develop)),v=r.job.execution.facts;
 assert.deepEqual(v.stages,[]);assert.equal(v.overlaps,0);assert.equal(v.reviewed,true);
 assert.equal(a.calls.filter(c=>c.kind==='gptEdit').length,0);
 const record=(await verifyDemo(a,a.home,r)).record;
 assert.match(record,/没有独立执行记录/);assert.match(record,/没有同时执行的记录/);
});
test('4.3 退回问题后重测、复审再发布，检查报告保留退回与修复记录',async t=>{
 let reviewed=0;
 const a=await env(t,{respond:(d,k)=>{
   if(k==='review'&&++reviewed===1)return {verdict:'revise',issues:[{name:f.delta,reason:'加括号以澄清先后'}],summary:'退回'};
   if(d.stage==='修复测试')return f.change(f.delta,'declared - closing','(declared - closing)');
   return f.synthetic(d,k);
 }});
 const r=done(await a.run(develop)),v=r.job.execution.facts;
 assert.equal(v.reviews,2);assert.equal(v.repairs,1);assert.equal(v.reviewed,true);
 assert.equal(a.commands.length,4);assert.ok(a.read(f.delta).includes('(declared - closing)'));
 assert.ok(fs.readFileSync(r.answer.files[0],'utf8').includes('退回修复'));assert.equal(a.history().length,1);
});
test('4.3 审查退回非本批次文件、重复字段或自相矛盾的结果必须拦截，大段审查保留每个字符',async t=>{
 const bad={verdict:'pass',summary:'通过',issues:[{name:f.short,reason:'退回'}]};
 for(const x of [JSON.stringify(bad),JSON.stringify({...bad,verdict:'revise'}),'{"verdict":"revise","verdict":"pass","summary":"通过","issues":[]}'])assert.throws(()=>readReview(x,new Set([f.delta])));
 const s='🌿大段说明\n'.repeat(23000),p={names:[f.delta],readFile:()=>s};
 const out=reviewBatches({edits:[{name:f.delta,content:s+'尾端'}]},p);
 assert.ok(out.length>1);assert.equal(out.flat().map(r=>r.after).join(''),s+'尾端');
 const a=await env(t,{respond:(d,k)=>k==='review'?bad:f.synthetic(d,k)});
 const r=await a.run(develop);assert.notEqual(r.job.status,'done');assert.equal(a.history().length,0);
 assert.ok(a.read(f.delta).includes('closing - declared'));
});
test('4.3 越权改动别人的步骤或旧测试时整组合并失败，原项目未动',async t=>{
 for(const unexpected of [f.patch1,f.change(f.shortTest,'缺货','改测试')]){
   const a=await env(t,{respond:(d,k)=>k==='gptEdit'?unexpected:f.synthetic(d,k)});
   const r=await a.run(develop);assert.notEqual(r.job.status,'done');
   assert.equal(a.history().length,0);assert.ok(a.read(f.delta).includes('closing - declared'));
   assert.equal(a.commands.length,0);
 }
});
test('4.3 中途停止时已收到的两份补丁不会再次调用，恢复只继续测试和独立审查',async t=>{
 const controller=new AbortController();
 const a=await env(t,{checkpoint:o=>{if(o.phase==='waveAnswered')controller.abort()}});
 const c=await a.submit(develop);
 await a.flow.execute(c,a.grant,controller.signal);
 assert.equal((await a.result(c.id)).detail.status,'running');assert.equal(a.history().length,0);
 assert.equal(a.calls.length,3);
 await a.flow.recover(c.id,a.grant);
 const r=done(await a.result(c.id));assert.equal(a.calls.length,4);assert.equal(r.job.execution.resumes,1);
 assert.equal(a.calls.at(-1).kind,'review');
});
test('4.3 只有回执不明的岗位可在明确同意后重做，其他岗位不重发',async t=>{
 let once=true;
 const a=await env(t,{respond:(d,k)=>{
   if(once&&k==='gptEdit'){once=false;return {ok:false,turnSent:true,uncertain:true}}
   return f.synthetic(d,k);
 }});
 const first=await a.run(develop);
 assert.equal(first.job.status,'uncertain');assert.equal(a.calls.length,3);
 const prefix='【续接项目 demo】\n'+first.job.id;
 const denied=await a.run(prefix);assert.equal(denied.job.status,'failed');assert.equal(a.calls.length,3);
 const success=done(await a.run(prefix+' 允许重做未确认步骤'));
 assert.equal(a.calls.filter(c=>c.kind==='teamEdit').length,1);assert.equal(a.calls.filter(c=>c.kind==='gptEdit').length,2);
 assert.equal(success.job.execution.facts.from,first.job.id);
 assert.equal((await a.run(prefix+' 允许重做未确认步骤')).job.status,'failed');
});
test('4.3 会员预检发生变化时停止，已通过的另一个岗位不写回，不切换付费渠道',async t=>{
 let n=0;
 const a=await env(t,{measure:async()=>{
    const v=mockUsage(Date.now());if(++n>=4){v.data.ordinaryUsageAllowed=false;v.data.credits.hasCredits=true}return v;
 }});
 const r=await a.run(develop);assert.notEqual(r.job.status,'done');
 assert.ok(a.calls.length<3);assert.equal(a.commands.length,0);assert.equal(a.history().length,0);
});
test('4.3 恢复前需求修订变化会停止，拒绝继续沿用旧的目标',async t=>{
 const controller=new AbortController();
 const a=await env(t,{checkpoint:o=>{if(o.phase==='planning')controller.abort()}});
 const back=done(await a.run(demand+f.demand));
 const c=await a.submit(start+f.objective,back.job.id);
 await a.flow.execute(c,a.grant,controller.signal);
 a.log.registerBatch(a.pair,a.generation,randomUUID(),'修改 FIN-01 P2 | 修订 | 以新值为准',Date.now(),'demo');
 await a.flow.recover(c.id,a.grant);
 assert.equal((await a.result(c.id)).job.status,'failed');assert.equal(a.calls.length,0);assert.equal(a.history().length,0);
});
test('4.3 回归缓存按命令和完整依赖内容匹配。失败、改变的依赖、截断输出均不复用',async t=>{
 const a=empty(t),project=await indexProject(a.home,'demo'),repo=repository(project);
 let calls=0;
 const cache={},options={only:new Set([f.deltaTest]),cache,saveBatch:()=>{},run:async()=>{calls++;return passed()}};
 assert.ok((await verifySuite(repo,options)).ok);
 const same=await verifySuite(repo,options);assert.equal(same.details[0].restored,true);assert.equal(calls,1);
 const edited=repository(project,[{name:f.delta,content:a.read(f.delta).replace('closing - declared','declared - closing')}]);
 assert.ok((await verifySuite(edited,options)).ok);assert.equal(calls,2);
 for(const k of Object.keys(cache))cache[k].truncated=true;
 assert.ok((await verifySuite(repo,options)).ok);assert.equal(calls,3);
 for(const k of Object.keys(cache))cache[k].code=1;
 assert.ok((await verifySuite(repo,options)).ok);assert.equal(calls,4);
});
test('4.3 本机版本中心回退多期，遇到人工改动、备份损坏、并发操作、目标过期均不中途覆盖',async t=>{
 const a=await env(t),original=await indexProject(a.home,'demo');
 const initialData=original.names.map(n=>[n,fs.readFileSync(join(a.project,n))]);
 const b=done(await a.run(demand+f.demand)),first=done(await a.run(start+f.objective,b.job.id)),second=done(await a.run(next,first.job.id));
 const x=first.job.id,y=second.job.id;
 const read=()=>center(a.home,['read','demo']),apply=()=>center(a.home,['apply','demo',y,'initial']);
 assert.deepEqual((await read()).versions.map(v=>v.id),[y,x]);assert.deepEqual(second.job.execution.facts.memory,[x]);
 const backup=join(a.home,'project-backups',x,f.delta),correct=fs.readFileSync(backup);
 const current=await indexProject(a.home,'demo');
 fs.writeFileSync(backup,'损坏');await assert.rejects(apply());await current.verify();fs.writeFileSync(backup,correct);
 const old=a.read(f.short);a.write(f.short,old+'\n// 电脑端修改\n');await assert.rejects(apply());assert.ok(a.read(f.short).includes('电脑端修改'));a.write(f.short,old);
 const release=tryProjectLock(a.home);try{await assert.rejects(apply(),/执行任务/)}finally{release()}
 await assert.rejects(restoreTo(a.home,'demo',x,'initial',ok));assert.equal(a.history().filter(v=>v.state==='active').length,2);
 assert.equal(await restoreTo(a.home,'demo',y,x,async()=>false),undefined);
 const restore=await apply();assert.equal(restore.count,2);assert.equal(restore.changed,4);
 assert.deepEqual((await indexProject(a.home,'demo')).names.map(n=>[n,fs.readFileSync(join(a.project,n))]),initialData);
 assert.equal((await read()).versions.length,0);assert.ok(a.board().every(r=>r.state==='open'));
 assert.deepEqual(a.log.memory(a.pair,a.generation,''),[]);assert.ok(fs.existsSync(join(restore.backup,f.later)));
 assert.ok(a.history().every(v=>v.state==='reverted'));
 assert.ok(a.browser().jobs.every(j=>j.status==='done'));await assert.rejects(apply());
});
test('4.3 历史记忆可命中远早于最近 300 版的需求，回退版本、其他配对和代次不参与',async t=>{
 const {log}=empty(t),pair=randomUUID(),generation=randomUUID(),ids=[];
 for(let n=0;n<304;n++){
   const id=randomUUID();ids.push(id);
   const v={id,pair,generation,phase:'publishing'};
   log.save(v);log.publish(v,{id,generation,objective:n===1?'ORD-02':String(n),architecture:'仓库',decisions:[],tests:3,acceptance:'复核',changes:[]});
 }
 const idsOf=()=>log.memory(pair,generation,'ORD-02').map(v=>v.version);
 assert.deepEqual(idsOf().slice(0,3),ids.slice(-3).reverse());assert.equal(idsOf()[3],ids[1]);assert.equal(idsOf().length,6);
 assert.deepEqual(log.memory(randomUUID(),generation,'ORD-02'),[]);assert.deepEqual(log.memory(pair,randomUUID(),'ORD-02'),[]);
 const early=log.history(pair,generation,-1).find(v=>v.id===ids[1]);log.markRange([early],pair,'reverted','active',randomUUID());
 assert.ok(!idsOf().includes(ids[1]));
});
test('4.3 缺少命令证据时不得签发阶段或回归结论；原件局部改写拒绝上传',async t=>{
 const a=await env(t),r=done(await a.run(develop)),j=r.job,h=a.db.read(j.id,a.pair,Date.now()),v=a.log.load(j.id,a.pair);
 assert.throws(()=>collectFacts({...v,edits:[{}],suite:{...v.suite,details:[]}}));
 assert.throws(()=>issuedAuditJob({...j,execution:{...j.execution,facts:undefined}},h));
 assert.throws(()=>issuedAuditJob({...j,execution:{...j.execution,tests:900}},h));
 const fake={id:j.id,proof:j.proof,audit:issuedAuditJob(j,h)};
 fake.audit.record.project.files++;await assert.rejects(platformReceipt43(fake));
 const path=join(a.home,'成果',j.id,'平台核验单-'+j.id.slice(0,8)+'.txt'),text=fs.readFileSync(path,'utf8');
 fs.writeFileSync(path,text.replace('本机回执码','本机回执号'));
 const owner=await pickupKeys('ABCDEFGHJKMNPQRSTVWXYZ2345','encrypt');
 await assert.rejects(makeDelivery(a.db,a.home,a.grant,owner,j.id,Date.now()));
 assert.ok(!a.browser().jobs[0].hasPacket);assert.throws(()=>a.browser('ack',{id:j.id,receipt:j.reportHash}));
});
