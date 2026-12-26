// Offline, synthetic orders only. No user history, relay or provider.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join,dirname,basename} from 'node:path';
import {mkdtempSync,mkdirSync,realpathSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {auditJob,issuedAuditJob} from '../worker/audit.mjs';
import {staffEntry,archiveReceipt} from '../worker/staff.mjs';
import {deliver} from '../worker/files.mjs';
import {connect,makeKeys,pickupKeys,sealDelivery,openDelivery,openPickup,sealStats,sealStaffLog,openStats,
        reviewFile,inventoryReview,acceptanceFile} from '../relay/public/secure.mjs';

const q=['列出库存明细及计算公式，给出最终复核结论。至少3条连续编号的管理建议。必须逐字保留「仅作模拟。」',
  '资料：','青布期初100卷，入库22卷，出库18卷。','白布期初82卷，入库13卷，出库20卷。','管理员申报期末库存合计174卷。'].join('\n');
const lines=['## 库存明细及计算公式',
  '- 青布：期初100卷，入库22卷，出库18卷，期末库存104卷，算式：100＋22－18＝104（卷）。',
  '- 白布：期初82卷，入库13卷，出库20卷，期末库存75卷，算式：82＋13－20＝75（卷）。',
  '- 合计：期初182卷，入库35卷，出库38卷，期末库存179卷，算式：182＋35－38＝179（卷）。',
  '## 交叉验算','1. 分品种期末库存加总：104＋75＝179卷。',
  '2. 收支总额核算：期初合计100＋82＝182卷；入库合计22＋13＝35卷；出库合计18＋20＝38卷；182＋35－38＝179卷。',
  '3. 两种算法差额0卷，交叉验算一致。账面期末库存合计应为179卷。',
  '## 申报核对','1. 管理员申报期末库存合计：174卷。',
  '2. 差异计算：申报数－核算数＝174－179＝－5卷；反向核算数－申报数＝179－174＝＋5卷。',
  '3. 属于少报5卷。','## 管理建议','1. 核对','2. 保留','3. 追溯','4. 复审','## 最终复核结论','仅作模拟。'];
const answer=lines.join('\n'),files=[{name:'模拟.md',content:answer+'\n'}],h={question:q,answer,files};
const j={id:randomUUID(),pairId:randomUUID(),at:Date.now()-10000,ended:Date.now()-9000,received:true,proof:'SJ-SAMPLE003900',
  status:'done',target:'codex',auditVersion:41};
const stock='库存核算',sum='期末合计核算',claim='申报差异';
const judge=(a,question=q)=>Object.fromEntries(auditJob(j,{question,answer:a}).checks.map(c=>[c.label,c.status]));
const failing=(audit)=>audit.checks.filter(c=>c.status==='fail').map(c=>c.label);
const check=(from,to,label,state='fail')=>{
  const changed=answer.replace(from,to);assert.notEqual(changed,answer);
  assert.equal(judge(changed)[label],state,from+' → '+to);
};
const sha=data=>createHash('sha256').update(data).digest('hex');

test('4.1.2 复现两项独立误判，纠正后 8 项通过，首次报告可重建',()=>{
 const before=structuredClone({j,h}),a=issuedAuditJob(j,h);
 assert.deepEqual(failing(a),[stock,claim]);assert.equal(a.checks.filter(c=>c.status==='warn').length,0);
 const alternate=answer.replace('账面期末库存合计应为179卷。','');
 assert.equal(issuedAuditJob(j,{...h,answer:alternate}).checks.find(c=>c.label===sum).status,'warn');
 assert.equal(judge(alternate)[sum],'pass');
 const without=i=>issuedAuditJob(j,{...h,answer:lines.filter((_,k)=>k!==i).join('\n')});
 assert.deepEqual(failing(without(3)),[claim]);assert.deepEqual(failing(without(10)),[stock]);
 assert.deepEqual(Object.values(judge(answer)),Array(8).fill('pass'));
 assert.deepEqual(issuedAuditJob(j,h),a);assert.deepEqual({j,h},before);
 const fresh={...j,auditRevision:412};
 assert.equal(issuedAuditJob(fresh,h).engine,412);
 assert.deepEqual(issuedAuditJob(fresh,h),auditJob(fresh,h));
 assert.equal(staffEntry(fresh,h).verification.review,undefined);
 assert.deepEqual(failing(issuedAuditJob(fresh,{...h,answer:answer.replace('出库18','出库17')})),[stock]);
});
test('4.1.2 合计换行、粗体、不同分隔符、总计和汇总均能独立计算',()=>{
 for(const tag of ['**合计**：','合计：\n','总计：','汇总：','合计行：','全部品种合计：']){
   const a=answer.replace('合计：期初',tag+'期初');
   for(const s of [a,a.normalize('NFKC'),a.replaceAll('，','；')])assert.deepEqual(Object.values(judge(s)),Array(8).fill('pass'),tag);
 }
 for(const [from,to] of [['期初182','期初183'],['入库35','入库36'],['出库38','出库39'],['库存179','库存178'],
   ['算式：182＋35','算式：183＋34'],['算式：182＋35－38＝179','算式：182＋35－38＝178']]){
   check(from,to,sum);
   assert.equal(judge(answer.replace(from,to))[stock],'pass');
 }
 for(const [from,to] of [['青布：期初100','青布：期初99'],['算式：82＋13','算式：83＋12'],['算式：100＋22－18＝104','算式：100＋22－18＝105'],['库存75','库存74']])check(from,to,stock);
 check('75（卷）','75（件）',stock,'warn');
});
test('4.1.2 横向合计与按列汇总同时验算，相加得到正确总量仍能抓到替换的分项',()=>{
 for(const [from,to] of [['104＋75','103＋76'],['100＋82','101＋81'],['22＋13','21＋14'],['18＋20','21＋17'],['38卷；182','37卷；182'],['；182＋35','；183＋34']])check(from,to,sum);
 check('算式：182＋35－38＝179（卷）','算式：182＋35－38＝179（箱）',sum,'warn');
});
test('4.1.2 申报正算和反算都逐项核对，正确的结论不能掩盖错符号或错项',()=>{
 for(const [from,to] of [['174－179＝－5','174－179＝＋5'],['179－174＝＋5','179－174＝－5'],['174－179＝－5','175－180＝－5'],
   ['179－174＝＋5','180－175＝＋5'],['179－174＝＋5','174－179＝－5'],['174－179＝－5','179－174＝＋5'],
   ['＋5卷','＋6卷'],['少报5','高报5'],['少报5','少报4'],['合计：174','合计：179'],['少报5卷。','少报5卷。方向为高报。']])check(from,to,claim);
 assert.equal(judge(answer+'\n申报数＝179卷。')[claim],'fail');
 check('＋5卷','＋5件',claim,'warn');check('＋5卷','待确认',claim,'warn');
 const base=lines.slice(0,9).join('\n')+'\n';
 for(const s of ['核算数－申报数＝179－174＝＋5卷','申报数－核算数＝174－179＝－5卷',
   '差额=账面数-申报数=179卷-174卷=5卷。','差异=174-179=-5卷。','差异=179-174=+5卷。'])assert.equal(judge(base+s)[claim],'pass',s);
 for(const s of ['差异=174-179=+5卷','差异=170-175=-5卷','差额=179-174=-5卷'])assert.equal(judge(base+s)[claim],'fail',s);
 assert.equal(judge(base+'差异数量5卷。')[claim],'warn');
});
test('4.1.2 余额核对与申报是两种差异，正文后面的矛盾也必须检查',()=>{
 const checkExtra=(tail,label,expected)=>assert.equal(judge(answer+'\n'+tail)[label],expected,tail);
 for(const s of ['两种算法均为179卷，差异0卷。','两种算法均为179卷，差额0卷。']){
   checkExtra(s,claim,'pass');checkExtra(s,sum,'pass');
   checkExtra(s.replace('0卷','1卷'),sum,'fail');
   checkExtra(s.replace('179','178'),sum,'fail');
 }
 checkExtra('入库合计35卷与青布出库18卷分别记录。',stock,'pass');
 checkExtra('入库合计35卷与青布出库19卷分别记录。',stock,'fail');
 checkExtra('针对少报的6卷，请查账。',claim,'fail');
 checkExtra('以账面核算数180卷作为依据。',sum,'fail');
 const comparison='申报174卷比账面核算179卷少5卷，方向为少报。';
 checkExtra(comparison,claim,'pass');
 for(const wrong of ['174','179','5'])checkExtra(comparison.replace(wrong,'8'),claim,'fail');
 checkExtra(comparison.replace('少5','多5'),claim,'fail');
 checkExtra('未盘点，不能据此认定实物短缺。',claim,'pass');
});
test('4.1.2 多组非固定数据双向复算，含零差异、少报和多报',()=>{
 for(let i=0;i<54;i++){
   const a=51+i,b=29+i%5,c=a+b,x=c+i%9-4,d=x-c;
   const question='青布期初'+a+'卷，入库5卷，出库5卷。\n白布期初'+b+'卷，入库2卷，出库2卷。\n管理员申报期末库存合计'+x+'卷。';
   const body='青布期末'+a+'卷。\n白布期末'+b+'卷。\n合计：期初'+c+'卷，入库7卷，出库7卷，期末'+c+'卷。\n申报数-核算数='+x+'-'+c+'='+d+'卷；核算数-申报数='+c+'-'+x+'='+(-d)+'卷。';
   const r=judge(body,question);assert.equal(r[stock],'pass');assert.equal(r[sum],'pass');assert.equal(r[claim],'pass');
   assert.equal(judge(body.replace('='+(-d)+'卷。','='+(1-d)+'卷。'),question)[claim],'fail');
 }
});
test('4.1.2 配对端原单与本人取件、双端复核单及磁盘副本均相同，保留原始字节，不写已读',async t=>{
 const base=realpathSync(tmpdir()),root=mkdtempSync(join(base,'sj412-'));
 t.after(()=>{assert.equal(dirname(resolve(root)),base);assert.equal(realpathSync(root),root);assert.ok(basename(root).startsWith('sj412-'));rmSync(root,{recursive:true,force:true})});
 mkdirSync(join(root,'成果'));
 const {id,pairId,proof}=j,audit=issuedAuditJob(j,h),job={...j};
 job.paths=deliver(root,job,q,{text:answer,files});
 const client=await makeKeys(),pc=await makeKeys(),phoneKey='ABCDEFGHJKMNPQRSTVWXYZ2345';
 const writer=await connect(pc.privateKey,pc.publicKey,client.publicKey,pairId,'worker');
 const reader=await connect(client.privateKey,pc.publicKey,client.publicKey,pairId);
 const phone=await pickupKeys(phoneKey),out=await pickupKeys(phoneKey,'encrypt');
 const {packet,wrapped,ownerBox}=await sealDelivery(writer,out,pairId,id,proof,answer,files,audit);
 const entry=staffEntry(job,h);assert.equal(entry.verification.failed,0);
 assert.doesNotMatch(JSON.stringify(entry.verification),/青布|白布|少报|仅作模拟|原始文件目录/);
 const encoded=await sealStaffLog(out,pairId,entry),box=await sealStats(out,pairId,{});
 const log=(await openStats(phone,pairId,{box,rows:[{id,sealed:encoded}]})).logs[0];
 const paired=await openDelivery(reader,id,packet,wrapped,proof,answer,q);
 const owner=await openPickup(phone,pairId,id,packet,ownerBox,log.verification.review);
 assert.deepEqual(paired.review,owner.review);assert.deepEqual(paired.audit,audit);
 assert.equal(owner.review.count,8);assert.equal(owner.review.changes.length,2);
 const unreviewed=await openPickup(phone,pairId,id,packet,ownerBox);
 assert.equal(unreviewed.review,undefined);assert.deepEqual(unreviewed.report,paired.report);
 const file=owner.review.file,reviewText=new TextDecoder().decode(file.bytes);
 assert.equal(sha(file.bytes),file.sha256);
 for(const value of [id,proof,sha(paired.report.bytes),sha(answer),sha(files[0].content),'通过 8 / 8 项','未通过 → 通过'])assert.ok(reviewText.includes(value));
 assert.doesNotMatch(reviewText,/青布|白布|仅作模拟/);
 const db={read:()=>h},archive=await archiveReceipt(db,root,job,Date.now()),supplement=join(dirname(archive),file.name);
 assert.ok(readFileSync(archive).equals(paired.report.bytes));
 assert.ok(readFileSync(supplement).equals(file.bytes));
 assert.equal(await archiveReceipt(db,root,job,Date.now()),archive);
 writeFileSync(supplement,'模拟另存的内容');
 await assert.rejects(archiveReceipt(db,root,job,Date.now()));
 assert.equal(readFileSync(supplement,'utf8'),'模拟另存的内容');assert.ok(readFileSync(archive).equals(paired.report.bytes));
 assert.equal(readFileSync(job.paths[0],'utf8'),files[0].content);
 assert.equal(job.ackAt,undefined);assert.equal(entry.ackAt,null);
});
test('4.1.2 复核单资料不匹配时不得覆盖原结论，非库存失败不能被抵消',async()=>{
 const bad={...h,answer:answer.replace('仅作模拟。','删除声明。')};
 const audit=issuedAuditJob(j,bad),p={...j,audit,primary:{sha256:sha(bad.answer)},files:[]};
 p.report=await acceptanceFile(p);p.reportSha256=p.report.sha256;
 const d=inventoryReview(p,q,bad.answer),r=await reviewFile(p,d);
 assert.equal(r.count,7);assert.deepEqual(failing(r),['逐字声明与指定短句']);
 for(const extra of [{id:randomUUID()},{proof:'SJ-SAMPLE003901'},{bodyHash:'1'.repeat(64)},{engine:413},
     {before:d.before.slice(1)},{after:[{label:'逐字声明与指定短句',status:'pass',note:'test'}]},{after:[]},{after:d.after.slice(0,1)}]){
   assert.deepEqual(await reviewFile(p,{...d,...extra}),{unavailable:true});
 }
 assert.deepEqual(await reviewFile({...p,reportSha256:'2'.repeat(64)},d),{unavailable:true});
 assert.equal(inventoryReview({...p,audit:{...audit,engine:412}},q,bad.answer),undefined);
 assert.equal(inventoryReview({...p,audit:{...audit,version:40}},q,bad.answer),undefined);
 assert.deepEqual(audit,p.audit);
});
