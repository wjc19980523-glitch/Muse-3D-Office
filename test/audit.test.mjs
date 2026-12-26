// 仅使用合成记录、临时 SQLite 和虚构的执行回执。不启动 CLI 或连接任何外部服务。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {store,DAY} from '../worker/store.mjs';
import {auditJob,usageReport,observeShared,tokenUsage} from '../worker/audit.mjs';

const now=Date.parse('2030-06-08T16:02:00.000Z');
const privateText='不应返回的模拟数据';
const sample={input_tokens:31,output_tokens:7,total_tokens:38};
const status=(question,answer)=>Object.fromEntries(auditJob({status:'done'},{question,answer}).checks.map(c=>[c.label,c.status]));
const origin='本报告仅用于模拟验收，不代表真实库存情况。';
const request='保留以下声明原文：\n「'+origin+'」\n最终报告必须包含：\n\n- 库存明细及计算过程\n- 期末库存合计\n- 至少三条库存管理改进建议\n- 最终复核结论\n期初库存100，入库30，出库10';
const reply='## 库存明细及计算过程\n期末库存：100 + 30 - 10 = 120\n期末库存合计 120\n## 库存管理改进建议\n1. 记录批号\n2. 每周抽查\n3. 明确签收\n## 最终复核结论\n'+origin;

test('逐字声明、库存标识、有序建议和单组计算分别核实，缺项不能标通过',()=>{
  const full=status(request,reply);
  for(const label of ['逐字声明与指定短句','明细与计算标识','期末合计标识','复核结论标识','建议连续编号','库存核算'])
    assert.equal(full[label],'pass',label);
  assert.equal(full['事实与语义'],'warn');
  const changed=reply.replace('仅用于','用于').replace('3.','2.').replace('= 120','= 118')
    .replace('期末库存合计','总数').replace('最终复核结论','总结').replace('库存明细','详情');
  const broken=status(request,changed);
  assert.equal(broken['逐字声明与指定短句'],'fail');
  assert.equal(broken['库存核算'],'fail');
  assert.equal(status(request,reply.replace('合计 120','合计 119'))['库存核算'],'fail');
  for(const label of ['明细与计算标识','期末合计标识','复核结论标识','建议连续编号'])
    assert.equal(broken[label],'warn',label);
  const partial=reply.replace('3. 明确签收','');
  assert.equal(status(request,partial)['建议连续编号'],'warn');
  assert.equal(status(request,reply.replaceAll('建议','议题'))['建议连续编号'],'warn');
  for(const tail of ['另有入库10，出库20','损耗1卷','退货2件','库存调整','期初库存200'])
    assert.equal(status(request+tail,reply)['库存核算'],'warn');
  for(const answer of ['期末库存：1200','期末库存：121','期末库存=100+31-11=120'])
    assert.equal(status(request,answer)['库存核算'],'fail');
  for(const answer of ['期末库存：120.5','期末库存10，期末库存120','库存不详'])
    assert.equal(status(request,answer)['库存核算'],'warn');
});

test('只对最终正文做机械核对，缺失原文和开放要求不报通过，检查说明不包含用户内容',()=>{
  const instruction='至少两个章节，验收标准至少三条。必须包含“'+privateText+'”、“第二句”，禁止出现「未定」。';
  const answer='# 说明\n第二句\n# 验收标准\n1. 一\n2. 二\n3. 三\n'+privateText;
  assert.equal(status(instruction,answer)['逐字声明与指定短句'],'pass');
  assert.equal(status(instruction,answer)['验收项'],'pass');
  assert.equal(status(instruction,answer)['章节标题'],'pass');
  const j={status:'done'},h={question:instruction,answer:'未定。',files:[{name:'说明.md',content:answer}]};
  const checks=auditJob(j,h).checks;
  assert.equal(checks.find(c=>c.label.includes('逐字')).status,'fail');
  assert.equal(checks.find(c=>c.label==='禁用短句').status,'fail');
  assert.ok(!JSON.stringify(checks).includes(privateText));
  for(const [job,hist] of [[j,null],[j,{question:'文字',answer:'   '}],[{status:'uncertain'},h],[{status:'failed'},h]]){
    const output=auditJob(job,hist);
    assert.ok(output.checks.length&&output.checks.every(c=>c.status!=='pass'));
  }
});

