import {writeFileSync,readFileSync,readdirSync,realpathSync,lstatSync,mkdirSync,mkdtempSync,renameSync,rmSync,openSync,closeSync,readSync,fstatSync,constants} from 'node:fs';
import {basename,dirname,join,resolve} from 'node:path';
import {timeCN,employeeLabel} from './store.mjs';
import {validFileName,safeText,validId} from './execution.mjs';
import {auditJob} from './audit.mjs';
const check=x=>{if(!x)throw Error('文件校验未通过')};
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const sameNode=(a,b)=>check(a.dev===b.dev&&a.ino===b.ino);
const safeDir=dir=>{
 const st=lstatSync(dir,{bigint:true});
 check(st.isDirectory()&&!st.isSymbolicLink()&&samePath(realpathSync.native(dir),resolve(dir)));
 return st;
};
const sameDir=(path,expected)=>sameNode(safeDir(path),expected);
export function materials(root){
 const src=join(root,'资料');safeDir(src);
 const list=readdirSync(src).filter(n=>n!=='desktop.ini'&&n!=='Thumbs.db');
 check(list.length<=10);
 let bytes=0;
 return list.map(name=>{
  check(validFileName(name));
  const file=join(src,name),st=lstatSync(file);
  check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=65536);
  const content=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file));
  bytes+=Buffer.byteLength(content);
  check(bytes<=65536&&safeText(content));
  return {name,content};
 });
}
export function history(db,pairId,id,now){
 const result=[];let left=96*1024;
 while(id&&result.length<3&&left>256){
   const prev=db.read(id,pairId,now);
   if(!prev){check(result.length);break}
   const {question,answer,files}=prev;
   if(result.length&&Buffer.byteLength(question)+Buffer.byteLength(answer)>left)break;
   const cut=t=>{
     if(Buffer.byteLength(t)<=left){left-=Buffer.byteLength(t);return t}
     const part=Buffer.from(t).subarray(0,Math.max(0,left-10)).toString().replace(/\uFFFD$/u,'');
     left=0;return part+'…';
   };
   const entry={question:cut(question),answer:cut(answer),files:[]};
   for(const f of files){
     if(left<128)break;
     const n=Buffer.byteLength(f.content);
     if(n>left)continue;
     entry.files.push(f);left-=n;
   }
   result.unshift(entry);id=prev.parent;
 }
 return result;
}
function checkFiles(id,files){
 check(validId(id)&&Array.isArray(files)&&files.length<=5);
 const names=new Set();
 let bytes=0;
 for(const file of files){
   check(validFileName(file?.name)&&safeText(file.content));
   const key=file.name.toLowerCase();
   bytes+=Buffer.byteLength(file.content);
   check(!names.has(key)&&bytes<=128*1024);
   names.add(key);
 }
}
// 用同一个已打开的文件核验身份与内容。正文仅比对任务号，交付文件按 UTF-8 原始字节逐一比对。
function verifiedFile(path,volume,expected,prefix=false){
 const st=lstatSync(path,{bigint:true});
 const bytes=Buffer.from(expected);
 const verify=s=>{
   sameNode(s,st);
   check(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.dev===volume);
   check(prefix?s.size>=BigInt(bytes.length):s.size===BigInt(bytes.length));
 };
 verify(st);
 const file=realpathSync.native(path);
 check(samePath(file,path)&&basename(file)===basename(path));
 const fd=openSync(path,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
 try{
   verify(fstatSync(fd,{bigint:true}));
   const actual=Buffer.alloc(bytes.length);
   let offset=0;
   while(offset<bytes.length){
     const n=readSync(fd,actual,offset,bytes.length-offset,offset);
     check(n>0);offset+=n;
   }
   check(actual.equals(bytes));
   verify(fstatSync(fd,{bigint:true}));
 }finally{closeSync(fd)}
 verify(lstatSync(path,{bigint:true}));
 check(realpathSync.native(path)===file);
 return file;
}
const heading=id=>'\uFEFF任务号 '+id+'\r\n';
function verifyDelivery(folder,id,files,volume){
 const original=safeDir(folder);
 check(original.dev===volume);
 verifiedFile(join(folder,'任务与答复.txt'),volume,heading(id),true);
 const paths=[];
 if(files.length){
   const sub=join(folder,'文件'),dir=safeDir(sub);
   check(dir.dev===volume);
   for(const {name,content} of files)paths.push(verifiedFile(join(sub,name),volume,content));
   sameDir(sub,dir);
 }
 sameDir(folder,original);
 return paths;
}
export function savedPaths(root,id,files){
 checkFiles(id,files);
 const base=resolve(root),dst=join(base,'成果'),home=safeDir(base),output=safeDir(dst);
 check(output.dev===home.dev);
 const paths=verifyDelivery(join(dst,id),id,files,home.dev);
 sameDir(dst,output);sameDir(base,home);
 return paths;
}
export function deliver(root,j,question,a){
 checkFiles(j.id,a.files);check(safeText(a.text));
 // 保持暂存区在当前用户的受保护目录内，且不在可见成果目录里。
 const base=resolve(root),dst=join(base,'成果'),folder=join(dst,j.id);
 const volume=safeDir(base).dev,output=safeDir(dst);
 const vacant=()=>check(!lstatSync(folder,{throwIfNoEntry:false}));
 check(output.dev===volume);vacant();
 const stage=mkdtempSync(join(base,'.delivery-'));
 const original=safeDir(stage);
 const put=(file,body,encoding='utf8')=>writeFileSync(file,body,{encoding,flag:'wx',flush:true});
 try{
   put(join(stage,'任务与答复.txt'),heading(j.id)+timeCN(j.at)+' 北京时间\r\n\r\n'+question+'\r\n\r\n━━━━ '+employeeLabel(j.target)+' 答复 ━━━━\r\n\r\n'+a.text+'\r\n');
   if(a.files.length){
     const sub=join(stage,'文件');mkdirSync(sub);safeDir(sub);
     for(const f of a.files){
       const file=join(sub,f.name);put(file,f.content);
       if(process.platform==='win32')put(file+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\n','ascii');
     }
   }
   // 全部内容及来源标记写完后，一次目录重命名发布。不合并、复制或覆盖原任务。
   verifyDelivery(stage,j.id,a.files,volume);
   sameDir(stage,original);sameDir(dst,output);vacant();
   renameSync(stage,folder);
 }catch(error){
   // 仅清理本次独占的、仍在原位置的暂存目录。拒绝跟随被替换的目录。
   check(dirname(stage)===base);sameDir(stage,original);
   rmSync(stage,{recursive:true,maxRetries:4,retryDelay:50});
   throw error;
 }
 // 已发布后只核验最终目录，任何异常均保留现场，不删除或覆盖已发布的成果。
 sameDir(folder,original);sameDir(dst,output);
 return savedPaths(base,j.id,a.files);
}
export function report(root,db,status){
 const now=Date.now();
 const labels={reserved:'已登记',started:'执行中',checking:'预检中',failed:'未完成',done:'已完成',uncertain:'待核对'};
 const jobs=db.recent();
 const read=j=>Number.isSafeInteger(j.ackAt);
 const allSteps=j=>[...(j.revision?.original??[]),...j.steps];
 const starts=j=>j.continuous?Number(j.projectStarts||0):Array.isArray(j.steps)?allSteps(j).filter(s=>s.startedAt||s.employee==='workbuddy'&&j.buddyEngine).length:Number(!!j.startedAt);
 const rows=jobs.map(j=>[
   timeCN(j.at),j.id,labels[j.status]??'待核对',starts(j),read(j)?'已读':j.received?'中转已收':'未回传',
   read(j)?timeCN(j.ackAt):'—',
   j.proof||'—',j.ms==null?'—':j.ms+' ms',j.used==null?'—':j.used+'%',j.reason??'—',employeeLabel(j.target)
 ].join('  '));
 const lines=['数茧 · Muse 工作台',timeCN(now)+' 北京时间',status,
 '今日预留执行次数 '+db.count(now)+' 次（GPT 与 Codex 共享）。本机不设每日次数上限。协作按步骤分别计数，失败或中断不自动再跑。',
 'Gemini 今日预留 '+(db.countGemini?.(now)??0)+' 次，独立计数。',
 'WorkBuddy 今日预留 '+(db.countBuddy?.(now)??0)+' 次，独立计数，使用情况以 WorkBuddy 套餐与积分页面为准。',
 '成果按完整任务号保存。中转收到结果后显示“中转已收”，原浏览器确认收到后显示“已读”。用量显示执行前已用百分比，不能据此估算单笔费用。','',
 '时间  任务号  状态  CLI启动次数  回传  已读时间（北京时间）  回执码  耗时  已用  备注  员工',...rows];
 if(rows.length){
   lines.push('','本机执行明细（新任务在前）');
   for(const j of jobs){
     const e=j.execution,m=j.baseline;
     if(!m&&!e&&!j.paths?.length&&!j.steps?.length)continue;
     lines.push('',j.id);
     if(Array.isArray(j.paths))for(const path of j.paths)lines.push('  成果文件 '+path);
     if(j.project)lines.push('  开发项目 '+j.project);
     if(j.continuous&&j.projectProgress){
       const p=j.projectProgress;
       lines.push('  持续开发 '+p.phase+' · '+p.completed+'/'+p.total+' 步 · 索引 '+p.indexed+' · 修复 '+p.repaired+' · 续接 '+p.resumed);
     }
     if(e?.backup)lines.push('  原文件备份 '+e.backup);
     if(e?.operations)lines.push('  项目操作 '+e.operations.join('  '));
     for(const c of e?.commands??[])lines.push('  命令 '+c.label+'   退出码 '+(c.code??'未知')+(c.test?'   测试 '+c.count+' 项，'+(c.ok?'通过':'未通过'):''));
     if(m)lines.push('  执行前 '+timeCN(Date.parse(m.at))+'　'+m.login+' / '+j.plan+'　'+j.version+'　设置 '+j.model+' / '+(j.effort??'未记录')+' / 普通速度',
       '  '+m.windows.map(w=>(w.key||'额度')+' 已用 '+w.usedPercent+'%'+(w.resetsAt?'，重置 '+timeCN(w.resetsAt*1000):'')).join('　')+'　可见积分 '+(m.credits.balance??'不可见'));
     if(Array.isArray(j.steps)){
       const steps=allSteps(j);
       if(j.revision)lines.push('  限退一次　'+({review:'等待首审',returned:'初稿已退回',revising:'开始修订',
         rechecking:'再次复核',passed:'首审通过',approved:'修订通过',rejected:'仍未通过，已停止',invalid:'复核结果无法核验'}[j.revision.state]??'请复核'));
       for(const [i,s] of steps.entries()){
         const next=steps[i+1];
         lines.push('  '+(i+1)+'. '+employeeLabel(s.employee)+'　'+(s.task??'')+'　'+(s.startedAt?timeCN(s.startedAt)+' 开始　':'')+
           (s.endedAt?'已完成　'+timeCN(s.endedAt):'未确认完成')+'　回执码 '+(s.proof??'—')+
           (s.model?'　设置 '+[s.model,s.effort,s.contextWindow].filter(Boolean).join(' / '):'')+
           (s.endedAt&&next?.startedAt?'　→ '+employeeLabel(next.employee):''));
       }
     }
     else if(j.target==='workbuddy')lines.push('  WorkBuddy 本地助理 · '+(j.buddyTest?'模拟文件验收':'专用文档整理')+' · '+(e?.completed?'已验证答复':'请核对原单')+
       (j.buddyReceipt?.model?'　设置 '+[j.buddyReceipt.model,j.buddyReceipt.effort,j.buddyReceipt.contextWindow].filter(Boolean).join(' / '):''));
     else if(e)lines.push('  退出码 '+(e.code??'不可见')+'　完成事件 '+(e.completed?'有':'无')+'　实际模型 '+(e.actualModel??'不可见')+'　校验 '+(e.ok?'通过':(e.error||'未通过')),
       '  输入 token '+(e.usage?.input_tokens??'不可见')+'　输出 token '+(e.usage?.output_tokens??'不可见')+'　启动提示 '+(e.diagnostics?.map(x=>x.category).join('、')||'无'));
     for(const s of auditJob(j,null).steps){
       const show=(v,source)=>v==null?'未记录':v+'（'+source+'）';
       lines.push('  '+employeeLabel(s.employee)+'　模型 '+show(s.model,s.modelSource)+'　思考 '+show(s.effort,s.effortSource)+
         '　上下文 '+show(s.contextWindow,s.windowSource)+'　输入 / 输出 / 总 token '+
         [s.usage?.input_tokens,s.usage?.output_tokens,s.usage?.total_tokens].map(v=>v??'—').join(' / '));
     }
   }
 }
 const file=join(root,'工作台记录.txt');
 writeFileSync(file+'.tmp','\uFEFF'+lines.join('\r\n')+'\r\n',{flush:true});renameSync(file+'.tmp',file);
}

// 独立的程序报告不计入模型交付文件限额。历史文件保持只读，不覆盖或还原改过的副本。
export function savePlatformReceipt(root,id,report){
 return saveReceiptFile(root,id,report,'平台核验单-');
}
export function saveExecutionReceipt(root,id,report){
 return saveReceiptFile(root,id,report,'执行验收报告-');
}
export function saveReviewReceipt(root,id,report){
 return saveReceiptFile(root,id,report,'验收复核单-');
}
function saveReceiptFile(root,id,report,prefix){
 check(validId(id)&&report.name===prefix+id.slice(0,8)+'.txt'&&report.bytes instanceof Uint8Array&&report.size===report.bytes.length&&report.size<80000);
 const base=resolve(root),dst=join(base,'成果'),folder=join(dst,id),parent=safeDir(base),out=safeDir(dst),dir=safeDir(folder);
 check(dir.dev===parent.dev&&out.dev===parent.dev);
 verifiedFile(join(folder,'任务与答复.txt'),dir.dev,heading(id),true);
 const path=join(folder,report.name);
 if(!lstatSync(path,{throwIfNoEntry:false})){
   sameDir(base,parent);sameDir(dst,out);sameDir(folder,dir);
   writeFileSync(path,report.bytes,{flag:'wx',flush:true});
 }
 verifiedFile(path,dir.dev,report.bytes);
 sameDir(base,parent);sameDir(dst,out);sameDir(folder,dir);
 return path;
}
