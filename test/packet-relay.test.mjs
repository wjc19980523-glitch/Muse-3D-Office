// 合成身份与密文，内存或独立临时 SQLite。HTTP 测试仅使用本机回环。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createHash,randomBytes,randomUUID} from 'node:crypto';
import {request} from 'node:http';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createStore,Refusal} from '../relay/round.mjs';
import {createRelay} from '../relay/server.mjs';

const key=()=>createECDH('prime256v1').generateKeys('base64url');
const box=(n=30)=>randomBytes(n).toString('base64url');
const hash=s=>createHash('sha256').update(s,'utf8').digest('base64url');
const reader=()=>{const token=box(32);return {token,reader:hash(token),stats:box()}};
const envelope=(pairId,id,r)=>({pairId,id,reader:r.reader,packet:box(),wrapped:box(),ownerBox:box()});
const reject=(fn,status)=>assert.throws(fn,e=>e instanceof Refusal&&e.status===status);
const DAY=86400000, start=Date.UTC(2030,0,1);
function local(t,disk=false){
  const root=disk?mkdtempSync(join(tmpdir(),'sj-包模拟-')):null;
  const file=disk?join(root,'temp.sqlite'):':memory:';
  let now=start,owner,db;
  const open=()=>createStore(file,()=>now);
  t.after(()=>{db?.close();if(root)rmSync(root,{recursive:true,force:true,maxRetries:3})});
  db=open();
  const workerKey=key(),clientKey=key(),pairId=randomUUID();
  const work=(op,data={})=>db.worker(op,{workerKey,...data});
  const poll=()=>work('poll',{ready:true});
  const browse=(op='state',body={})=>{
    const next=box(),res=db.browser(op,body,owner,next);
    if(res.renew)owner=next;
    return res.state;
  };
  const pair=()=>{
    poll();browse();browse('pair',{pairId,clientKey});work('approve',{pairId,clientKey});browse();
  };
  const sync=r=>work('reader',{pairId,reader:r.reader,stats:r.stats});
  const upload=p=>work('packet',p);
  function job(status='done'){
    const id=randomUUID(),input=box(),result=box();
    browse('submit',{id,pairId,box:input});
    if(status==='cancelled')browse('cancel',{id});
    else if(status!=='queued'){
      assert.equal(work('claim',{pairId}).claim.id,id);
      if(status!=='running')work('finish',{pairId,id,status,result});
    }
    return {id,input,result};
  }
  return {work,poll,pairId,workerKey,browse,pair,sync,upload,job,advance:ms=>{now+=ms},get db(){return db},
    reopen(edit){
      db.close();db=undefined;
      if(edit){
        const tmp=new DatabaseSync(file);
        try{edit(tmp)}finally{tmp.close()}
      }
      db=open();
    }};
}

test('资料包升级保留授权、历史、路径及已读；派单端和手机只拿到各自需要的密文',t=>{
  const f=local(t,true),{pairId}=f,r=reader(),{token,stats}=r;
  assert.ok(!Object.hasOwn(f.poll(),'missingPackets'));
  f.pair();
  const {id,input,result}=f.job(),pathBox=box(),p=envelope(pairId,id,r);
  f.work('paths',{pairId,id,pathBox});f.browse('ack',{id});
  const original=f.browse('read',{id}).detail;
  assert.equal(original.result,result);assert.equal(original.box,input);assert.equal(original.pathBox,pathBox);
  const originalBytes=f.db.counts().cipherBytes;
  f.reopen(db=>db.exec('DROP TABLE job_packets; DROP TABLE packet_readers'));
  assert.deepEqual(f.poll().missingPackets,[id]);
  reject(()=>f.browse('packet',{id}),404);reject(()=>f.upload(p),409);
  assert.equal(f.sync(r).readerConfirmed,true);
  assert.deepEqual(f.db.pickup({token}),{pairId,stats,jobs:[]});
  assert.equal(f.upload(p).packetConfirmed,id);assert.equal(f.upload(p).packetConfirmed,id);
  f.reopen(db=>{
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM packet_readers').all()).includes(token));
  });
  assert.deepEqual(f.poll().missingPackets,[]);
  assert.deepEqual(f.poll().acknowledged,[{id,ackAt:original.ackAt}]);
  const state=f.browse();
  assert.equal(state.jobs[0].hasPacket,true);
  for(const value of [p.packet,p.wrapped,p.ownerBox,r.reader,r.stats])assert.ok(!JSON.stringify(state).includes(value));
  assert.deepEqual(f.browse('read',{id}).detail,{...original,hasPacket:true});
  assert.deepEqual(f.browse('packet',{id}).detail,{...original,hasPacket:true,packet:p.packet,wrapped:p.wrapped});
  const list={pairId,stats,jobs:[{id,completedAt:original.completedAt}]};
  assert.deepEqual(f.db.pickup({token}),list);
  assert.deepEqual(f.db.pickup({token,id}),{...list,detail:{id,packet:p.packet,ownerBox:p.ownerBox}});
  assert.equal(f.db.counts().cipherBytes,originalBytes+stats.length+p.packet.length+p.wrapped.length+p.ownerBox.length);
  const guest=f.db.browser('state',{},null,box()).state;
  assert.deepEqual(Object.keys(guest).sort(),['online','phase','presence']);
});

