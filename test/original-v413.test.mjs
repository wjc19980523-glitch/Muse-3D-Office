// No live orders or model calls. Exercise the real sealed packet readers on both ends.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {makeKeys,connect,pickupKeys,sealDelivery,openDelivery,openPickup,delivery413 as api,renderDelivery,platformReceipt43} from '../relay/public/secure.mjs';

const text='# 样本\n😀 青布  130 卷，入库＋9。\n低报 2 卷。';
const files=[{name:'01GPT.md',content:'草稿 128 卷。'},{name:'02原表.txt',content:'甲\r\n乙\r\n丙'},
  {name:'03Codex.txt',content:'\uFEFFe\u0301\n青布 青布\n'},{name:'04WorkBuddy.md',content:text+'\n'}];
async function fixture(body=text,inputs=files,modern=''){
 const id=randomUUID(),pair=randomUUID(),cli=await makeKeys(),win=await makeKeys(),token='ABCDEFGHJKMNPQRSTVWXYZ2345';
 const session=await connect(cli.privateKey,win.publicKey,cli.publicKey,pair);
 const out=await connect(win.privateKey,win.publicKey,cli.publicKey,pair,'worker');
 const proof='SJ-SAMPLE003900';
 const audit={version:41,checks:[]};
 let expected;
 if(modern){
   audit.record={version:43,at:Date.now()-2000,end:Date.now(),parent:''};
   audit.checks.push({label:'答复正文',status:modern,note:'以本机结果为准'});
   audit.engine=412;
   const meta=(name,s)=>({name,sha256:createHash('sha256').update(s).digest('hex'),size:Buffer.byteLength(s)});
   const signed=await platformReceipt43({id,proof,primary:meta('结果原文.txt',body),files:inputs.map(f=>meta(f.name,f.content)),audit});
   expected=signed.sha256;
   await assert.rejects(sealDelivery(out,await pickupKeys(token,'encrypt'),pair,id,proof,body,inputs,audit,'0'.repeat(64)));
 }
 const packet=await sealDelivery(out,await pickupKeys(token,'encrypt'),pair,id,proof,body,inputs,audit,expected);
 const p=await openDelivery(session,id,packet.packet,packet.wrapped,proof,body,'模拟问题'),owner=await openPickup(await pickupKeys(token),pair,id,packet.packet,packet.ownerBox);
 const list=api.sources(p),other=api.sources(owner),file=api.defaultSource(list),zip=api.zip(p,list);
 return {p,list,other,file,zip,owner};
}
test('4.1.3 原始文件、无末尾换行正文、其他员工稿、验收回执单独核对',async()=>{
 const {list,other,file}=await fixture();
 assert.deepEqual(list,other);assert.equal(file.name,'04WorkBuddy.md');
 assert.equal(file.text,text+'\n');assert.equal(list.find(f=>f.key==='body').text,text);
 assert.equal(api.compose(file,'full',text).valid,false);
 assert.match(api.compose(file,'full',text).note,/第 3 行/);
 assert.equal(api.compose(file,'quote',text).mode,'quote');
 assert.equal(api.compose(file,'quote',files[0].content).valid,false);
 for(const s of [file,list[0],list[2],list.at(-1),list.at(-2)]){
   const a=api.compose(s,'full',s.text);assert.ok(a.valid,s.name);
   const b=api.verify(other,a.message);assert.ok(b.valid);assert.equal(b.segment,s.text);assert.equal(b.mode,'full');
   assert.equal(api.verify(other,a.message+' ').valid,false);
 }
 assert.equal(api.compose(list[1],'full','甲\n乙\n丙').valid,false);
 assert.equal(api.compose(list[1],'full',list[1].text).valid,false);
 assert.ok(api.compose(list[1],'quote','乙').valid);
 assert.equal(api.compose(list[2],'quote','é').valid,false);
 assert.equal(api.compose(list[2],'full',list[2].text.slice(1)).valid,false);
});
test('4.1.3 拒绝改写、拼接、半角符号、归一化、零宽字、拆段和擅改来源',async()=>{
 const {list,other,file}=await fixture(),good='青布  130 卷，入库＋9。';
 const a=api.compose(file,'quote',good);assert.ok(a.valid);assert.equal(a.segment,good);
 assert.match(a.where,/第 2 行第 3 列/);
 assert.equal(api.verify(other,a.message).segment,good);
 for(const mistake of ['青布 130 卷，入库＋9。','青布  130 卷，入库+9。','青布  130 卷,入库＋9。','青布  131 卷，入库＋9。','青布  130 卷…低报 2 卷。','青布  130 卷，入库＋9。 ','青布  130 卷，入库＋9！','青布  130 卷，入库＋9。\r\n','青布\u200B  130 卷，入库＋9。','😀 青布  130 卷，入库＋9。低报 2 卷。','\u200B','\t \n','\ud83d','']){
   assert.equal(api.compose(file,'quote',mistake).valid,false,mistake);
   assert.equal(api.verify(other,a.message.replace(good,mistake)).valid,false);
 }
 for(const s of [a.message.replace('逐字引文','完整原文'),a.message.replace('第 2','第 1'),a.message.replace(file.sha256,'0'.repeat(64)),
    a.message.replace('file4','file1'),a.message.replace(file.id,randomUUID()),a.message.replace('04WorkBuddy','03Codex'),
    a.message.replace('【核对】','【出处】'),'导语\n'+a.message,a.message+'\n',a.message+a.message,a.message.split('\n').slice(0,-1).join('\n')]){
    assert.equal(api.verify(other,s).valid,false);
 }
 const again=await fixture();assert.equal(api.verify(again.list,a.message).valid,false);
 assert.equal(api.compose(file,'quote',good,1).valid,false);
 const repeat=api.compose(list[2],'quote','青布',7);assert.ok(repeat.valid);assert.match(repeat.where,/第 2 行第 4 列/);
 assert.ok(api.verify(other,repeat.message).valid);
});
test('4.1.3 摘要强制标签且不接受引号、嵌套来源、仿造原文和已经发送的声明',async()=>{
 const {list,file}=await fixture();const a=api.compose(file,'summary','青布有一百三十卷。');
 assert.equal(a.message,'【摘要】\n青布有一百三十卷。');assert.equal(api.verify(list,a.message).valid,false);
 for(const s of ['原文如下','「青布130」','“青布”','"引号"','＂改写＂','『声称』','【核对】','这是原  文','已经逐字比对','原\u200B文','> 未核实','已附文件','已经附上','verbatim','改成了\'这一句\'','\u0010文字','\n','【逐字引文】'])assert.equal(api.compose(file,'summary',s).valid,false,s);
 assert.equal(api.compose(file,'not-allowed','青布').valid,false);
});
test('4.1.3 两端 ZIP 字节相同，下载件按内容校验，同名改字和跨单包被拒绝',async()=>{
 const {p,list,other,owner,zip}=await fixture();
 assert.deepEqual(zip,api.zip(owner,other));
 const fake=(data,name)=>new File([data],name);
 for(const f of [...list,zip]){
   assert.ok((await api.checkFile(list,zip,fake(f.bytes,f.name))).valid);
   assert.match((await api.checkFile(list,zip,fake(f.bytes,'另存.txt'))).note,/文件名有变化/);
   const tampered=f.bytes.slice();tampered[0]^=1;
   assert.equal((await api.checkFile(list,zip,fake(tampered,f.name))).valid,false);
 }
 assert.equal((await api.checkFile(list,zip,fake(list[0].bytes,list[3].name))).valid,false,'初稿改名为终稿仍不通过');
 assert.equal((await api.checkFile(list,zip,{size:99999999,arrayBuffer:()=>assert.fail('不应读取过大文件')})).valid,false);
 assert.throws(()=>api.zip(p,[...list,list[0]]));
 assert.throws(()=>api.zip(p,[{...list[0],path:'成果/../伪造.md'}]));
 assert.throws(()=>api.zip(p,[{...list[0],id:randomUUID()}]));
 assert.equal((await api.checkFile(list,zip,fake((await fixture()).zip.bytes,'同名.zip'))).valid,false);
 for(const f of list)assert.equal(createHash('sha256').update(f.bytes).digest('hex'),f.sha256);
});
test('4.1.3 无附件的旧任务以原始正文 TXT 为默认文件，保留换行且不误当校验报告',async()=>{
 const {list,file,other}=await fixture('  仅正文 😀\n',[]);
 assert.equal(list.length,2);assert.equal(file.key,'body');
 assert.equal(api.compose(file,'full',file.text.trim()).valid,false);
 assert.ok(api.verify(other,api.compose(file,'full',file.text).message).valid);
});