test('单人旧单只复现已有证据，缺失值留空，所有可传字段去标识且不改原单',()=>{
  const j={id:randomUUID(),pairId:randomUUID(),status:'done',model:'gpt-6.1-terra',startedAt:now-1000,ended:now,
    reserved:true,paths:['C:\\'+privateText],proof:'SJ-000000000000',project:'secretname',
    execution:{usage:{input_tokens:43,output_tokens:6,cached_input_tokens:11,internal:privateText},thread:privateText}};
  const h={question:'必须包含“'+privateText+'”',answer:privateText};
  const before=structuredClone([j,h]);
  const output=auditJob(j,h);
  assert.deepEqual(output.steps,[{employee:'codex',model:'gpt-6.1-terra',modelSource:'配置',
    effort:null,effortSource:'未记录',contextWindow:null,windowSource:'未记录',startedAt:now-1000,endedAt:now,
    usage:{input_tokens:43,output_tokens:6,total_tokens:null}}]);
  assert.deepEqual([j,h],before);
  for(const bad of [j.id,j.pairId,j.proof,j.project,privateText,'cached_input_tokens'])assert.ok(!JSON.stringify(output).includes(bad));
  const old=auditJob({target:'workbuddy',status:'done',startedAt:now-500,ended:now,buddyReceipt:{model:'hy4.1-flash-free'}},h).steps[0];
  assert.equal(old.model,'hy4.1-flash-free');
  assert.equal(old.modelSource,'回执');
  assert.equal(old.usage,null);
  assert.equal(old.effort,null);
  assert.equal(old.contextWindow,null);
  assert.deepEqual(auditJob({target:'teamplus',status:'failed'},null).steps,[]);
  for(const bad of [null,{},[],{total_tokens:-1},{total_tokens:1.5},{input_tokens:'2'},{input_tokens:15,total_tokens:5},
    {output_tokens:Number.MAX_SAFE_INTEGER},{cached_input_tokens:42},{total_tokens:NaN}])assert.equal(tokenUsage(bad),null);
  const fake={employee:'gpt',model:privateText,actualModel:privateText,task:privateText,usage:{data:privateText},effort:privateText};
  const bad=auditJob({steps:[fake,{employee:privateText},null]},null);
  assert.equal(bad.steps.length,1);
  assert.ok(!JSON.stringify(bad).includes(privateText));
});

test('四人模型、档位与窗口按单项区分配置值和回执值，不将步骤任务或内部字段传给网页',()=>{
  const people=['gpt','gemini','codex','workbuddy'];
  const steps=people.map((employee,i)=>({employee,startedAt:now-5000+i*1000,endedAt:now-4000+i*1000,task:privateText}));
  Object.assign(steps[0],{model:'gpt-6.3-astra',effort:'ultra',usage:sample});
  Object.assign(steps[1],{actualModel:'gemini-4-neon-xhigh',effort:'xhigh',reportedEffort:'xhigh'});
  Object.assign(steps[2],{actualModel:'gpt-6.3-astra',effort:'ultra'});
  const j={steps,buddyReceipt:{model:'glm-5.4',effort:'max',contextWindow:'1m',reportedWindow:1000000,usage:sample,other:privateText}};
  const out=auditJob(j,null);
  assert.deepEqual(out.steps.map(s=>s.employee),people);
  assert.deepEqual(out.steps.map(s=>s.modelSource),['配置','回执','回执','回执']);
  assert.deepEqual(out.steps.map(s=>s.effortSource),['配置','回执','配置','配置']);
  assert.deepEqual(out.steps.map(s=>s.usage),[sample,null,null,sample]);
  assert.equal(out.steps.at(-1).contextWindow,1000000);
  assert.equal(out.steps.at(-1).windowSource,'回执');
  assert.ok(!JSON.stringify(out).includes(privateText));
  delete j.buddyReceipt.reportedWindow;
  j.buddyReceipt.reportedEffort='max';
  const wb=auditJob(j,null).steps.at(-1);
  assert.equal(wb.windowSource,'配置');
  assert.equal(wb.effortSource,'回执');
});

