// One verified iPhone per active pairing. The relay stays network-isolated.
// Only a signed, encrypted envelope crosses the sender boundary.
import { createECDH, createCipheriv, generateKeyPairSync, sign, hkdfSync, randomBytes,
  createHash, timingSafeEqual, createPrivateKey, createPublicKey, ECDH } from 'node:crypto';
import { mkdirSync, lstatSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { requireThat } from './round.mjs';

const minute=60_000, repeat=360*minute;
const taskNames=new Set(['gpt','gemini','codex','workbuddy']);
const taskKinds=new Set(['start','handoff','return','done','failed','uncertain']);
const terminal=new Set(['done','failed','uncertain']);
// Explicitly construct every permitted payload. Job ids and user-controlled
// strings must never reach a lock screen or the sender's private queue.
function taskPayload(info) {
  if(!taskKinds.has(info?.event)||!taskNames.has(info.employee))return null;
  const payload={kind:'task',event:info.event,employee:info.employee};
  if(info.event==='handoff'||info.event==='return'){
    if(!taskNames.has(info.from)||info.employee===info.from)return null;
    payload.from=info.from;
  }
  return payload;
}
const service='https://web.push.apple.com';
const rand=()=>randomBytes(16).toString('hex');
const hash=v=>createHash('sha256').update(v).digest('hex');
const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
const decode=v=>Buffer.from(v,'base64url');
const kdf=(key,salt,info,n)=>Buffer.from(hkdfSync('sha256',key,salt,info,n));
const valid=(v,n)=>typeof v==='string'&&decode(v).length===n&&decode(v).toString('base64url')===v;
function subscription(b) {
  requireThat(Object.keys(b).length===3&&typeof b.token==='string'&&/^[\w.~-]{16,1800}$/.test(b.token)
    &&valid(b.p256dh,65)&&valid(b.auth,16)&&decode(b.p256dh)[0]===4);
  let point;
  try { point=ECDH.convertKey(decode(b.p256dh),'prime256v1'); } catch {}
  requireThat(point?.equals(decode(b.p256dh)));
  return {token:b.token,p256dh:b.p256dh,auth:b.auth};
}
function keypair() {
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  return privateKey.export({format:'jwk'});
}
function publicKey(key) {
  const jwk=createPublicKey(createPrivateKey({key,format:'jwk'})).export({format:'jwk'});
  return Buffer.concat([Buffer.of(4),decode(jwk.x),decode(jwk.y)]).toString('base64url');
}
// RFC 8291, RFC 8188 (one final record) and RFC 8292. Separate signing and message keys.
function seal(s,key,pub,data,t,subject) {
  const salt=randomBytes(16), ephemeral=createECDH('prime256v1');
  const server=ephemeral.generateKeys(),device=decode(s.p256dh);
  const ikm=kdf(ephemeral.computeSecret(device),decode(s.auth),
    Buffer.concat([Buffer.from('WebPush: info\0'),device,server]),32);
  const cipher=createCipheriv('aes-128-gcm',kdf(ikm,salt,'Content-Encoding: aes128gcm\0',16),
    kdf(ikm,salt,'Content-Encoding: nonce\0',12));
  const record=Buffer.alloc(160);
  const n=record.write(JSON.stringify(data));
  requireThat(n<record.length);
  record[n]=2;
  const body=Buffer.concat([salt,Buffer.of(0,0,16,0,65),server,cipher.update(record),cipher.final(),cipher.getAuthTag()]);
  const jwt=encode({typ:'JWT',alg:'ES256'})+'.'+encode({
    aud:service,exp:Math.floor(t/1000)+3600,sub:subject
  });
  const sig=sign('sha256',Buffer.from(jwt),{key:createPrivateKey({key,format:'jwk'}),dsaEncoding:'ieee-p1363'}).toString('base64url');
  return {endpoint:service+'/'+s.token,authorization:'vapid t='+jwt+'.'+sig+', k='+pub,body:body.toString('base64url')};
}
function read(path) {
  const st=lstatSync(path,{throwIfNoEntry:false});
  if(!st)return null;
  if(!st.isFile()||st.nlink!==1||st.size>16384)throw Error('invalid notification data');
  return JSON.parse(readFileSync(path,'utf8'));
}
function atomic(path,value) {
  const tmp=path+'.new';
  discard(tmp);
  writeFileSync(tmp,JSON.stringify(value),{mode:0o600,flag:'wx',flush:true});
  renameSync(tmp,path);
}
function discard(path) {
  try {unlinkSync(path)} catch(e){if(e.code!=='ENOENT')throw e}
}
export function phonePush({dbPath,now,base='https://office.example.test/'}) {
  const disk=dbPath!==':memory:';
  const folder=join(dirname(dbPath),'iphone'),state=join(dirname(dbPath),'iphone-state.json');
  const out=join(folder,'outbox.json'),receipt=join(folder,'receipt.json');
  if(disk) {
    mkdirSync(folder,{recursive:true,mode:0o700});
    const st=lstatSync(folder);
    if(!st.isDirectory()||st.isSymbolicLink()||
      (process.platform==='linux'&&((st.mode&0o777)!==0o700||st.uid!==process.getuid())))throw Error('invalid notification folder');
  }
  const blank=key=>({key,owner:null,sub:null,updatedAt:null,active:{},pending:null,last:null,testAt:null,ack:null});
  let s=(disk&&read(state))||blank(keypair()),waitingAlert=null;
  const pub=publicKey(s.key);
  function save(next) {
    if(disk)atomic(state,next);
    s=next;
  }
  if(disk&&!s.owner)save(s);
  function reset(last=null,taskLast=null) {
    if(disk){ discard(out);discard(receipt); }
    waitingAlert=null;
    save({...blank(s.key),owner:last||taskLast?s.owner:null,updatedAt:now(),last,taskLast});
  }
  function binding(owner) {
    if(s.owner&&(!owner||hash(owner)!==s.owner))reset();
    if(!s.pending&&disk&&lstatSync(out,{throwIfNoEntry:false}))discard(out);
  }
  function queue(kind,categories,changes={},attempt=0,item=null) {
    const t=now(),id=rand(),test=kind==='test',ack=test?rand():null;
    const data=item?taskPayload(item):{kind,categories,...(test?{ack}:{})},ttl=test||item?300:900;
    if(!data||item&&item.until<=t)return;
    const next={...s,...changes};
    const sealed=seal(next.sub,s.key,pub,data,t,new URL("resources/",base).href);
    const expiresAt=item?Math.min(item.until,t+minute):t+120000;
    const label=item?{event:item.event}:{kind};
    const last={...label,at:t,state:'queued'};
    const pending={id,kind,categories,attempt,expiresAt,...label};
    const prior=s;
    save({...next,pending,...(item?{taskLast:last}:{last}),...(test?{testAt:t,ack:hash(ack)}:{})});
    try{if(disk)atomic(out,{...sealed,id,expiresAt,ttl})}
    catch(e){save(prior);throw e}
  }
  function collect() {
    const p=s.pending;
    if(!p)return;
    const r=disk?read(receipt):null;
    const t=now();
    if(r?.id!==p.id&&t<p.expiresAt)return;
    const status=r?.id===p.id?r.status:0;
    if(disk){discard(out);discard(receipt)}
    if(p.kind==='task'){
      // An absent/failed ACK may be ambiguous. Never repeat a task message
      // or overwrite the independent test receipt and alert retry state.
      const taskLast={event:p.event,at:t,state:[200,201,202,204].includes(status)?'accepted':'failed'};
      if([404,410].includes(status))return reset(null,{...taskLast,state:'expired'});
      return save({...s,pending:null,taskLast});
    }
    const last={kind:p.kind,at:t,state:'failed'};
    if([404,410].includes(status))return reset({...last,state:'expired'});
    if([200,201,202,204].includes(status))last.state='accepted';
    const retry=(status===0||status===429||status>=500)&&p.attempt<2&&p.kind!=='test'
      ? {...p,at:t+(p.attempt+1)*minute}:null;
    save({...s,pending:null,last,retry});
  }

  const permits=event=>s.sub&&s.tasksEnabled!==false&&(event!=='handoff'||s.handoffs!==false);
  const queued=()=>!!s.tasks?.length||s.pending?.kind==='task'||!!waitingAlert;
  function drain(owner) {
    if(!queued()&&!waitingAlert)return;
    binding(owner);collect();
    if(!owner||!s.sub||s.pending)return;
    if(waitingAlert){
      const categories=waitingAlert;
      waitingAlert=null;
      observe(owner,categories);
      if(s.pending||!s.sub)return;
    }
    if(!s.tasks?.length)return;
    const [item,...tasks]=s.tasks.filter(i=>i.until>now()&&permits(i.event)&&taskPayload(i));
    if(!item)return save({...s,tasks:[]});
    queue('task',[],{tasks},0,item);
  }
  // Bind the deferred delivery to the exact subscription present at commit.
  // No storage I/O or envelope signing runs inside a dispatch transaction.
  function prepare(owner,notice,expires) {
    const data=taskPayload(notice);
    if(!owner||hash(owner)!==s.owner||!data||!permits(data.event)||!Number.isSafeInteger(expires))return;
    const sub=s.sub,until=Math.min(expires,now()+2*minute);
    return ()=>{
      if(sub!==s.sub||!permits(data.event)||until<=now())return;
      collect();
      if(sub!==s.sub)return;
      const item={...data,until};
      if(!s.pending&&!s.tasks?.length&&!waitingAlert)return queue('task',[],{},0,item);
      const tasks=(s.tasks??[]).filter(i=>i.until>now()&&permits(i.event));
      // Sender polls every 12 seconds. Keep at most eight waiting, favour
      // terminal notifications, and drop stale events instead of replaying.
      if(tasks.length>=8){
        const i=tasks.findIndex(i=>!terminal.has(i.event));
        if(i<0&&!terminal.has(item.event))return;
        tasks.splice(Math.max(i,0),1);
      }
      tasks.push(item);
      save({...s,tasks});
      drain(owner);
    };
  }

  function change(owner,action,body) {
    binding(owner);
    requireThat(owner,403);
    collect();
    if(action==='push-tasks'){
      requireThat(Object.keys(body).length===2&&typeof body.enabled==='boolean'&&typeof body.handoffs==='boolean');
      requireThat(s.sub,409,'请先绑定本人手机');
      const keep=event=>body.enabled&&(event!=='handoff'||body.handoffs);
      const cancel=s.pending?.kind==='task'&&!keep(s.pending.event);
      if(cancel&&disk){discard(out);discard(receipt)}
      save({...s,tasksEnabled:body.enabled,handoffs:body.handoffs,
        tasks:(s.tasks??[]).filter(i=>keep(i.event)&&i.until>now()),
        ...(cancel?{pending:null,taskLast:null}:{})});
      return;
    }
    if(action==='subscribe') {
      const sub=subscription(body);
      if(s.sub){
        requireThat(Object.keys(sub).every(k=>sub[k]===s.sub[k]),409,'已绑定一台手机，请先解绑');
        return;
      }
      queue('test',[],{owner:hash(owner),sub,updatedAt:now()});
      return;
    }
    requireThat(Object.keys(body).length===0);
    if(action==='unsubscribe')return reset();
    requireThat(action==='push-test'&&s.sub&&!s.pending,409,'请检查订阅或稍候再试');
    requireThat(!s.testAt||now()-s.testAt>=minute,429,'请稍候再试');
    queue('test',[]);
  }
  function seen(owner,body) {
    binding(owner);
    if(!s.ack||!s.sub||!owner||now()-s.testAt>10*minute||
      typeof body.ack!=='string'||!/^[a-f0-9]{32}$/.test(body.ack)||
      !timingSafeEqual(Buffer.from(hash(body.ack)),Buffer.from(s.ack)))return;
    if(s.last?.kind==='test'){
      if(disk&&s.pending?.kind==='test'){discard(out);discard(receipt)}
      save({...s,ack:null,...(s.pending?.kind==='test'?{pending:null}:{}),last:{kind:'test',at:now(),state:'delivered'}});
    }else save({...s,ack:null});
  }
  function observe(owner,categories) {
    binding(owner);
    if(!owner||!s.sub)return;
    collect();
    if(s.pending?.kind==='task')waitingAlert=categories;
    if(!s.sub||s.pending)return;
    waitingAlert=null;
    const t=now();
    const active=Object.fromEntries(categories.map(k=>[k,s.active[k]??0]));
    const due=categories.filter(k=>!active[k]||t-active[k]>=repeat);
    if(due.length){
      for(const k of due)active[k]=t;
      queue('alert',due,{active,retry:null});
    }else if(!categories.length&&Object.keys(s.active).length){
      queue('recovery',Object.keys(s.active),{active,retry:null});
    }else if(s.retry&&s.retry.at<=t){
      const p=s.retry;
      const retry=p.kind==='alert'?p.categories.filter(k=>categories.includes(k)):categories.length?[]:p.categories;
      if(retry.length)queue(p.kind,retry,{active,retry:null},p.attempt+1);
      else save({...s,active,retry:null});
    }else if(Object.keys(s.active).length!==categories.length)save({...s,active});
  }
  function status(owner,includeTasks=false) {
    binding(owner);collect();
    return {available:true,enabled:Boolean(s.sub),publicKey:pub,updatedAt:s.updatedAt,last:s.last,
      ...(includeTasks?{task:{enabled:s.tasksEnabled!==false,handoffs:s.handoffs!==false,last:s.taskLast??null}}:{})};
  }
  return {status,change,seen,observe,binding,prepare,drain,queued};
}
