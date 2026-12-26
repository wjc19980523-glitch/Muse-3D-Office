import {join} from 'node:path';
import {existsSync,writeFileSync,rmSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {home} from './process.mjs';
import {tryProjectLock} from './dev/journal.mjs';
import {deliverySync} from './delivery.mjs';
import {staffSync} from './staff.mjs';
import {observeShared} from './audit.mjs';
import {capabilities} from './crew.mjs';
import {geminiClient} from './gemini.mjs';
import {configState} from './buddy-auth.mjs';
import {buddyClient} from './buddy.mjs';
import {preflight} from './meter.mjs';
import {prepareSchema,validId} from './execution.mjs';
import {execute} from './execution.mjs';
import {channel,url} from './channel.mjs';
import {store,getPublicKey,timeCN,DAY} from './store.mjs';
import {report} from './files.mjs';
import {runner,isUsable,identity,matchesIdentity,match,openPair} from './dispatch.mjs';
const quit=join(home,'stop.flag'),forget=join(home,'revoke.flag');
const flag=(p)=>writeFileSync(p,'1',{flush:true});
const log=(...v)=>console.log(timeCN(Date.now()).slice(-8),...v);
async function signal(action){
 flag(action==='revoke'?forget:quit);
 try{
   const send=channel(getPublicKey(home));
   await send(action);
   log(action==='revoke'?'中转授权已撤销。下次需要重新配对。':'已要求中转停止接单，配对保留。');
 }catch{log('本机已收到停止指令，中转未确认。请联网后再次执行。');process.exitCode=1}
}
async function start(tray=false){
 if(tray){
   if(process.env.SHUJIAN_TRAY!=='1'||process.stdin.isTTY||process.stdout.isTTY)throw Error('需要本机托盘窗口');
 }else if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('需要交互式终端');
 let lastStatus='';
 const notify=status=>{
   if(tray&&lastStatus!==status){lastStatus=status;console.log('SJ_TRAY:'+status)}
 };
 const db=await store(home);
 let usageProbe,probeAfter=0,rl,monitor,send,active,ctl,revoking=false,closed=false,paused=false,reason='',grant=db.get('grant'),registered=false;
 const terminate=new AbortController();
 const stop=(revoke=false)=>{
   if(revoke&&!revoking){revoking=true;flag(forget)}
   if(!closed)log('正在停止接单，等待当前请求退出。');
   closed=true;terminate.abort();ctl?.abort()
 };
 const note=(...v)=>{
   log(...v);
   try{report(home,db,v.join(' '))}catch{log('本机记录文件正被占用。')}
 };
 const pause=why=>{paused=true;reason=why;notify('paused');note('暂停接单。'+why+(tray?'。右键托盘图标选择恢复接单。':'。按 P 回车重新检查。'))};
 try{
  if(tray&&(!grant||grant.until<=Date.now()||existsSync(forget))){notify('unpaired');return}
  send=channel(db.publicKey);
  rmSync(quit,{force:true});
  if(existsSync(forget)){
    db.forget();grant=null;
    await send('revoke');rmSync(forget);log('上次撤销请求已确认。');
  }
  process.once('SIGINT',()=>stop());process.once('SIGHUP',()=>stop());process.once('SIGTERM',()=>stop());
  monitor=setInterval(()=>{if(existsSync(forget))stop(true);else if(existsSync(quit))stop()},400);
  if(tray){
    rl=createInterface({input:process.stdin,terminal:false});
    rl.on('close',()=>{if(!closed)stop()});
    rl.on('line',s=>{if(s.trim().toUpperCase()==='Q')stop()});
    process.stdout.on('error',()=>stop());
    // 登录时网络可能尚未就绪，先验证原配对，等待期间不领取任务也不运行推理。
    while(!closed){
      try{
        const r=await send('poll',{ready:false});
        if(!match(grant,r)){notify('unpaired');return}
        registered=true;break;
      }catch{
        notify('offline');
        await delay(7500,undefined,{signal:terminate.signal}).catch(()=>{});
      }
    }
    if(closed)return;
    notify('checking');
  }
  db.clean(Date.now());prepareSchema();
  console.log('\n  数茧 · Codex 工作台       '+url+'\n');
  console.log('  保持窗口打开即可接单。P 暂停或恢复，Q 停止并保留配对，R 解除配对并停止。');
  console.log('  第一次输入核对码即同意该浏览器 30 天内连续派单，本机不设每日执行次数上限。');
  console.log('  GPT 和 Codex 共用 ChatGPT 额度。Gemini 与 WorkBuddy 单独授权与计数。智能调度和协作只传本单及必要上文，不读资料夹。');
  console.log('  已登记项目允许开发任务在隔离副本运行命令并在测试通过后写回。完整交付路径将加密返回。');
  console.log('  只配对你自己的 Muse，确认代理可信、资料可分享、允许消耗套餐用量。请勿传入凭据。');
  console.log('  资料夹 '+join(home,'资料')+'\n  成果夹 '+join(home,'成果')+'\n');
  let m=await preflight(db.salt,terminate.signal),ready=false,display='',codes=[],verify=false,bad=0,lockUntil=0,choice='',failures=0,lastClean=0;
  const buddy=buddyClient(home,db),gemini=geminiClient(db);
  let buddyState='setup',collaborator='setup',gemState='setup',crew;
  const teamSend=(action,data)=>{
    if(action!=='poll')return send(action,data);
    const open=!paused&&!closed;
    crew=capabilities({ready:open&&data.ready,gemini:open?gemState:'paused',buddy:collaborator})+(buddyState==='ready'&&collaborator!=='ready'?'n':'');
    return send(action,{...data,workbuddy:open?buddyState:'paused',crew,projects:'v43'});
  };
  const syncDelivery=deliverySync(db,home,send,note);
  const syncStaff=staffSync(db,home,send,note);
  const flow=runner({db,root:home,buddy,gemini,send:teamSend,measure:preflight,infer:execute,development:true,verifiedReports:true,activity:note,pause,accepting:()=>!paused&&!closed});
  const check=()=>{
   const t=m.data;
   log('登录',t.login,t.plan??'未知',' · '+t.model+' / '+t.effort+' · 已用 '+(t.windows?.[0]?.usedPercent??'未知')+'%');
   if(t.review.length)log(t.review.join('。'));
   if(!isUsable(m))pause(t.stop.join('。')||'普通用量、积分或登录无法安全核实');
   else if(grant&&!matchesIdentity(grant,m))pause('账号或网络环境发生变化，请按 R 撤销后重新配对');
   else if(grant)observeShared(db,grant.pairId,m.data);
  };
  if(closed)return;
  check();
  if(!rl)rl=createInterface({input:process.stdin,output:process.stdout});
  rl.on('SIGINT',()=>stop());
  rl.on('line',raw=>{
   const line=raw.trim().toUpperCase();
   if(tray&&line!=='P')return;
   if(line==='Q'||line==='R'){stop(line==='R');return}
   if(line==='P'){
    if(paused){verify=true;notify('checking');log('正在重新检查。')}else pause('本人暂停，正在执行的单继续完成');
    return;
   }
   if(!grant&&!paused&&/^\d{8}$/.test(line)){choice=line;return}
   if(line)log('请使用提示中的操作，输入后回车。');
  });
  // 只读取已配对身份的套餐窗口。无推理和计费调用，失败沿用带时间的旧读数。
  const checkUsage=()=>{
   const g=grant,t=Date.now();
   if(usageProbe||active||closed||paused||!g||g.until<=t||t<probeAfter)return;
   probeAfter=t+15*60000;
   usageProbe=preflight(db.salt,terminate.signal).then(fresh=>{
     if(!closed&&!active&&g===grant&&g.until>Date.now()&&matchesIdentity(g,fresh)&&
        fresh.data.login==='ChatGPT'&&fresh.data.routeOK&&fresh.data.modelOK&&Math.abs(Date.now()-Date.parse(fresh.data.at))<45000)
       observeShared(db,g.pairId,fresh.data);
   }).catch(()=>{}).finally(()=>{usageProbe=null});
  };
  probeAfter=Date.now()+15*60000;
  const begin=(fn)=>{
    ctl=new AbortController();notify('busy');
    active=fn(ctl.signal).catch(err=>{
      if(!closed)log('本单状态需复查。仅核对或重传已保存的结果，不再执行。');
    }).finally(()=>{active=null;ctl=null;probeAfter=Math.min(probeAfter,Date.now()+15000)});
  };
  while(!closed){
   try{
    const now=Date.now();
    if(now-lastClean>300000){db.clean(now);lastClean=now}
    if(verify&&!active){
     verify=false;m=await preflight(db.salt,terminate.signal);if(closed)break;paused=false;reason='';check();display='';
    }
    ready=!!grant&&!paused&&grant.until>now&&flow.available()&&matchesIdentity(grant,m);
    if(closed)break;
    buddyState=grant&&!paused&&grant.until>now?await buddy.status(grant.pairId,terminate.signal):'paused';
    collaborator=buddyState==='ready'&&configState(home,grant.pairId)==='cli'?'ready':'paused';
    gemState=grant&&!paused&&grant.until>now?await gemini.status(grant.pairId,terminate.signal):'paused';
    const teamReady=['test','ready'].includes(buddyState)||gemState==='ready';
    let r=await teamSend('poll',{ready});registered=true;
    if(failures)log('已恢复中转连接。');failures=0;
    if(!existsSync(join(home,'registered')))flag(join(home,'registered'));
    if(closed)break;
    if(grant&&!match(grant,r)){
      if(tray){registered=false;notify('unpaired');stop();break}
      ctl?.abort();await active;db.forget();grant=null;choice='';display='';
      log('原授权已过期或被解除。');
    }
    if(!grant&&r.paired){
      await send('revoke');note('已撤销与本机记录不符的配对。');continue;
    }
    if(!grant){
     codes=[];
     for(const p of r.pending.slice(0,12)){
       if(!validId(p.pairId)||!(Date.parse(p.expiresAt)>Date.now()))continue;
       try{codes.push({...p,code:(await openPair(db,p)).code})}catch{}
     }
     const status=paused?'已暂停。'+reason:codes.length?'等待核对　'+codes.map(p=>p.code).join('　'):'正在等待 Muse 申请配对';
     if(status!==display){display=status;note(status.startsWith('等待核对')?'有新的配对申请，请核对本机窗口。':status);
       if(codes.length&&!paused)log(status+'　只输入 Muse 报出的同一组 8 位数字，回车即授权。')}
     if(choice&&!paused&&!closed){
       const same=codes.filter(p=>p.code===choice);choice='';
       if(Date.now()<lockUntil)log('核对错误次数过多，请等 5 分钟再试。');
       else if(same.length!==1){log('核对码不匹配，未授权。');if(++bad>=5){bad=0;lockUntil=Date.now()+300000}}
       else{
        const {clientKey,pairId}=same[0];
        grant={clientKey,pairId,identity:identity(m),until:Date.now()+30*DAY};
        db.set('grant',grant);display='';
        r=await send('approve',{pairId,clientKey});
        if(!match(grant,r))throw Error('配对待核对');
        bad=0;note('授权完成。有效至 '+timeCN(grant.until)+'，同一浏览器可连续派单。');continue;
       }
     }
    }else{
     flow.syncAcknowledgements(grant,r);
     if(!active&&!closed&&!paused&&r.activeCount===0)await flow.syncPaths(grant,r);
     if(!active&&r.activeCount===0)checkUsage();
     if(!active&&!closed&&!paused&&r.activeCount===0)await syncDelivery(grant,r,()=>!active&&!closed&&!paused);
     if(!closed&&(!paused||active))await syncStaff(grant,r,()=>!closed);
     if(closed)break;
     notify(paused?'paused':active||r.activeCount>0?'busy':ready||teamReady?'online':'paused');
     const state=paused?'已暂停。'+reason:'已配对，正在接单 · 到期 '+timeCN(grant.until);
     if(display!==state){display=state;note(state)}
     if(!active&&!closed){
       const g=grant;
       if(r.runningId){
         const release=tryProjectLock(home);
         if(release)begin(abort=>flow.recover(r.runningId,g,abort).finally(release));
       }
       else{
        const pending=db.recent().find(j=>j.pairId===g.pairId&&j.outbox);
        if(pending){
          try{await flow.transmit(pending)}catch(err){
           if(![409,404].includes(err.status))throw err;
           delete pending.outbox;pending.reason='中转已终止或过期，核对本机成果';db.save(pending);
          }
        }else if((ready||teamReady)&&!paused&&r.activeCount>0){
         const release=tryProjectLock(home);
         let taken=false;
         if(release)try{
           const next=await send('claim',{pairId:g.pairId,crew});
           if(next.claim&&match(g,next)&&next.runningId===next.claim.id&&!closed&&!paused){
             begin(abort=>flow.execute(next.claim,g,abort).finally(release));taken=true;
           }
         }finally{if(!taken)release()}
        }
       }
     }
    }
   }catch{
    notify('offline');
    if(!failures++)log('中转连接暂不可用，将自动恢复。不会重跑原单。');
   }
   if(!closed)await delay(failures?Math.min(12000,2500*failures):2100,undefined,{signal:terminate.signal}).catch(()=>{});
  }
 }finally{
   clearInterval(monitor);closed=true;rl?.close();ctl?.abort();
   await active;await usageProbe;
   if(revoking)db.forget();
   if(send&&(registered||revoking)){
    try{
      await send(revoking?'revoke':'stop');
      if(revoking)rmSync(forget,{force:true});
      note(revoking?'已撤销配对并停止。':'已停止接单，保留配对。');
    }catch{log('本机已停止，中转暂未确认。联网后请使用相应停止或撤销入口。')}
   }
   db.close();if(lastStatus!=='unpaired')notify('stopped');
 }
}
try{
 const action=process.argv[2];
 if(action==='start'||action==='tray')await start(action==='tray');else if(action==='stop'||action==='revoke')await signal(action);else throw Error();
}catch(e){
 if(process.argv[2]==='tray')console.log('SJ_TRAY:'+(e.message==='已有接单窗口正在运行'?'duplicate':'error'));
 console.error(e.message==='已有接单窗口正在运行'?'已有接单窗口正在运行。请检查右下角数茧图标或原工作台窗口。':'未能启动或继续。请核对网络、Windows 普通用户权限、官方 CLI 和本机配置。');
 process.exitCode=1;
}
