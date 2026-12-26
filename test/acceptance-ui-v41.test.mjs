import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import {window41} from '../relay/public/office.js';
import {usageReport,auditJob} from '../worker/audit.mjs';
import {staffEntry} from '../worker/staff.mjs';
import {acceptanceFile,planFor} from '../relay/public/secure.mjs';

test('4.1 余量阈值仅提示，过期和缺失不能视为当前额度，七天含当天和复审',()=>{
  const now=Date.UTC(2026,11,26,9),pairId=randomUUID(),sample={usedPercent:81.5,resetsAt:now+900000};
  assert.equal(window41(sample,now,now,20).low,true);
  assert.equal(window41(sample,now,now,0).low,false);
  assert.equal(window41(sample,now,now,10).remaining,18.5);
  assert.equal(window41(sample,now-1900000,now,20).low,false);
  assert.equal(window41(sample,now,now+900000,20).expired,true);
  assert.equal(window41({usedPercent:null},now,now,20),null);
  const job={pairId,status:'done'};
  const db={count:()=>33,countBuddy:()=>9,countGemini:()=>11,usageEntries:()=>[
    {day:'2026-12-20',employee:'gemini',job},{day:'2026-12-26',employee:'gpt',job},
    {day:'2026-12-26',employee:'gpt',job},{day:'2026-12-26',employee:'codex',job:{...job,pairId:randomUUID()}}]};
  const all=usageReport(db,pairId,now);
  assert.equal(all.days.length,7);assert.equal(all.days[0].gemini,1);
  assert.equal(all.days.at(-1).gpt,2);assert.equal(all.days.at(-1).codex,0);
  assert.deepEqual(Object.values(all.limits).map(r=>r.limit),[null,null,null]);
});

test('4.1 iPhone 锁屏及点击只用固定消息、角色与本人入口，不创建已读',async()=>{
 const actions={},shown=[],windows=[];
 const self={registration:{showNotification:async(title,data)=>shown.push({title,...data})},
   clients:{openWindow:url=>windows.push(url)},addEventListener:(n,f)=>actions[n]=f};
 runInNewContext(readFileSync('relay/public/iphone-sw.js','utf8'),{self,fetch:()=>assert.fail('不发已读请求')});
 for(const event of ['start','handoff','return','done','failed','uncertain']){
   const data={kind:'task',event,employee:'codex',from:'gemini',title:'SENSITIVE',ack:'b'.repeat(32),url:'https://example.org/'};
   let done;actions.push({data:{json:()=>data},waitUntil:p=>done=p});await done;
   const n=shown.at(-1);assert.match(n.title,/AI 办公室/);
   assert.doesNotMatch(JSON.stringify(n),/SENSITIVE|example\.org|bbbbbbbb/);
   actions.notificationclick({notification:{...n,close(){}},waitUntil(){}});assert.equal(windows.at(-1),'/#pickup')
 }
 assert.match(shown[1].body,/Gemini.*Codex/);assert.match(shown[2].body,/退回/);assert.equal(shown.length,6);
});

test('4.1 四人正式验收模板，正确和错误报告单独判定，老单始终维持旧版',async()=>{
 const question="四人协作。A410-HK 面料仓库模拟验收。只用资料中的虚构数字。逐品种列出库存明细及计算公式，每行写品名、期初、入库、出库、期末库存和算式。交叉验算期末库存合计，核对管理员申报数量，说明申报差异与方向。设“管理建议”标题，另起行写至少3条连续编号的管理建议。整理成报告，给出最终复核结论，必须逐字保留「本报告仅用于模拟验收。」\n资料：\n棉布期初216卷，采购入库38卷，销售出库57卷。\n麻布期初128卷，采购入库19卷，销售出库42卷。\n管理员申报期末库存合计296卷。";
 assert.equal(planFor('【允许退回一次】\n'+question).target,'smartgmcb');
 const answer='## 库存明细及计算公式\n棉布：期初216卷，采购入库38卷，销售出库57卷，期末库存＝216＋38－57＝197卷。\n麻布：期初128卷，采购入库19卷，销售出库42卷，期末库存＝128＋19－42＝105卷。\n期末库存合计＝197＋105＝302卷。\n管理员申报期末库存合计296卷，低报6卷。\n## 管理建议\n1. 审批\n2. 盘点\n3. 对账\n## 最终复核结论\n申报有误。\n本报告仅用于模拟验收。';
 const j={id:randomUUID(),proof:'SJ-EXAMPLE12345',at:Date.now(),status:'done',auditVersion:41,target:'teamplus'},h={question,answer,files:[]};
 const a=auditJob(j,h);assert.ok(a.checks.length>=7&&a.checks.every(c=>c.status==='pass'),JSON.stringify(a.checks));
 const bad={...h,answer:answer.replace('低报6','高报6')};
 assert.ok(staffEntry(j,bad).verification.failed>0);
 assert.equal(staffEntry(j,h).verification.pending,0);
 for(const v of [undefined,41]){
   const audit=auditJob({...j,auditVersion:v},h);
   const f=await acceptanceFile({...j,audit,primary:{sha256:'0'.repeat(64)},files:[]});
   assert.equal(new TextDecoder().decode(f.bytes).split('\n')[0],'数茧 AI 办公室 · 执行验收报告 '+(v?'v4.1':'v4.0'));
 }
});
