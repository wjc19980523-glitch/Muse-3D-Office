// Owner-only summaries. Read Linux counters from the existing isolated relay; no shell,
// container socket, customer file content or host directory mount is needed.
import { readFileSync, readdirSync, lstatSync, statfsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomBytes, randomInt, timingSafeEqual, createHash } from 'node:crypto';
import { phonePush } from './push.mjs';
import { requireThat } from './round.mjs';

const MiB = 1024 ** 2, minute = 60000, sessionTTL = 8 * 60 * minute;
const limits = Object.freeze({dataBytes:100*MiB, diskPct:80, memAvailable:500*MiB});
const digest = s => createHash('sha256').update(s).digest();
const equal = (s, d) => timingSafeEqual(digest(s),d);
const cleanNumber = n => Number.isFinite(n) && n>=0 ? n : null;
const safe = fn => { try { return fn() } catch { return null } };
const read = path => readFileSync(path,'utf8').trim();
function cpuTicks() {
  const t = read('/proc/stat').split('\n',1)[0].trim().split(/\s+/).slice(1,9).map(Number);
  return { total:t.reduce((a,b)=>a+b,0), idle:t[3]+t[4] };
}
function cpuUsage() {
  const us = safe(()=>Number(read('/sys/fs/cgroup/cpu.stat').match(/^usage_usec (\d+)$/m)[1]));
  if (us!==null) return us;
  const {user,system}=process.cpuUsage();
  return system+user;
}
function counters() {
  return {host:safe(cpuTicks),cpu:cpuUsage(),elapsed:performance.now()};
}
const percent = n => Math.round(n*10000)/100;

export function systemMetrics(dbPath) {
  const dir = dirname(dbPath);
  let previous = null, cpuPct = null, relayPct = null;
  function sample() {
    if (process.platform !== 'linux'||dbPath===':memory:') return;
    const next = counters();
    if (previous) {
      const dt = next.elapsed-previous.elapsed;
      if (dt<1000) return;
      const total=next.host?.total-previous.host?.total;
      cpuPct=total>0 ? percent(1-(next.host.idle-previous.host.idle)/total) : null;
      relayPct=percent((next.cpu-previous.cpu)/1000/dt);
    }
    previous=next;
  }
  sample();
  function snapshot() {
    if (process.platform!=='linux'||dbPath===':memory:') return {host:{}, relay:{}};
    sample();
    const mem=safe(()=>read('/proc/meminfo'))||'';
    const disk=safe(()=>statfsSync(dir));
    const dataBytes=safe(()=>readdirSync(dir,{withFileTypes:true}).reduce((sum,f)=>{
      if (!f.isFile()) return sum;
      const info=lstatSync(join(dir,f.name));
      return sum+(info.isFile()?info.size:0);
    },0));
    const used=disk?.blocks-disk?.bfree;
    const memUsed=safe(()=>Number(read('/sys/fs/cgroup/memory.current'))) ??
      safe(()=>Number(read('/sys/fs/cgroup/memory/memory.usage_in_bytes')));
    const memLimit=safe(()=>Number(read('/sys/fs/cgroup/memory.max'))) ??
      safe(()=>Number(read('/sys/fs/cgroup/memory/memory.limit_in_bytes')));
    const cpuLimit=safe(()=>{
      const [quota,period]=read('/sys/fs/cgroup/cpu.max').split(/\s+/).map(Number);
      return quota/period
    });
    return {host:{
      cpuPct,memTotal:Number(mem.match(/^MemTotal:\s+(\d+)/m)?.[1])*1024,
      memAvailable:Number(mem.match(/^MemAvailable:\s+(\d+)/m)?.[1])*1024,
      diskTotal:disk?.blocks*disk?.bsize,diskAvailable:disk?.bavail*disk?.bsize,
      diskPct:percent(used/(used+disk?.bavail))
    },relay:{cpuPct:relayPct,cpuLimit,memLimit,memUsed,dataBytes}};
  }
  snapshot.sample=sample;
  return snapshot;
}

