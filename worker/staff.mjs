import {pickupKeys,sealStaffLog,acceptanceFile,inventoryReview,reviewFile} from '../relay/public/secure.mjs';
import {createHash} from 'node:crypto';
import {match,taskHeading} from './dispatch.mjs';
import {saveExecutionReceipt,saveReviewReceipt,savedPaths} from './files.mjs';
import {routes} from './crew.mjs';
import {originalBody} from './delivery.mjs';
import {DAY} from './store.mjs';
import {validId} from './execution.mjs';
import {auditJob,issuedAuditJob,progressSteps,revisionInfo} from './audit.mjs';
import {pickupSecret} from './pickup-key.mjs';

const compact=(s,n)=>Array.from(String(s??'').replace(/[\x00-\x1f\s]+/gu,' ').trim()).slice(0,n).join('');
const meta=(name,content)=>({name,size:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex')});
export async function archiveReceipt(db,root,j,t){
 const h=db.read(j.id,j.pairId,t);
 if(!h||!j.received||j.status!=='done'||!/^SJ-[A-Z0-9]{12}$/.test(j.proof))throw Error('原单尚未完整回传');
 savedPaths(root,j.id,h.files);
 const text=originalBody(j,h);
 const p={id:j.id,proof:j.proof,audit:issuedAuditJob(j,h),
   primary:meta('结果原文.txt',text),files:h.files.map(f=>meta(f.name,f.content))};
 const report=await acceptanceFile(p);
 const path=saveExecutionReceipt(root,j.id,report);
 const review=await reviewFile({...p,report,reportSha256:report.sha256},inventoryReview(p,h.question,text));
 if(review?.unavailable)throw Error('原单复核依据不一致');
 if(review?.file)saveReviewReceipt(root,j.id,review.file);
 return path;
}
export function staffEntry(j,h){
 const members=j.projectProgress?.team?['codex','gpt']:routes.get(j.target)??[j.target||'codex'];
 const status=['done','failed','uncertain'].includes(j.status)?j.status:'running';
 const revision=revisionInfo(j);
 const title=compact((h?.question||taskHeading(j.id)||'').replace(/^【允许退回一次】\s*/u,''),72);
 const steps=progressSteps(j).map((s,i)=>{
   const task=compact(j.steps?.[i]?.task,120);
   const file=members.length===1?h?.files?.map(f=>f.name).join('、'):h?.files?.[i]?.name;
   return {...s,task,file:compact(file,300)};
 });
 let verification;
 if(status==='done'&&j.auditVersion===41&&h){
   const checks=auditJob(j,h).checks;
   verification={total:checks.length,failed:checks.filter(c=>c.status==='fail').length,
     pending:checks.filter(c=>c.status==='warn').length};
   if(j.auditRevision==null&&j.received&&checks.some(c=>c.label==='库存核算')){
     const text=originalBody(j,h);
     const review=inventoryReview({id:j.id,proof:j.proof,audit:issuedAuditJob(j,h),primary:meta('结果原文.txt',text)},h.question,text);
     if(review)verification.review=review;
   }
 }
 return {id:j.id,target:j.target??'codex',members,title,at:j.at,ended:j.ended||null,ackAt:j.ackAt||null,status,steps,...(j.continuous&&j.projectProgress?{project:j.projectProgress}:{}),...(revision?{revision}:{}),...(verification?{verification}:{})};
}
// Submit only when a state changes. Log boxes are grant- and job-bound, never included
// in the ordinary observer API, and removed by the same foreign key as the result.
export function staffSync(db,root,send,activity=()=>{},now=Date.now){
 let cached='',next=0,retry=0,reader;
 const sent=new Map(),archived=new Set(),skip=new Map();
 return async (grant,r,live=()=>true)=>{
   const t=now(),pair=grant?.pairId;
   if(!live()||!match(grant,r,t)||t<retry||(!r.runningId&&t<next))return;
   const epoch=db.get('pickupEpoch');
   const current=()=>live()&&db.get('grant')?.pairId===pair&&db.get('pickupEpoch')===epoch;
   const scope=pair+'|'+(epoch??'');
   try{
     if(scope!==cached){
       reader=await pickupKeys(pickupSecret(db.salt,pair,epoch),'encrypt');
       cached=scope;sent.clear();skip.clear();archived.clear();
     }
     if(!current())return;
     const recent=r.runningId?[db.job(r.runningId)]:db.recent();
     const jobs=recent.filter(j=>j&&validId(j.id)&&j.pairId===pair&&j.at>t-DAY&&j.at<=t);
     if(!r.runningId){
       const keep=new Set(jobs.map(j=>j.id));
       for(const entries of [sent,skip,archived])for(const key of entries.keys())if(!keep.has(key))entries.delete(key);
     }
     for(const j of jobs){
       if((skip.get(j.id)||0)>t)continue;
       const mark=JSON.stringify([j.status,j.projectProgress,j.ackAt,j.startedAt,j.ended,j.received,j.steps?.map(s=>[s.startedAt,s.endedAt]),j.revision?.state]);
       if(sent.get(j.id)===mark)continue;
       if(j.status==='done'&&j.received&&!archived.has(j.id)){
         try{await archiveReceipt(db,root,j,t);archived.add(j.id)}
         catch{activity('执行报告未能保存，请核对原件和目录。已有文件不会被覆盖。',j.id)}
       }
       const entry=staffEntry(j,db.read(j.id,pair,t));
       const sealed=await sealStaffLog(reader,pair,entry);
       if(!current())return;
       const res=await Promise.resolve().then(()=>send('log',{pairId:pair,id:j.id,reader:reader.reader,sealed})).catch(e=>{
         if(e.status===409)skip.set(j.id,t+60000);
         throw e;
       });
       if(res.logged!==j.id||!match(grant,res,now()))throw Error('登记未确认');
       sent.set(j.id,mark);next=0;
       return j.id;
     }
     next=t+6000;
   }catch{retry=t+8000}
 };
}