class Node {
 constructor(tag){this.tag=tag;this.kids=[];this.dataset={};this.value='';this.textContent=''}
 append(...xs){this.kids.push(...xs)}
 replaceChildren(...xs){this.kids=[...xs]}
 remove(){this.isConnected=false}
 setAttribute(name,value){this[name]=value}
 focus(){}
 *all(){for(const x of this.kids){yield x;yield* x.all()}}
 querySelectorAll(){return [...this.all()].filter(n=>n.tag==='textarea'||n.tag==='input')}
}
function fakeDOM(t){
 const writes=[],host=new Node('div'),browser={clipboard:{writeText:async str=>{writes.push(str)}}};
 for(const [name,value] of Object.entries({document:{createElement:t=>new Node(t)},location:{origin:'https://local.invalid'},navigator:browser})){
   const prev=Object.getOwnPropertyDescriptor(globalThis,name);
   Object.defineProperty(globalThis,name,{value,configurable:true});
   t.after(()=>{if(prev)Object.defineProperty(globalThis,name,prev);else delete globalThis[name]});
 }
 const el=label=>[...host.all()].find(n=>n['aria-label']===label)??[...host.all()].find(n=>n.textContent===label);
 const input=(node,value)=>{node.value=value;node.oninput()};
 const select=(node,value)=>{node.value=value;node.onchange()};
 return {writes,host,browser,el,input,select};
}
test('4.3 转交要求本单预览、核验、两个文件，预览单字被替换立即失效，自动短报可在本人端逐字复核',async t=>{
 const {p,other,list,zip,owner}=await fixture(text,files,'pass'),{writes,host,el}=fakeDOM(t);
 assert.deepEqual(api.zip(owner,other).bytes,zip.bytes);
 const r=list.find(f=>f.key==='receipt');
 assert.ok(r.text.includes(p.id)&&!r.text.includes('青布'));
 assert.equal(api.compose(r,'summary','库存概述').valid,false);
 for(const s of ['回归通过','阶段测试全部完成','结果摘要原文','本单已写回','模型最高','耗时约4秒','任 务 号','ＳＪ-TEST12345678','已读时间 23:26'])assert.ok(!api.compose(list[0],'summary',s).valid,s);
 assert.equal(api.compose(list[0],'summary','此次需核对库存').valid,true);
 let gate;
 const close=renderDelivery(host,p,{paired:true,gate:fn=>gate=fn});
 assert.match(gate(),/平台核验单/);el('核对本单核验单').onclick();assert.match(gate(),/ZIP/);
 el('下载原件包 ZIP').onclick();assert.match(gate(),/TXT/);
 el('下载核验单 TXT').onclick();assert.equal(gate(),'');
 await el('复制核验短报').onclick();
 const card=writes.at(-1);
 assert.equal(api.verify(other,card).valid,true);
 assert.match(card,/首次检查  1 \/ 1/);
 assert.equal(api.verify(other,card.replace('首次检查','首次核对')).valid,false);
 assert.equal(api.verify((await fixture(text,files,'pass')).list,card).valid,false);
 const short=el('平台短报，带首尾标记'),orig=short.textContent;
 short.textContent+=' ';assert.ok(gate());await el('复制核验短报').onclick();assert.equal(writes.length,1);
 short.textContent=orig;el('核对本单核验单').onclick();assert.equal(gate(),'');
 const preview=el('只读平台核验单');preview.textContent=preview.textContent.replace('本机回执码','本机凭证码');
 assert.ok(gate());await el('复制带标记的核验单').onclick();assert.equal(writes.length,1);
 close();assert.ok(gate());assert.equal(preview.textContent,'');assert.equal(short.textContent,'');
});
test('4.3 明确失败的规则无法用取件链接和下载放行',async t=>{
 const {p}=await fixture(text,files,'fail'),{host,el}=fakeDOM(t);
 let gate;
 const close=renderDelivery(host,p,{paired:true,gate:fn=>gate=fn});
 el('核对本单核验单').onclick();el('下载核验单 TXT').onclick();el('下载原件包 ZIP').onclick();
 await el('复制本人取件链接').onclick();assert.match(gate(),/未通过/);close();
});
test('4.3 取件端只能查看与逐字复核，不能代替配对端确认',async t=>{
 const {owner}=await fixture(text,files,'pass'),{host,el}=fakeDOM(t);
 const close=renderDelivery(host,owner);
 assert.ok(el('只读平台核验单')&&el('下载核验单 TXT'));assert.ok(!el('核对本单核验单')&&!el('复制核验短报'));
 close();
});
test('4.1.3 配对端必须复查最终消息，改写或切换到其他来源后失效，禁止绕过禁用按钮',async t=>{
 const {p,other}=await fixture(),{writes,host,el,input,select}=fakeDOM(t);
 let gate;
 const close=renderDelivery(host,p,{paired:true,gate:fn=>gate=fn});
 assert.match(gate(),/下载/);
 el('下载原件包 ZIP').onclick();assert.equal(gate(),'');
 const fileInput=el('选择要核对的本地文件'),final=api.defaultSource(other);
 fileInput.files=[new File(['错误文件'],final.name)];await fileInput.onchange();assert.match(gate(),/不一致/);
 fileInput.files=[new File([final.bytes],final.name)];await fileInput.onchange();assert.equal(gate(),'');
 const mode=el('转交方式'),candidate=el('准备转交的文字'),verify=el('待核对的整条转交文字');
 select(mode,'quote');assert.ok(gate());
 const copy=el('复制已核对引文');input(candidate,'入库+9。');assert.equal(copy.disabled,true);
 await copy.onclick();assert.equal(writes.length,0);assert.ok(gate());
 input(candidate,'入库＋9。');assert.equal(copy.disabled,false);
 await copy.onclick();assert.equal(writes.length,1);assert.ok(gate());
 const card=writes[0];assert.equal(api.verify(other,card).segment,'入库＋9。');
 input(verify,card.replace('9','8'));assert.ok(gate());
 input(verify,card);assert.equal(gate(),'');
 candidate.value='私改但没触发输入事件';assert.ok(gate());await copy.onclick();assert.equal(writes.length,1);
 input(candidate,'入库＋9。');await copy.onclick();input(verify,writes.at(-1));assert.equal(gate(),'');
 select(el('核对来源'),'file1');assert.equal(candidate.value,'');assert.equal(verify.value,'');assert.ok(gate());
 input(candidate,'草稿内容摘要');el('改为摘要').onclick();assert.equal(mode.value,'summary');
 await el('复制摘要').onclick();assert.equal(writes.at(-1),'【摘要】\n草稿内容摘要');assert.equal(gate(),'');
 input(candidate,'「伪造的摘要」');assert.ok(gate());await el('复制摘要').onclick();assert.equal(writes.length,3);
 select(mode,'full');el('载入来源全文').onclick();await el('复制已核对全文').onclick();
 assert.equal(api.verify(other,writes.at(-1)).segment,files[0].content);
 input(verify,writes.at(-1));assert.equal(gate(),'');
 const link=el('复制本人取件链接');await link.onclick();
 assert.equal(writes.at(-1),'https://local.invalid/#pickup/'+p.id);
 const n=writes.length;close();assert.ok(gate());await link.onclick();await copy.onclick();
 assert.equal(writes.length,n);assert.equal(candidate.value,'');assert.equal(verify.value,'');
});
test('4.1.3 复制失败、异步晚到、切单时不放行，未解密的拼装对象无法渲染',async t=>{
 const {p}=await fixture(),{host,browser,el,select,input}=fakeDOM(t);
 assert.throws(()=>renderDelivery(host,{...p}));
 let gate,unlock;
 const close=renderDelivery(host,p,{paired:true,gate:g=>gate=g});
 el('下载原件包 ZIP').onclick();select(el('转交方式'),'quote');
 const text=el('准备转交的文字'),copy=el('复制已核对引文');input(text,'入库＋9。');
 browser.clipboard.writeText=()=>new Promise(res=>unlock=res);
 const work=copy.onclick();input(text,'改写');unlock();await work;
 assert.ok(gate());assert.equal(copy.disabled,true);
 browser.clipboard.writeText=async()=>{throw Error()};
 input(text,'入库＋9。');await copy.onclick();assert.ok(gate());
 close();assert.ok(gate());
});
test('4.1.3 选中重复语段保留真实行号，混用 CRLF 和 LF 的文段不会误匹配到另一行',async t=>{
 const sample='甲\n乙\n😀\r\n甲\r\n乙';
 const {p}=await fixture(sample,[{name:'来源.md',content:sample}]);
 const {host,el,select}=fakeDOM(t),close=renderDelivery(host,p,{paired:true});
 select(el('转交方式'),'quote');
 const read=el('来源原文，只读'),use=el('采用选中文字'),copy=el('复制已核对引文');
 read.value=sample.replaceAll('\r\n','\n');
 read.selectionStart=read.value.lastIndexOf('甲');read.selectionEnd=read.value.length;use.onclick();
 assert.equal(copy.disabled,true);
 read.selectionStart=read.value.lastIndexOf('乙');use.onclick();
 assert.equal(copy.disabled,false);
 assert.ok([...host.all()].some(x=>x.textContent.includes('第 5 行第 1 列起')));
 close();
});
test('4.1.3 本人取件页有整条文字和字节核对，无替 Muse 派单或确认入口',async t=>{
 const {owner,file}=await fixture(),{host,el,input}=fakeDOM(t);
 const close=renderDelivery(host,owner);
 for(const k of ['转交方式','确认收到','发送任务','复制已核对引文','复制本人取件链接'])assert.equal(el(k),undefined);
 const card=api.compose(file,'quote','低报 2 卷。').message;
 input(el('待核对的整条转交文字'),card);assert.ok([...host.all()].some(x=>x.textContent.startsWith('引文逐字一致')));
 input(el('待核对的整条转交文字'),card.replace('低报','高报'));assert.ok([...host.all()].some(x=>x.textContent.includes('未通过逐字')));
 const choose=el('选择要核对的本地文件');
 choose.files=[new File([file.bytes],file.name)];await choose.onchange();
 assert.ok([...host.all()].some(x=>x.textContent.includes('逐字节一致')));
 choose.files=[new File(['bad'],file.name)];await choose.onchange();
 assert.ok(![...host.all()].some(x=>x.textContent.includes('逐字节一致')));
 close();
});