function take(data,names) {
  return Object.fromEntries(names.map(k=>[k,cleanNumber(data?.[k])]));
}
function summary(raw,counts) {
  const host=take(raw?.host,['cpuPct','memTotal','memAvailable','diskTotal','diskAvailable','diskPct']);
  const relay={...take(raw?.relay,['cpuPct','cpuLimit','memUsed','memLimit','dataBytes']),...counts};
  const alerts=[],categories=[];
  const warn=(category,text)=>{categories.push(category);alerts.push(text)};
  if(relay.dataBytes>=limits.dataBytes)warn('storage','平台数据已达 100 MiB，请检查缓存和数据库占用。');
  if(host.diskPct>=limits.diskPct)warn('disk','服务器磁盘已使用 80% 或以上，请检查可用空间。');
  if(host.memAvailable!==null&&host.memAvailable<limits.memAvailable)warn('memory','服务器可用内存低于 500 MiB，请检查负载。');
  if([relay.dataBytes,host.diskPct,host.memAvailable].includes(null))warn('metrics','部分容量指标暂不可用，预警检查不完整。');
  return {host,relay,limits,alerts,categories};
}

// A code authorizes a short-lived resource session, never browser pairing or job APIs.
// Keep only digests in process memory. Neither the code nor the cookie goes in any URL.
export function resources({store,dbPath,metrics,now,base,local,rate,getCookie,readJSON,json,tag}) {
  const readSystem=metrics??systemMetrics(dbPath);
  const cookieName=(local?'':'__Secure-')+'resource_'+tag;
  const cookiePath=base.pathname+'api/resources/';
  const sessions=new Map();
  const phone=safe(()=>phonePush({dbPath,now,base}));
  const binding=()=>safe(()=>phone?.binding(store.binding()));
  binding();
  let closed=false,timer;
  function schedule(){
    if(closed||timer||!phone?.queued())return;
    timer=setTimeout(()=>{
      timer=null;
      safe(()=>phone.drain(store.binding()));
      schedule();
    },2500);
    timer.unref();
  }
  schedule();
  function task(owner,notice,until){
    const dispatch=phone?.prepare(owner,notice,until);
    if(!dispatch||closed)return;
    setImmediate(()=>{
      if(closed)return;
      safe(()=>{if(store.binding()===owner)dispatch()});
      schedule();
    });
  }
  let pending=null, windows=null, lastCleanup=null, lastAlert=null;
  function prune(){
    const t=now(), owner=store.binding();
    if(!owner)binding();
    if(pending&&(pending.until<=t||owner!==pending.owner))pending=null;
    if(windows&&windows.owner!==owner)windows=null;
    if(lastCleanup&&lastCleanup.owner!==owner)lastCleanup=null;
    if(lastAlert&&lastAlert.owner!==owner)lastAlert=null;
    for(const [hash,s] of sessions)if(s.until<=t||s.owner!==owner)sessions.delete(hash);
    return owner;
  }
  function issue(body) {
    const names=['files','bytes','backupFiles','backupBytes'];
    requireThat(typeof body.workerKey==='string'&&body.workerKey.length===87&&
      Object.keys(body).length===5&&names.every(k=>typeof body[k]==='string'&&/^(0|[1-9]\d{0,14})$/.test(body[k])));
    const owner=store.binding(body.workerKey);
    requireThat(owner,403,'需要原工作台与有效配对');
    prune();
    const code=String(randomInt(1_000_000_000_000)).padStart(12,'0');
    const at=now(),expiresAt=at+3*minute;
    pending={owner,until:expiresAt,digest:digest(code),tries:0};
    windows={owner,info:{at,...Object.fromEntries(names.map(k=>[k,Number(body[k])]))}};
    return {code,expiresAt};
  }
  const cookie=(res,token,maxAge)=>res.setHeader('Set-Cookie',cookieName+'='+token+
      '; Path='+cookiePath+'; Max-Age='+maxAge+'; HttpOnly; SameSite=Strict'+(local?'':'; Secure'));
  function observe(owner,counts) {
    const {categories,...result}=summary(safe(readSystem),counts);
    safe(()=>phone?.observe(owner,categories));
    if(owner&&result.alerts.length)lastAlert={owner,info:{at:now(),alerts:result.alerts}};
    return result;
  }
  function report(s,withTasks) {
    const current=observe(s.owner,store.counts());
    return {at:now(),expiresAt:s.until,...current,lastAlert:lastAlert?.info??null,
      windows:windows?.info??null,cleanup:lastCleanup?.info??null,
      push:safe(()=>phone?.status(s.owner,withTasks))??{available:false,enabled:false,publicKey:'',updatedAt:null,last:null}};
  }
  async function handle(req,res,action,ip) {
    const h=req.headers,get=action==='status';
    const withTasks=h['x-task-notices']==='1'||action==='push-tasks';
    requireThat(['status','cleanup','login','logout','subscribe','unsubscribe','push-test','push-receipt','push-tasks'].includes(action),404,'地址无效');
    requireThat(req.method===(get?'GET':'POST'),405,'请求方法无效');
    rate('resource:'+ip,48);
    requireThat(h['x-resource-panel']==='1' && (h.origin===base.origin||get&&!h.origin)
      && (!h['sec-fetch-site']||h['sec-fetch-site']==='same-origin'),403,'请从本人资源中心访问');
    const body=get?{}:await readJSON(req,action==='subscribe'?2048:256);
    const owner=prune();
    if(action==='push-receipt'){
      rate('resource-receipt:'+ip,12);
      requireThat(Object.keys(body).length===1&&typeof body.ack==='string'&&/^[0-9a-f]{32}$/.test(body.ack));
      phone?.seen(owner,body);
      return json(res,200,{ok:true});
    }
    const token=getCookie(h.cookie,cookieName);
    const key=token?digest(token).toString('hex'):'';
    const error='请在本人 Windows 工作台重新取得一次性验证码';
    if(action==='login'){
      rate('resource-login:'+ip,10);
      requireThat(Object.keys(body).length===1&&typeof body.code==='string'&&/^\d{12}$/.test(body.code),403,error);
      requireThat(owner&&pending,403,error);
      if(!equal(body.code,pending.digest)){
        if(++pending.tries>=8)pending=null;
        requireThat(false,403,error);
      }
      pending=null;
      const next=randomBytes(32).toString('base64url'),s={owner,until:now()+sessionTTL};
      const result=report(s,withTasks);
      sessions.delete(key);
      if(sessions.size>=4)sessions.delete(sessions.keys().next().value);
      sessions.set(digest(next).toString('hex'),s);
      cookie(res,next,sessionTTL/1000);
      return json(res,200,result);
    }
    const s=sessions.get(key);
    requireThat(owner&&s&&s.owner===owner,403,error);
    if(action==='logout'){
      requireThat(Object.keys(body).length===0);
      sessions.delete(key);cookie(res,'',0);
      return json(res,200,{ok:true});
    }
    if(['subscribe','unsubscribe','push-test','push-tasks'].includes(action)){
      requireThat(phone,503,'通知暂时不可用');
      rate('resource-phone:'+owner,8);
      phone.change(owner,action,body);
    }
    if(action==='cleanup'){
      requireThat(Object.keys(body).length===1&&body.confirm==='expired-only',400,'仅允许清理过期缓存');
      rate('resource-clean:'+ip,4);
      lastCleanup={owner,info:store.cleanExpired(owner)};
    }
    return json(res,200,report(s,withTasks));
  }
  return {issue,handle,binding,task,close(){closed=true;clearTimeout(timer)},
    tick(){const owner=prune();if(owner)observe(owner,{})}};
}