test('普通更新只覆盖加密总览，换读者即时清包，旧凭证及迟到重传失败，原单保持可读',t=>{
  const f=local(t),a=reader(),b=reader(),{pairId}=f;
  f.pair();f.sync(a);
  const jobs=[f.job(),f.job()],ids=jobs.map(x=>x.id).reverse();
  const packs=jobs.map(j=>envelope(pairId,j.id,a));
  for(const p of packs)f.upload(p);
  for(const name of ['packet','wrapped','ownerBox'])reject(()=>f.upload({...packs[0],[name]:box()}),409);
  const stats=box(50);f.sync({...a,stats});
  assert.equal(f.db.pickup({token:a.token}).stats,stats);
  assert.deepEqual(f.db.pickup({token:a.token}).jobs.map(j=>j.id),ids);
  reject(()=>f.sync({...b,stats:'bad'}),400);
  assert.equal(f.db.pickup({token:a.token}).jobs.length,2);
  f.sync(b);assert.equal(f.db.pickup({token:b.token}).jobs.length,0);
  reject(()=>f.db.pickup({token:a.token}),403);reject(()=>f.db.pickup({token:b.token,id:ids[0]}),403);
  assert.deepEqual(f.poll().missingPackets,ids);
  for(const p of packs)reject(()=>f.upload(p),409);
  for(const {id,result} of jobs){
    const detail=f.browse('read',{id}).detail;
    assert.equal(detail.result,result);assert.ok(!Object.hasOwn(detail,'hasPacket'));
    reject(()=>f.browse('packet',{id}),404);
    f.upload(envelope(pairId,id,b));
  }
  f.work('stop');assert.equal(f.db.pickup({token:b.token}).jobs.length,2);
  f.browse('revoke',{pairId});reject(()=>f.db.pickup({token:b.token}),403);
  assert.equal(f.db.counts().cipherBytes,0);assert.ok(!Object.hasOwn(f.poll(),'missingPackets'));
});

test('仅当前配对 done 可补传，严格字段和各自长度、规范编码，任何无效密文均不覆盖原资料',t=>{
  const f=local(t),r=reader(),{pairId}=f;
  f.pair();f.sync(r);
  for(const status of ['failed','uncertain','cancelled','running','queued']){
    const {id}=f.job(status);
    reject(()=>f.upload(envelope(pairId,id,r)),409);
  }
  assert.deepEqual(f.poll().missingPackets,[]);
  f.work('stop');f.poll();
  const {id}=f.job(),p=envelope(pairId,id,r);
  reject(()=>f.upload({...p,id:randomUUID()}),404);
  reject(()=>f.upload({...p,pairId:randomUUID()}),403);
  reject(()=>f.work('reader',{pairId:randomUUID(),stats:r.stats,reader:r.reader}),403);
  reject(()=>f.upload({...p,workerKey:key()}),409);
  reject(()=>f.upload({...p,reader:hash('other')}),409);
  reject(()=>f.upload({...p,extra:box()}),400);
  for(const bad of ['A'.repeat(43)+'=', 'A'.repeat(42)+'B', box(31), box(33),null]){
    reject(()=>f.sync({...r,reader:bad}),400);
    reject(()=>f.upload({...p,reader:bad}),400);
    reject(()=>f.db.pickup({token:bad}),403);
  }
  for(const [name,max] of [['packet',524288],['wrapped',2048],['ownerBox',2048],['stats',65536]]){
    for(const value of [false,box(29),'A'.repeat(41),'A'.repeat(42)+'B','.'.repeat(48),'A'.repeat(max+4)]){
      reject(()=>name==='stats'?f.sync({...r,stats:value}):f.upload({...p,[name]:value}),400);
    }
  }
  assert.deepEqual(f.poll().missingPackets,[id]);
  f.upload(p);assert.equal(f.db.pickup({token:r.token,id}).detail.packet,p.packet);
});

