export const UI_VERSION='4.3.0';
const atPickup413=()=>/^#pickup(?:\/|$)/.test(location.hash);
const pickupTarget413=()=>{
 if(location.hash==='#pickup')return '';
 const match=location.hash.match(/^#pickup\/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/);
 return match?match[1]:null;
};
const $=id=>document.getElementById(id);
const set=(el,t)=>{if(el.textContent!==t)el.textContent=t};
const el=(tag,cls,text)=>{const n=document.createElement(tag);n.className=cls;if(text)n.textContent=text;return n};
const at=t=>t?new Date(t).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}):'';
const team=[
 ['muse','Muse 队长','任务调度','用原配对浏览器整理需求、提交任务、追问和读取结果。','页面能核实配对是否有效，不能推断 Muse 是否正在浏览。'],
 ['codex','Codex','开发与测试','通过已登录的 Windows 工作台处理文档和开发任务，隔离运行命令与测试。','仅写回授权项目。任务开始前复核身份与额度，测试不通过时不提交修改。'],
 ['buddy','WorkBuddy','文档整理','只读整理、分类和汇总，提炼摘要与待办。','单独派给 WorkBuddy 的正式任务和追问，会发送 WorkBuddy资料 目录下全部支持文件的名称和提取文本，不转给 Codex。自动协作只接收团队文本。本机不设每日次数上限，积分以腾讯账单为准。'],
 ['gpt','GPT','产品与文案','撰写方案与文案，在协作开发中参与实现和代码审查。','GPT 与 Codex 共用 ChatGPT 会员，分别启动独立会话。普通任务只接收文字。仅协作开发按分工传入必要源码和测试信息，GPT 不能直接执行命令或写回。'],
 ['gemini','Gemini','方案复核','对给定文本复核方案和风险。仅在本机完成免费授权核验后可用。','只接收任务文本和本角色追问前文，参与协作时接收团队上下文。不读取本机资料，不执行代码，不切换付费服务。']
];
const future=[
 ['claude','Claude Code','代码审查','审核本次改动、测试和可维护性，给出修改建议。','只读改动片段与必要测试结果，不写回。'],
 ['seek','DeepSeek','长文起草','按提纲生成报告草稿和要点。','限制为授权文本，不开放终端。'],
 ['grok','Grok','观点复核','针对待评审方案提出反例和替代意见。','仅接收脱敏摘要，不自动发帖。'],
 ['agy','AGY','流程巡查','检查任务是否遗漏环节，提示需要人工确认的步骤。','具体产品与接口待核实，仅规划只读状态。']
];
const people=new Map([...team,...future].map(p=>[p[0],p]));
const workerId=id=>id==='buddy'?'workbuddy':id;
const teams=new Map([['team','自动协作'],['teamplus','自动协作 + Gemini']]);
const workerNames=new Map(team.map(([id,name])=>[workerId(id),name]));
const symbols=new Map([['gpt','g'],['gemini','m'],['codex','c'],['workbuddy','b']]);
const routes=new Map([['team','gcb'],['teamplus','gmcb']]);
for(const code of ['g','m','c','b','gm','gc','mb','gb','gmb','mcb','gcb','gmcb']){
  teams.set('smart'+code,'Muse 智能调度');
  routes.set('smart'+code,code);
}
const stage=j=>j.status==='running'&&symbols.has(j.stage)&&routes.get(j.target)?.includes(symbols.get(j.stage))?j.stage:'';
// The public readout constructs every string from local labels and validated positions.
// No job, task, timestamp, text, quota or receipt is passed to the 3D scene.
function publicProgress(data){
  if(data.offline||data.online===false||!data.progress)return null;
  const {members,stage,completed}=data.progress;
  if(!Array.isArray(members)||!members.length||members.length>4||!members.every(id=>symbols.has(id))||
     !Number.isInteger(completed)||completed<0||completed>=members.length||members[completed]!==stage)return null;
  const code=members.map(id=>symbols.get(id)).join('');
  return routes.has('smart'+code)?{members:[...members],stage,completed,...(data.progress.revisionRound===1&&{revisionRound:1})}:null
}
// A route is an assignment, not simultaneous activity. Do not infer who ran a failed step.
const workerLetter=new Map([...symbols].map(([id,key])=>[key,id]));
const workerName=id=>workerNames.get(id)||'未记录';
function assigned(j){
 const k=j.target||'codex';
 if(k==='codex'&&j.project?.team&&validRun42(j.project))return ['codex','gpt'];
 return routes.has(k)?Array.from(routes.get(k),s=>workerLetter.get(s)):symbols.has(k)?[k]:[];
}
function forMember(jobs,id){
 const role=workerId(id);
 return id==='muse'||!id?jobs:jobs.filter(j=>assigned(j).includes(role));
}
const working=j=>j.status==='running',waiting=j=>j.status==='queued';
function position(j){
 const route=assigned(j),index=working(j)?route.indexOf(j.stage||j.progress?.stage):-1;
 return {route,index:index<0&&working(j)&&route.length===1?0:index};
}
function memberState(j,member){
 const {route,index}=position(j),i=route.indexOf(member);
 if(member==='muse'||!member)return jobState(j);
 if(waiting(j))return '排队中';
 if(working(j)&&j.project?.team&&validRun42(j.project)){
   const active=j.project.active;
   return (active.length?active.some(row=>row.role===member):member==='codex')?'执行中':'等待交接';
 }
 if(working(j))return index<0?'等待同步':i<index?'已交接':i>index?'等待交接':j.revisionRound===1&&i<2?(i?'正在复审':'正在修改'):'执行中';
 return jobState(j)
}
function jobState(j){
 return new Map([['done','已完成'],['failed','失败'],['uncertain','待核对'],['queued','排队中'],['running','执行中'],['cancelled','已取消']]).get(j.status)||'待同步'
}
function terminalEvent(before,next){
 if(!before.authorized||!next.authorized||next.offline||!next.online)return;
 const run=before.jobs?.find(working);
 if(!run)return;
 const end=next.jobs?.find(j=>j.id===run.id&&j.target===run.target);
 if(!end)return;
 const {route,index}=position(run);
 if(end.status==='done'&&route.length)return {delivered:route.at(-1)};
 if(['uncertain','failed'].includes(end.status)&&index!==-1)return {issue:route[index]}
}
const receipt=j=>j.ackAt?' · 已读':['done','failed','uncertain'].includes(j.status)?' · 未读':'';
const employee=j=>teams.has(j.target)?teams.get(j.target)+(stage(j)?' · '+workerNames.get(j.stage):''):workerNames.get(j.target??'codex')||'未知员工';
const beijing=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZone:'Asia/Shanghai'});
const clock=t=>t&&Number.isFinite(+new Date(t))?beijing.format(new Date(t)):'';
const hint=(s,c='sj-small')=>el('div',c,s);
function action(label,handler,c='quiet'){
 const b=el('button',c,label);b.type='button';b.onclick=handler;return b
}
const duties=new Map([['gpt','梳理需求与起草'],['gemini','比对材料与复核'],['codex','技术分析与核验'],['workbuddy','整理与汇总']]);
const sceneActions=new Map([['gpt','起草中'],['gemini','复核中'],['codex','技术复核'],['workbuddy','整理中']]);
const reviewStates=new Map([['review','初审'],['returned','已退回 GPT'],['revising','GPT 修改中'],['rechecking','Gemini 复审中'],['passed','初审通过'],['approved','复审通过'],['rejected','复审未通过'],['invalid','审核结果需核对']]);
function validRun42(v){
 const int=(n,max=100000)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
 return !!(v&&typeof v.alias==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(v.alias)&&int(v.total,16)&&
  int(v.completed,v.total)&&int(v.indexed)&&int(v.resumed)&&int(v.repaired)&&int(v.calls)&&
  typeof v.phase==='string'&&v.phase.length<=50&&Array.isArray(v.titles)&&v.titles.length===v.total&&
  v.titles.every(t=>typeof t==='string'&&t.length<=90)&&
  (!v.team||Array.isArray(v.active)&&v.active.length<=2&&v.active.every(x=>x&&['codex','gpt'].includes(x.role)&&int(x.step,16))&&
    Array.isArray(v.roles)&&v.roles.length===v.completed&&v.roles.every(m=>m==='codex'||m==='gpt')&&int(v.reviews))&&
  (v.suites===undefined&&v.checked===undefined||int(v.suites)&&int(v.checked,v.suites)));
}
function projectCard42(p,status,offline=false){
 const box=el('div','project42');
 const halted=['failed','uncertain','cancelled'].includes(status);
 const done=status==='done',verified=done&&p.phase==='已写回';
 const caption=halted?'已停止 · 查原单':done&&!verified?'项目档案':offline&&!done?'离线 · 上次进度':p.phase;
 const head=el('div','p42Head');head.append(el('strong','','项目 · '+p.alias),el('span',halted?'sj-care':'',caption));
 box.append(head);
 if(p.team){
   const list=el('div','p43Roles');
   for(const role of ['codex','gpt']){
     const active=p.active.find(row=>row.role===role);
     const labels=p.roles.flatMap((r,i)=>r===role?[i+1]:[]);
     const note=active&&!done&&!halted?active.step?'开发步骤 '+active.step:'代码审查':
       labels.length?'已保存步骤 '+labels.join('、'):'等待分工';
     const item=el('div',active&&!done&&!halted?'p43Working':'');
     item.append(el('b','',workerName(role)),el('span','',note));list.append(item);
   }
   box.append(list);
   if(p.reviews)box.append(el('span','sj-small','审查记录 '+p.reviews+' 轮'+(verified?' · 已通过':'')));
 }
 if(p.total){
   const count=el('div','p42Meta');
   count.append(el('span','','开发步骤'),el('b','',p.completed+' / '+p.total));
   const progress=el('progress','p42Meter');
   progress.max=p.total;progress.value=p.completed;progress.setAttribute('aria-label','已保存开发步骤');
   const steps=el('ol','p42Steps');
   for(const [i,title] of p.titles.entries()){
     const current=(p.team?p.active.some(row=>row.step===i+1):i===p.completed)&&!halted&&!done;
     const step=el('li',i<p.completed?'saved':current?'current':'');
     if(current)step.setAttribute('aria-current','step');
     step.append(el('i','',i<p.completed?'✓':String(i+1)),el('span','',title));
     steps.append(step)
   }
   box.append(count,progress,steps);
 }
 if(p.suites>0){
   const txt=el('div','p42Meta');
   txt.append(el('span','','回归测试文件'),el('b','',p.checked+' / '+p.suites));
   const bar=el('progress','p42Meter');bar.max=p.suites;bar.value=p.checked;bar.setAttribute('aria-label','已通过的测试文件');
   box.append(txt,bar);
 }
 const stats=[p.indexed.toLocaleString('zh-CN')+' 个索引文件',p.calls+' 个模型回执','续接 '+p.resumed+' 次','修复 '+p.repaired+' 轮'];
 box.append(el('div','p42Foot',stats.join(' · ')));
 if(!done&&!halted)box.append(el('div','sj-small','步骤保存在 Windows 副本，回归通过且完成写回后才生成版本。'));
 return box;
}
function renderProject(p,status,offline){
 const box=$('projectRun');if(!box)return;
 const show=validRun42(p)&&(p.total||status==='running');
 const key=show?JSON.stringify([p,status,offline]):'';
 if(box.dataset.run===key)return;
 box.dataset.run=key;box.replaceChildren();box.hidden=!show;
 if(show)box.append(projectCard42(p,status,offline));
}
function projectHint(codex){
 const help=$('projectHelp');if(!help)return;
 const type=$('text').value.trim().match(/^[【[]\s*(持续开发|协作开发|项目需求|新建工程|续接项目|项目档案)\s/u)?.[1]||$('jobType').value;
 const tips={
   '协作开发':'已登记的独立项目。GPT 与 Codex 各自接收所需源码，按依赖分工，共用当前会员。回归后另开只读会话审查。可在标记下一行写「落实 FIN-01 ORD-02」。',
   '项目需求':'每行一条。登记 FIN-01 P1 | 需求目标 | 验收条件。修改沿用相同格式，也可填「暂停 FIN-01」「恢复 FIN-01」「撤销 FIN-01」。优先级从 P0 到 P3。只改需求台账，不调用模型。',
   '持续开发':'在首行插入项目标记，下一行写本期目标和验收条件。按需读取已登记源码，自动拆解并分步保存。每次调用核对现有会员，回归通过后写回。',
   '新建工程':'只在 Windows 固定目录新建，不接管同名目录。写明技术栈和首期验收案例。使用 Node 内置测试或 Python unittest。',
   '续接项目':'仅限本人确认过的中断任务。在标记下一行填原任务号。先核对原单，不要重复发送或把已交付单当作中断单。',
   '项目档案':'在标记中填写别名即可。查看同一配对下的需求、架构、决策和版本记录。下一行可用「需求 FIN-01」查询。不调用模型。'
 };
 const active=codex&&Object.hasOwn(tips,type);
 help.hidden=!active;
 if(active)set($('projectTip'),tips[type]);
}
function timeline(job,who,privateView=false){
 const root=el('div','work40'),{route,index}=position(job);
 const done=job.status==='done',active=working(job),rev=job.revision;
 const steps=Array.isArray(job.steps)?job.steps:[];
 const changed=job.revisionRound===1||job.progress?.revisionRound===1||rev?.first?.length>0;
 const role=route.indexOf(who),selected=role<0?index:role;
 const stage=route[index];
 const label=privateView&&job.title?job.title:route.length>1?'协作交接':'岗位动态';
 const phase=active&&stage?'第 '+(index+1)+' / '+route.length+' 步 · '+workerName(stage):jobState(job);
 root.append(el('strong','work40Title',label),hint(phase+(changed?' · 返工 1 轮':''),'work40Phase'));
 if(privateView&&validRun42(job.project)&&job.project.total)root.append(projectCard42(job.project,job.status));
 if(privateView&&done&&job.verification?.total){
   const v=job.verification;
   const result=[v.failed?v.failed+' 项未通过':'',v.pending?v.pending+' 项请复核':''].filter(Boolean).join(' · ');
   root.append(hint((v.review?'复核 v4.1.2 · ':'智能验收 · ')+(result||v.total+' 项规则通过'),result?'sj-care':'sj-done'));
 }
 if(!route.length||job.project?.team&&validRun42(job.project))return root;
 if(rev&&reviewStates.has(rev.status)){
   const box=el('div','work40Rev');box.append(el('b','','审核 · '+reviewStates.get(rev.status)));
   if(privateView&&rev.reason)box.append(hint(rev.reason));
   if(privateView&&Array.isArray(rev.first)){
     for(const s of rev.first)box.append(hint('首轮 '+workerName(s.employee)+'　'+clock(s.startedAt)+(s.endedAt?' – '+clock(s.endedAt):'')));
   }
   root.append(box)
 }
 if(selected>=0&&(active||waiting(job)||done)){
   const prev=changed&&selected===0?'Gemini 退回':selected?workerName(route[selected-1]):'Muse 队长';
   const next=route[selected+1]?workerName(route[selected+1]):'Muse 队长';
   const path=el('div','work40Path');
   path.append(el('b','',prev+' → '+workerName(route[selected])+' → '+next));
   if(privateView&&route.length>1){
     const drafts=route.slice(0,selected).map(id=>steps.find(s=>s.employee===id)?.file||workerName(id)+' 稿');
     const input=['原始需求',...drafts];
     if(changed&&selected===0)input.push('初稿与审核意见');
     if(changed&&selected===1)input.push('退回意见');
     path.append(hint((done||active&&selected<=index?'接收材料':'预计接收')+' · '+input.join('、')))
   }
   root.append(path);
 }
 const list=el('ol','sjTimeline');
 list.setAttribute('aria-label',privateView?'交接时间线':'公开岗位顺序');
 route.forEach((id,i)=>{
   const row=el('li',''),step=steps.find(s=>s.employee===id),col=el('div','timeline-end');
   const current=index===i;
   const confirmed=done||active&&i<index||(!current&&!!step?.endedAt);
   const indicator=confirmed?'✓':String(i+1);
   const state=current?memberState(job,id):confirmed?(done&&i===route.length-1?'已交付':done||active?'已交接':'已完成'):active||waiting(job)?'待接手':'未确认';
   row.dataset.phase=current?'active':confirmed?'done':'pending';row.dataset.highlight=String(id===who);
   const status=el('div','row');
   status.append(el('b','',workerName(id)),el('small','',state));
   col.append(status);
   const task=privateView&&step?.task||(!privateView||route.length>1?duties.get(id):null);
   if(task)col.append(hint(task));
   if(privateView&&step){
     const start=clock(step.startedAt),end=clock(step.endedAt);
     const diff=+new Date(step.endedAt)-new Date(step.startedAt);
     if(start){
       const elapsed=current&&Date.now()>=+new Date(step.startedAt)?' · 已用 '+Math.floor((Date.now()-new Date(step.startedAt))/1000)+' 秒':'';
       col.append(hint(start+(end?' – '+end+(diff>=0?' · '+(diff/1000).toFixed(1)+' 秒':''):' 开始'+elapsed)))
     }
     if(step.file)col.append(hint(step.file,'work40File'));
     if(step.model)col.append(hint(step.model+'（'+(step.modelSource||'来源未记录')+'）'+(step.effort?' · '+step.effort+'（'+(step.effortSource||'来源未记录')+'）':'')+(step.contextWindow?' · '+step.contextWindow.toLocaleString('zh-CN')+' 上下文（'+(step.windowSource||'来源未记录')+'）':'')));
   }
   row.append(el('span','timeline-middle',indicator),col);list.append(row)
 });
 root.append(list);
 if(privateView){
   if(job.ackAt)root.append(hint('Muse 已确认收到 · '+at(job.ackAt)));
   if(steps.some(s=>s.startedAt||s.endedAt))root.append(hint('北京时间 · 由 Windows 工作台记录'));
   if(!done&&!active&&!waiting(job))root.append(hint('任务已停止，后续步骤不能确认。请按原任务号核对。'));
 }else root.append(hint('仅显示岗位与流程，具体任务内容已隐藏。'));
 return root
}
function planned(id,change){
 const key='sj-office-plan-'+id;
 try{if(change!==undefined)localStorage.setItem(key,change?'1':'0');return localStorage.getItem(key)==='1'}catch{return false}
}
function stamp(node,text,tone){set(node,text);node.dataset.tone=tone}
function info(d,title,value){const box=el('div','line');box.append(el('b','',title),el('span','',value));d.append(box)}
// Only public activity labels are accepted here. Unknown or stale state must never look idle.
const dispatchLabels=new Map([
 ['paired',['已配对','green']],['dispatching',['已派单','blue']],['unpaired',['未配对','amber']]
]);
const employeeLabels=new Map([
 ['idle',['空闲','green']],['running',['执行中','blue']],['queued',['排队中','amber']],
 ['paused',['已暂停','amber']],['offline',['离线','gray']]
]);
function visitorStatuses(presence,waiting){
 const unknown=['待同步','gray'];
 const visible=waiting?null:presence;
 return {
   muse:dispatchLabels.get(visible?.muse)??unknown,
   codex:employeeLabels.get(visible?.codex)??unknown,
   buddy:employeeLabels.get(visible?.workbuddy)??unknown,
   gpt:waiting?unknown:employeeLabels.get(visible?.gpt)??['未接入','gray'],
   gemini:waiting?unknown:employeeLabels.get(visible?.gemini)??['未接入','gray']
 }
}
export function mount(api){
 const enterOwner=$('ownerPickup')?.id==='ownerPickup'&&typeof window!=='undefined'&&window.location?setupPickup39():null;
 let data={},manager,focused='',page='',last='',quota=null,hasScene=false,live=null;
 let profileKey='',profileRead=0,profileDetail=null;
 function paintLive(){
   live=publicProgress(data);
   const p=data.authorized&&!data.offline&&data.online&&data.jobs?.find(j=>working(j)&&validRun42(j.project))?.project;
   if($('liveHeading'))set($('liveHeading'),p?p.team?'协作开发':'持续开发':'正在协作');
   if(p){
     const nodes=$('liveSteps'),meter=$('liveMeter'),key='project:'+JSON.stringify(p);
     $('liveDispatch').hidden=false;
     if(nodes.dataset.progress===key)return;
     nodes.dataset.progress=key;nodes.replaceChildren();
     if(p.team)for(const row of p.active)nodes.append(el('li','current',workerName(row.role)+' · '+(row.step?'步骤 '+row.step:'代码审查')));
     meter.max=p.total||1;meter.value=p.completed;
     set($('liveCount'),p.alias+' · '+p.phase+(p.total?' · '+p.completed+' / '+p.total+' 步':''));
     set($('liveNote'),p.suites?'回归文件 '+p.checked+' / '+p.suites:p.titles[p.completed]||'等待 Windows 核验');
     return
   }
   $('liveDispatch').hidden=!live;
   const nodes=$('liveSteps'),meter=$('liveMeter');
   const key=JSON.stringify(live);
   if(nodes.dataset.progress===key)return;
   nodes.dataset.progress=key;
   nodes.replaceChildren();
   if(!live){
     set($('liveCount'),'');set($('liveNote'),'');meter.value=0;return
   }
   const {members,stage,completed}=live;
   meter.max=members.length;meter.value=completed;
   set($('liveCount'),'已完成 '+completed+' / '+members.length+' 步');
   members.forEach((id,i)=>{
     const row=el('li',i<completed?'passed':'',workerNames.get(id));
     if(id===stage)row.setAttribute('aria-current','step');
     nodes.append(row)
   });
   const from=completed?workerNames.get(members[completed-1])+' 已交给 ':live.revisionRound===1?'Gemini 退回 · ':'';
   const to=members[completed+1]?' · 下一步 '+workerNames.get(members[completed+1]):'';
   set($('liveNote'),from+workerNames.get(stage)+(live.revisionRound===1&&completed<2?(completed?' 复审中':' 修改中'):from?'':' 执行中')+to)
 }
 function goto(next,top=true){
   page=next;
   if(next!=='tasks')guide.open=false;
   for(const key of ['office','staff','tasks'])$(key==='tasks'?'taskPanel':key).hidden=key!==page;
   for(const n of document.querySelectorAll('[data-page]'))n.setAttribute('aria-current',page===n.dataset.page?'page':'false');
   $('manage').hidden=data.phase!=='paired'||next!=='tasks';
   document.body.dataset.page=next;
   if(top&&!atPickup413())try{
     const hash=next==='office'?'':next==='tasks'&&guide.open?'#rules':'#'+next;
     history.replaceState(null,'',location.pathname+location.search+hash)
   }catch{}
   if(next!=='office')manager?.leave();
   if(next==='office'&&!hasScene&&!atPickup413()){
     hasScene=true;
     import('./space.js').then(({start})=>{
       manager=start(showProfile);manager.sync(modes(),live);
     }).catch(()=>fallback());
   }
   if(top)window.scrollTo(0,0)
 }
 function fallback(){
   $('viewport').classList.add('still');$('tips').textContent='静态全景 · 可在成员名单查看详情';
   $('space').hidden=true;$('poster').hidden=false;
   const toggle=on=>{document.body.classList.toggle('wide',on);$('full').setAttribute('aria-pressed',String(on));set($('full').querySelector('span'),on?'收起':'全景')};
   $('full').onclick=()=>toggle(!document.body.classList.contains('wide'));
   window.addEventListener('keydown',e=>{if(e.key==='Escape')toggle(false)});
   manager={leave:()=>toggle(false),sync:()=>{}};
 }
 function goTask(id){
   if($('profile').open)$('profile').close();
   goto('tasks');if(id)api.open(id);
 }
 function statuses(){
   const {authorized,online,ready,phase,offline,jobs=[]}=data;
   const wait=phase==='loading'||offline;
   if(!authorized){
     const status=visitorStatuses(data.presence,wait);
     if(live)status[live.stage==='workbuddy'?'buddy':live.stage]=employeeLabels.get('running');
     return status
   }
   const queued=jobs.some(j=>j.status==='queued'||j.status==='running');
   const taskState=(id,free)=>{
     if(live?.stage===workerId(id))return employeeLabels.get('running');
     const status=data.presence?.[id==='buddy'?'workbuddy':id];
     if(status==='running'||status==='queued')return employeeLabels.get(status);
     const own=forMember(jobs,id);
     if(own.some(j=>working(j)&&memberState(j,workerId(id))==='执行中'))return employeeLabels.get('running');
     return own.some(j=>waiting(j)||working(j)&&memberState(j,workerId(id))==='等待交接')?employeeLabels.get('queued'):free
   };
   const unread=jobs.some(j=>!j.ackAt&&['done','failed','uncertain'].includes(j.status));
   const extension=id=>{
     if(wait)return ['待同步','gray'];
     if(!['ready','offline','paused'].includes(data[id]))return ['未接入','gray'];
     if(!online||data[id]==='offline')return ['离线','gray'];
     return taskState(id,data[id]==='ready'?['可接单','green']:['已暂停','amber'])
   };
   return {
    muse:wait?['待同步','gray']:data.pending?['待核对','amber']:queued?['已派单','blue']:unread?['待收件','amber']:['已配对','green'],
    codex:wait?['待同步','gray']:!online?['离线','gray']:taskState('codex',!ready?['暂不接单','amber']:['可接单','green']),
    buddy:wait?['待同步','gray']:!online?['离线','gray']:taskState('buddy',
      data.workbuddy==='offline'?['离线','gray']:data.workbuddy==='test'?['测试中','amber']:
      data.workbuddy==='paused'?['已暂停','amber']:data.workbuddy==='ready'?['可接单','green']:['待授权','amber']),
    gpt:extension('gpt'),gemini:extension('gemini')
   };
 }
 function connected(id){
   return ['buddy','gpt','gemini'].includes(id)&&data.authorized&&!data.offline&&['test','paused','ready','offline'].includes(data[workerId(id)])
 }
 function modes(){
   const a=statuses(),mode=id=>({执行中:'work',排队中:'idle',空闲:'idle',可接单:'idle',测试中:'idle'})[a[id][0]]||'offline';
   return {muse:({已派单:'work',待收件:'done',已配对:'idle'})[a.muse[0]]||'offline',codex:mode('codex'),buddy:mode('buddy'),gpt:mode('gpt'),gemini:mode('gemini')}
 }
 function buildStaff(){
   for(const [id,title,role] of people.values()){
     const active=team.some(p=>p[0]===id);
     const card=el('button','staffCard');card.type='button';card.dataset.member=id;
     const avatar=el('span','monogram '+id,title.slice(0,1));
     const label=el('span','identity');label.append(el('strong','',title),el('small','',role));
     if(id==='buddy')label.querySelector('small').id='buddyConnection';
     const status=el('span','flag');status.id='state-'+id;
     card.append(avatar,label,status,el('span','arrow','›'));
     $(!active?'candidates':['gpt','gemini'].includes(id)?'specialists':'staffList').append(card)
   }
 }
 function plans(){for(const [id] of future)stamp($('state-'+id),planned(id)?'已列计划':'未接入',planned(id)?'blue':'gray')}
 function showProfile(id){
   if(!people.has(id))return;
   const [key,title,role,scope,limit]=people.get(id);
   const active=team.some(p=>p[0]===key);
   focused=key;profileRead++;profileKey='';profileDetail=null;
   const d=$('profileBody'),a=$('profileAction');
   a.disabled=false;set($('personTitle'),title);d.replaceChildren();
   d.append(el('strong','jobTitle',role),el('p','',scope));
   const item=el('span','flag');item.id='profileFlag';d.append(item);
   if(active){
     const logs=el('section','');logs.id='profileLog';d.append(logs);
     const desk=el('section','');desk.id='profileDesk';d.append(desk);
   }
   if(!active||data.authorized||key==='muse')info(d,'权限范围',limit);
   if(active){
     info(d,'接入方式',id==='muse'?'原配对会话 · 手机端发起':id==='gpt'?'Windows 工作台 · 本机 Codex 通道':
       id==='gemini'?'仅限本机核验的免费授权':'Windows 工作台 · '+title);
     if(key==='codex'&&data.authorized){
       info(d,'用量核对','本机不设每日次数上限。派单前仍核对会员授权和可用额度。');
       const details=el('details',''),heading=el('summary','','手动记录会员用量');
       const form=el('form','quota');
       const label=el('label','','已用百分比（仅本页，刷新后清除）');
       const inp=el('input','');inp.type='number';inp.min=0;inp.max=100;inp.step='any';inp.required=true;
       if(quota)inp.value=quota.value;label.append(inp);
       const save=el('button','quiet','保存'),message=el('small','',quota?.text);save.type='submit';
       form.onsubmit=e=>{e.preventDefault();quota={value:inp.valueAsNumber,text:'手动记录 · 已用 '+inp.valueAsNumber+'% · '+at(Date.now())};set(message,quota.text)};
       form.append(label,save,message);details.append(heading,form);d.append(details)
     }
     const assign=id!=='muse'&&data.authorized&&!data.pending;
     const rules=key==='muse'&&data.authorized;
     set(a,rules?'查看 Muse 派单规则':assign?'查看 '+title+' 派单页':data.authorized?'查看任务中心':'查看连接状态');
     a.onclick=rules?openRules:()=>{goTask();if(assign&&data.authorized&&!(id==='gemini'&&data.gemini!=='ready'))api.create(workerId(id))}
   }else{
     info(d,'接入前核对','可用接口、授权范围、计费方式、独立测试和撤销入口。');
     const hint=el('p','dim','加入计划只作本机标记，不会开通服务。');d.append(hint);
     const sync=()=>{stamp(item,planned(id)?'已列计划 · 未接入':'未接入','gray');set(a,planned(id)?'移出接入计划':'加入接入计划')};
     a.onclick=()=>{const next=!planned(id);if(planned(id,next)!==next)set(hint,'浏览器无法保存计划。');plans();sync()};sync()
   }
   paintProfile(true);
   if(!$('profile').open)$('profile').showModal();
   $('profile').scrollTop=0
 }
 async function readProfile(job,pinned=false){
   const name=focused,serial=++profileRead;
   if(!data.authorized||!name||!api.profileJob||data.offline)return;
   const id=job.id;
   profileDetail={id,pinned,loading:true};profileKey='';paintProfile();
   let result;
   try{result=await api.profileJob(id)}catch{}
   if(serial!==profileRead||!data.authorized||name!==focused||!data.jobs?.some(j=>j.id===id))return;
   profileDetail={id,pinned,result,state:job.status,expanded:profileDetail?.expanded};profileKey='';paintProfile()
 }
 function paintProfile(onOpen=false){
   if(!focused||!$('profileFlag')||!statuses()[focused])return;
   const [label,tone]=statuses()[focused];
   if(focused==='gemini'&&data.authorized&&!data.pending){
     $('profileAction').disabled=data.gemini!=='ready'||data.offline||data.locked;
     set($('profileAction'),data.gemini==='ready'?'查看 Gemini 派单页':'Gemini · '+label)
   }
   stamp($('profileFlag'),(connected(focused)?'已接入 · ':'')+label,tone);
   const desk=$('profileDesk'),log=$('profileLog');
   const jobs=forMember(data.jobs||[],focused),current=jobs.find(working)||jobs.find(waiting);
   const who=workerId(focused),shown=profileDetail?.pinned&&jobs.find(j=>j.id===profileDetail?.id)||current||jobs[0];
   if(profileDetail&&shown?.id!==profileDetail.id){profileRead++;profileDetail=null}
   const key=JSON.stringify([focused,label,data.authorized,data.offline,data.online,jobs,live,shown?.id]);
   if(key===profileKey)return;
   profileKey=key;desk.replaceChildren();log.replaceChildren();
   if(!data.authorized){
     if(live&&(who==='muse'||live.members.includes(who))){
       const target='smart'+live.members.map(id=>symbols.get(id)).join('');
       desk.append(timeline({status:'running',target,stage:live.stage,revisionRound:live.revisionRound},who))
     }else{
       const status=label==='空闲'?'现在没有正在处理的任务。':label==='执行中'?'正在处理任务。':label==='排队中'?'等待上一项工作交接。':'';
       if(status)desk.append(hint(status))
     }
     const link=el('a','pickupAccess','本人管理 · 查看 '+workerName(who)+' 工作日志 →');link.href='#pickup';
     link.onclick=()=>{enterOwner?.(focused);$('profile').close()};log.append(link,hint('任务内容仅供已授权的浏览器查看。'));
     return
   }
   const recent=el('div','sj-small');recent.id='recentFlag';
   recent.textContent=shown?(working(shown)?'当前任务':waiting(shown)?'排队任务':'任务记录')+' · '+employee(shown)+' · '+jobState(shown)+receipt(shown)+' · '+at(shown.completedAt||shown.createdAt):'最近 24 小时暂无任务';
   desk.append(recent);
   if(shown){
     if(onOpen&&api.profileJob&&!data.offline){readProfile(shown);return}
     if((data.offline||!data.online)&&working(shown))desk.append(hint('连接中断，当前工作待同步。','sj-care'));
     else{
       const extra=profileDetail?.result;
       const changed=profileDetail?.state&&profileDetail.state!==shown.status;
       const detail={...shown,title:extra?.title,steps:changed?[]:extra?.steps,revision:changed?null:extra?.revision};
       desk.append(timeline(detail,who,true));
       if(working(shown)&&shown.startedAt)desk.append(hint('本单领取于 '+clock(shown.startedAt)+' · 过程中的分工按计划显示'));
       if(profileDetail?.loading)desk.append(hint('正在核对原任务…'));
       else if(api.profileJob&&(!extra||changed))desk.append(action(changed?'读取最新交接记录':'重新读取本单分工',()=>readProfile(shown,true),'quiet work40Open'))
     }
     desk.append(action('查看原单 · #'+shown.id.slice(0,8)+' ›',()=>{
       if(data.authorized&&data.jobs?.some(j=>j.id===shown.id))goTask(shown.id)
     },'quiet work40Open'));
     const group=el('details','work40Logs');
     group.open=!!profileDetail?.expanded;
     group.append(el('summary','','工作日志 · 近 24 小时 · '+jobs.length+' 单'));
     group.ontoggle=()=>{if(profileDetail&&group===log.querySelector('details'))profileDetail.expanded=group.open};
     for(const j of jobs){
       const b=action('',()=>{
         if(!data.authorized||!data.jobs?.some(it=>it.id===j.id))return;
         if(api.profileJob&&!data.offline)readProfile(j,true);
         else {profileDetail={id:j.id,pinned:true};paintProfile()}
         $('profile').scrollTop=0;
       },'work40Entry');
       b.setAttribute('aria-pressed',String(shown.id===j.id));
       b.append(el('span','',employee(j)+' · '+memberState(j,who)),el('small','','#'+j.id.slice(0,8)+' · '+at(j.completedAt||j.createdAt)));
       group.append(b);
     }
     log.append(group)
   }
 }
 function activity(){
   const {authorized,phase,jobs,offline}=data;
   const key=JSON.stringify([authorized,phase,offline,jobs.slice(0,3),data.pending]);
   if(last===key)return;last=key;
   const stream=$('stream');stream.replaceChildren();
   if(authorized&&jobs.length){
     for(const job of jobs.slice(0,3)){
       const b=el('button','event');b.type='button';
       const s=el('span','');s.append(el('b','',employee(job)),el('small','','#'+job.id.slice(0,8)+' · '+at(job.completedAt||job.createdAt)));
       const label=el('span','flag');
       stamp(label,data.labels[job.status]+receipt(job),['failed','uncertain'].includes(job.status)?'amber':job.status==='running'?'blue':job.status==='cancelled'?'gray':'green');
       b.append(s,label);b.onclick=()=>goTask(job.id);stream.append(b)
     }
   }else{
     const [head,hint]=phase==='loading'?['正在连接工作台','正在核对原配对状态。']:offline?['正在重新连接','请勿重复派单。']:authorized?['今天想做些什么？','最近 24 小时暂无任务。']:phase==='occupied'?['员工状态实时更新','点员工查看交接进度。在本人管理中查看工作日志和成果。']:phase==='new'?['等待首次配对','请让 Muse 在它的浏览器申请配对。']:['核对原配对','请在任务中心查看连接状态。'];
     stream.append(el('strong','',head),el('p','dim',hint));
     if(!offline&&phase!=='loading'){
       const flow=el('div','flow');flow.setAttribute('aria-label','任务流程');
       flow.append(el('b','','Muse 派单'),el('i','','→'),el('b','','员工执行'),el('i','','→'),el('b','','返回结果'));
       stream.append(flow)
     }
   }
 }
 function update(next){
   const prev=data;
   data=next.authorized?next:{...next,jobs:[],pending:false,hasDraft:false};
   paintLive();
   if(!data.authorized){
     quota=null;if(prev.authorized){profileRead++;profileKey='';profileDetail=null}
     if(prev.authorized&&$('profile').open){
       $('profile').close();$('profileBody').replaceChildren();focused=''
     }
   }
   $('openGuide').hidden=guide.hidden=!data.authorized;
   if(!data.authorized){guide.open=false;set($('guideFeedback'),'')}
   if(!page)goto(['#tasks','#rules'].includes(location.hash)||data.pending||data.phase==='pending'?'tasks':location.hash==='#staff'?'staff':'office',false);
   if(!prev.authorized&&data.authorized&&location.hash==='#rules'&&page==='tasks')guide.open=true;
   if((data.pending&&!prev.pending)||(data.phase==='pending'&&prev.phase!=='pending'))goto('tasks');
   $('manage').hidden=data.phase!=='paired'||page!=='tasks';
   const a=statuses();
   $('collaboration').hidden=!data.authorized;
   $('startSmart').disabled=!data.authorized||!Array.isArray(data.smart)||!!data.pending||!!data.locked;
   set($('startSmart'),!data.authorized||Array.isArray(data.smart)?'打开智能调度':'智能调度未接入');
   for(const [target,action] of [['team','startTeam'],['teamplus','startTeamPlus']]){
     const button=$(action);
     const value=target==='teamplus'&&data.teamplus==='ready'?data.gemini:data[target];
     const state=data.offline?'待同步':!['ready','paused','offline'].includes(value)?'未接入':!data.online||value==='offline'?'离线':value==='paused'?'已暂停':'可接单';
     stamp($('state-'+target),data.authorized?state:'',state==='可接单'?'green':'gray');
     button.disabled=!data.authorized||state!=='可接单'||!!data.pending||!!data.locked
   }
   $('visitorRoster').hidden=data.authorized||!data.presence;
   for(const [id,title] of team){
     stamp($('visitor-'+id),title+' · '+a[id][0],a[id][1]);
     if(id==='buddy')set($('buddyConnection'),connected(id)?'文档整理 · 已接入':'文档整理');
     stamp($('flag-'+id),...a[id]);stamp($('state-'+id),...a[id]);
     const tag=$('tag-'+id),active=live?.stage===workerId(id)&&live.members.length>1;
     const caption=active&&live.revisionRound===1&&live.completed<2?(id==='gpt'?'修改中':'复审中'):active?sceneActions.get(live.stage):a[id][0];
     set(tag.querySelector('span'),caption);tag.dataset.tone=a[id][1];
   }
   const count=$('officeCount');
   set(count,data.offline?'同步中':data.phase==='loading'?'连接中':data.authorized?'已配对 · '+team.length+' 位成员':data.phase==='occupied'?'已配对 · 访客视图':'成员 '+team.length+' 位');
   count.parentElement.dataset.tone=data.online&&!data.offline?'green':'gray';
   $('activityDot').hidden=!data.authorized||!data.jobs.some(j=>['running','queued','failed','uncertain','done'].includes(j.status)&&!j.ackAt);
   const open=$('openComposer');open.disabled=data.locked;
   set(open.querySelector('span'),data.authorized?data.pending?'核对待发任务':'新建任务':data.phase==='occupied'?'查看员工状态':'进入工作台');
   open.querySelector('svg').style.display=data.authorized&&!data.pending?'':'none';
   set($('lastSync'),data.syncedAt?'上次同步 · '+new Date(data.syncedAt).toLocaleTimeString('zh-CN',{timeZone:'Asia/Shanghai',hourCycle:'h23'})+' 北京时间':'');
   activity();paintProfile();manager?.sync(modes(),live,terminalEvent(prev,data));
 }
 // The guide has no task API. Read and copy only static instructions, never a draft or result.
 const guide=$('museGuide');
 function openRules(){
   if(!data.authorized)return;
   goTask();
   guide.open=true;
   $('guideSummary').focus({preventScroll:true});
 }
 $('openGuide').onclick=openRules;
 $('copyGuide').onclick=async()=>{
   if(!data.authorized||!guide.open)return;
   const feedback=$('guideFeedback');
   set(feedback,'');
   const intro='Muse，请在原配对浏览器打开 '+location.origin+'/#rules ，每次派单和交付前查看最新版。直接发原件，改写只标摘要，引用须逐字核对。这条消息只更新规则，不发送任务。';
   try{
     await window.navigator.clipboard.writeText(intro+'\n\n'+$('guideText').innerText.trim());
     if(data.authorized&&guide.open)set(feedback,'已复制规则和链接')
   }catch{
     if(data.authorized&&guide.open)set(feedback,'请手动选择上方规则并复制')
   }
 };
 guide.ontoggle=()=>{
   set($('guideFeedback'),'');
   if(page==='tasks'&&data.authorized){
     const hash=guide.open?'#rules':'#tasks';
     if(!atPickup413()&&location.hash!==hash)try{history.replaceState(null,'',location.pathname+location.search+hash)}catch{}
   }
 };
 if(typeof window!=='undefined')window.addEventListener('hashchange',()=>{
   if(location.hash==='#rules'){
     if(data.authorized)openRules();else goto('tasks',false)
   }else if(location.hash==='#tasks'){
     guide.open=false;goto('tasks',false)
   }else if(location.hash==='#staff')goto('staff',false);
   else if(atPickup413())manager?.leave();
   else if(!location.hash)goto('office',false)
 });
 buildStaff();plans();
 $('startSmart').onclick=()=>{
   if(!data.authorized||$('startSmart').disabled)return;
   goTask();api.create('smart')
 };
 for(const [target,action] of [['team','startTeam'],['teamplus','startTeamPlus']]){
   const button=$(action);
   button.onclick=()=>{if(button.disabled||!data.authorized)return;goTask();api.create(target)}
 }
 document.querySelectorAll('[data-member]').forEach(b=>b.onclick=()=>showProfile(b.dataset.member));
 document.querySelectorAll('[data-page],[data-go]').forEach(b=>b.onclick=()=>goto(b.dataset.page||b.dataset.go));
 $('profile').onclose=()=>{focused='';profileRead++;profileDetail=null;profileKey='';$('profileBody').replaceChildren();$('profileAction').disabled=false};
 $('dismiss').onclick=()=>$('profile').close();
 $('profile').onclick=e=>{if(e.target===$('profile')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close()}};
 $('openComposer').onclick=()=>{
   if(!data.authorized&&data.phase==='occupied')return goto('staff');
   goTask();if(data.authorized&&!data.pending)api.create()
 };
 $('devTools').hidden=$('assignee').value!=='codex';
 $('jobType').onchange=()=>{const skip=!$('jobType').value;$('projectLabel').hidden=skip;$('prefixBtn').hidden=skip;projectHint($('assignee').value==='codex')};
 $('prefixBtn').onclick=()=>{
   if($('assignee').value!=='codex')return;
   const alias=$('projectAlias'),v=alias.value.trim(),type=$('jobType').value;
   alias.setCustomValidity(/^[a-z][a-z0-9-]{0,31}$/.test(v)?'':'用小写字母开头，可含数字和短横线，最多 32 位。');
   if(!alias.reportValidity()||!type)return;
   const t=$('text');
   if(t.readOnly)return;
   t.value='【'+type+' '+v+'】\n'+t.value.replace(/^\s*[【[](?:新建项目|项目|检查|持续开发|协作开发|项目需求|新建工程|项目档案|续接项目)\s+[a-z0-9-]+[】\]][ \t]*\r?\n?/u,'');
   t.dispatchEvent(new Event('input'));t.focus()
 };
 $('projectAlias').oninput=()=>$('projectAlias').setCustomValidity('');
 return {update,renderProject,projectHint}
}

// 本人取件不借用任务中心的会话。默认只留在内存，可在本人设备保留不可导出的解密钥匙。
function cache39(action,data){
 return new Promise((resolve,reject)=>{
   const req=indexedDB.open('shujian-owner-39',1);
   req.onupgradeneeded=()=>req.result.createObjectStore('owner');
   req.onerror=req.onblocked=()=>reject(Error());
   req.onsuccess=()=>{
     const db=req.result;
     try{
       const tx=db.transaction('owner',['get','thresholdRead'].includes(action)?'readonly':'readwrite'),s=tx.objectStore('owner');
       if(action==='clear')s.delete('threshold');
       const q=action==='thresholdRead'?s.get('threshold'):action==='thresholdWrite'?s.put(data,'threshold'):
         action==='put'?s.put(data,'reader'):action==='clear'?s.delete('reader'):s.get('reader');
       tx.onabort=()=>reject(Error());tx.oncomplete=()=>resolve(q.result);
     }catch(e){reject(e)}finally{db.close()}
   };
 });
}
// 只在本人解密后计算，不设置派单门槛。重置点后不能把上期余量当作本期余额。
export function window41(w,stamp,now,level){
 if(!Number.isFinite(w?.usedPercent)||w.usedPercent<0||w.usedPercent>100)return null;
 const remaining=Number((100-w.usedPercent).toFixed(2)),end=w.resetsAt;
 const expired=Number.isFinite(end)&&end<=now;
 const stale=!Number.isFinite(stamp)||stamp>now+60000||now-stamp>30*60000;
 const low=!expired&&!stale&&level>0&&remaining<=level;
 return {remaining,expired,stale,low};
}
function usageView39(host,u,office,pref){
 const text=(tag,s)=>el(tag,'sj-small',s);
 const now=Date.now(),warn=[],recheck=[],selector=el('select'),label=el('label','quota41setting','低余量提醒');
 const repaint=()=>usageView39(host,u,office,pref);
 selector.setAttribute('aria-label','低余量提醒');
 for(const n of [10,20,30,50,0]){
   const opt=el('option','',n?'剩余 ≤ '+n+'%':'关闭提醒');opt.value=String(n);selector.append(opt)
 }
 selector.value=String(pref.warn);
 selector.onchange=()=>{
   const v=Number(selector.value);
   if(![10,20,30,50,0].includes(v))return;
   pref.warn=v;repaint();
   host.querySelector('select')?.focus?.({preventScroll:true});
   cache39('thresholdWrite',v).catch(()=>{if(host.querySelector('select'))host.append(text('p','当前浏览器无法保存提醒偏好，设置仅在本次查看期间有效。'))})
 };
 label.append(selector);
 const header=el('div','sj-del-head quota41head'),summary=el('div','quota41status');
 summary.setAttribute('role','status');
 header.append(el('h2','','会员额度'),label);
 host.replaceChildren(header,text('p',u.date+' 北京时间 · 更新于 '+at(u.at)),summary,
   text('p','提醒阈值保存在本设备，仅用于页面提示。本机不设每日次数上限，仍会核对已有授权和可用套餐。'));
 for(const [key,title] of [['shared','GPT 与 Codex 共享'],['gemini','Gemini'],['workbuddy','WorkBuddy']]){
   const row=el('div','sj-unit'),line=el('div','sj-del-head'),used=u.limits[key].used;
   line.append(el('b','',title),el('b','','今日预留 '+used+' 次'));
   row.append(line);
   const snap=u.quota?.[key],status=office?.presence?.[key==='shared'?'codex':key];
   if(office?.online===false||status==='offline')row.append(hint('暂时离线 · 仅显示上次同步','sj-care'));
   else if(status==='paused'||status==='setup')row.append(hint(status==='setup'?'请在电脑核对登录授权':'已暂停 · 请在 Windows 核对授权和套餐状态','sj-care'));
   let shown=0;
   if(Array.isArray(snap?.windows)){
     row.append(text('div','套餐最近观测 · '+at(snap.at)));
     for(const w of snap.windows){
       const v=window41(w,snap.at,now,pref.warn);if(!v)continue;
       const span=w.minutes===10080?'周':w.minutes===300?'5 小时':w.minutes?w.minutes+' 分钟':'额度';
       const desc=title+' · '+span;shown++;
       if(v.expired||v.stale){
         recheck.push(desc);
         row.append(text('div',span+'窗口 · '+(v.expired?'已过重置时间':'读数超过 30 分钟或时间异常')+'，待重新核实'));continue
       }
       if(v.low)warn.push(desc+' 剩余 '+v.remaining+'%');
       const delta=w.resetsAt?Math.ceil((w.resetsAt-now)/60000):0;
       const eta=delta>=1440?Math.floor(delta/1440)+' 天 '+Math.floor(delta%1440/60)+' 小时':delta>=60?Math.floor(delta/60)+' 小时 '+delta%60+' 分钟':delta+' 分钟';
       const info=el('div','quota41window');
       info.append(text('div',span+'窗口已用 '+(+w.usedPercent.toFixed(2))+'%'),el('b',v.low?'sj-care':'sj-done','剩余 '+v.remaining+'%'));
       row.append(info);
       const meter=el('progress','sj-meter');
       meter.max=100;meter.value=w.usedPercent;meter.setAttribute('aria-label',title+' '+span+'窗口已用');meter.dataset.warn=String(v.low);
       row.append(meter);
       if(w.resetsAt)row.append(text('div','预计 '+at(w.resetsAt)+' 重置 · 约 '+eta+'后'));
     }
   }
   if(!shown&&key!=='workbuddy')row.append(text('div','暂无可核实的套餐读数'));
   if(key==='workbuddy'){
     row.append(text('div','积分余额以腾讯账单为准。当前通道只回报调用用量，不换算积分。'));
     const manual=el('details','quota41manual'),form=el('div','quota41entry'),input=el('input'),state=text('p','');
     input.type='number';input.min='0';input.max='999999999';input.step='any';input.inputMode='decimal';input.autocomplete='off';
     input.placeholder='剩余积分';input.setAttribute('aria-label','手动登记 WorkBuddy 剩余积分');
     const update=()=>{state.textContent=pref.wb?'手动记录 · '+pref.wb.value+' 积分 · '+at(pref.wb.at):'仅本次查看，不上传。锁定或离开后自动清除。'};
     update();state.setAttribute('role','status');
     const save=action('登记',()=>{
        const value=input.valueAsNumber;
        if(!Number.isFinite(value)||value<0||value>999999999){state.textContent='请填写有效的非负积分数。';return}
        pref.wb={value,at:Date.now()};input.value='';update()
     });
     form.append(input,save,action('清除',()=>{pref.wb=null;input.value='';update()}));
     manual.append(el('summary','','手动记录积分'),form);
     row.append(manual,state)
   }
   host.append(row);
 }
 if(warn.length){summary.className+=' attention';summary.append(el('b','','套餐余量较低'),hint(warn.join(' · ')))}
 else summary.append(el('b','',!pref.warn?'已关闭本设备余量提醒':'已核实窗口低余量提醒 · '+pref.warn+'%'));
 if(recheck.length)summary.append(hint('待更新 · '+recheck.join('、')));
 summary.append(hint('读数来自 Windows 最近核对。厂商重置后，等待新读数再判断。'));
 host.append(text('p','失败和中断也可能计入预留次数。进度条仅显示可核实的套餐用量，实际用量以服务商为准。'));
 if(Array.isArray(u.days)&&u.days.length===7){
   const history=el('details','quota41days');
   history.append(el('summary','','近 7 天 · 每日预留次数'));
   for(const d of [{date:'日期',gpt:'GPT',codex:'Codex',gemini:'Gemini',workbuddy:'WB'},...u.days]){
     const r=el('div','quota41row');
     for(const s of [d.date.slice(-5),d.gpt,d.codex,d.gemini,d.workbuddy])r.append(el('span','',String(s)));
     history.append(r)
   }
   history.append(hint('WB 代表 WorkBuddy。协作和复审按实际步骤分别计数。'));
   host.append(history)
 }
 for(const [key,label]of [['today','今天'],['week','近 7 天 · '+u.from+' 起']]){
   host.append(el('h3','',label));
   for(const r of u[key]){
     const row=el('div','sj-receipt');
     row.append(el('b','',({gpt:'GPT',codex:'Codex',workbuddy:'WorkBuddy',gemini:'Gemini'})[r.employee]),
       el('div','','预留 '+r.reserved+'　启动 '+r.started+'　完成 '+r.completed));
     const v=r.usage;
     const known=v&&[['输入',v.input_tokens],['输出',v.output_tokens],['合计',v.total_tokens]].filter(([,n])=>Number.isFinite(n)).map(([k,n])=>k+' '+n.toLocaleString('zh-CN')).join(' · ');
     row.append(text('div',known?'有用量记录 '+r.withUsage+' 次 · '+known+' Token':'暂无可核实的 Token 用量'));
     host.append(row);
   }
 }
 host.append(text('p','分岗位仅汇总当前配对。厂商未回报的用量不计为零。'));
}
// Owner data never feeds the main roster, visitor profile, URL, cache or WebGL.
function ownerBoard(by,open){
 const teamBox=by('Team'),log=by('Log'),nowBox=by('Now'),filter=by('Filter');
 let selected='',picked='',logs=[],deliveries=new Set(),feed={},fingerprint='',snapshot=0;
 function clear(){
   selected=picked=fingerprint='';logs=[];deliveries.clear();feed={};snapshot=0;filter.value='all';
   for(const target of [teamBox,log,nowBox,by('Tick'),by('Online')])target.replaceChildren();
   set(by('LogTitle'),'工作日志')
 }
 function matches(j){
   return filter.value==='running'?working(j):filter.value==='done'?j.status==='done':
     filter.value==='review'?['failed','uncertain'].includes(j.status)||j.verification?.failed>0||j.verification?.pending>0:
     filter.value==='rework'?!!j.revision?.first?.length||['returned','revising','rechecking','approved','rejected'].includes(j.revision?.status):true
 }
 function paint(force=false){
   const key=JSON.stringify([selected,picked,filter.value,logs,feed,[...deliveries],logs.some(working)&&Math.floor(Date.now()/8000)]);
   if(!force&&key===fingerprint)return;
   fingerprint=key;
   const visible=forMember(logs,selected).filter(matches),current=visible.find(j=>j.id===picked)||visible.find(working)||visible[0];
   const presence=visitorStatuses(feed.presence,!feed.presence);
   const focus=document.activeElement?.dataset?.workfocus;
   let restore;
   const mark=(node,id)=>{node.dataset.workfocus=id;if(focus===id)restore=node};
   if(picked&&!visible.some(j=>j.id===picked))picked='';
   stamp(by('Online'),feed.online===false?'电脑离线':feed.online?'电脑在线':'待同步',feed.online?'green':'gray');
   teamBox.replaceChildren();
   const all=[['','全部成员'],...team];
   for(const [id,name] of all){
     const b=action('',()=>{selected=id;picked='';paint()},'work40Member');
     b.setAttribute('aria-pressed',String(selected===id));mark(b,'member-'+id);
     const activeJob=forMember(logs,id).find(working),stageText=id&&activeJob?.stage&&feed.online?memberState(activeJob,workerId(id)):'';
     const [text,tone]=id?presence[id]:[logs.length+' 张任务','gray'];
     const badge=el('span','flag');
     stamp(badge,id&&feed.online===false?'离线':id!=='muse'&&stageText&&text!=='待同步'&&text!=='离线'?stageText:text,tone);
     b.append(el('b','',name),badge);
     teamBox.append(b)
   }
   set(by('LogTitle'),(selected?workerName(workerId(selected))+' · ':'')+'工作日志 '+visible.length);
   log.replaceChildren();nowBox.replaceChildren();
   if(current){
     const entry=el('div','work40Detail');
     if(working(current)&&(!feed.online||!current.stage))entry.append(hint('最近登记 · '+current.title),hint('当前阶段尚未同步。','sj-care'));
     else entry.append(timeline(current,workerId(selected),true));
     entry.append(hint(at(current.at)+' · '+current.id,'work40Id'));
     if(deliveries.has(current.id)){
       const files=action('查看原件与验收报告 ›',()=>open(current.id),'quiet work40Open');
       mark(files,'file-'+current.id);entry.append(files)
     }
     else if(current.status==='done')entry.append(hint('原件暂未就绪。工作台空闲时会再次核对。'));
     nowBox.append(entry);
     for(const j of visible){
       const b=action('',()=>{
         picked=j.id;paint();nowBox.scrollIntoView?.({block:'nearest'})
       },'work40Entry');
       b.setAttribute('aria-pressed',String(j.id===current.id));mark(b,'order-'+j.id);
       const status=working(j)&&(!j.stage||!feed.online)?'待同步':memberState(j,workerId(selected));
       b.append(el('b','',j.title||employee(j)),el('small','',at(j.at)+' · '+status+(j.verification?.failed?' · 未通过':j.verification?.pending?' · 请复核':'')+' · #'+j.id.slice(0,8)));
       log.append(b)
     }
   }else if(deliveries.size&&!logs.length)nowBox.append(hint('工作日志尚未同步。已交付的成果可在“原件”查看。'));
   else nowBox.append(hint('近 24 小时没有符合条件的工作记录。'));
   restore?.focus({preventScroll:true})
 }
 filter.onchange=()=>{picked='';paint()};
 function update(report,r){
   snapshot=report.at;
   feed=r.office||{};
   deliveries=new Set(r.jobs.map(j=>j.id));
   const since=Math.max(Date.now(),snapshot||0)-86400000;
   const live=publicProgress(feed);
   logs=(Array.isArray(report.logs)?report.logs:[]).filter(j=>j&&j.at>since&&typeof j.id==='string').map(j=>{
     if(!working(j))return j;
     const route=assigned(j);
     // A live stage can only accompany a log with the same route.
     const same=live&&route.join()===live.members.join();
     const match=(feed.runningId===undefined||feed.runningId===j.id)&&(same||route.length===1&&feed.presence?.[route[0]]==='running');
     return {...j,stage:match?(same?live.stage:route[0]):'',revisionRound:match&&same?live.revisionRound:undefined}
   });
   set(by('Tick'),'上次同步 '+clock(Date.now())+' · 北京时间 · 选择员工查看交接');
   paint()
 }
 return {update,clear,focus:id=>{selected=team.some(p=>p[0]===id)?id:''}}
}
function setupPickup39(){
 const by=id=>$('pickup'+id),root=$('ownerPickup'),form=by('Form'),input=by('Input'),list=by('List'),view=by('View'),stats=by('Usage');
 let current=0,keys,dispose,alarm,channel,expiry,opened=false,pollTimer,section='Work',reading='',focusRole='';
 const say=t=>set(by('Note'),t);
 const show=(id,on)=>{by(id).hidden=!on};
 const board=ownerBoard(by,id=>keys&&load(keys,id));
 let pref={warn:20,wb:null},latest;
 const usage=()=>{if(latest)usageView39(stats,latest.report,latest.office,pref)};
 function clearFile(){
   reading='';dispose?.();dispose=null;view.replaceChildren();view.hidden=true;
 }
 function clear(){
   current++;keys=null;clearTimeout(alarm);clearTimeout(expiry);clearFile();
   clearTimeout(pollTimer);section='Work';board.clear();latest=null;pref={warn:20,wb:null};
   list.replaceChildren();stats.replaceChildren();input.value='';by('Remember').checked=false;
   by('Open').disabled=false;show('Exit',false);form.hidden=false;show('Area',false);say('');
 }
 function choose(tab){
   section=tab;if(tab==='Stats')usage();clearFile();list.hidden=tab!=='Files';stats.hidden=tab!=='Stats';show('Board',tab==='Work');
   for(const it of ['Work','Files','Stats'])by(it).setAttribute('aria-pressed',String(tab===it));
   schedule()
 }
 const live=n=>n===current&&atPickup413()&&!root.hidden;
 function schedule(){
   clearTimeout(pollTimer);
   if(keys&&live(current)&&section==='Work'&&!reading&&!document.hidden){
     const n=current;pollTimer=setTimeout(()=>{if(keys&&live(n)&&!document.hidden)return load(keys,'',false,true)},8000)
   }
 }
 function renew(){
   clearTimeout(alarm);
   if(keys)alarm=setTimeout(()=>{clear();say('已自动锁定。请重新进入取件页或输入钥匙。')},600000);
 }
 async function load(auth,id='',remember=false,silent=false){
   const n=++current;
   clearTimeout(pollTimer);
   const chosen=section,first=!keys;
   if(!silent){by('Open').disabled=true;say('正在验证身份与加密原件…');clearFile()}
   let status;
   try{
     const cryptoAPI=await import('./secure.mjs');
     if(!live(n))return;
     const res=await fetch('./api/pickup',{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',
       headers:{'Content-Type':'application/json','X-Shujian-Pickup':'1'},
       body:JSON.stringify({token:auth.token,office:true,...(id?{id}:{})}),signal:AbortSignal.timeout(18000)});
     status=res.status;if(!res.ok)throw Error();
     const r=await res.json();
     const report=await cryptoAPI.openStats(auth,r.pairId,r.stats);
     if(!live(n))return;
     if(!Array.isArray(r.jobs))throw Error();
     // An address conveys no rights. Resolve it against this owner's own
     // authenticated list only, never fall back to showing a different order.
     if(first&&!id&&location.hash!=='#pickup'){
       const target=pickupTarget413();
       if(!target||!r.jobs.some(j=>j.id===target)){
         say('本单不在可取范围内。请核对链接或在 Windows 查看原始文件。');
         return;
       }
       return await load(auth,target,remember);
     }
     let p=null;
     if(id){
       if(r.detail?.id!==id||!r.jobs.some(j=>j.id===id))throw Error();
       const review=report.logs?.find(j=>j.id===id)?.verification?.review;
       p=await cryptoAPI.openPickup(auth,r.pairId,id,r.detail.packet,r.detail.ownerBox,review);
     }
     if(!live(n))return;
     keys=auth;if(!silent)renew();show('Area',true);show('Exit',true);form.hidden=true;
     board.update(report,r);
     const titles=new Map((report.logs||[]).filter(j=>j.at>Date.now()-86400000).map(j=>[j.id,j.title]));
     list.replaceChildren(el('h2','','最近交付 · '+r.jobs.length));
     list.append(el('p','sj-small','选择任务查看文件。刚完成的任务将在电脑空闲时同步，按提交时间保留 24 小时。'));
     if(!r.jobs.length)list.append(el('p','','暂无可取的文件。请确认 Windows 工作台在线。'));
     for(const job of r.jobs){
       const b=el('button','sj-item');
       b.type='button';b.append(el('b','',(titles.get(job.id)||'完成于 '+at(job.completedAt))+'　›'),el('small','',(titles.get(job.id)?at(job.completedAt)+' · ':'')+job.id));
       b.onclick=()=>keys&&load(keys,job.id);list.append(b);
     }
     latest={report,office:r.office};
     if(first){
       const settings=pref;
       cache39('thresholdRead').then(v=>{if(settings!==pref||![10,20,30,50,0].includes(v))return;pref.warn=v;if(section==='Stats')usage()}).catch(()=>{});
     }
     if(section!=='Stats')usage();
     if(!silent)choose(first&&(id||!Array.isArray(report.logs))?'Files':chosen);
     if(p){
       reading=id;list.hidden=true;view.hidden=false;show('Board',false);stats.hidden=true;
       const back=action(section==='Work'?'‹ 返回工作日志':'‹ 全部任务',()=>choose(section));
       const contents=el('div'),body=el('details','sj-body');
       const compare=el('details','sj-body sj-owner-compare');
       const area=el('textarea'),verdict=el('div','sj-small'),identity=el('p','sj-small','仅与结果原文 TXT 比较，不验证附件或引文出处。有首尾核对标记时请使用上面的「核对 Muse 发来的引文」。');
       area.setAttribute('aria-label','粘贴待核对的完整正文');area.placeholder='粘贴待核对的完整正文';area.spellcheck=false;area.autocomplete='off';area.maxLength=120000;
       verdict.setAttribute('role','status');
       area.oninput=()=>{
         const value=area.value;
         if(!value){verdict.textContent='';return}
         const a=Array.from(p.text),b=Array.from(value);
         let i=0,row=1,col=1;
         for(;i<a.length&&a[i]===b[i];i++){if(a[i]==='\n'){row++;col=1}else col++}
         const view=t=>t==null?'〈结束〉':t==='\n'?'〈换行〉':t==='\r'?'〈回车〉':t===' '?'〈空格〉':t==='\t'?'〈制表符〉':'「'+t+'」';
         const ok=value===p.text;
         verdict.className=ok?'sj-done':'sj-care';
         verdict.textContent=ok?'与结果正文 TXT 逐字一致 · '+a.length+' 字':'全文不一致 · 第 '+row+' 行第 '+col+' 列起有差异。原文 '+view(a[i])+'，收到 '+view(b[i])+'。原文 '+a.length+' 字，收到 '+b.length+' 字。';
       };
       compare.append(el('summary','','对照旧消息与结果正文 TXT'),identity,area,verdict);
       const copy=el('button','quiet','复制原文');copy.type='button';
       copy.onclick=async()=>{try{await navigator.clipboard.writeText(p.text);copy.textContent='原文已复制'}catch{copy.textContent='请手动选择原文'}};
       body.append(el('summary','','展开结果原文'),copy,el('pre','',p.text));
       view.append(back,el('h3','',p.text.split(/\r?\n/)[0].replace(/^#+\s*/,'').slice(0,90)||'任务成果'),
         el('p','sj-small',p.id+' · '+p.proof),contents,body,compare);
       dispose=cryptoAPI.renderDelivery(contents,p,{active:()=>live(n)&&reading===p.id});
       window.scrollTo(0,0);
     }
     say('');
     if(remember)try{await cache39('put',auth)}catch{if(live(n))say('此浏览器无法记住钥匙。本次仍可下载。')}
   }catch{
     if(!live(n))return;
     if(status===403){
       clear();say('钥匙无效、授权到期或工作台尚未同步。请在 Windows 核对。');
       await cache39('clear').catch(()=>{});
     }else{
       if(!silent)choose(section);
       if(silent)board.clear();
       say(status===429?'操作频繁，请稍后刷新。':status===404?'该任务已过期，请刷新。':'未能核实原件或网络连接，下载已停止。请刷新后再试。');
     }
   }finally{if(live(n)){by('Open').disabled=false;schedule()}}
 }
 async function route(){
   clear();opened=atPickup413();root.hidden=!opened;
   board.focus(opened?focusRole:'');focusRole='';
   if(!opened)return;
   if(pickupTarget413()===null){say('原件链接格式不正确，请核对完整链接。');by('Open').disabled=true;return}
   if(pickupTarget413())say('此链接只定位原任务。请用本人的取件权限打开。');
   window.scrollTo(0,0);
   const n=current;
   try{const saved=await cache39('get');if(live(n)&&saved?.key&&saved.token)await load(saved)}catch{}
 }
 form.onsubmit=async e=>{
   e.preventDefault();const n=++current;const code=input.value;input.value='';
   const remember=by('Remember').checked;
   try{
     const auth=await (await import('./secure.mjs')).pickupKeys(code);
     if(live(n))await load(auth,'',remember);
   }catch{if(live(n))say('请填写电脑显示的完整 26 位取件钥匙。')}
 };
 for(const tab of ['Work','Files','Stats'])by(tab).onclick=()=>{current++;choose(tab);say('')};
 by('Sync').onclick=()=>{if(keys)load(keys,reading)};
 by('Exit').onclick=async()=>{
   clear();channel?.postMessage('exit');
   try{await cache39('clear');say('已退出，已忘记这台设备上的钥匙。')}catch{say('页面已锁定，未能确认钥匙是否已移除。请在 Windows 更换钥匙。')}
 };
 try{channel=new BroadcastChannel('sj-pickup-39');channel.onmessage=e=>{if(e.data==='exit')clear()}}catch{}
 root.addEventListener('pointerdown',renew);root.addEventListener('keydown',renew);
 window.addEventListener('hashchange',()=>{if(opened||atPickup413())route()});
 window.addEventListener('pagehide',clear);window.addEventListener('pageshow',e=>{if(e.persisted)route()});
 document.addEventListener('visibilitychange',()=>{
   clearTimeout(expiry);
   if(document.hidden&&opened){clearTimeout(pollTimer);expiry=setTimeout(clear,60000)}
   else schedule();
 });
 if(atPickup413())route();
 return id=>{focusRole=id}
}
