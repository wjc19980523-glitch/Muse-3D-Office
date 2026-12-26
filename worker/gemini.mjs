import {spawn} from 'node:child_process';
import {createHash,createHmac,randomBytes} from 'node:crypto';
import {createReadStream,existsSync,lstatSync,mkdtempSync,realpathSync,rmdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {promptFor,readReply} from './buddy.mjs';
import {validId} from './execution.mjs';
import {tokenUsage} from './audit.mjs';

const binary=join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost','runtime','agy.exe');
const pin='a96005a611213c9136a0d54c3b842076c2ee93ee7fd40455e24bd84da1203018';
export const gemModel='gemini-4-neon-xhigh';
// 旧授权只用于确认原配对与账号。模型清单、调用和回包始终只认 Neon XHigh。
const legacyModel='gemini-4-hydrogen-low';
const modelLine=gemModel+'\tGemini Neon (XHigh)';
const deny=['read_file','write_file','read_url','execute_url','command','mcp'].map(t=>t+'(*)');
// 完整型号已含思考档位。每次会话显式关闭超额积分，不修改用户的全局设置。
export const printArgs=Object.freeze(['--no-server','--mode','plan','--disable-slash-commands','--model',gemModel,
 '--settings',JSON.stringify({useG1Credits:false,allowNonWorkspaceAccess:false,permissions:{allow:[],deny}}),
 '--print-timeout','180s','--input-format','stream-json','--output-format','stream-json']);
const ok=(value,code='check')=>{if(!value)throw Error(code)};
const allowed='SYSTEMROOT WINDIR SYSTEMDRIVE COMSPEC PATHEXT USERPROFILE HOMEDRIVE HOMEPATH USERNAME USERDOMAIN LOCALAPPDATA APPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 TEMP TMP OS PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS'.split(' ');
function cleanEnv(){
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.includes(k.toUpperCase())));
 const system=join(process.env.SystemRoot,'System32');
 env.Path=[system,dirname(system),join(system,'WindowsPowerShell','v1.0')].join(';');
 return env;
}
async function verify(){
 const cli=join(homedir(),'.gemini','antigravity-cli');
 // 不加载外部脚本、插件及用户自定义模型路由。变动时由本机重新核验。
 for(const name of ['settings.json','hooks.json','mcp_config.json','plugins','hooks','skills','agents','AGENTS.md','GEMINI.md'])
   ok(!existsSync(join(cli,name)),'config');
 const st=lstatSync(binary);
 ok(st.isFile()&&!st.isSymbolicLink()&&realpathSync.native(binary).toLowerCase()===resolve(binary).toLowerCase(),'binary');
 const h=createHash('sha256');
 for await(const block of createReadStream(binary))h.update(block);
 ok(h.digest('hex')===pin,'version');
}
export async function invoke(args,signal,input=''){
 signal.throwIfAborted();
 const cwd=mkdtempSync(join(tmpdir(),'sj-gy-'));
 try{
   return await new Promise((resolve,reject)=>{
     let n=0,failed=false;const chunks=[];
     const child=spawn(binary,args,{env:cleanEnv(),cwd,windowsHide:true,shell:false,signal,timeout:input?197000:23000,stdio:'pipe'});
     const stop=()=>{failed=true;child.kill()};
     child.on('error',()=>{failed=true});
     child.stdin.on('error',stop);
     child.stderr.resume();
     child.stdout.on('data',chunk=>{n+=chunk.length;if(n>3*1024*1024)stop();else chunks.push(chunk)});
     child.on('close',code=>{
       if(code||code===null||failed||signal.aborted)return reject(Error('exit'));
       resolve(Buffer.concat(chunks).toString('utf8'));
     });
     child.stdin.end(input,'utf8');
   });
 }finally{try{rmdirSync(cwd)}catch{}}
}
function quotaBuckets(info){
 if(info?.status!=='SUCCESS'||info.command?.name!=='usage')return null;
 const groups=info.command.data?.groups;
 const found=Array.isArray(groups)&&groups.filter(g=>g?.name==='Gemini Models');
 if(found?.length!==1||typeof found[0].description!=='string'||
    !/(?:^|[:,])\s*Gemini Neon\s*(?=,|$)/.test(found[0].description))return null;
 const list=found[0].buckets;
 if(!Array.isArray(list)||list.length!==2)return null;
 const rows=['5h','weekly'].map(window=>list.find(b=>b?.id==='gemini-'+window&&b.window===window));
 return rows.every(b=>Number.isFinite(b?.remaining_fraction)&&b.remaining_fraction>=0&&b.remaining_fraction<=1&&
   Number.isFinite(Date.parse(b.reset_time)))?rows:null;
}
export function quotaValid(info,now){
 return quotaBuckets(info)?.every(w=>w.remaining_fraction>=0.1&&Date.parse(w.reset_time)>now+240000)??false;
}
export function parseTurn(raw,proof,onReceipt){
 const events=raw.trim().split(/\r?\n/).map(x=>JSON.parse(x));
 const init=events.shift(),end=events.pop();
 ok(init?.event==='init'&&init.init?.model===gemModel&&init.init.permission_mode==='request-review'&&
    (init.init.effort===undefined||init.init.effort==='xhigh'),'init');
 ok(end?.event==='result'&&end.result?.status==='SUCCESS'&&!end.result.error,'result');
 const id=end.result.conversation_id;
 ok(id&&(!init.conversation_id||init.conversation_id===id)&&events.every(e=>e.event==='step_update'&&
   e.step_update?.conversation_id===id&&!e.step_update.tool_name&&!e.step_update.tool_info&&
   ['user_input','agent_response','checkpoint','thinking','thought'].includes(e.step_update.step_type)),'steps');
 const text=readReply([{role:'assistant',msg_type:'text',message_id:id,content:[end.result.response]}],proof);
 ok(text,'reply');
 onReceipt?.({usage:tokenUsage(end.result.usage),reportedEffort:init.init.effort??null,
   reportedWindow:Number.isSafeInteger(init.init.context_window)?init.init.context_window:null});
 return {proof,text,files:[]};
}
export function geminiClient(db,{check=verify,cli=invoke,now=Date.now}={}){
 let cache,loading;
 async function identity(signal){
   const login=await cli(['login','--status'],signal);
   const hit=/^Signed in as ([^\s@]+@[^\s@]+) \(Google OAuth\)\.$/.exec(login.trim());
   ok(hit,'login');
   return createHmac('sha256',db.salt).update('gemini-oauth\0'+hit[1].toLowerCase()).digest('base64url');
 }
 const binding=pairId=>{
   const g=db.get('geminiGrant');
   return g?.pairId===pairId&&(g.model===gemModel||g.model===legacyModel)&&
     typeof g.tag==='string'&&/^[A-Za-z0-9_-]{43}$/.test(g.tag)?g.tag:null;
 };
 const paired=pairId=>{const grant=db.get('grant');return validId(pairId)&&grant?.pairId===pairId&&grant.until>now()};
 async function inspect(signal,expected,pairId){
   await check();
   const tag=await identity(signal);
   ok(!expected||expected===tag,'account');
   const info=JSON.parse(await cli(['usage','--json'],signal));
   // 即使余额不足以启动，也要保留同一已授权身份的最近一次窗口观测。
   const rows=quotaBuckets(info);
   if(rows&&pairId&&expected===tag&&paired(pairId)&&binding(pairId)===tag){
     db.observeQuota?.(pairId,'gemini',{at:now(),windows:rows.map(b=>({
       minutes:b.window==='5h'?300:10080,usedPercent:Number(((1-b.remaining_fraction)*100).toFixed(6)),
       resetsAt:Date.parse(b.reset_time)
     }))});
   }
   ok(quotaValid(info,now()),'quota');
   const models=await cli(['models'],signal);
   const offered=models.split(/\r?\n/).filter(line=>line.startsWith(gemModel+'\t'));
   ok(offered.length===1&&offered[0]===modelLine,'model');
   return tag;
 }
 // 仅限本地显式启用，不能由网页、新配对或账号切换触发。
 async function enroll(pairId,signal){
   const g=db.get('grant');
   ok(validId(pairId)&&g?.pairId===pairId&&g.until>now(),'grant');
   const tag=await inspect(signal,binding(pairId));
   ok(!signal.aborted&&paired(pairId)&&tag===await identity(signal)&&paired(pairId),'grant');
   db.set('geminiGrant',{pairId,tag,model:gemModel});
   cache={pairId,tag,at:now(),state:'ready'};
 }
 async function status(pairId,signal,fresh=false){
   const tag=binding(pairId);
   if(!tag||!paired(pairId))return 'setup';
   if(signal.aborted)return 'paused';
   if(fresh||!cache||cache.pairId!==pairId||cache.tag!==tag||now()-cache.at>120000){
     if(!loading)loading=inspect(signal,tag,pairId).then(()=>'ready',e=>['account','login'].includes(e.message)?'setup':e.message==='quota'?'paused':'offline')
        .then(state=>{cache={pairId,tag,at:now(),state}}).finally(()=>{loading=null});
     if(fresh)await loading;
   }
   if(!paired(pairId)||binding(pairId)!==tag)return 'setup';
   return cache?.pairId===pairId&&cache.tag===tag&&now()-cache.at<160000?cache.state:'offline';
 }
 async function run({pairId,task,signal,authorize,started}){
   const tag=binding(pairId);
   ok(tag&&paired(pairId),'grant');
   const proof='SJ-'+randomBytes(6).toString('hex').toUpperCase();
   const message=promptFor(task,proof).replace('文档整理员 WorkBuddy','资料复核员 Gemini');
   const input=JSON.stringify({event:'user',message:{content:message}})+'\n';
   try{
     await inspect(signal,tag,pairId);
     ok(binding(pairId)===tag&&await identity(signal)===tag&&await authorize()&&!signal.aborted&&paired(pairId)&&binding(pairId)===tag,'access');
     started();
     const raw=await cli(printArgs,signal,input);
     let receipt;
     const answer=parseTurn(raw,proof,r=>{receipt=r});
     ok(await identity(signal)===tag&&await authorize()&&!signal.aborted&&paired(pairId)&&binding(pairId)===tag,'access');
     return {ok:true,completed:true,code:0,answer,actualModel:gemModel,effort:'xhigh',...receipt};
   }finally{cache=null}
 }
 return {enroll,status,run};
}