test('只读领取不延长授权、不产生已读，24 小时后清理不波及新包；手动清理计入包大小',t=>{
  const f=local(t),{pairId}=f,r=reader(),{token}=r;
  f.pair();f.sync(r);
  const old=f.job();f.upload(envelope(pairId,old.id,r));
  const bytes=f.db.counts().cipherBytes-r.stats.length;
  f.advance(DAY-1000);f.poll();f.sync(r);
  const recent=f.job();f.upload(envelope(pairId,recent.id,r));
  f.advance(1000);
  reject(()=>f.db.pickup({token,id:old.id}),403);
  assert.deepEqual(f.db.pickup({token}).jobs.map(j=>j.id),[recent.id]);
  assert.equal(f.db.counts().taskCount,2);
  const clean=f.db.cleanExpired(pairId);
  assert.equal(clean.jobs,1);assert.equal(clean.bytes,bytes);
  assert.equal(f.db.counts().taskCount,1);assert.deepEqual(f.poll().acknowledged,[]);
  assert.equal(f.browse('packet',{id:recent.id}).detail.id,recent.id);
  f.advance(DAY-1000);reject(()=>f.db.pickup({token}),403);
  f.db.sweep();assert.equal(f.db.counts().cipherBytes,0);
  f.sync(r);f.advance(29*DAY);reject(()=>f.db.pickup({token}),403);f.db.sweep();
  assert.equal(f.db.binding(),null);assert.equal(f.db.counts().cipherBytes,0);
});

test('轮询只列最近五十个未补包任务，补齐后自动露出更早任务',t=>{
  const f=local(t),r=reader();f.pair();
  const ids=Array.from({length:53},()=>f.job().id).reverse();
  assert.deepEqual(f.poll().missingPackets,ids.slice(0,50));
  f.sync(r);f.upload(envelope(f.pairId,ids[0],r));
  assert.deepEqual(f.poll().missingPackets,ids.slice(1,51));
  f.work('revoke');reject(()=>f.db.pickup({token:r.token}),403);
  assert.equal(f.db.counts().cipherBytes,0);
});

async function transport(t){
  let now=start;
  const origin='https://packets.example.test',prefix='/dispatch/',secret=box(32),workerKey=key();
  const server=createRelay({url:origin+prefix,secret,dbPath:':memory:',now:()=>now});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{const closed=once(server,'close');server.close();await closed});
  function send(path,value,headers={}){
    const body=typeof value==='string'?value:JSON.stringify(value);
    return new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:server.address().port,agent:false,
        method:body===undefined?'GET':'POST',path:prefix+'api/'+path,headers:{
          Host:new URL(origin).host,'X-Forwarded-Proto':'https','X-Real-IP':'192.0.2.7',
          'Content-Type':'application/json',...headers
        }},res=>{
          res.setEncoding('utf8');let text='';
          res.on('data',part=>{text+=part});res.on('error',reject);
          res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(text),headers:res.headers}));
        });
      req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('回环请求超时')));req.end(body);
    });
  }
  const ok=async p=>{
    const res=await p;
    assert.equal(res.status,200,res.body.error);
    assert.match(res.headers['cache-control'],/no-store/);
    return res.body;
  };
  const deny=async (p,status)=>{
    const res=await p;
    assert.equal(res.status,status);assert.deepEqual(Object.keys(res.body),['error']);
    assert.equal(res.headers['set-cookie'],undefined);
    return res.body;
  };
  const readerHeaders={Origin:origin,'X-Shujian-Pickup':'1','Sec-Fetch-Site':'same-origin'};
  const pickup=(body,extra={})=>send('pickup',body,{...readerHeaders,...extra});
  const auth={Authorization:'Bearer '+secret};
  const work=(action,data)=>ok(send('worker/'+action,{workerKey,...data},auth));
  const owner={Origin:origin};
  async function browse(action,data){
    const res=await send(action,data,owner),reply=await ok(res);
    if(res.headers['set-cookie'])owner.Cookie=res.headers['set-cookie'][0].split(';')[0];
    owner['X-CSRF']=reply.csrf;
    return reply;
  }
  const pairId=randomUUID(),clientKey=key(),id=randomUUID();
  await work('poll',{ready:true});await browse('state');
  await browse('pair',{pairId,clientKey});await work('approve',{pairId,clientKey});await browse('state');
  await browse('submit',{id,pairId,box:box()});
  assert.equal((await work('claim',{pairId})).claim.id,id);
  await work('finish',{pairId,id,status:'done',result:box()});
  return {id,pairId,workerKey,owner,auth,readerHeaders,ok,deny,send,browse,work,pickup,advance:ms=>{now+=ms}};
}

