import {pickupKeys,sealDelivery,sealStats,platformReceipt43} from '../relay/public/secure.mjs';
import {createHash} from 'node:crypto';
import {savePlatformReceipt} from './files.mjs';
import {match,openPair} from './dispatch.mjs';
import {savedPaths} from './files.mjs';
import {validId,safeText} from './execution.mjs';
import {DAY,dateCN} from './store.mjs';
import {issuedAuditJob,usageReport} from './audit.mjs';
import {pickupSecret} from './pickup-key.mjs';

const assert=x=>{if(!x)throw Error('原件暂未核实')};
const names={gpt:'GPT',gemini:'Gemini',codex:'Codex',workbuddy:'WorkBuddy'};
export function originalBody(j,h){
 const text=h.answer;
 assert(typeof text==='string'&&safeText(text)&&text.trim()&&Array.isArray(h.files));
 if(['team','teamplus'].includes(j.target)&&j.steps?.length){
   const prefix='协作完成　'+j.steps.map(s=>names[s.employee]).join(' → ')+'\n\n';
   if(text.startsWith(prefix))return text.slice(prefix.length);
 }
 return text;
}
// Never use j.paths or a remotely supplied path to read a file. The authenticated
// history gives the byte source, and the verified local copy must match before sharing.
export async function issueRecord43(db,root,j,now){
 const h=db.read(j.id,j.pairId,now);
 assert(h&&j.status==='done'&&j.reportVersion===43&&j.proof);
 savedPaths(root,j.id,h.files);
 const meta=(name,body)=>({name,size:Buffer.byteLength(body),sha256:createHash('sha256').update(body).digest('hex')});
 const rec=await platformReceipt43({id:j.id,proof:j.proof,audit:issuedAuditJob(j,h),
   primary:meta('结果原文.txt',originalBody(j,h)),files:h.files.map(f=>meta(f.name,f.content))});
 assert(rec&&(!j.reportHash||j.reportHash===rec.sha256));
 savePlatformReceipt(root,j.id,rec);
 return rec.sha256;
}
export async function makeDelivery(db,root,grant,owner,id,now){
 const j=db.job(id),h=db.read(id,grant.pairId,now);
 assert(validId(id)&&j&&h&&j.id===id&&j.pairId===grant.pairId&&j.at>now-DAY&&
   j.status==='done'&&j.received&&!j.outbox&&j.proof&&grant.until>now);
 const actual=savedPaths(root,id,h.files);
 assert(!j.paths||actual.every((p,i)=>j.paths[i]===p));
 const session=await openPair(db,grant);
 if(j.reportVersion===43)assert(j.reportHash===await issueRecord43(db,root,j,now));
 return sealDelivery(session,owner,grant.pairId,id,j.proof,originalBody(j,h),h.files,issuedAuditJob(j,h),j.reportHash);
}
export function deliverySync(db,root,send,activity=()=>{},now=Date.now){
 let activeReader='',lastStats=0,lastJob='',nextTry=0;
 const delays=new Map();
 return async function sync(grant,r,live=()=>true){
   const ok=v=>live()&&match(grant,v,now())&&db.get('grant')?.pairId===grant.pairId;
   if(!Array.isArray(r?.missingPackets)||r.runningId||r.activeCount!==0||!ok(r)||now()<nextTry)return;
   const pairId=grant.pairId;
   const epoch=db.get('pickupEpoch');
   const current=()=>ok(r)&&db.get('pickupEpoch')===epoch;
   try{
     const owner=await pickupKeys(pickupSecret(db.salt,pairId,epoch),'encrypt');
     const missing=r.missingPackets.filter(validId).slice(0,50);
     const t=now();
     const latest=db.recent().find(j=>j.pairId===pairId);
     const mark=[dateCN(t),latest?.id,latest?.status,db.observation?.(pairId,'shared')?.at,db.observation?.(pairId,'gemini')?.at].join('|');
     if(owner.reader!==activeReader||lastJob!==mark||t-lastStats>=300000){
       const stats=await sealStats(owner,pairId,usageReport(db,pairId,t));
       if(!current())return;
       const res=await send('reader',{pairId,reader:owner.reader,stats});
       assert(ok(res)&&res.readerConfirmed);
       if(owner.reader!==activeReader)delays.clear();
       activeReader=owner.reader;lastStats=t;lastJob=mark;
     }
     for(const [id,until] of delays)if(until<=now())delays.delete(id);
     const id=missing.find(id=>!delays.has(id));
     if(!id||!current())return;
     let body;
     try{body=await makeDelivery(db,root,grant,owner,id,now())}
     catch{
       delays.set(id,t+180000);activity('原件与存档未能核对，未上传。请检查原文件',id);return;
     }
     if(!current())return;
     const res=await send('packet',{pairId,id,...body});
     assert(ok(res)&&res.packetConfirmed===id);
     activity('已核对原件并加密交付',id);
     return id;
   }catch{
     nextTry=now()+30000;activeReader='';
     activity('原件同步暂未完成，将自动核对。无需重新派单。');
   }
 };
}
