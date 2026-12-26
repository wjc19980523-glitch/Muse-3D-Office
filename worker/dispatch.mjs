import {openAIModel,previousOpenAIModel,reasoning} from './reasoning.mjs';
import {routes,collaborate} from './crew.mjs';
import {connect,planFor,smartRoutes} from '../relay/public/secure.mjs';
import {DAY} from './store.mjs';
import {materials,history,deliver,savedPaths} from './files.mjs';
import {validId,validTask} from './execution.mjs';
import {observeShared} from './audit.mjs';

export const isUsable=m=>!!(m?.tag&&m.data?.login==='ChatGPT'&&m.data.routeOK&&m.data.modelOK&&
 m.data.ordinaryUsageAllowed===true&&m.data.credits?.balance===0&&m.data.credits?.hasCredits===false&&
 !m.data.credits?.unlimited&&m.data.stop.length===0&&m.data.review.every(v=>v.startsWith('保留系统代理')));
export function identity(m){
 const t=m.data;
 return [m.tag,t.plan,t.bucket,t.model,t.isolation?.systemProxy,!!t.isolation?.proxyEnv].join('|');
}
// 仅允许已核实的旧型号升级。原授权中的账号、工作区、套餐、额度桶和代理必须逐项一致。
export function matchesIdentity(grant,m){
 if(!grant?.identity||!m?.tag||!m.data)return false;
 const t=m.data;
 if(t.model===openAIModel&&t.effort!==reasoning)return false;
 if(grant.identity===identity(m))return true;
 return t.model===openAIModel&&isUsable(m)&&
   grant.identity===identity({tag:m.tag,data:{...t,model:previousOpenAIModel}});
}
export function match(grant,r,now=Date.now()){
 return !!(grant&&r?.paired&&grant.pairId===r.pairId&&grant.clientKey===r.clientKey&&
   validId(r.pairId)&&Date.parse(r.expiresAt)>now&&grant.until>now);
}
export const openPair=(db,p)=>connect(db.privateKey,db.publicKey,p.clientKey,p.pairId,'worker');
// 仅供本机生成加密的本人看板。在接单线程结束时释放，不写入 32 天的计数记录。
const headings=new Map();
export const taskHeading=id=>headings.get(id)??'';
export function runner({db,root,send,measure,infer,development=false,projectEngine={},verifiedReports=false,buddy=null,gemini=null,now=Date.now,activity=()=>{},pause=()=>{},accepting=()=>true}){
 async function transmit(j){
   if(!j.outbox||j.received)return;
   const r=await send('finish',{pairId:j.pairId,id:j.id,...j.outbox});
   if(r.confirmed!==j.id)throw Error('未确认回传');
   delete j.outbox;j.received=now();db.save(j);activity('中转已收到结果',j.id);
 }
 async function queueResult(j,keys,status,text,files=[],proof=''){
   let result='';
   if(keys){
     try{
       const traced=status==='done'&&j.steps?.length&&(smartRoutes.has(j.target)||['team','teamplus'].includes(j.target));
       const trace=traced?j.steps.map(s=>({employee:s.employee,task:s.task,startedAt:new Date(s.startedAt).toISOString(),endedAt:new Date(s.endedAt).toISOString()})):undefined;
       result=await keys.seal('result',j.id,{text,files,proof,...(j.continuous&&j.projectProgress?{project:j.projectProgress}:{}),...(trace?{trace}:{})});
     }
     catch{status='failed';text='结果过长，请在 Windows 成果文件夹核对。';result=await keys.seal('result',j.id,{text,files:[],proof:''})}
   }
   j.status=status;if(status!=='done')j.reason=text;
   j.ended=now();
   if(j.reportVersion===43&&status==='done'){
     try{
       const {issueRecord43}=await import('./delivery.mjs');
       j.reportHash=await issueRecord43(db,root,j,now());
     }catch{
       j.reason='未能签发本单核验文件。请在 Windows 核对原单，切勿重发。';
       status=j.status='uncertain';
       result=await keys.seal('result',j.id,{text:j.reason,files:[],proof:''});
     }
   }
   j.outbox={status,result,...(status==='done'&&j.reportHash?{reportHash:j.reportHash}:{})};db.save(j);activity('本机已记录',j.id);
 }
 async function continuous(args){
   const {continuousOrder}=await import('./dev/service.mjs');
   return continuousOrder({db,root,send,measure,now,activity,accepting,match,matchesIdentity,isUsable,queueResult,engine:projectEngine,...args});
 }
 async function recover(id,grant,signal=new AbortController().signal){
   if(!validId(id))throw Error('无效编号');
   const j=db.job(id)??db.begin(id,grant.pairId,now());
   if(j.pairId!==grant.pairId||j.received)throw Error('不允许重复领取');
   if(!j.outbox&&development&&j.continuous&&j.projectBox){
     if(signal.aborted||!accepting())return;
     try{await continuous({j,grant,signal,keys:await openPair(db,grant),recovery:true})}
     catch{if(!signal.aborted&&!j.outbox)await queueResult(j,await openPair(db,grant),'uncertain','本机开发记录需核对，未重做原步骤。')}
     if(!signal.aborted&&j.outbox)await transmit(j);
     return;
   }
   if(!j.outbox)await queueResult(j,await openPair(db,grant),'uncertain','领取或执行中断，未自动重试。请在 Windows 核对原任务号。');
   await transmit(j);
 }
 async function processClaim(claim,grant,signal){
   const {id,box,createdAt}=claim;
   if(!validId(id)||signal.aborted||grant.until<=now())throw Error('授权过期');
   const j=db.begin(id,grant.pairId,now());
   if(!j)return recover(id,grant,signal);
   // The audit algorithm and TXT layout belong to this order, including after a restart.
   j.auditVersion=41;
   if(verifiedReports)j.reportVersion=43;
   j.auditRevision=412;
   const keys=await openPair(db,grant);
   activity('已领取任务',id);
   let task,request;
   const fail=(msg,uncertain=false)=>queueResult(j,keys,uncertain?'uncertain':'failed',msg);
   try{
     request=await keys.open('request',id,box);
     const team=Object.hasOwn(request,'target');
     for(const hit of request.text.matchAll(/[【\[]\s*(codex|work\s*buddy|(?:chat)?gpt|gemini|teamplus|team|自动协作(?:\s*[+＋]\s*gemini)?)(?=\s|[】\]:：]|$)/gi)){
       const name=hit[1].toLowerCase().replace(/\s/g,'').replace('chatgpt','gpt').replace(/自动协作[+＋]gemini/,'teamplus').replace('自动协作','team');
       if(name!==(request.target??'codex'))throw Error();
     }
     if(Object.keys(request).sort().join()!==(team?'at,parent,target,text':'at,parent,text')||
        team!==(Object.hasOwn(claim,'target'))||team&&((request.target!=='workbuddy'&&!routes.has(request.target))||claim.target!==request.target)||
        request.target!=='workbuddy'&&/[【\[]\s*work\s*buddy(?:[\s:：\]】]|$)/iu.test(request.text)||
        team&&/[【\[]\s*(?:新建项目|项目|检查|持续开发|协作开发|项目需求|新建工程|项目档案|续接项目|codex)(?:[\s:：\]】]|$)/iu.test(request.text)||!Number.isSafeInteger(request.at)||
        !Number.isFinite(Date.parse(createdAt))||Math.abs(Date.parse(createdAt)-request.at)>600000||
        Math.abs(now()-request.at)>DAY||!(request.parent===''||validId(request.parent))||
        !validTask({text:request.text,history:[],inputs:[]}))throw Error();
   }catch{return fail('任务校验未通过。请核对配对、设备时间和文字，不要提交密码或凭据。')}
   const body=request.text.replace(/^【允许退回一次】\r?\n/,'');
   if(request.text.startsWith('【允许退回一次】')){
     const route=routes.get(request.target);
     if(body===request.text||!body.trim()||route?.[0]!=='gpt'||route[1]!=='gemini')
       return fail('退回一次只适用于 GPT 起草、Gemini 复核的协作单。请核对首行标记与正文。');
   }
   headings.set(id,Array.from(body.trim()).slice(0,72).join(''));
   let choice,project,dev;
   const parent=request.parent&&db.job(request.parent);
   if(request.target) {j.target=request.target;db.save(j)}
   if(parent&&(parent.target??'codex')!==(request.target??'codex'))return fail('不同员工的上下文不能互用，请新建任务。');
   if(smartRoutes.has(request.target)){
     const plan=planFor(request.text,request.parent?parent?.target:'');
     if(plan.error||plan.target!==request.target||request.parent&&(!parent||parent.pairId!==grant.pairId||parent.status!=='done'))
       return fail('调度安排与原始请求不符，或追问已失效。未开始执行。');
   }
   if(routes.has(request.target)){
     const result=await collaborate({j,db,root,grant,request,parent,signal,now,accepting,measure,infer,gemini,buddy,send,activity,pause,isUsable,matchesIdentity,match});
     if(!result.answer)return fail(result.error,result.uncertain);
     return queueResult(j,keys,'done',result.answer.text,j.paths,result.answer.proof);
   }
   if(request.target==='workbuddy'){
     if(!buddy)return fail('本机没有启用 WorkBuddy，不会转给 Codex。');
     let prior;
     try{
       if(request.parent&&(!parent||parent.buddyTest||parent.pairId!==grant.pairId||parent.status!=='done'))throw Error();
       prior=history(db,grant.pairId,request.parent,now());
     }catch{return fail('WorkBuddy 追问上下文不可用，请核对原任务。')}
     const authorize=async()=>{
       if(signal.aborted||!accepting())return false;
       const fresh=await send('poll',{ready:accepting()});
       return !signal.aborted&&accepting()&&match(grant,fresh,now())&&fresh.runningId===id;
     };
     let result;
     try{result=await buddy.run({j,grant,request,prior,signal,authorize,activity})}
     catch{return fail('WorkBuddy 执行中断，请查原任务号。',true)}
     if(j.startedAt)j.ms=now()-j.startedAt;
     const answer=result.answer;
     if(!answer||!j.buddyReserved||signal.aborted)return fail(result.error||'WorkBuddy 未完成，请查原单。',!!result.uncertain||!!j.buddyReserved);
     try{
       j.paths=deliver(root,j,request.text,answer);
       db.remember(j,{question:request.text,answer:answer.text,files:answer.files,parent:request.parent});
       j.execution={completed:true,ok:true};j.proof=answer.proof;
     }catch{return fail('WorkBuddy 成果未核实，请在 Windows 查原单。',true)}
     return queueResult(j,keys,'done',answer.text,j.paths,answer.proof);
   }
   if(/^[【[]\s*(新建项目|项目|检查|持续开发|协作开发|项目需求|新建工程|项目档案|续接项目)(?:[\s:：\]】]|$)/u.test(request.text.trim())){
     if(!development)return fail('项目开发功能尚未启用。');
     try{
       dev=await import('./dev/job.mjs');
       choice=dev.selectProject(request.text);
       if(!choice)throw Error();
       if(parent?.project&&parent.project!==choice.alias)return fail('不能跨项目追问，请核对项目标记。');
       if(dev.continuousModes.has(choice.mode)){
         return continuous({j,grant,signal,keys,request,box,createdAt,parent,choice});
       }
       project=dev.prepare(root,choice);
       if(parent?.project&&parent.projectGeneration!==project.generation)return fail('项目登记已变化，请新建任务。');
       j.project=choice.alias;j.projectGeneration=project.generation;
     }catch{return fail('未找到可用项目，或项目名、文件、权限不符合要求。请检查电脑上的项目登记。')}
   }else if(parent?.project)return fail('追问项目任务时请保留项目标记，或使用同一别名的检查标记。');
   try{
     task={text:request.text,history:history(db,grant.pairId,request.parent,now()),inputs:choice?[]:materials(root)};
     if(!validTask(task))throw Error();
   }catch{return fail('资料不符合格式或追问上下文已过期。请核对资料夹或改为新任务。')}
   if(signal.aborted)return fail('已停止，未启动推理。');
   const m=await measure(db.salt,signal);
   if(signal.aborted)return fail('已停止，未启动推理。');
   const sampled=Date.parse(m.data.at);
   if(matchesIdentity(grant,m)&&Math.abs(now()-sampled)<=45000)observeShared(db,grant.pairId,m.data);
   if(!isUsable(m)||!matchesIdentity(grant,m)){
     pause(m.data.stop.join('。')||'账号、额度、积分或网络设置需要检查');
     return fail('本机已暂停接单，请在 Windows 检查登录、额度和授权。');
   }
   j.baseline={at:m.data.at,windows:m.data.windows,credits:m.data.credits,login:m.data.login,ordinary:m.data.ordinaryUsageAllowed};
   j.used=m.data.windows[0]?.usedPercent;j.plan=m.data.plan;j.version=m.data.version;j.model=m.data.model;j.effort=m.data.effort;
   const fresh=await send('poll',{ready:accepting()});
   if(!match(grant,fresh,now())||fresh.runningId!==id||signal.aborted||!Number.isFinite(sampled)||Math.abs(now()-sampled)>45000){
     return fail('本次执行权已失效，未启动推理。');
   }
   if(!m.data.windows.length||m.data.windows.some(w=>!Number.isFinite(w.resetsAt)||w.resetsAt*1000-now()<=(choice?580000:345000))){
     pause('额度窗口接近重置，请在刷新后恢复');
     return fail('额度即将重置或状态不可用，未启动推理。');
   }
   if(!db.reserve(j,now()))return fail('本单已登记或状态已变化，未重复启动。');
   let e;
   try{
    const started=pid=>{
      j.startedAt=now();j.pid=pid;j.status='started';db.save(j);activity(choice?'Codex 开始处理项目 '+choice.alias:'Codex 开始处理',id);
    };
    if(choice){
      const authorize=async()=>{
        if(signal.aborted)return false;
        try{
          const check=await send('poll',{ready:accepting()});
          return !signal.aborted&&match(grant,check,now())&&check.runningId===id;
        }catch{return false}
      };
      e=await dev.runJob({choice,project,id,task,started,signal,authorize,activity:v=>activity(v,id)});
    }else e=await infer(task,started,signal);
   }catch{return fail('执行中断，状态待核对。请勿重复派发。',true)}
   j.ms=j.startedAt?now()-j.startedAt:undefined;
   const {answer,...evidence}=e;
   j.execution=evidence;
   if(signal.aborted)return fail('本机已停止，执行状态待核对。',true);
   if(!j.startedAt||!e.ok||!answer||e.code!==0||!e.completed)
     return fail(choice?(e.uncertain?'项目状态待核对，请查看本机记录及备份，不要重发。':'项目未写回。'+(e.error||'命令、授权或测试未通过')+'。请查看本机记录。'):'未通过本机校验。请在 Windows 查看任务记录，勿重复派发。',!!e.uncertain);
   try{
     j.paths=deliver(root,j,request.text,answer);
     if(choice)j.paths.push(...e.projectPaths);
     db.remember(j,{question:request.text,answer:answer.text,files:answer.files,parent:request.parent});
     j.proof=answer.proof;
   }catch{return fail('本机保存成果时遇到问题，请在 Windows 核对。',true)}
   await queueResult(j,keys,'done',answer.text,j.paths,answer.proof);
 }
 // 中转确认接收和浏览器确认已读是两个独立事件。只接受同一配对已交付原单的首次确认。
 function syncAcknowledgements(grant,r){
   if(!match(grant,r,now())||!Array.isArray(r.acknowledged))return 0;
   let added=0;
   for(const entry of r.acknowledged.slice(0,100)){
     if(!validId(entry?.id)||typeof entry.ackAt!=='string')continue;
     const stamp=Date.parse(entry.ackAt);
     if(!Number.isFinite(stamp)||new Date(stamp).toISOString()!==entry.ackAt||stamp>now()+600000)continue;
     const j=db.job(entry.id);
     if(!j||j.pairId!==grant.pairId||!j.received||j.ackAt!=null||!['done','failed','uncertain'].includes(j.status)||
       stamp<j.at-600000||stamp>grant.until+600000)continue;
     j.ackAt=stamp; db.save(j); added++;
     activity('浏览器已确认收到',j.id);
   }
   return added;
 }
 // 旧单只补充已落盘且和原始交付一致的路径。单独密文可幂等重传，不改首份结果或历史正文。
 const retryAfter=new Map();
 async function syncPaths(grant,r){
   if(!match(grant,r,now())||!Array.isArray(r.missingPaths)||r.runningId||r.activeCount!==0)return;
   const missing=new Set(r.missingPaths.filter(validId).slice(0,50));
   for(const j of db.recent()){
     if(j.pairId!==grant.pairId||j.status!=='done'||!j.received||!j.proof||j.paths!==undefined||
       j.at<=now()-DAY||(!j.pathUpdate&&!missing.has(j.id))||now()<(retryAfter.get(j.id)||0))continue;
     const data=db.read(j.id,j.pairId,now());
     if(!data)continue;
     if(!data.files?.length){j.paths=[];db.save(j);continue}
     try{
       const paths=savedPaths(root,j.id,data.files);
       if(!j.pathUpdate){
         const keys=await openPair(db,grant);
         const pathBox=await keys.seal('result',j.id,{kind:'saved-paths-v1',proof:j.proof,paths});
         j.pathUpdate={pathBox};db.save(j);
       }
       if(!match(grant,r,now()))return;
       const reply=await send('paths',{pairId:j.pairId,id:j.id,pathBox:j.pathUpdate.pathBox});
       if(!match(grant,reply,now())||reply.pathsConfirmed!==j.id)throw Error();
       delete j.pathUpdate;j.paths=paths;j.pathsSentAt=now();db.save(j);
       retryAfter.delete(j.id);activity('原单文件路径已补充',j.id);
       return j.id;
     }catch{
       if(!retryAfter.has(j.id))activity('原单文件路径待核对，保留原答复',j.id);
       retryAfter.set(j.id,now()+60000);
     }
   }
 }
 let flight;
 function execute(claim,grant,signal){
   if(flight)return flight.id===claim.id&&flight.pair===grant.pairId?flight.promise:Promise.reject(Error('正在处理另一单'));
   const promise=Promise.resolve().then(async()=>{
     await processClaim(claim,grant,signal);
     if(!signal.aborted)await transmit(db.job(claim.id));
   }).finally(()=>{headings.delete(claim.id);flight=null});
   flight={id:claim.id,pair:grant.pairId,promise};
   return promise;
 }
 return {execute,recover,transmit,syncAcknowledgements,syncPaths,available:accepting};
}
