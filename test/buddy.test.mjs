// In-memory relay and isolated Windows data. Injected service, no live tokens or endpoint.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,readFileSync,writeFileSync,linkSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {buddyClient,buddyFiles,readReply,trialText,trialFiles,verifiedTrial} from '../worker/buddy.mjs';
import {runner} from '../worker/dispatch.mjs';
import {store} from '../worker/store.mjs';
import {createStore} from '../relay/round.mjs';
import {makeKeys,connect} from '../relay/public/secure.mjs';

const doc='棉布 102 卷\n麻布 45 卷\n合计 147 卷';
const reply=(proof,body=doc)=>({role:'assistant',msg_type:'text',message_id:'answer',content:[proof+'\n'+body+'\nEND-'+proof],attachments:[]});
function folder(t,close=()=>{}){
 const root=mkdtempSync(join(tmpdir(),'SJ-WB-'));
 t.after(()=>{close();rmSync(root,{force:true,recursive:true,maxRetries:3})});
 for(const name of ['资料','成果','WorkBuddy资料'])mkdirSync(join(root,name));
 writeFileSync(join(root,'资料','隔离.txt'),'不能给 WorkBuddy 的资料');
 return root;
}
async function fixture(t){
 const root=folder(t,()=>{db.close();relay.close()}),db=await store(root),relay=createStore(':memory:');
 const pairId=randomUUID(),{publicKey:clientKey,privateKey}=await makeKeys();
 const grant={pairId,clientKey,until:Date.now()+86400000};
 let cookie,proof='';
 const seen={mode:'test',calls:0,measure:0,infer:0,posted:[],online:true,bad:'',accountKey:'testacct'};
 const visit=(op='state',body={})=>{const next=randomUUID();const r=relay.browser(op,body,cookie,next);if(r.renew)cookie=next;return r.state};
 const send=(op,body)=>relay.worker(op,{...body,workerKey:db.publicKey,...(op==='poll'?{workbuddy:seen.mode==='test'?'test':'ready'}:{})});
 send('poll',{ready:true});
 const client=await connect(privateKey,visit().workerKey,clientKey,pairId);
 visit('pair',{pairId,clientKey});send('approve',{pairId,clientKey});visit();
 const auth=async()=>({configState:()=>seen.config===false?'setup':'configured',credentials:async()=>seen.config===false?null:{accountKey:seen.accountKey,mode:seen.mode,token:'test'}});
 const api=async(token,method,path,signal,content)=>{
   assert.equal(token,'test');seen.calls++;
   if(path==='')return {online:seen.online};
   if(method==='POST'){
     assert.equal(path,'/message');seen.posted.push(content);
     proof=content.match(/SJ-[A-Z0-9]{12}/)[0];
     if(seen.bad==='timeout')throw Error();
     return {message_id:'sim-1'}
   }
   assert.equal(path,'/message?message_id=sim-1');
   if(seen.bad==='mixed')return {messages:[{role:'user'},reply(proof)]};
   if(seen.bad==='permission')return {messages:[{role:'assistant',msg_type:'permission'}]};
   if(seen.bad==='nothing')return {messages:[]};
   if(seen.bad==='foreign')return {messages:[reply('SJ-XXXXXXXXXXXX')]};
   return {messages:[reply(proof,seen.bad==='wrong'?doc.replace('147','184'):undefined)]};
 };
 const buddy=buddyClient(root,db,{api,auth,wait:async()=>{}});
 const flow=runner({root,db,send,buddy,measure:async()=>{seen.measure++;throw Error()},infer:async()=>{seen.infer++;throw Error()}});
 const sig=new AbortController().signal;
 async function run(text=trialText,parent='',target='workbuddy',inner=target){
   send('poll',{ready:true});
   const id=randomUUID(),body={text,parent,at:Date.now(),...(inner?{target:inner}:{})};
   const box=await client.seal('request',id,body);
   const packet={id,pairId,box,...(target?{target}:{})};
   visit('submit',packet);visit('submit',packet);
   const {claim}=send('claim',{pairId});assert.equal(claim.id,id);
   await Promise.all([flow.execute(claim,grant,sig),flow.execute(claim,grant,sig)]);
   const detail=visit('read',{id}).detail;
   const result=await client.open('result',id,detail.result);
   assert.equal(db.count(Date.now()),0);assert.equal(seen.measure,0);assert.equal(seen.infer,0);
   assert.equal(send('claim',{pairId}).claim,undefined);
   return {j:db.job(id),result,detail,packet};
 }
 return {root,db,run,seen,grant,flow,visit,send};
}
test('模拟文件验收 · 真实双端加密、一次调用、只读原件、回执落盘、已读同步',async t=>{
 const {run,root,seen,db,grant,flow,visit,send}=await fixture(t);
 writeFileSync(join(root,'WorkBuddy资料','私人.txt'),'测试不读取现有资料');
 const {j,result,detail,packet}=await run();
 assert.equal(j.status,'done');assert.equal(j.target,'workbuddy');assert.equal(detail.target,j.target);
 assert.equal(result.text,doc);assert.equal(result.proof,j.proof);assert.match(j.proof,/^SJ-[A-Z0-9]{12}$/);
 assert.equal(result.files[0],join(root,'成果',j.id,'文件','WorkBuddy模拟验收.md'));
 assert.equal(readFileSync(result.files[0],'utf8'),doc+'\n');
 assert.equal(seen.posted.length,1);assert.doesNotMatch(seen.posted[0],/测试不读取|不能给/);
 assert.ok(seen.posted[0].includes('模拟库存.csv'));assert.equal(db.countBuddy(Date.now()),1);
 visit('submit',packet);visit('ack',{id:j.id});assert.equal(flow.syncAcknowledgements(grant,send('poll',{ready:true})),1);
 assert.equal(db.job(j.id).ackAt,Date.parse(visit().jobs[0].ackAt));
 assert.equal((await run()).j.status,'failed');assert.equal(seen.posted.length,1);
});
test('正式模式只读独立目录，追问同员工，隔离 Codex，拒绝账户切换，超过五次可继续',async t=>{
 const {run,root,seen,db}=await fixture(t);seen.mode='enabled';
 for(const f of trialFiles())writeFileSync(join(root,'WorkBuddy资料',f.name),f.content);
 const a=await run('按文件汇总库存');assert.equal(a.j.status,'done');
 const b=await run('接着汇总',a.j.id);assert.equal(b.j.status,'done');
 assert.match(seen.posted[1],/按文件汇总库存/);assert.doesNotMatch(seen.posted[1],/不能给/);
 assert.equal((await run('追问',a.j.id,'')).j.status,'failed');
 seen.accountKey='other';assert.equal((await run('跨账号',a.j.id)).j.status,'failed');
 seen.accountKey='testacct';
 for(let i=0;i<3;i++)assert.equal((await run('整理文件')).j.status,'done');
 assert.equal((await run('第六次')).j.status,'done');assert.equal(db.countBuddy(Date.now()),6);
 assert.equal(seen.posted.length,6);
 for(const f of trialFiles())assert.equal(readFileSync(join(root,'WorkBuddy资料',f.name),'utf8'),f.content);
});
test('未授权、离线、目标被替换、标记冲突及测试模式提交其他文字均不调用',async t=>{
 const {run,seen}=await fixture(t);
 seen.config=false;assert.equal((await run()).j.status,'failed');
 seen.config=true;seen.online=false;assert.equal((await run()).j.status,'failed');seen.online=true;
 for(const [q,o,i] of [['请改文件','workbuddy','workbuddy'],['【项目 hello】开发','workbuddy','workbuddy'],['【WorkBuddy】汇总','',''],['汇总','workbuddy',''],['汇总','','workbuddy']])
   assert.equal((await run(q,'',o,i)).j.status,'failed');
 assert.equal(seen.posted.length,0)
});
for(const bad of ['mixed','permission','nothing','timeout','foreign','wrong']){
 test('结果待核对且不重发 · '+bad,async t=>{
   const {run,seen,db}=await fixture(t);seen.bad=bad;
   const {j,result}=await run();
   assert.equal(j.status,'uncertain');assert.equal(seen.posted.length,1);assert.equal(j.proof,undefined);
   assert.equal(db.countBuddy(Date.now()),1);assert.doesNotMatch(result.text,/棉布|184|147|SJ-/);
 });
}
test('只处理可核实的单一答复，禁止无关回复、敏感内容及重复结果',()=>{
 const key='SJ-000000000000';assert.equal(readReply([reply(key)],key),doc);
 assert.throws(()=>readReply([reply(key),reply(key)],key));assert.throws(()=>readReply([reply(key,'password = abcde1234567890')],key));
});
test('实测格式回归 · 仅容许表尾校验标记自身，不接受其他内容与矛盾数字',()=>{
 const key='SJ-000000000000',row=reply(key);
 row.content=[key+'\n| 面料 | 期末 |\n|---|---|\n| 棉布 | 102 卷 |\n| 麻布 | 45 卷 |\n| 合计 | 147 卷 |\n| END-'+key+' | |'];
 assert.equal(verifiedTrial(readReply([row],key)),true);
 assert.equal(verifiedTrial(doc+' 999'),false);assert.equal(verifiedTrial(doc.replace('45','-45')),false);
 row.content[0]+='额外信息';assert.equal(readReply([row],key),undefined)
});
test('拒绝凭据、硬链接与假冒的 Word 文件',t=>{
 const root=folder(t),p=join(root,'WorkBuddy资料','secret.txt');
 writeFileSync(p,'password = abcde1234567890');assert.throws(()=>buddyFiles(root));rmSync(p);
 linkSync(join(root,'资料','隔离.txt'),p);assert.throws(()=>buddyFiles(root));rmSync(p);
 writeFileSync(p+'.docx','假冒');assert.throws(()=>buddyFiles(root))
});
test('本机离线提取小型 Word 和 Excel 样本，拒绝公式', {skip:process.platform!=='win32'},t=>{
 const root=folder(t);
 const r=spawnSync(join(process.env.LOCALAPPDATA,'Programs','Python','Python312','python.exe'),['-I','-S','-c',[
   'import zipfile',
   'x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
   'w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
   'with zipfile.ZipFile("memo.docx","w") as z:z.writestr("word/document.xml",f\'<document xmlns="{w}"><body><p><r><t>Test memo</t></r></p></body></document>\')',
   'for fn,formula in [("orders.xlsx",""),("bad.xlsx","<f>1+1</f>")]:',
   ' with zipfile.ZipFile(fn,"w") as z:',
   '  z.writestr("xl/workbook.xml",f\'<workbook xmlns="{x}"><sheets><sheet name="Orders"/></sheets></workbook>\')',
   '  z.writestr("xl/worksheets/sheet1.xml",f\'<worksheet xmlns="{x}"><sheetData><row><c r="A1">{formula}<v>102</v></c></row></sheetData></worksheet>\')'
 ].join('\n')],{cwd:join(root,'WorkBuddy资料'),windowsHide:true});
 assert.equal(r.status,0);assert.throws(()=>buddyFiles(root));rmSync(join(root,'WorkBuddy资料','bad.xlsx'));
 assert.deepEqual(buddyFiles(root).map(f=>f.content),['Test memo','A1=102']);
});
