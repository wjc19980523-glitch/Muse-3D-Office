// 内存中转、临时目录、模拟四个执行器。禁止外部模型、网络和进程。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,mkdirSync,rmSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {registerHooks} from 'node:module';
import {createStore} from '../relay/round.mjs';
import {makeKeys,connect,pickupKeys,openPickup,openDelivery,planFor} from '../relay/public/secure.mjs';

const processModule=new URL('../worker/process.mjs',import.meta.url).href;
const stub='data:text/javascript,'+encodeURIComponent(
 'export const home=".",model="mock",conf=[],statusConf=[],version="mock";'+
 'export const run=()=>{throw Error("禁止调用外部服务")},inspect=run,isolation=run;');
const hook=registerHooks({resolve(name,ctx,next){
 const r=next(name,ctx);
 return r.url===processModule?{url:stub,shortCircuit:true}:r;
}});
const {store,DAY}=await import('../worker/store.mjs');
const {runner,identity,taskHeading}=await import('../worker/dispatch.mjs');
const {usageReport,auditJob}=await import('../worker/audit.mjs');
const {report}=await import('../worker/files.mjs');
const {makeDelivery,originalBody}=await import('../worker/delivery.mjs');
const {archiveReceipt,staffEntry}=await import('../worker/staff.mjs');
hook.deregister();
const tag='【允许退回一次】\n';
const goal='四人协作，复核以下模拟库存。\n资料：期初 23 卷，出库 10 卷';
const reason='期末数值应为 13 卷，初稿漏减 10 卷。';
const crew='ready,ready,ready,ready,v38';
const proof=()=>'SJ-'+randomBytes(6).toString('hex').toUpperCase();
async function setup(t,options={}){
 const root=mkdtempSync(join(tmpdir(),'数茧退回隔离-'));
 mkdirSync(join(root,'成果'));
 const net=t.mock.method(globalThis,'fetch',()=>{throw Error('禁止网络')});
 let stamp=options.at??Date.UTC(2030,5,1,4);
 const now=()=>stamp;
 const relay=createStore(':memory:',now);
 let db=await store(root);
 t.after(()=>{
   db.close();relay.close();rmSync(root,{recursive:true,force:true,maxRetries:4});
   assert.equal(net.mock.calls.length,0);
 });
 const pairId=randomUUID(),{publicKey:clientKey,privateKey}=await makeKeys();
 let session;
 const visit=(action='state',data={})=>{
   const renew=randomUUID();
   const r=relay.browser(action,data,session,renew);
   if(r.renew)session=renew;
   return r.state;
 };
 const calls=[],stages=[],events=[],finishes=[];
 const send=(action,body={})=>{
   if(body.stage)stages.push(body.stage.split('|').slice(1).join('|'));
   const r=relay.worker(action,{workerKey:db.publicKey,
     ...(action==='poll'?{crew,workbuddy:'ready',ready:true}:{}),...body});
   if(action==='finish'){
     finishes.push(body);
     if(options.lost&&finishes.length===1)throw Error('已送达但本机未收到确认');
   }
   return r;
 };
 send('poll');
 const channel=await connect(privateKey,visit().workerKey,clientKey,pairId);
 visit('pair',{clientKey,pairId});
 const meter=()=>({tag:'local',data:{
   login:'ChatGPT',routeOK:true,modelOK:true,ordinaryUsageAllowed:true,model:'gpt-6.3-astra',effort:'ultra',
   credits:{balance:0,hasCredits:false},review:[],stop:[],at:new Date(now()).toISOString(),
   windows:[{resetsAt:now()/1000+7200,usedPercent:12}]
 }});
 const grant={pairId,clientKey,identity:identity(meter()),until:now()+30*DAY};
 db.set('grant',grant);
 send('approve',{pairId,clientKey});
 assert.equal(visit().phase,'paired');
 const complete=(input,text)=>{
   const job=visit().jobs.find(j=>j.status==='running');
   const pub=relay.browser('state',{},null,randomUUID()).state;
   calls.push({actor:job.stage,text,input:structuredClone(input),title:taskHeading(job.id),at:now(),pub});
   stamp+=500;
   return {answer:{proof:proof(),text,files:[]},ok:true,completed:true,code:0,usage:{total_tokens:calls.length}};
 };
 let reviews=0;
 const gemini={status:()=> 'ready',async run({task,started,authorize}){
   if(!await authorize())throw Error('授权失败');
   started();
   const pass=task.text.match(/【复核-[A-F0-9]{16}-通过】/u)?.[0];
   const back=pass?.replace('通过','退回');
   reviews++;
   const text=options.review?.({task,pass,back,reviews})??
     (reviews===1?back+'\n'+reason:pass+'\n复核结论为 13 卷。');
   return {...complete(task,text),actualModel:'gemini-4-neon-xhigh',effort:'xhigh'};
 }};
 const buddy={status:()=> 'ready',async run({stageInputs,j,authorize}){
   if(!await authorize()||!db.reserveBuddy(j,now(),'enabled','mock'))throw Error('授权失败');
   j.status='started';j.startedAt=now();db.save(j);
   return complete({inputs:stageInputs},options.final??'最终库存为 13 卷。');
 }};
 const controller=new AbortController();
 const bind=()=>runner({root,db,send,now,buddy,gemini,measure:async()=>meter(),activity:(message,id)=>{
   events.push([message,id]);if(options.abort&&message.includes('已退回初稿'))controller.abort();
 },infer:async(task,started)=>{
   started(1);
   return complete(task,options.draft??(calls.length?'修订结果为 13 卷。':'错误初稿为 23 卷。'));
 }});
 let flow=bind();
 async function claim(text=tag+goal,target='teamplus',parent=''){
   const id=randomUUID(),box=await channel.seal('request',id,{text,target,parent,at:now()});
   visit('submit',{id,box,pairId,target});
   return send('claim',{pairId,crew}).claim;
 }
 const execute=c=>flow.execute(c,grant,controller.signal);
 const run=async(...args)=>{
   const c=await claim(...args);
   await Promise.all([execute(c),execute(c)]);
   return db.job(c.id);
 };
 const result=async id=>channel.open('result',id,visit('read',{id}).detail.result);
 const counts=(at=now())=>[db.count(at),db.countGemini(at),db.countBuddy(at)];
 const reopen=async()=>{db.close();db=await store(root);flow=bind()};
 return {root,now,stages,finishes,visit,calls,events,grant,claim,execute,run,result,counts,reopen,channel,
   get db(){return db},get flow(){return flow}};
}
test('v4.1 交付给 Muse 的提示词从智能拆解到四岗交接、本人取件、三端报告一致',async t=>{
 const guide=readFileSync(new URL('./发给Muse-v410四人验收.txt',import.meta.url),'utf8').replaceAll('\r\n','\n');
 const [,question]=guide.match(/——任务开始——\n([\s\S]+?)\n——任务结束——/u)??[];
 assert.ok(question?.includes('A410-HK'));
 assert.doesNotMatch(question,/197|105|302|低报/);
 const text=tag+question,plan=planFor(text),roles=['gpt','gemini','codex','workbuddy'];
 assert.deepEqual(plan.members,roles);
 const draft='棉布 197 卷、麻布 105 卷，总计 302 卷，申报低了 6 卷。';
 const final=['# A410-HK 模拟验收','## 库存明细及计算公式',
   '棉布：期初216卷，采购入库38卷，销售出库57卷，期末库存＝216＋38－57＝197卷。',
   '麻布：期初128卷，采购入库19卷，销售出库42卷，期末库存＝128＋19－42＝105卷。',
   '期末库存合计＝197＋105＝302卷。交叉验算：344＋57－99＝302卷。',
   '## 管理建议','1. 单据防重','2. 分品种申报','3. 双人复核','## 最终复核结论',
   '管理员申报296卷，比核算结果低报6卷。','本报告仅用于模拟验收。'].join('\n');
 const f=await setup(t,{draft,review:({pass})=>pass+'\n'+draft,final});
 const j=await f.run(text,plan.target);
 assert.equal(j.status,'done',j.reason);
 assert.equal(j.revision.state,'passed');
 assert.deepEqual(f.calls.map(x=>x.actor),roles);
 assert.deepEqual(f.counts(),[2,1,1]);
 assert.equal(f.finishes.length,1);
 const history=f.db.read(j.id,f.grant.pairId,f.now());
 assert.equal(history.answer,final);
 const demo='ABCDEFGHJKMNPQRSTVWXYZ2345';
 const {ownerBox,packet,wrapped}=await makeDelivery(f.db,f.root,f.grant,await pickupKeys(demo,'encrypt'),j.id,f.now());
 const owner=await openPickup(await pickupKeys(demo),f.grant.pairId,j.id,packet,ownerBox);
 const muse=await openDelivery(f.channel,j.id,packet,wrapped,j.proof,originalBody(j,history));
 assert.equal(owner.audit.version,41);
 assert.equal(j.auditRevision,412);
 assert.equal(owner.audit.engine,412);
 assert.deepEqual(owner.audit,muse.audit);
 assert.equal(owner.review,undefined);assert.equal(muse.review,undefined);
 assert.equal(owner.audit.checks.length,8,JSON.stringify(owner.audit.checks));
 assert.ok(owner.audit.checks.every(c=>c.status==='pass'),JSON.stringify(owner.audit.checks));
 assert.deepEqual(owner.files.map(x=>x.name),['01GPT.md','02Gemini.md','03Codex.md','04WorkBuddy.md']);
 assert.equal(owner.report.sha256,muse.report.sha256);
 assert.ok(readFileSync(await archiveReceipt(f.db,f.root,j,f.now())).equals(muse.report.bytes));
 for(const [i,p] of j.paths.entries()){
   assert.ok(readFileSync(p).equals(owner.files[i].bytes));
   assert.equal(owner.files[i].sha256,muse.files[i].sha256);
 }
 assert.equal(staffEntry(j,history).verification.pending,0);
});
test('首次退回、修订、再审和交付各一次，首次稿留档，最终稿接续，账本逐步计数且访客无内容',async t=>{
 const f=await setup(t),job=await f.run();
 assert.equal(job.status,'done',job.reason);
 assert.deepEqual(f.calls.map(s=>s.actor),['gpt','gemini','gpt','gemini','codex','workbuddy']);
 assert.equal(f.stages.filter(s=>s==='gpt|return').length,1);
 assert.deepEqual(f.counts(),[3,2,1]);
 assert.equal(job.revision.state,'approved');
 assert.equal(job.revision.reason,reason);
 assert.equal(job.revision.original.length,2);
 assert.equal(job.steps.length,4);
 assert.equal(job.startedAt,f.calls[0].at);
 assert.equal(job.ms,3000);
 assert.equal(taskHeading(job.id),'');
 for(const [index,c] of f.calls.entries()){
   assert.equal(c.input.inputs[0].content,goal);
   assert.equal(c.title,goal);
   assert.equal(c.pub.progress.revisionRound,index>=2?1:undefined);
   for(const value of [job.id,reason,'期初 23','初稿为','修订结果','复核结论'])
     assert.ok(!JSON.stringify(c.pub).includes(value));
 }
 assert.ok(f.calls[2].input.inputs[1].content.includes('错误初稿'));
 assert.equal(f.calls[2].input.inputs[2].content,reason);
 assert.equal(f.calls[3].input.inputs[2].content,reason);
 assert.ok(f.calls[3].input.inputs[1].content.includes('修订结果'));
 for(const call of f.calls.slice(4)){
   const content=JSON.stringify(call.input);
   assert.match(content,/修订结果/);
   assert.match(content,/复核结论/);
   assert.doesNotMatch(content,/错误初稿|退回意见|【复核-/);
 }
 const reply=await f.result(job.id);
 assert.equal(reply.trace.length,4);
 assert.match(reply.trace[0].task,/退回修订/);
 assert.match(reply.trace[1].task,/再次复核/);
 const saved=f.db.read(job.id,f.grant.pairId,f.now());
 assert.deepEqual(saved.files.map(x=>x.name),['01GPT.md','02Gemini.md','03Codex.md','04WorkBuddy.md','返工记录.md']);
 assert.equal(saved.files[0].content,'修订结果为 13 卷。\n');
 assert.equal(saved.files[1].content,'复核结论为 13 卷。\n');
 assert.ok(saved.files[4].content.endsWith('错误初稿为 23 卷。\n'));
 assert.ok(saved.files[4].content.includes(reason));
 assert.equal(readFileSync(job.paths[4],'utf8'),saved.files[4].content);
 const usage=usageReport(f.db,f.grant.pairId,f.now());
 for(const [role,sum] of [['gpt',4],['gemini',6]]){
   const r=usage.today.find(x=>x.employee===role);
   assert.deepEqual([r.reserved,r.started,r.completed,r.usage.total_tokens],[2,2,2,sum]);
 }
 assert.ok(!JSON.stringify(usage).includes(reason));
 assert.equal(auditJob(job,saved).revision.first.length,2);
 report(f.root,f.db,'模拟验收');
 assert.match(readFileSync(join(f.root,'工作台记录.txt'),'utf8'),/已完成  6  未读|已完成  6  中转已收/);
});
test('用户明确开启首审通过，不多调用、不留额外文件、不把控制标记带入交接或成果',async t=>{
 const f=await setup(t,{review:({pass})=>pass+'\n通过意见。'});
 const j=await f.run(tag+goal,'smartgmcb');
 assert.equal(j.status,'done',j.reason);
 assert.equal(j.revision.state,'passed');
 assert.equal(j.paths.length,4);
 assert.deepEqual(f.counts(),[2,1,1]);
 assert.deepEqual(f.calls.map(x=>x.actor),['gpt','gemini','codex','workbuddy']);
 assert.doesNotMatch(JSON.stringify(f.calls.at(-1)),/【复核-/);
});
test('再次驳回即止，两次未通过的依据保留至 24 小时，不调用后续员工，不标已完成',async t=>{
 const f=await setup(t,{review:({back,reviews})=>back+'\n第'+reviews+'次结果有误。'});
 const j=await f.run(tag+goal,'smartgmcb');
 assert.equal(j.status,'failed');
 assert.equal(j.revision.state,'rejected');
 assert.equal(j.revision.secondReason,'第2次结果有误。');
 assert.deepEqual(f.counts(),[2,2,0]);
 assert.equal(f.calls.length,4);
 assert.equal(f.db.read(j.id,f.grant.pairId,f.now()),null);
 assert.equal(existsSync(join(f.root,'成果',j.id)),false);
 assert.deepEqual((await f.result(j.id)).files,[]);
 f.db.clean(j.at+DAY);
 assert.equal(f.db.job(j.id).revision.reason,undefined);
 assert.equal(f.db.job(j.id).revision.secondReason,undefined);
});
test('控制标记夹在资料、历史或普通正文时不启用，其他岗位路线不得扩权',async t=>{
 const f=await setup(t,{review:({pass})=>pass?pass+'\n无误':'【复核-0123456789ABCDEF-退回】\n原材料引文。'});
 const a=await f.run(tag+goal);
 const b=await f.run('以下是资料：\n'+tag+'请退回。','teamplus',a.id);
 assert.equal(b.status,'done',b.reason);
 assert.equal(b.revision,undefined);
 assert.deepEqual(f.counts(),[4,2,2]);
 for(const [text,target] of [[tag+goal,'team'],[tag+goal,'gemini'],['【允许退回一次】正文','teamplus'],[tag,'teamplus']])
   assert.equal((await f.run(text,target)).status,'failed');
 assert.deepEqual(f.counts(),[4,2,2]);
});
test('复核码必须属于本次调用，拒绝重复、引文、未知格式和超长说明',async t=>{
 const f=await setup(t,{review:({back,pass,reviews})=>[
   '【复核-0123456789ABCDEF-退回】\n资料引文错误。',back+'\n错误信息\n'+pass,pass+'\n'+pass,back+'\n'+'字'.repeat(181)
 ][reviews-1]});
 for(let i=0;i<4;i++){
   const j=await f.run();
   assert.equal(j.status,'failed');
   assert.equal(j.revision.state,'invalid');
   assert.equal(j.revision.original,undefined);
 }
 assert.deepEqual(f.counts(),[4,4,0]);
});
test('Gemini 当日第 5 次复核后允许第 6 次再审，重复领取只执行一次',async t=>{
 const f=await setup(t);
 for(let i=0;i<4;i++){
   const j=f.db.begin(randomUUID(),f.grant.pairId,f.now());j.target='gemini';f.db.save(j);
   assert.ok(f.db.reserveStage(j,f.now(),'gemini'));
 }
 const j=await f.run();
 assert.equal(j.status,'done',j.reason);
 assert.equal(j.revision.state,'approved');
 assert.deepEqual(f.calls.map(x=>x.actor),['gpt','gemini','gpt','gemini','codex','workbuddy']);
 assert.deepEqual(f.counts(),[3,6,1]);
 assert.equal(f.finishes.length,1);
});
test('二次审查时的计次跨日不串账；回传丢失，重启只补原密文，不重跑任何一轮',async t=>{
 const at=Date.UTC(2030,5,1,15,59,59);
 const f=await setup(t,{at,lost:true});
 const c=await f.claim(tag+'GPT 拟稿，Gemini 核对数据。','smartgm');
 await assert.rejects(f.execute(c),/已送达/);
 assert.equal(taskHeading(c.id),'');
 assert.equal(f.db.job(c.id).status,'done');
 assert.deepEqual(f.counts(at),[1,1,0]);
 assert.deepEqual(f.counts(),[1,1,0]);
 const row=usageReport(f.db,f.grant.pairId,f.now()).today.find(x=>x.employee==='gpt');
 assert.equal(row.usage.total_tokens,3);
 await f.reopen();
 await f.flow.recover(c.id,f.grant);
 assert.equal(f.calls.length,4);
 assert.deepEqual(f.finishes[0],f.finishes[1]);
 assert.equal(f.db.job(c.id).revision.state,'approved');
 assert.equal(f.db.reserveRevision(f.db.job(c.id),f.now(),'gpt'),false);
 f.db.forget();
 assert.equal(f.db.job(c.id).revision.reason,undefined);
 assert.deepEqual(f.counts(),[1,1,0]);
});
test('退回后中止不会继续执行，剩余配额和原回执保持不变',async t=>{
 const f=await setup(t,{abort:true});
 const j=await f.run();
 assert.equal(j.status,'uncertain');
 assert.equal(j.revision.original.length,2);
 assert.deepEqual(f.counts(),[1,1,0]);
 assert.equal(f.calls.length,2);
 assert.equal(f.finishes.length,0);
 assert.equal(taskHeading(j.id),'');
});
test('双端从同一密文核对六步执行验收报告、退回日志与五份成果，跟单不沿用返工许可',async t=>{
 const f=await setup(t);
 const j=await f.run(tag+goal,'smartgmcb');
 const history=f.db.read(j.id,f.grant.pairId,f.now());
 const demo='ABCDEFGHJKMNPQRSTVWXYZ2345';
 const keys=await pickupKeys(demo,'encrypt');
 const {ownerBox,packet,wrapped}=await makeDelivery(f.db,f.root,f.grant,keys,j.id,f.now());
 const owner=await openPickup(await pickupKeys(demo),f.grant.pairId,j.id,packet,ownerBox);
 const paired=await openDelivery(f.channel,j.id,packet,wrapped,j.proof,originalBody(j,history));
 assert.equal(owner.report.sha256,paired.report.sha256);
 assert.equal(owner.reportSha256,owner.report.sha256);
 assert.equal(paired.files.length,5);
 const path=await archiveReceipt(f.db,f.root,j,f.now());
 assert.ok(readFileSync(path).equals(owner.report.bytes));
 const staff=staffEntry(j,history);
 assert.ok(staff.title.startsWith('四人协作'));
 assert.equal(staff.revision.status,'approved');
 assert.equal(staff.revision.reason,reason);
 assert.equal(staff.revision.first.length+staff.steps.length,6);
 const doc=new TextDecoder().decode(paired.report.bytes);
 assert.equal(doc.split('\n').filter(line=>/^\d+\.\s/.test(line)).length,6);
 assert.ok(doc.includes(reason)&&doc.includes('返工记录.md')&&doc.includes('修订后通过'));
 assert.doesNotMatch(doc,/错误初稿为|【复核-/);
 const follow=await f.run('继续对照此前的检查记录。','smartgmcb',j.id);
 assert.equal(follow.status,'done',follow.reason);
 assert.equal(follow.revision,undefined);
 assert.equal(f.calls.length,10);
 assert.match(f.calls[6].input.text,/旧稿只供追溯/);
});
test('四人单超过旧的共享次数仍可修订和再审，后续普通单照常计次',async t=>{
 const f=await setup(t);
 for(let i=0;i<20;i++)assert.ok(f.db.reserve(f.db.begin(randomUUID(),f.grant.pairId,f.now()),f.now()));
 const j=await f.run();
 assert.equal(j.status,'done',j.reason);
 assert.equal(j.revision.state,'approved');
 assert.deepEqual(f.counts(),[23,2,1]);
 assert.equal((await f.run(goal)).status,'done');
 assert.deepEqual(f.counts(),[25,3,2]);
 assert.equal(f.calls.length,10);
});
