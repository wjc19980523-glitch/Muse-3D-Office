// 只在隔离内存中转 / 临时配对验收。使用真实正式版的双方读取与核对代码。
import {pickupKeys,openDelivery,openPickup,delivery413} from '../relay/public/secure.mjs';
import {makeDelivery} from '../worker/delivery.mjs';
import {archiveReceipt} from '../worker/staff.mjs';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
export async function verifyDemo(a,home,result,where,now=Date.now()){
 const {job:j,answer}=result,id=j.id;
 assert.equal(j.status,'done',j.reason);
 const pairId=a.grant.pairId;
 const code=a.demoCode??=randomBytes(13).toString('hex'),owner=await pickupKeys(code,'encrypt');
 await archiveReceipt(a.db,home,j,now);
 const payload=await makeDelivery(a.db,home,a.grant,owner,id,now);
 assert.throws(()=>a.browser('ack',{id,receipt:j.reportHash}));
 a.worker('reader',{pairId,reader:owner.reader,stats:randomBytes(70).toString('base64url')});
 a.worker('packet',{id,pairId,...payload});
 const detail=a.browser('packet',{id}).detail;
 const p=await openDelivery(a.channel,id,detail.packet,detail.wrapped,j.proof,answer.text);
 const q=await openPickup(await pickupKeys(code),pairId,id,detail.packet,payload.ownerBox);
 const api=delivery413,list=api.sources(p),z=api.zip(p,list);
 assert.deepEqual(api.zip(q,api.sources(q)).bytes,z.bytes);
 const record=list.find(f=>f.key==='receipt');
 assert.ok(record&&record.sha256===j.reportHash);
 assert.deepEqual(Buffer.from(record.bytes),readFileSync(join(home,'成果',id,record.name)));
 const full=api.compose(record,'full',record.text,0);
 assert.ok(api.verify(list,full.message).valid);
 assert.ok(!api.verify(list,full.message.replace('本机接单','主机接单')).valid);
 assert.ok(!api.verify(list,'【摘要】\n'+full.message).valid);
 assert.ok(!api.compose(record,'summary','结果摘要原文「继承项目记忆」').valid);
 assert.throws(()=>a.browser('ack',{id}));
 assert.throws(()=>a.browser('ack',{id,receipt:'0'.repeat(64)}));
 const ack=a.browser('ack',{id,receipt:record.sha256}).jobs.find(j=>j.id===id);
 assert.ok(ack.ackAt);
 assert.equal(a.browser('ack',{id,receipt:record.sha256}).jobs.find(j=>j.id===id).ackAt,ack.ackAt);
 if(where)writeFileSync(join(where,z.name),z.bytes,{flag:'wx'});
 return {id,proof:j.proof,record:record.text,hash:record.sha256,checks:p.audit.checks,zip:z.name,bytes:z.size,
    digest:createHash('sha256').update(z.bytes).digest('hex'),ack:ack.ackAt,match:true,changedRefused:true};
}
