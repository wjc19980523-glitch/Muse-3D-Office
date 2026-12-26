import {openAIModel,reasoning} from './reasoning.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';

export const home = path.join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost');
const cwd = path.join(home,'empty');
const bin = path.join(home,'runtime','codex.exe');
const pinPath=path.join(home,'runtime','codex.json');
const pinnedCLI=existsSync(pinPath)?JSON.parse(readFileSync(pinPath,'utf8')):{};
export const entry=bin;
export const version=pinnedCLI.version;
const signature=pinnedCLI.sha256;
const allowed='SYSTEMROOT WINDIR SYSTEMDRIVE COMSPEC PATHEXT USERPROFILE HOMEDRIVE HOMEPATH USERNAME USERDOMAIN LOCALAPPDATA APPDATA PROGRAMDATA PROGRAMFILES PROGRAMFILES(X86) PROGRAMW6432 TEMP TMP OS PROCESSOR_ARCHITECTURE NUMBER_OF_PROCESSORS CODEX_HOME HTTPS_PROXY HTTP_PROXY NO_PROXY ALL_PROXY SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE CODEX_CA_CERTIFICATE'.split(' ');
export const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>allowed.includes(k.toUpperCase())));
const system=path.join(env.SystemRoot??process.env.SystemRoot,'System32');
env.Path=[system,path.dirname(system),path.join(system,'WindowsPowerShell','v1.0')].join(';');
const filtered=['CODEX_API_KEY','OPENAI_API_KEY','CODEX_ACCESS_TOKEN','OPENAI_BASE_URL','OPENAI_API_BASE','AZURE_OPENAI_API_KEY','ANTHROPIC_API_KEY','CHATGPT_BASE_URL'];
export function isolation(){
  const variables=Object.fromEntries(filtered.map(k=>[k,{present:process.env[k]!=null,isolated:env[k]==null}]));
  const configDir=process.env.CODEX_HOME||path.join(process.env.USERPROFILE,'.codex');
  const file=path.join(configDir,'config.toml');
  const cfg=existsSync(file)?readFileSync(file,'utf8'):'';
  const router=/^\s*(?:\[\[?\s*["']?(?:model_providers|profiles|profile|model_provider|managed_network)|["']?(?:model_provider|profile|base_url|chatgpt_base_url|openai_base_url|cli_auth_credentials_store|forced_login_method|forced_chatgpt_workspace_id|model_providers|model_catalog_json|model_instructions_file|network_proxy|permissions|requirements|developer_instructions)["']?\s*[.=])/mi.test(cfg);
  const proxyEnv=Object.keys(env).some(k=>/^(http|https|all)_proxy$|cert/i.test(k));
  const proxy=spawnSync(path.join(system,'WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',String.raw`$p=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'; if ($p.AutoConfigURL) {'PAC'} elseif (!$p.ProxyEnable) {'off'} elseif ($p.ProxyServer -match '^(127\.0\.0\.1|localhost|\[::1\]):\d+$') {'loopback'} else {'other'}`],{env,windowsHide:true,timeout:7000,encoding:'utf8'});
  const systemProxy=['off','loopback','PAC','other'].includes(proxy.stdout?.trim())?proxy.stdout.trim():'unknown';
  const pinned=createHash('sha256').update(readFileSync(bin)).digest('hex')===signature;
  const clean=readdirSync(cwd).length===0;
  const strict=existsSync(path.join(process.env.PROGRAMDATA,'OpenAI','Codex','requirements.toml'));
  return {variables,router,proxyEnv,systemProxy,strict,pinned,clean,priorityInUserConfig:/^\s*service_tier\s*=\s*["'](?:priority|fast)/m.test(cfg)};
}
export const model=openAIModel;
const disabled='apps browser_use computer_use image_generation plugins hooks unified_exec shell_tool multi_agent fast_mode ultrafast_mode memories skill_search code_mode code_mode_host view_image skill_mcp_dependency_install'.split(' ');
export const conf=[
  'model_provider="openai"', 'model="'+model+'"','model_reasoning_effort="'+reasoning+'"','service_tier="default"',
  'web_search="disabled"', 'project_doc_max_bytes=0', 'check_for_update_on_startup=false',
  'mcp_servers={}', 'notify=[]','windows.sandbox="elevated"', 'features.skip_host_skill_discovery=true',
  ...disabled.map(f=>'features.'+f+'=false')
].flatMap(x=>['-c',x]);
// app-server 和 login 会读本机配置，显式关掉现存 MCP。exec 忽略本机配置，不得生成缺命令的半条配置。
export const statusConf=[...conf,'-c','mcp_servers.node_repl.enabled=false','-c','mcp_servers.rea.enabled=false'];
export function run(argv,{input='',onLine,onSpawn,timeout=20000,cap=1024*1024,signal}={}){
  if(signal?.aborted)return Promise.resolve({issue:'本机停止',code:null,out:'',err:''});
  return new Promise(resolve=>{
    let count=0,out='',err='',issue='',child;
    try {child=spawn(bin,argv,{cwd,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']})}
    catch {resolve({issue:'启动失败'});return}
    function abort(reason){
      if(issue) return;
      issue=reason;
      if(child.pid && child.exitCode===null && child.signalCode===null){
        spawnSync(path.join(system,'taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{env,windowsHide:true,timeout:5000,stdio:'ignore'});
        if(child.exitCode===null)child.kill();
      }
    }
    const cancel=()=>abort('本机停止');
    const timer=setTimeout(()=>abort('超时'),timeout);
    const send=msg=>{if(child.stdin.writable)child.stdin.write(JSON.stringify(msg)+'\n','utf8')};
    const end=()=>child.stdin.end();
    child.stdin.on('error',()=>{});
    child.once('error',()=>abort('启动失败'));
    child.once('spawn',()=>{try{onSpawn?.(child.pid);if(typeof input==='function')input(send);else child.stdin.end(input,'utf8')}catch{abort('本地记录异常')}});
    const add=b=>{count+=b.length;if(count>cap)abort('输出过大');return !issue};
    child.stdout.on('data',b=>{if(add(b)&&!onLine)out+=b.toString('utf8')});
    child.stderr.on('data',b=>{if(add(b)&&err.length<8192)err+=b.toString('utf8')});
    if(onLine)createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>{
      if(!issue && line.trim())try{onLine(JSON.parse(line),send,end)}catch{abort('输出格式损坏')}
    });
    child.on('close',code=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);resolve({code,issue,out,err})});
    if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  });
}
export async function inspect(onResult,signal){
  let complete=false;
  const r=await run(['app-server','--stdio',...statusConf],{
    signal,timeout:30000,cap:8*1024*1024,
    input:send=>send({id:0,method:'initialize',params:{clientInfo:{name:'shujian_local',title:'Shujian',version:'1.0.0'},capabilities:{}}}),
    onLine:({id,result,error},send,end)=>{
      if(id===0){
        if(error){end();return}
        send({method:'initialized'});
        send({id:1,method:'account/read',params:{refreshToken:false}});
      }else if(id===1){
        onResult(id,result,error?.code);
        if(result?.account?.type!=='chatgpt'){end();return}
        send({id:2,method:'account/rateLimits/read'});
      }else if(id===2){
        onResult(id,result,error?.code);
        send({id:3,method:'config/read',params:{includeLayers:false}});
      }else if(id===3){
        onResult(id,result,error?.code);
        send({id:4,method:'model/list',params:{limit:100,includeHidden:false}});
      }else if(id===4){onResult(id,result,error?.code);complete=true;end()}
    }
  });
  return {complete,code:r.code,issue:r.issue};
}