async function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'sj-audit-'));
  const db=await store(root);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true,maxRetries:4})});
  const pair=randomUUID();
  db.set('grant',{pairId:pair,until:now+DAY});
  const seed=(at,p=pair)=>db.begin(randomUUID(),p,at);
  return {db,pair,seed};
}
const rows=data=>Object.fromEntries(data.map(r=>[r.employee,r]));
test('真实预留日跨北京时间午夜分拆，7 天含今天，超最近百单仍完整，其他配对仅计入设备统计',async t=>{
  const {db,pair,seed}=await fixture(t);
  const yesterday=now-180000;
  const j=seed(yesterday);
  j.target='smartgmcb';
  j.steps=[];
  db.save(j);
  for(const role of ['gpt','gemini','codex']){
    const at=role==='gpt'?yesterday:now-60000;
    assert.ok(db.reserveStage(j,at,role));
    j.steps.push({employee:role,startedAt:at,endedAt:at+150,usage:role==='gemini'?null:sample});
    db.save(j);
  }
  assert.ok(db.reserveBuddy(j,now-2000,'enabled',privateText));
  j.steps.push({employee:'workbuddy',startedAt:now-1800});
  j.status='uncertain';
  j.paths=[privateText];
  db.save(j);
  const solo=seed(now-10000);
  assert.ok(db.reserve(solo,now-10000));
  solo.startedAt=now-5000;solo.ended=now;solo.status='done';
  solo.execution={usage:{input_tokens:19,output_tokens:3}};
  db.save(solo);
  const other=seed(now-5000,randomUUID());
  assert.ok(db.reserve(other,now-5000));
  other.execution={usage:{total_tokens:999999}};other.startedAt=now-4000;other.status='done';
  db.save(other);
  for(const ago of [6,7]){
    const earlier=seed(now-ago*DAY);
    assert.ok(db.reserve(earlier,earlier.at));
  }
  for(let i=0;i<120;i++)seed(now-i);
  const before=db.job(j.id);
  const result=usageReport(db,pair,now);
  assert.deepEqual(db.job(j.id),before);
  assert.equal(result.date,'2030-06-09');
  assert.equal(result.from,'2030-06-03');
  const today=rows(result.today),week=rows(result.week);
  assert.equal(today.gpt.reserved,0);
  assert.deepEqual(week.gpt,{employee:'gpt',reserved:1,started:1,completed:1,withUsage:1,usage:sample});
  assert.deepEqual(today.workbuddy,{employee:'workbuddy',reserved:1,started:1,completed:0,withUsage:0,usage:null});
  assert.equal(today.gemini.completed,1);
  assert.equal(today.gemini.withUsage,0);
  assert.deepEqual(today.codex,{employee:'codex',reserved:2,started:2,completed:2,withUsage:2,
    usage:{input_tokens:50,output_tokens:10,total_tokens:null}});
  assert.deepEqual(week.codex,{...today.codex,reserved:3});
  assert.deepEqual(result.limits,{shared:{used:3,limit:null},gemini:{used:1,limit:null},workbuddy:{used:1,limit:null}});
  assert.deepEqual(result.quota,{shared:null,gemini:null,workbuddy:null});
  for(const bad of [pair,other.pairId,j.id,other.id,privateText,'999999'])assert.ok(!JSON.stringify(result).includes(bad));
});

test('额度观测只取本人较新的有效时间和百分比，旧单可回读原始观测，不从次数推算厂商额度',async t=>{
  const {db,pair,seed}=await fixture(t);
  const at=now-5000,reset=now+DAY;
  const snapshot={at,windows:[{minutes:300,usedPercent:22,resetsAt:reset}]};
  const baseline={at:new Date(at).toISOString(),windows:[{...snapshot.windows[0],resetsAt:reset/1000,credentials:privateText}],account:privateText};
  const j=seed(at);
  assert.ok(db.reserve(j,at));
  j.baseline=baseline;db.save(j);
  assert.deepEqual(usageReport(db,pair,now).quota.shared,snapshot);
  assert.equal(usageReport(db,randomUUID(),now).quota.shared,null);
  observeShared(db,pair,{...baseline,at:new Date(now).toISOString()});
  db.observeQuota(pair,'shared',{...snapshot,at:at-2000});
  for(const n of [101,-1,'90',null,Infinity])db.observeQuota(pair,'shared',{at:now,windows:[{usedPercent:n,resetsAt:reset}]});
  db.observeQuota(randomUUID(),'gemini',snapshot);
  assert.equal(usageReport(db,pair,now).quota.gemini,null);
  db.observeQuota(pair,'gemini',{...snapshot,tag:privateText});
  const data=usageReport(db,pair,now);
  assert.deepEqual(data.quota,{shared:{...snapshot,at:now},gemini:snapshot,workbuddy:null});
  assert.ok(!JSON.stringify(data).includes(privateText));
  assert.equal(db.get('quota-shared').windows[0].credentials,undefined);
  assert.equal(db.get('quota-gemini').tag,undefined);
});
