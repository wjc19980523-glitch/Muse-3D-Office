import {pipeline} from './pipeline.mjs';
import {runDeveloper} from './bridge.mjs';
import {selectProject,continuousModes} from './job.mjs';
import {journal} from './journal.mjs';
import {history,deliver,savedPaths} from '../files.mjs';
import {observeShared} from '../audit.mjs';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function continuousOrder({db,root,j,grant,signal,send,measure,now,activity,accepting,matchesIdentity,isUsable,
 match,keys,queueResult,request,box,createdAt,parent,choice,recovery=false,engine={}}){
 const {id,pairId}=j;
 const finish=async(status,msg)=>{
   delete j.projectBox;
   await queueResult(j,keys,status,msg);
 };
 if(recovery){
   request=await keys.open('request',id,j.projectBox);
   choice=selectProject(request.text);
   if(request.target||!choice||!continuousModes.has(choice.mode)||choice.alias!==j.project||j.pairId!==grant.pairId)
     return finish('uncertain','原开发单身份不一致，已停止。');
   createdAt=j.projectCreatedAt;
 }else{
   j.continuous=true;j.project=choice.alias;j.projectBox=box;j.projectCreatedAt=createdAt;
   j.projectStarts=0;db.save(j);
 }
 const expires=Date.parse(createdAt)+23*3600000;
 const valid=()=>!signal.aborted&&accepting()&&grant.until>now()&&now()<expires;
 const authorize=async()=>{
   if(!valid())return false;
   for(let i=0;i<3;i++){
     try{
       const r=await send('poll',{ready:accepting()});
       return valid()&&match(grant,r,now())&&r.runningId===id;
     }catch{
       if(!valid()||i===2)return false;
       await delay(1200*(i+1),undefined,{signal}).catch(()=>{});
     }
   }
   return false;
 };
 let latest='',last='',activeRoles='',closed=false,posting=Promise.resolve(),lastSent=0;
 const sync=()=>{
   const syncBox=latest,roles=activeRoles;
   if(!syncBox||closed)return;
   posting=posting.catch(()=>{}).then(async()=>{
     if(closed||!valid())return;
     const r=await send('project',{id,pairId,progressBox:syncBox,...(roles?{roles}:{})});
     if(!match(grant,r,now())||r.projectConfirmed!==id||r.runningId!==id)throw Error('开发进度未确认');
     lastSent=now();
   });
   return posting;
 };
 const heartbeat=setInterval(()=>{if(valid()&&latest&&now()-lastSent>90000)sync()?.catch(()=>{})},60000);
 heartbeat.unref();
 const notify=async(data,generation)=>{
   if(generation)j.projectGeneration=generation;
   const members=new Set(data.active?.map(x=>x.role));
   const roles=data.team&&members.has('gpt')?members.has('codex')?'both':'gpt':'';
   const tag=[data.phase,data.completed,data.total,data.repaired,data.resumed,roles,data.reviewPart].join('/');
   const changed=tag!==last;
   if(!changed&&lastSent&&now()-lastSent<2500&&!engine.observe)return;
   j.projectProgress=data;db.save(j);
   const next=await keys.seal('result',id,{kind:'continuous-42',data});
   latest=next;activeRoles=roles;
   if(changed){last=tag;activity('项目 '+data.phase+' · '+data.completed+'/'+data.total,id)}
   try{await sync()}catch{if(!lastSent)throw Error('未确认持续开发支持，未开始执行')}
   engine.observe?.(data);
 };
 const invoke=async({request,number,label,structured,role='codex'})=>{
   const stop=()=>({ok:false,turnSent:false});
   if(!valid()||Math.min(grant.until,expires)-now()<560000)return stop();
   const m=await measure(db.salt,signal);
   const t=m?.data,at=Date.parse(t?.at);
   if(!m||!valid()||!isUsable(m)||!matchesIdentity(grant,m)||!Number.isFinite(at)||!t.windows?.length||
     t.windows.some(w=>!Number.isFinite(w.resetsAt)||w.resetsAt*1000-now()<=550000)||
     !await authorize()||Math.abs(now()-at)>45000||!lastSent||now()-lastSent>240000)return stop();
   observeShared(db,pairId,t);
   j.baseline??={at:t.at,windows:t.windows,credits:t.credits,login:t.login,ordinary:t.ordinaryUsageAllowed};
   j.used??=t.windows[0]?.usedPercent;j.plan=t.plan;j.version=t.version;j.model=t.model;j.effort=t.effort;
   if(!db.reserveProject(j,number,now()))return stop();
   const record={model:j.model,effort:j.effort,employee:role};
   db.projectReceipt(j,number,record);
   const started=pid=>{
     j.startedAt??=now();j.projectStarts++;j.status='started';j.pid=pid;db.save(j);
     record.startedAt=now();db.projectReceipt(j,number,record);
     activity((role==='gpt'?'GPT':'Codex')+' · '+label,id);
   };
   const r=await (engine.bridge||runDeveloper)({request,structured,started,signal});
   if(!record.startedAt)return stop();
   if(r.completed)record.endedAt=now();
   record.actualModel=r.actualModel||null;
   record.usage=r.usage||null;db.projectReceipt(j,number,record);
   return {...r,launched:record.startedAt,finished:record.endedAt};
 };
 let result;
 try{
   const prior=recovery?[]:history(db,pairId,request.parent,now());
   if(request.parent&&!recovery&&(!parent?.project||parent.project!==choice.alias||parent.pairId!==pairId||parent.status!=='done'||
     ['续接项目','新建工程'].includes(choice.mode)))return finish('failed','持续开发只继承同一项目已完成的记录，续接请另开任务。');
   result=await pipeline({home:root,pair:pairId,id,choice,signal,authorize,notify,invoke,prior,recovery,now,
     parentGeneration:parent?.projectGeneration||j.projectGeneration,run:engine.run,base:engine.base,checkpoint:engine.checkpoint});
 }catch{return finish('uncertain','项目检查点或本机环境异常，请查原任务号。')}
 finally{closed=true;clearInterval(heartbeat);await posting.catch(()=>{})}
 if(j.startedAt)j.ms=now()-j.startedAt;
 const {answer,generation,...details}=result;
 j.execution=details;
 // 主动退出时保留原单的密文和检查点。中转若已将该单停止，仅在明确续接时继续。
 if(signal.aborted){db.save(j);return}
 if(!result.ok||!result.completed||!answer){
   const resume=result.resumable?(result.phase==='calling'?' 本人须先核对未确认的会员调用，不要自行重派。':
     ' 可以从检查点续接，请保留原任务号。'):'';
   return finish(result.uncertain?'uncertain':'failed',(result.error||'开发单未完成')+'。'+resume);
 }
 try{
   j.projectGeneration=generation;
   const dest=join(root,'成果',id);
   const paths=recovery&&existsSync(dest)?savedPaths(root,id,answer.files):deliver(root,j,request.text,answer);
   j.paths=paths.concat(result.projectPaths);
   const saved={question:request.text,answer:answer.text,files:answer.files,parent:request.parent};
   const prior=db.read(id,pairId,now());
   if(!prior)db.remember(j,saved);
   else if(!recovery||JSON.stringify(saved)!==JSON.stringify(prior))throw Error();
   j.proof=answer.proof;
 }catch{return finish('uncertain','请核对原单的版本记录和 Windows 成果目录，禁止重复写回。')}
 delete j.projectBox;
 await queueResult(j,keys,'done',answer.text,j.paths,answer.proof);
 if(!['项目档案','项目需求'].includes(choice.mode)){
   const log=journal(root);
   try{
     const v=log.load(id,pairId);
     if(v?.phase==='published')log.save({...v,phase:'closed',published:null,prior:[],memory:[],version:null,suite:null});
   }finally{log.close()}
 }
}
