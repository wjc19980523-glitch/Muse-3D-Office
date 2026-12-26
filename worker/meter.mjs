import {reasoning} from './reasoning.mjs';
import {randomBytes,createHmac} from 'node:crypto';
import {statusConf,inspect,isolation,model,run,version} from './process.mjs';
const salt=randomBytes(32); // 本进程临时比较标识，永不写盘
const safeSlug=x=>typeof x==='string' && /^[a-zA-Z0-9._-]{1,64}$/.test(x)?x:null;
const num=x=>Number.isFinite(x)?x:null;
const bool=x=>typeof x==='boolean'?x:null;
const planOK=p=>['plus','pro','prolite','promax'].includes(p);
export const stamp=()=>new Date().toISOString();
export function snapshot(r){
  const map=r?.rateLimitsByLimitId;
  const match=Object.entries(map??{}).filter(([k,v])=>k===model||v?.normalModelSlug===model);
  const byId=match.length===1?match[0]:['codex',map?.codex];
  const old=r?.rateLimits;
  const b=byId[1]??(!map&&(!old?.limitId||old.limitId==='codex')?old:null);
  const balance=b?.credits?.balance;
  const windows=['primary','secondary'].filter(k=>b?.[k]).map(k=>{
    const w=b[k];
    return {key:k,minutes:num(w.windowDurationMins),usedPercent:num(w.usedPercent),resetsAt:num(w.resetsAt)};
  });
  return {bucket:b && match.length<2 && (!b.limitId||b.limitId===byId[0]) && (!b.normalModelSlug||b.normalModelSlug===model)?safeSlug(byId[0]):null,
    source:byId[1]?'rateLimitsByLimitId':b?'rateLimits':null,bucketPlan:safeSlug(b?.planType),
    ordinaryUsageAllowed:bool(r?.ordinaryUsageAllowed),rateLimitReachedType:b?.rateLimitReachedType==null?null:(safeSlug(b.rateLimitReachedType)||'unknown'),
    spendControlReached:bool(b?.spendControlReached),windows,
    credits:{hasCredits:bool(b?.credits?.hasCredits),unlimited:bool(b?.credits?.unlimited),
      balance:/^\d{1,15}(\.\d{1,12})?$/.test(String(balance))?Number(balance):null}};
}
export function checks(s,now=Date.now()){
  const stop=[],review=[];
  if(!s.routeOK)stop.push('未核实官方路由、普通速度、凭据存储或运行环境');
  if(s.login!=='ChatGPT'||s.account!=='chatgpt')stop.push('登录不符，请在本机官方界面使用 ChatGPT 登录并选择个人工作区');
  if(!planOK(s.plan)||s.bucketPlan&&s.bucketPlan!==s.plan)stop.push('未识别一致的个人付费套餐');
  if(!s.modelOK)stop.push('指定模型或最高推理档位不可验证');
  if(!s.identityKnown)stop.push('无法核对账号及工作区');
  if(!s.bucket||!s.windows?.length)stop.push('未取得目标额度窗口，请查看同账号 /status 或设置 → 用量');
  if(s.rateLimitReachedType||s.ordinaryUsageAllowed===false||s.spendControlReached)stop.push('普通用量受限或存在支出限制');
  for(const w of s.windows??[]){
    if(w.usedPercent==null||w.usedPercent<0||!w.minutes||!w.resetsAt) stop.push('窗口字段不完整');
    if(w.usedPercent>=90)stop.push('已用量达到 90% 安全线');
    if(w.resetsAt && w.resetsAt*1000-now<=345000)stop.push('距窗口重置不足 6 分钟或读数已过期，请刷新后再试');
  }
  if(s.ordinaryUsageAllowed==null)review.push('普通用量许可不可见');
  if(s.credits?.unlimited || s.credits?.hasCredits || s.credits?.balance>0)review.push('存在可用额外积分');
  if(s.credits?.balance==null||s.credits?.hasCredits==null)review.push('积分信息不完整');
  if(s.isolation?.systemProxy!=='off'||s.isolation?.proxyEnv)review.push('保留系统代理或受信网络设置，请确认网络可信且未改写推理路由');
  return {stop:[...new Set(stop)],review};
}
export async function preflight(identitySalt=salt,signal){
  const s={at:stamp(),version,model,effort:reasoning,speed:'普通（不启用快速模式）',login:'未知',account:null,plan:null,routeOK:false,modelOK:false,identityKnown:false,...snapshot()};
  let tag,email,route=false;
  try{
    if(signal?.aborted)throw Error();
    const i=s.isolation=isolation();
    if(!i.pinned||!i.clean||i.router||i.strict||['unknown','other','PAC'].includes(i.systemProxy))throw Error();
    const v=await run(['--version'],{signal});
    if(v.issue||v.code!==0||v.out.trim()!==version)throw Error();
    const login=await run(['login','status',...statusConf],{signal});
    const msg=login.out+'\n'+login.err;
    s.login=!login.issue&&login.code===0&&/^Logged in using ChatGPT\s*$/mi.test(msg)?'ChatGPT':/api key/i.test(msg)?'API Key':'未知';
    if(s.login!=='ChatGPT')throw Error();
    const resp=await inspect((id,r)=>{
      if(id===1){
        const a=r?.account;
        s.account=['chatgpt','apiKey','amazonBedrock'].includes(a?.type)?a.type:null;
        s.plan=safeSlug(a?.planType);
        if(typeof a?.email==='string')email=a.email;
      }
      if(id===2){
        Object.assign(s,snapshot(r));s.at=stamp();
        if(email&&typeof r?.accountId==='string'&&r.accountId){
          tag=createHmac('sha256',identitySalt).update(JSON.stringify([email,r.accountId])).digest('hex');
          s.identityKnown=true;
        }
      }
      if(id===3){
        const c=r?.config;
        route=c?.model_provider==='openai'&&/^https:\/\/chatgpt\.com(\/backend-api)?\/?$/.test(c.chatgpt_base_url)
          && !c.openai_base_url && !Object.keys(c.model_providers??{}).length && !c.profile
          && c.cli_auth_credentials_store==='file' && !c.forced_chatgpt_workspace_id && !c.forced_login_method
          && c.service_tier==='default' && c.model===model&&c.model_reasoning_effort===reasoning
          && Object.values(c.mcp_servers??{}).every(v=>v.enabled===false) && c.web_search==='disabled' && c.features?.plugins===false && c.features?.fast_mode===false
          && c.project_doc_max_bytes===0 && c.windows?.sandbox==='elevated';
      }
      if(id===4){
        const m=r?.data?.find(m=>m.model===model&&!m.hidden);
        s.modelOK=!!m&& !m.defaultServiceTier && m.supportedReasoningEfforts?.some(x=>x.reasoningEffort===reasoning)===true;
      }
    },signal);
    s.routeOK=route&&resp.complete&&resp.code===0&&!resp.issue;
  }catch{ /* 无原始响应、路径或错误写盘 */ }
  return {data:{...s,...checks(s)},tag};
}
const elapsed=(a,b)=>Number((b-a).toFixed(12));
export function evaluate(rec){
  const {t0,t1,t2,execution:e}=rec;
  const notes=[],deltas=[];
  let changed=false,complete=true,spent=false,stable=true;
  for(const [name,s] of [['T1',t1],['T2',t2]]){
    if(!s||!t0){notes.push(name+' 缺少读数或基线');complete=false;continue}
    if(!rec.quiet||!s.sameIdentity||!s.routeOK||!t0.routeOK||s.plan!==t0.plan||s.account!=='chatgpt'||s.login!=='ChatGPT'||!s.bucket||s.bucket!==t0.bucket||s.model!==t0.model||s.bucketPlan!==t0.bucketPlan||s.isolation?.systemProxy!==t0.isolation?.systemProxy||s.isolation?.proxyEnv!==t0.isolation?.proxyEnv||!s.modelOK){
      notes.push(name+' 存在并发或账号、工作区、模型桶、路由未核实');complete=false;continue;
    }
    let comparable=!!t0.windows.length&&s.windows.length===t0.windows.length;
    if(!comparable||s.spendControlReached||s.rateLimitReachedType||s.ordinaryUsageAllowed!==true)complete=false;
    for(const a of t0.windows){
      const b=s.windows.find(x=>x.key===a.key);
      if(!b||!a.minutes||!a.resetsAt||a.minutes!==b.minutes||a.resetsAt!==b.resetsAt||a.resetsAt*1000<=Date.parse(s.at)||a.usedPercent==null||b.usedPercent==null){
        notes.push(name+' '+a.key+' 发生重置或窗口信息不全');comparable=false;complete=false;continue;
      }
      const pp=elapsed(a.usedPercent,b.usedPercent);
      if(pp>0)changed=true;
      if(pp<0||name==='T2'&&pp<(deltas.find(d=>d.key===a.key)?.pp??0))complete=false;
      deltas.push({name,key:a.key,pp});
    }
    if(!comparable)continue;
    if(t0.credits.balance==null||s.credits.balance==null){
      stable=false;notes.push(name+' 积分余额不可见');
    }else{
      const delta=elapsed(t0.credits.balance,s.credits.balance);
      if(s.credits.balance<t0.credits.balance)spent=true;
      if(s.credits.balance!==t0.credits.balance)stable=false;
      deltas.push({name,credits:delta});
    }
  }
  const ran=rec.starts===1&&e?.startedAt&&t0?.login==='ChatGPT'&&t0?.account==='chatgpt'&&t0.routeOK;
  const strong=ran&&e.ok&&stable&&changed&&complete&&t0.ordinaryUsageAllowed===true&& !rec.reviewRisk;
  const conclusion=!ran?'未运行／证据不足':spent?'存在额外积分消耗迹象':strong?'有较强证据支持套餐内用量':'已确认 ChatGPT 认证，单次扣减无法区分';
  if(!changed)notes.push('未观察到可比窗口上升');
  if(rec.reviewRisk)notes.push('存在需人工核对的计费因素');
  if(spent)notes.push('观察到积分余额下降');
  if(strong)notes.push('同身份、同周期有增量，积分可见且未变，未报告并发');
  return {conclusion,deltas,notes};
}