test('4.1.4 按原件行号取文，重复行、表情、首尾空白和 CRLF 位置可复核',async()=>{
 const {list,other,file}=await fixture();
 const r=api.byLine(file,'2');assert.equal(r.segment,'😀 青布  130 卷，入库＋9。');assert.match(r.where,/第 2 行第 1 列/);
 assert.equal(api.verify(other,r.message).valid,true);
 const range=api.byLine(file,' 2 - 3 ');assert.equal(range.segment,r.segment+'\n低报 2 卷。');
 for(const spec of ['','-1','0','2-1','4','3-5','1-3,6','1.2','1--2','2e0',null,2])assert.equal(api.byLine(file,spec).valid,false);
 assert.equal(api.byLine(list[1],'2').segment,'乙');assert.equal(api.byLine(list[1],'2-3').valid,false);
 assert.equal(api.byLine(list[1],'3').from,6);
 const repeated=await fixture('  顺序😀\r\n  甲  \r同一句\n\n同一句',[]);
 const chosen=api.byLine(repeated.file,'5');
 assert.equal(chosen.segment,'同一句');assert.match(chosen.where,/第 5 行第 1 列/);
 assert.equal(api.verify(repeated.other,chosen.message).valid,true);
 assert.equal(api.byLine(repeated.file,'2').segment,'  甲  ');assert.equal(api.byLine(repeated.file,'4').valid,false);
});
test('4.1.4 试改只替换所选正文内唯一的词，原有标记完整保留，拒绝无效试验',async()=>{
 const {file,list,zip,p}=await fixture(),record=api.compose(file,'full',file.text);
 for(const [word,change] of [['低报','高报'],['低报','少报数量'],['低报','$&'],['低报','😀'],['青布','青🧵']]){
   const trial=api.trial(record,word,change);
   assert.equal(trial.valid,true);
   assert.equal(trial.message,record.message.replace(word,()=>change));
   assert.equal(api.verify(list,trial.message).valid,false);
   assert.equal(record.message.split('\n').at(-1),trial.message.split('\n').at(-1));
 }
 const many=api.compose({...file,text:'甲甲甲'},'quote','甲甲甲');
 assert.equal(api.trial(many,'甲甲','乙').valid,false);
 assert.equal(api.trial(api.compose(file,'summary','说明'),'说','改').valid,false);
 for(const [from,to] of [['','少报'],['低报','低报'],['低报',''],['核对','改'],['低报','\n'],['  ',' '],['04WorkBuddy.md','新名'],[file.sha256,'新摘要'],['低报','长'.repeat(101)]]){
   assert.equal(api.trial(record,from,to).valid,false);
 }
 assert.equal(api.verify(list,record.message).valid,true);
 assert.deepEqual(api.zip(p,list),zip);
});
test('4.1.4 免粘贴完成预览、试改拦截和恢复，不读取剪贴板、不重写原件',async t=>{
 const sample=Array.from({length:41},(_,i)=>'模拟行 '+(i+1)).concat('4. 模拟核算：属于少报5卷。').join('\n');
 const {p,file,other,zip,list}=await fixture(sample,[{name:'04WorkBuddy.md',content:sample+'\n'}]);
 const {host,browser,writes,el,input,select}=fakeDOM(t);
 let gate,reads=0;browser.clipboard.readText=async()=>{reads++;throw Error('deny')};
 const close=renderDelivery(host,p,{paired:true,gate:fn=>gate=fn});
 el('下载原件包 ZIP').onclick();select(el('转交方式'),'quote');
 input(el('引用行号'),'42');el('按行号选取').onclick();
 const preview=el('完整消息预览'),field=el('待核对的整条转交文字'),exact=api.byLine(file,'42');
 assert.equal(el('准备转交的文字').value,exact.segment);assert.equal(preview.textContent,exact.message);
 assert.ok(gate());await el('复制已核对引文').onclick();assert.ok(gate());assert.deepEqual(writes,[exact.message]);
 el('填入复查框').onclick();assert.equal(field.value,writes[0]);assert.equal(gate(),'');
 const from=el('原词'),to=el('替换为');input(from,'少报');input(to,'低报');el('试改并复查').onclick();
 assert.equal(field.value,exact.message.replace('少报','低报'));assert.equal(preview.textContent,exact.message);
 assert.equal(api.verify(other,field.value).valid,false);assert.ok(gate());
 assert.ok([...host.all()].some(n=>n.textContent.includes('首处差异')));
 el('恢复原句并复查').onclick();assert.equal(field.value,exact.message);assert.equal(gate(),'');
 assert.ok([...host.all()].some(n=>/试改已拦截，恢复后逐字一致。试改时首处差异在第 2 行第 [0-9]+ 列/.test(n.textContent)));
 input(from,'没有这个词');el('试改并复查').onclick();
 assert.equal(field.value,'');assert.ok(gate());
 assert.ok(![...host.all()].some(n=>n.textContent.includes('引文逐字一致')||n.textContent.includes('试改已拦截')));
 el('恢复原句并复查').onclick();assert.equal(gate(),'');
 assert.ok(![...host.all()].some(n=>n.textContent.includes('试改已拦截')));
 assert.deepEqual(writes,[exact.message]);assert.equal(reads,0);assert.deepEqual(api.zip(p,list),zip);
 input(el('引用行号'),'123');el('按行号选取').onclick();assert.equal(preview.textContent,'');assert.equal(field.value,'');
 assert.ok(gate());assert.equal(el('复制已核对引文').disabled,true);
 close();assert.equal(from.value,'');assert.equal(to.value,'');assert.equal(preview.textContent,'');
});
test('4.1.4 禁用剪贴板仍可核对预览，不能声称已复制或绕过收件',async t=>{
 const {p,other}=await fixture(),{host,el,browser,select,input}=fakeDOM(t);
 delete browser.clipboard;let gate;
 const close=renderDelivery(host,p,{paired:true,gate:fn=>gate=fn});
 el('下载原件包 ZIP').onclick();select(el('转交方式'),'full');el('载入来源全文').onclick();
 await el('复制已核对全文').onclick();
 assert.ok([...host.all()].some(n=>n.textContent.includes('无法复制')));
 const field=el('待核对的整条转交文字');el('填入复查框').onclick();
 assert.equal(api.verify(other,field.value).valid,true);assert.ok(gate());
 input(el('原词'),'低报');input(el('替换为'),'高报');el('试改并复查').onclick();
 assert.equal(api.verify(other,field.value).valid,false);el('恢复全文并复查').onclick();
 assert.equal(api.verify(other,field.value).valid,true);assert.ok(gate());
 assert.ok(![...host.all()].some(n=>n.textContent.includes('已复制')));
 select(el('转交方式'),'files');assert.equal(gate(),'');close();
});
test('4.1.4 预览或拟发文字被改、来源切换、已关闭和不同的有效标记均不可替代本次核对',async t=>{
 const {p,file}=await fixture(),{host,writes,el,input,select}=fakeDOM(t);
 let gate;const close=renderDelivery(host,p,{paired:true,gate:fn=>gate=fn});
 el('下载原件包 ZIP').onclick();select(el('转交方式'),'quote');
 const draft=el('准备转交的文字'),field=el('待核对的整条转交文字'),preview=el('完整消息预览'),fill=el('填入复查框');
 input(draft,'低报 2 卷。');await el('复制已核对引文').onclick();fill.onclick();assert.equal(gate(),'');
 input(field,api.byLine(file,'2').message);assert.ok(gate());
 assert.ok([...host.all()].some(n=>n.textContent.includes('当前转交预览不同')));
 fill.onclick();preview.textContent+='多一个字';assert.ok(gate());fill.onclick();assert.equal(field.value,'');
 input(draft,'低报 2 卷。');draft.value='别的内容';fill.onclick();assert.equal(field.value,'');
 assert.ok(gate());input(draft,'低报 2 卷。');select(el('核对来源'),'file1');
 assert.equal(preview.textContent,'');assert.equal(field.value,'');fill.onclick();assert.equal(field.value,'');
 input(draft,'草稿 128 卷。');fill.onclick();assert.ok(field.value.includes('/file1/'));assert.ok(gate());
 select(el('转交方式'),'summary');input(draft,'概括');assert.equal(preview.textContent,'【摘要】\n概括');
 assert.equal(fill.hidden,true);assert.equal(field.value,'');assert.ok(gate());
 close();fill.onclick();assert.equal(field.value,'');assert.equal(writes.length,1);
});
test('4.1.4 本人端核实实际收到的消息，不可用原件自动填入冒充已收件',async t=>{
 const {owner,zip}=await fixture(),{host,el}=fakeDOM(t),close=renderDelivery(host,owner);
 for(const name of ['完整消息预览','填入复查框','试改文字','试改并复查','恢复原句并复查','恢复全文并复查','按行号选取'])assert.equal(el(name),undefined,name);
 assert.equal(el('待核对的整条转交文字').value,'');
 assert.ok([...host.all()].some(n=>n.textContent.includes(zip.size.toLocaleString('zh-CN')+' 字节')));close();
});

