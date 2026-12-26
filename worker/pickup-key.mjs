// 130 bits of phone access material, scoped to this user, this grant and the local rotation.
import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {existsSync,lstatSync} from 'node:fs';
export function pickupSecret(salt,pairId,epoch){
 if(salt?.length!==32||!pairId)throw Error('缺少授权');
 const mac=createHmac('sha256',salt).update('sj-owner-v39|'+pairId+'|'+(epoch??'initial')).digest();
 const letters='0123456789ABCDEFGHJKMNPQRSTVWXYZ';
 return Array.from(mac.subarray(0,26),n=>letters[n&31]).join('');
}
if(import.meta.main){
 try{
   if(process.stdout.isTTY||process.platform!=='win32'||!['reveal','rotate'].includes(process.argv[2]))throw Error();
   const home=join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost'),file=join(home,'dispatch.sqlite');
   if(existsSync(join(home,'revoke.flag'))||!lstatSync(file).isFile()||lstatSync(home).isSymbolicLink())throw Error();
   const rotate=process.argv[2]==='rotate';
   const d=new DatabaseSync(file,{timeout:2500,readOnly:!rotate});
   try{
     d.exec('PRAGMA trusted_schema=OFF;'+(rotate?'BEGIN IMMEDIATE':'BEGIN'));
     const row=d.prepare("SELECT json_extract(value,'$.pairId') pair,json_extract(value,'$.until') expires FROM settings WHERE name='grant'").get();
     if(!row?.pair||row.expires<=Date.now())throw Error();
     const salt=Buffer.from(d.prepare("SELECT json_extract(value,'$.salt') v FROM settings WHERE name='key'").get().v,'base64');
     if(rotate)d.prepare("INSERT OR REPLACE INTO settings(name,value) VALUES('pickupEpoch',?)").run(JSON.stringify(randomUUID()));
     const epoch=JSON.parse(d.prepare("SELECT value FROM settings WHERE name='pickupEpoch'").get()?.value??'null');
     const key=pickupSecret(salt,row.pair,epoch);
     d.exec('COMMIT');
     process.stdout.write(key);
   }finally{d.close()}
 }catch{process.exitCode=1}
}