test('HTTP 最大资料包与加密总览可用，重复键和越界请求拒绝，配对和独立读取互不扩权',async t=>{
  const f=await transport(t),{id,pairId,owner,workerKey,auth,ok,deny,send,pickup}=f;
  const r=reader(),{token}=r,stats=box(49152);
  const p={pairId,id,reader:r.reader,packet:box(393216),wrapped:box(1536),ownerBox:box(1536)};
  // 无授权会在读取请求体前关闭连接，先用小请求验证入口，最大密文用已授权通道验证。
  await deny(send('worker/packet',{workerKey,...envelope(pairId,id,r)}),401);
  await deny(send('worker/reader',{workerKey,pairId,reader:r.reader,stats:r.stats},{...auth,...owner}),401);
  await deny(send('packet',{id},owner),404);
  await f.work('reader',{pairId,reader:r.reader,stats});
  const duplicate=JSON.stringify({workerKey,...p}).slice(0,-1)+',"id":"'+id+'"}';
  await deny(send('worker/packet',duplicate,auth),400);
  await deny(send('worker/packet',{workerKey,...p,packet:p.packet+'AAAA'},auth),400);
  const accepted=await Promise.all([f.work('packet',p),f.work('packet',p)]);
  assert.ok(accepted.every(a=>a.packetConfirmed===id));
  const normal=await f.browse('read',{id});
  assert.ok(normal.detail.hasPacket);assert.equal(normal.detail.packet,undefined);
  await deny(send('packet',{id},{...owner,'X-CSRF':'wrong'}),403);
  await deny(send('packet',{id},{...owner,Origin:'https://elsewhere.example.test'}),403);
  const paired=await f.browse('packet',{id});
  assert.deepEqual(paired.detail,{...normal.detail,packet:p.packet,wrapped:p.wrapped});
  const guest=await send('state');
  const other={Origin:owner.Origin,Cookie:guest.headers['set-cookie'][0].split(';')[0],'X-CSRF':guest.body.csrf};
  await deny(send('packet',{id},other),403);
  const list={pairId,stats,jobs:[{id,completedAt:new Date(start).toISOString()}]};
  const mobile=await pickup({token});
  assert.equal(mobile.headers['set-cookie'],undefined);assert.deepEqual(await ok(mobile),list);
  assert.deepEqual(await ok(pickup({token,id},{Cookie:owner.Cookie})),{...list,detail:{id,packet:p.packet,ownerBox:p.ownerBox}});
  const denied=await deny(pickup({token:r.reader,id},owner),403);
  assert.deepEqual(await deny(pickup({token,id:randomUUID()}),403),denied);
  assert.deepEqual(await deny(pickup({token:box(32)}),403),denied);
  await deny(pickup({token,id,extra:'x'}),400);
  await deny(pickup('{"token":"'+token+'","token":"'+token+'"}'),400);
  for(const path of ['packet','ack','cancel','submit','revoke'])await deny(send(path,{token,id},f.readerHeaders),403);
  assert.deepEqual((await f.work('poll',{ready:true})).acknowledged,[]);
  await f.work('revoke');assert.deepEqual(await deny(pickup({token}),403),denied);
});

test('HTTP 只读入口限定同源、专属请求头、JSON、方法及频率，命中上限不影响其他通道',async t=>{
  const f=await transport(t),{pairId,workerKey,auth,deny,ok,send,pickup}=f;
  const {token,reader:digest,stats}=reader();
  await ok(send('worker/reader',{workerKey,pairId,reader:digest,stats},auth));
  await deny(send('pickup'),405);
  await deny(send('pickup?query=disabled',{token},f.readerHeaders),404);
  await deny(send('pickup',{token},{Origin:f.owner.Origin}),403);
  await deny(send('pickup',{token},{'X-Shujian-Pickup':'1'}),403);
  for(const headers of [{Origin:'null'},{Origin:'https://other.example.test'},{'Sec-Fetch-Site':'cross-site'},{'X-Shujian-Pickup':'2'}])
    await deny(pickup({token},headers),403);
  await deny(pickup({token},{'Content-Type':'text/plain'}),415);
  await deny(pickup({token:'a'.repeat(257)}),413);
  f.advance(60000);
  for(let i=0;i<48;i++)await deny(pickup({token:box(32)}),403);
  await deny(pickup({token}),429);assert.equal((await f.browse('state')).phase,'paired');
  assert.deepEqual((await f.work('poll',{ready:true})).missingPackets,[f.id]);
  f.advance(60000);assert.equal((await ok(pickup({token}))).stats,stats);
});
