import {request} from 'node:https';
import {home} from './process.mjs';
import {readTarget} from './target.mjs';
export const url=readTarget(home).url;
export function channel(workerKey){
 const target=readTarget(home);
 if(target.url!==url||!/^[\w-]{43}$/.test(target.secret)||!/^[\w-]{87}$/.test(workerKey))throw Error('本机配置错误');
 return (action,data={})=>new Promise((resolve,reject)=>{
  if(!['poll','approve','claim','finish','project','paths','packet','reader','log','stop','revoke','resource-code'].includes(action))return reject(Error());
  const body=Buffer.from(JSON.stringify({...data,workerKey}));
  const req=request(new URL('api/worker/'+action,url),{
    method:'POST',rejectUnauthorized:true,minVersion:'TLSv1.2',signal:AbortSignal.timeout(9000),
    headers:{Authorization:'Bearer '+target.secret,'Content-Type':'application/json','Content-Length':body.length}
  },res=>{
    const chunks=[];let len=0;
    res.on('data',b=>{len+=b.length;if(len>105000)res.destroy(Error());else chunks.push(b)});
    res.on('error',reject);
    res.on('end',()=>{
      if(res.statusCode!==200)return reject(Object.assign(Error('中转请求未成功'),{status:res.statusCode}));
      try{
        const v=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(action==='resource-code'){
          if(!/^\d{12}$/.test(v?.code)||typeof v.code!=='string'||!Number.isSafeInteger(v.expiresAt))throw Error();
          resolve({code:v.code,expiresAt:v.expiresAt});return;
        }
        if(typeof v?.paired!=='boolean'||!Array.isArray(v.pending))throw Error();
        resolve(v);
      }catch{reject(Error('中转响应异常'))}
    });
  });req.on('error',reject);req.end(body);
 });
}
