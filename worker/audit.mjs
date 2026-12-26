// 工作台本地投影。只返回白名单字段，任务、文件、账号和原始 CLI 数据均不出此模块。
import {DAY,dateCN,quotaSnapshot} from './store.mjs';
import {openAIModel,previousOpenAIModel} from './reasoning.mjs';
import {inventory41,checkSuggestions41} from './audit-v41.mjs';

const roles=['gpt','codex','gemini','workbuddy'];
const names=new Set([openAIModel,previousOpenAIModel,'gemini-4-neon-xhigh','gemini-4-hydrogen-low',
  'glm-5.4','hy4.1-flash','hy4.1-flash-free']);
const levels=new Set(['none','minimal','low','medium','high','xhigh','max','ultra','persistent']);
const fields=['input_tokens','output_tokens','total_tokens'];
const stamp=n=>Number.isSafeInteger(n)&&n>0&&n<8640000000000000?n:null;
const windowSize=n=>Number.isSafeInteger(n)&&n>=1024&&n<=10000000?n:n==='1m'?1000000:null;
const knownModel=s=>names.has(s)?s:null;
const knownEffort=s=>levels.has(s)?s:null;
const source=(value,reported)=>value==null?'未记录':reported?'回执':'配置';

// 不以字符数、缓存命中量或额度差推算 token。未给出总量时保持为空。
export function tokenUsage(data){
  if(!data||typeof data!=='object'||Array.isArray(data))return null;
  const usage={};
  for(const k of fields){
    const n=data[k];
    if(n!=null&&(!Number.isSafeInteger(n)||n<0||n>1000000000))return null;
    usage[k]=n??null;
  }
  if(fields.every(k=>usage[k]==null))return null;
  if(usage.total_tokens!=null&&usage.total_tokens<(usage.input_tokens??0)+(usage.output_tokens??0))return null;
  return usage;
}
function sharedQuota(data){
  if(!Array.isArray(data?.windows))return null;
  return quotaSnapshot({at:Date.parse(data.at),windows:data.windows.map(w=>({
    minutes:w?.minutes,usedPercent:w?.usedPercent,resetsAt:w?.resetsAt*1000
  }))});
}
export function observeShared(db,pairId,data){
  const snapshot=sharedQuota(data);
  if(snapshot)db.observeQuota?.(pairId,'shared',snapshot);
}
function stepInfo(j,s,employee){
  const wb=employee==='workbuddy',r=wb?j.buddyReceipt:null;
  const e=s??j.execution;
  // 旧版 Codex 的 model 来自执行参数；Gemini 只在核实模型回执后才填写步骤的 model。
  const reported=knownModel(r?.model)??knownModel(e?.actualModel)??(employee==='gemini'?knownModel(s?.model):null);
  const model=reported??knownModel((s??j).model);
  const liveEffort=knownEffort(r?.reportedEffort)??knownEffort(e?.reportedEffort);
  const effort=liveEffort??knownEffort(r?.effort)??knownEffort((s??j).effort);
  const reportedWindow=windowSize(r?.reportedWindow)??windowSize(e?.reportedWindow);
  const contextWindow=reportedWindow??windowSize(r?.contextWindow)??windowSize((s??j).contextWindow);
  const startedAt=stamp((s??j).startedAt);
  const end=s?stamp(s.endedAt):stamp(Date.parse(e?.endedAt))??stamp(j.ended);
  return {employee,model,effort,contextWindow,
    modelSource:source(model,reported),effortSource:source(effort,liveEffort),windowSource:source(contextWindow,reportedWindow),
    startedAt,endedAt:startedAt&&end>=startedAt?end:null,usage:tokenUsage(wb?r?.usage:e?.usage)};
}
function stepsOf(j){
  if(Array.isArray(j?.steps))return j.steps.filter(s=>roles.includes(s?.employee)).slice(0,4).map(s=>stepInfo(j,s,s.employee));
  if(!j||!(j.startedAt||j.reserved||j.buddyReserved||j.execution||j.buddyReceipt))return [];
  const role=j.target??'codex';
  return roles.includes(role)?[stepInfo(j,null,role)]:[];
}
function quality(j,h,issued){
  const modern=j?.auditVersion===41;
  const checks=[];
  const add=(label,status,note)=>checks.push({label,status,note});
  if(j?.status!=='done'){
    add('交付状态',['uncertain','checking','started','reserved'].includes(j?.status)?'warn':'fail','没有可确认的完整交付。');
    return checks;
  }
  if(typeof h?.question!=='string'||typeof h.answer!=='string'){
    add('原文核对','warn','本机没有可供复核的完整问答。');
    return checks;
  }
  const text=h.answer.trim();
  if(!text){add('答复正文','fail','答复正文为空。');return checks}
  add('答复正文','pass','本机记录了非空的最终正文。');
  if(j.continuous){
    const e=j.execution||{},p=j.projectProgress;
    if(e.checks?.applied===false){
      if(e.backlog){
        add('需求登记',!j.projectStarts&&h.files?.[0]?.name==='项目需求.md'?'pass':'warn','只记录本次需求变更，不执行代码。');
        return checks;
      }
      add('只读档案',!j.projectStarts&&h.files?.[0]?.name==='项目档案.md'?'pass':'warn','本次仅查看登记版本与检查点。');
      return checks;
    }
    const plan=e.stepsCompleted>0&&p?.total===e.stepsCompleted&&p.completed===p.total;
    const coverage=e.tests>0&&e.identified>0&&e.testFiles===e.identified&&e.checks?.verified;
    const committed=e.checks?.applied&&e.projectPaths?.length>0&&p?.phase==='已写回';
    const docs=['持续开发执行报告.md','项目计划与记忆.md','版本变更清单.md'];
    add('开发步骤',plan?'pass':'warn',plan?'已完成 '+e.stepsCompleted+' 步。':'步骤存档待核对。');
    add('离线回归',coverage?'pass':'warn',coverage?'通过 '+e.tests+' 项测试，已覆盖 '+e.identified+' 个已识别入口。':'测试入口或用例数待核对。');
    add('版本写回',committed?'pass':'warn',committed?'已记录本机版本及变更路径。':'请核对版本清单。');
    add('项目资料',docs.every(n=>h.files?.some(f=>f.name===n&&f.content))?'pass':'warn','核对执行报告、计划和版本清单。');
    if(e.facts?.team){
      const f=e.facts;
      add('协作与审查',f.reviewed&&f.actions.some(s=>s.role==='gpt')&&f.actions.some(s=>s.role==='codex')?'pass':'fail',
        (f.overlaps?'已记录 '+f.overlaps+' 组并行开发。':'按文件依赖顺序执行。')+'独立审查 '+f.reviews+' 轮。');
    }
    return checks;
  }
  // 只对最终正文做机械检查，不允许中间稿代替最终交付。引用数据不构成检查指令。
  const head=h.question.split(/(?:^|\n)\s*(?:以下是|以下为|以下)?(?:原文|参考资料|材料|附件|资料|待处理文本|输入数据|引用|数据如下|样稿)\s*[:：\n]/u,1)[0];
  const literal=/(?:必须(?:逐字|原样|明确)?(?:包含|含有|写明|保留|出现|写出|声明)|必含(?:短句|关键词|关键句)?|明确声明|原样保留|(?:保留|附上|写明|加入)(?:以下|如下|下列)?声明(?:原文)?|逐字(?:引用|保留|写出))\s*[:：]?\s*((?:[“「『"]([^”」』"\r\n]{1,160})[”」』"](?:[、，,及和 ]{0,4})){1,12})/gu;
  const required=new Set();
  for(const m of head.matchAll(literal)){
    for(const part of m[1].matchAll(/[“「『"]([^”」』"\r\n]+)[”」』"]/gu))required.add(part[1]);
  }
  if(modern)for(const m of head.matchAll(/(?:逐字|原样|必须)(?:保留|附上|包含|写出|写明|给出)?(?:以下|如下|下列|这句|该)?(?:的)?(?:声明|短句|句子)(?:原文)?\s*[:：]?\s*[“「『"]([^”」』"\r\n]{1,160})[”」』"]/gu))required.add(m[1]);
  if(required.size){
    const hits=[...required].filter(s=>text.includes(s)).length;
    add('逐字声明与指定短句',hits===required.size?'pass':'fail','正文逐字命中 '+hits+' / '+required.size+' 处。');
  }else if(/必含|必须包含|声明|逐字|原样保留/u.test(head))add('指定短句','warn','没有识别出可逐字核对的完整引文。');
  for(const m of head.matchAll(/(?:不得出现|不得包含|禁止出现|不要包含)\s*[:：]?\s*[“「『"]([^”」』"\r\n]{1,120})[”」』"]/gu)){
    const found=text.includes(m[1]);
    add('禁用短句',found?'fail':'pass',found?'正文出现了指定禁用短句。':'正文未出现指定禁用短句。');
    if(checks.length>=5)break;
  }
  const numeral=s=>s==='两'?2:Number(s)||'零一二三四五六七八九十'.indexOf(s);
  const count='(?<![0-9十百])([1-9][0-9]?|[一二两三四五六七八九十])';
  function verifyCount(label,m,n){
    if(!m)return;
    const need=numeral(m[2]),minimum=!!m[1];
    const ok=minimum?n>=need:n===need;
    add(label,ok?'pass':'warn','识别到 '+n+' 项，要求'+(minimum?'至少':'')+' '+need+' 项。仅核对结构数量。');
  }
  const quantity='(?:至少|不少于|不低于)';
  // 报告只核实可定位的标识和对应清单，不将标题存在认作数据或结论正确。
  if(/库存明细(?:及|和|与|、|以及)?计算过程/.test(head)||modern&&/库存明细.{0,8}(?:公式|算式)/.test(head)){
    const found=/库存明细/.test(text)&&/计算过程|计算公式|计算步骤|\d+\s*\+\s*\d+\s*[-−]\s*\d+\s*=/.test(text)||modern&&/(?:品种|品名|商品|物料|明细)/.test(text)&&/(?:公式|计算过程|计算步骤|\d+\s*[+＋]\s*\d+\s*[-−－]\s*\d+\s*[=＝])/.test(text);
    add('明细与计算标识',found?'pass':'warn',found?'正文可定位明细和计算关键词或算式。':'未同时识别明细和计算过程，请复核。');
  }
  if(!modern&&/期末库存(?:数量)?合计|期末库存总(?:计|量)/.test(head)){
    const found=/期末库存(?:数量)?(?:合计|总计|总量)|(?:合计|总计)期末库存/.test(text);
    add('期末合计标识',found?'pass':'warn',found?'正文可定位期末合计关键词，金额或数量需另核。':'未识别到期末合计关键词，请复核。');
  }
  if(/(?:最终)?复核结论/.test(head)){
    const found=/(?:最终)?复核(?:结论|结果)/.test(text);
    add('复核结论标识',found?'pass':'warn',found?'正文含复核结论或结果标识。':'未识别到复核结论标识，请复核。');
  }
  const suggestions=head.match(new RegExp('('+quantity+')?\\s*'+count+'\\s*(?:条|个|项)(?:库存)?(?:管理)?(?:改进|优化)?建议'))
    ??head.match(new RegExp('(?:改进|优化)建议\\s*[:：]?\\s*('+quantity+')?\\s*'+count+'\\s*(?:条|个|项)'));
  if(modern)checkSuggestions41(head,text,add);
  else if(suggestions){
    const lines=text.normalize('NFKC').split(/\r?\n/).map(s=>s.replace(/[*_]/g,'').trim());
    const start=lines.findIndex(s=>s.length<=60&&/(?:管理|改进|优化|库存)建议/.test(s));
    let n=0;
    if(start>=0)for(const line of lines.slice(start+1)){
      if(!line)continue;
      if(/^#|复核结论|最终结论/.test(line))break;
      const m=line.match(/^(?:[-*]\s*)?\(?(\d{1,2}|[一二三四五六七八九十])[.)、]\s*\S/);
      if(!m){if(n)break;continue}
      if(numeral(m[1])!==n+1)break;
      n++;
    }
    verifyCount('建议连续编号',suggestions,n);
  }
  const sections=head.match(new RegExp('('+quantity+')?\\s*'+count+'\\s*(?:个)?(?:章节|章|部分)'));
  if(sections){
    const titles=text.split(/\r?\n/).filter(s=>/^\s*(?:#{1,6}\s+\S|第[一二三四五六七八九十\d]+[章节]|[一二三四五六七八九十]+、\S)/u.test(s));
    verifyCount('章节标题',sections,titles.length);
  }
  const accept=head.match(new RegExp('('+quantity+')?\\s*'+count+'\\s*(?:条|个|项)?验收(?:项|标准|条件|用例)'))
    ??head.match(new RegExp('验收(?:项|标准|条件|用例)\\s*[:：]?\\s*('+quantity+')?\\s*'+count+'\\s*(?:条|个|项)'));
  if(accept){
    const lines=text.split(/\r?\n/);
    const i=lines.findIndex(s=>/^\s*(?:#{1,6}\s*|[一二三四五六七八九十\d]+[、.．]\s*)?验收(?:项|标准|条件|用例)/u.test(s));
    if(i<0)add('验收项','warn','未识别到独立验收清单，需人工核对。');
    else{
      let n=0;
      for(const s of lines.slice(i+1)){
        if(/^\s*#{1,6}\s+\S/.test(s))break;
        if(/^\s*(?:[-*+]|\d{1,2}[.、)]|\[[ xX]\])\s*\S/.test(s))n++;
        else if(n&&s.trim())break;
      }
      verifyCount('验收项',accept,n);
    }
  }
  if(/库存|结存|期末|入库|出库/.test(h.question)){
    if(modern)inventory41(h.question,text,add,issued&&j.auditRevision==null);
    else inventory(h.question,text,add);
  }
  if(!modern||checks.length===1)add('事实与语义','warn','自动检查只覆盖可识别的正文规则，事实、附件和完整性需人工复核。');
  return checks;
}
function inventory(question,answer,add){
  const q=question.normalize('NFKC'),a=answer.normalize('NFKC');
  const warn=()=>add('库存核算','warn','无法确认唯一的期初、入库、出库和期末数字。');
  if(/退货|退库|报损|损耗|盘盈|盘亏|调拨|冲销|调整|(?:\d)[.,]\d/.test(q))return warn();
  const amount=key=>{
    const rows=[...q.matchAll(new RegExp('(?:'+key+')\\s*(?:数量|量)?\\s*(?:为|是|[:=])?\\s*(\\d{1,9})(?![\\d.万亿千百])','gu'))];
    return rows.length===1?Number(rows[0][1]):null;
  };
  const numbers=[amount('期初库存|期初|初始库存|原库存|上期结存'),amount('入库|进货'),amount('出库|发货|售出')];
  if(numbers.includes(null))return warn();
  const [initial,plus,minus]=numbers;
  const answers=[...a.matchAll(/(?:期末库存|期末结存|期末余额|剩余库存|最终库存|库存余额|结存|期末)\s*(?:数量|量)?\s*(?:为|是|[:=])?\s*(?:(\d{1,9})\s*\+\s*(\d{1,9})\s*[-−]\s*(\d{1,9})\s*=\s*)?(-?\d{1,10})(?![\d.万亿千百]|,\d|\s*[-−+*/=])/gu)];
  const totals=[...a.matchAll(/(?:期末库存(?:数量)?(?:合计|总计|总量)|(?:合计|总计)期末库存)\s*(?:为|是|[:=])?\s*(-?\d{1,10})(?![\d.万亿千百]|,\d|\s*[-−+*/=])/gu)];
  if(answers.length>1||totals.length>1||!answers.length&&!totals.length)return warn();
  const expected=initial+plus-minus;
  const [,x,y,z,total]=answers[0]??[];
  const ok=(!totals.length||Number(totals[0][1])===expected)&&(!answers.length||expected===Number(total))&&
    (x===undefined||[x,y,z].every((s,i)=>Number(s)===numbers[i]));
  add('库存核算',ok?'pass':'fail',ok?'正文期末值与期初加入库减出库一致。':'正文期末值或算式与单组进销存数据不一致。');
}
export function revisionInfo(j){
  const rev=j.revision;
  if(!rev||!['review','returned','revising','rechecking','passed','approved','rejected','invalid'].includes(rev.state))return;
  const reason=typeof rev.reason==='string'?Array.from(rev.reason.replace(/[\r\n\u0000-\u001f]/g,' ')).slice(0,180).join(''):'';
  const first=Array.isArray(rev.original)?stepsOf({steps:rev.original.slice(0,2)}):[];
  const second=rev.state==='rejected'&&typeof rev.secondReason==='string'?Array.from(rev.secondReason.replace(/[\r\n\u0000-\u001f]/g,' ')).slice(0,180).join(''):'';
  return {status:rev.state,reason:second?'初审 · '+reason+'　复审 · '+second:reason,at:stamp(rev.at),first};
}
function projectRecord43(j){
  const e=j.execution,f=e?.facts;
  if(!f){
    if(!e?.ok||e.checks?.applied!==false||e.tests!==0||j.projectStarts!==0)throw Error('项目执行凭据不完整');
    return {alias:j.project,type:e.backlog?'backlog':'archive',calls:0};
  }
  if(!e.ok||!e.checks?.applied||!e.checks?.verified||e.tests!==f.count||e.testFiles!==f.files||
     e.stepsCompleted!==f.steps||e.modelCalls!==f.calls||e.identified!==f.total||
     f.team&&(!f.reviewed||f.actions?.length!==f.calls))throw Error('本机执行凭据不一致');
  const actions=f.actions.map(({role,kind,step,at,end,actualModel})=>({role,kind,step,at,end,actualModel:knownModel(actualModel)}));
  return {alias:j.project,...f,actions};
}
function buildAudit(j,h,issued){
  const revision=revisionInfo(j);
  const record=j?.reportVersion===43&&j.status==='done'&&h?{version:43,at:j.at,end:j.ended,parent:h.parent||'',
    ...(j.continuous?{project:projectRecord43(j)}:{})}:null;
  return {steps:stepsOf(j),checks:quality(j,h,issued),...(revision?{revision}:{}),...(j?.auditVersion===41?{version:41}:{}),
    ...(record?{record}:{}),
    ...(j?.auditVersion===41&&j.auditRevision===412?{engine:412}:{})};
}
// Never rewrite a prior delivery. Only its supplemental review and live summary
// use the current classifier. Jobs begun after this upgrade have a pinned engine.
export const auditJob=(j,h)=>buildAudit(j,h,false);
export const issuedAuditJob=(j,h)=>buildAudit(j,h,true);
export function progressSteps(j){
  return stepsOf(j);
}
function empty(){
  return roles.map(employee=>({employee,reserved:0,started:0,completed:0,withUsage:0,usage:null}));
}
function account(rows,employee,started,completed,usage){
  const row=rows.find(r=>r.employee===employee);
  row.reserved++;
  if(started)row.started++;
  if(completed)row.completed++;
  if(usage){
    if(!row.withUsage)row.usage={...usage};
    else for(const k of fields)row.usage[k]=row.usage[k]==null||usage[k]==null?null:row.usage[k]+usage[k];
    row.withUsage++;
  }
}
export function usageReport(db,pairId,now){
  if(typeof pairId!=='string'||!pairId||!stamp(now))throw Error('用量查询参数无效');
  const date=dateCN(now),from=dateCN(now-6*DAY),today=empty(),week=empty();
  const observed=group=>{
    const value=quotaSnapshot(db.observation?.(pairId,group));
    return value&&value.at<=now?value:null;
  };
  const quota={shared:observed('shared'),gemini:observed('gemini'),workbuddy:null};
  // 七个北京时间自然日。计入实际预留的每一步，不读取标题、正文或账户名。
  const days=Array.from({length:7},(_,i)=>({date:dateCN(now-(6-i)*DAY),gpt:0,codex:0,gemini:0,workbuddy:0}));
  for(const {employee,day,job:j} of db.usageEntries(pairId,from,date)){
    if(!roles.includes(employee)||j.pairId!==pairId||day<from||day>date)continue;
    const step=stepsOf(j).find(s=>s.employee===employee),multi=Array.isArray(j.steps);
    const started=!!step?.startedAt||employee==='workbuddy'&&!!j.buddyEngine;
    const completed=started&&(multi?!!step?.endedAt:j.status==='done');
    const bucket=days.find(b=>b.date===day);
    if(bucket)bucket[employee]++;
    account(week,employee,started,completed,step?.usage);
    if(day===date)account(today,employee,started,completed,step?.usage);
    const snapshot=sharedQuota(j.baseline);
    if(snapshot&&snapshot.at<=now&&snapshot.at>(quota.shared?.at??0))quota.shared=snapshot;
  }
  for(const row of [...today,...week])if(row.usage&&fields.every(k=>row.usage[k]===null))row.usage=null;
  const limits={
    shared:{used:db.count(now),limit:null},
    gemini:{used:db.countGemini(now),limit:null},
    workbuddy:{used:db.countBuddy(now),limit:null}
  };
  return {at:now,date,from,today,week,limits,quota,days};
}
