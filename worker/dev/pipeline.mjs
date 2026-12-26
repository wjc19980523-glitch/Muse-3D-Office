import {randomUUID,randomInt,createHash} from 'node:crypto';
import {join} from 'node:path';
import {safeText,validId} from '../execution.mjs';
import {indexProject,prepareNewProject} from './project.mjs';
import {projectBase} from './job.mjs';
import {journal} from './journal.mjs';
import {describe,focus,repository,isTest,verifySuite,compact} from './scope.mjs';
import {outlineFrom,editFrom} from './blueprint.mjs';
import {timeCN} from '../store.mjs';
import {boardLines,materialize,queryIds,selectRequirements,validateRequirements} from './requirements.mjs';
import {waveSteps,readReview,reviewBatches,collectFacts} from './team43.mjs';
const ensure=(ok,message='检查点与项目不匹配')=>{if(!ok)throw Error(message)};
const proof=()=>'SJ-'+Array.from({length:12},()=> '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'[randomInt(36)]).join('');
const sha=str=>createHash('sha256').update(str).digest('hex');
const plain=e=>/^[\p{Script=Han}\sa-zA-Z0-9，。、，；：\-/]{1,140}$/u.test(e?.message)&&!/[a-zA-Z]{5,}/.test(e.message)?e.message:'本机项目权限、格式或执行环境需要核对';
const maxBytes=8*1024*1024;
const span=(a,b)=>Math.round((b-a)/100)/10+' 秒';
function checkAnswer(text,files){
 ensure(safeText(text)&&text.length<=28000&&Buffer.byteLength(text)<81000&&
   files.every(f=>safeText(f.content))&&files.reduce((n,f)=>n+Buffer.byteLength(f.content),0)<126000,'报告超限或含不可交付的内容');
}
function projectStatus(project,log,pair,task){
 const versions=log.history(pair,project.generation,20),pending=log.pending(pair,project.generation);
 const head=log.head(pair,project.generation);
 const n=project.names.filter(isTest).length;
 const lines=['# 项目档案 · '+project.alias,'','已索引 '+project.names.length+' 个文件，'+n+' 个测试入口。仅查看，没有启动推理或写回项目。',
   '',head?'当前记录版本 '+head.id:'当前配对暂无已发布版本。','',
   '## 保留的进度',...pending.map(x=>'- '+x.id+' · '+x.phase+' · '+timeCN(x.updated)),
   ...(pending.length?[]:['没有未完成的检查点。']),'','## 最近版本'];
 for(const v of versions)lines.push('', '### '+timeCN(v.at)+' · '+v.id,
   '状态 '+({active:'已交付',restoring:'回退待核对',reverted:'已回退'}[v.state]||'待核对'),
   '需求 '+compact(v.objective,280),'架构 '+compact(v.architecture,360),'验收 '+compact(v.acceptance,250),
   '决策 '+compact(v.decisions.join(' / '),400),'修改 '+v.changes.length+' 个文件，通过 '+v.tests+' 项测试。');
 const ids=queryIds(task);
 const board=boardLines(log.board(pair,project.generation),ids,20);
 // 先保留需求清单、当前版本和未结束任务，再按时间倒序完整列出可容纳的版本。
 const parts=[...lines.slice(0,4),...board,'',...lines.slice(4)];
 let full=parts.join('\n')+'\n';
 if(Buffer.byteLength(full)>123000){
   while(Buffer.byteLength(full)>123000){
     const last=parts.findLastIndex(x=>x.startsWith('### ')&&x.includes(' · ')&&!x.includes(' · P'));
     ensure(last>board.length,'档案过长，请按编号查询需求');
     parts.length=last;full=parts.join('\n')+'\n';
   }
   full+='篇幅所限，较早版本请在 Windows 查阅。\n';
 }
 const text=Array.from(full).slice(0,5600).join('')+(full.length>5600?'\n详见项目档案。':'');
 const files=[{name:'项目档案.md',content:full}];
 checkAnswer(text,files);
 return {ok:true,completed:true,code:0,project:project.alias,tests:0,checks:{verified:true,applied:false},projectPaths:[],answer:{proof:proof(),text,files}};
}
function requirementOrder(project,log,pair,id,task,now){
 const e=log.registerBatch(pair,project.generation,id,task,now,proof());
 const full=['# 项目需求 · '+project.alias,'','登记任务 '+id,'',...boardLines(materialize([e],[]))].join('\n')+'\n';
 const text='已保存 '+e.rows.length+' 项需求变更 · 未运行模型或修改项目文件。\n'+e.rows.map(r=>r.op+' '+r.id+' · '+r.priority).join('\n');
 const files=[{name:'项目需求.md',content:full}];checkAnswer(text,files);
 return {ok:true,completed:true,code:0,backlog:true,project:project.alias,generation:project.generation,tests:0,
   checks:{verified:true,applied:false},projectPaths:[],answer:{proof:e.proof,text,files}};
}
function delivery(v,project,home,now){
 const changed=v.edits.map(f=>f.name),suite=v.suite,facts=collectFacts(v);
 const version={id:v.id,alias:v.alias,generation:v.generation,at:now,objective:v.objective,architecture:v.plan.architecture,
   acceptance:v.plan.acceptance,decisions:v.done.map(d=>d.summary),tests:suite.count,changes:project.manifest(v.edits),
   requests:v.requests||[],reviews:v.reviews||[],team:!!v.team};
 const backup=v.create?'':join(home,'project-backups',v.id);
 const brief=['持续开发 · '+v.alias+' · 已写回 '+changed.length+' 个文件','版本号 '+v.id,
   '索引 '+v.indexed+' 个文件，完成 '+v.done.length+' / '+v.plan.steps.length+' 步。'+
    '续接 '+v.resumes+' 次，测试修复 '+v.repairs+' 轮。',
   '最终离线回归通过 '+suite.count+' 项，覆盖 '+suite.runFiles+' / '+suite.suites+' 个已识别测试入口。未验证生产环境。',
   '独立阶段测试执行 '+facts.stages.length+' 次。'+(facts.team?'并行开发时段重叠 '+facts.overlaps+' 组，独立代码审查 '+facts.reviews+' 轮，通过。':'本单未安排独立代码审查。'),
   ...(facts.requests.length?['本期关联需求 '+facts.requests.join('、')]:[]),
   ...(facts.memory.length?['载入的记忆版本 '+facts.memory.join('、')]:[]),
   '项目目录 '+project.folder,backup?'修改前备份 '+backup:'首次创建，未覆盖任何旧项目。',
   '','实施说明（模型概括，不作为测试记录）',...v.done.map((d,i)=>(i+1)+'. '+v.plan.steps[i].title+' · '+compact(d.summary,400)),
   ...v.fixes.map(d=>'修复 · '+compact(d.summary,360)),'',
   '变更文件',...changed.slice(0,25).map(n=>'- '+n),...(changed.length>25?['其余见版本清单。']:[]),
   '本机共记录 '+v.calls.length+' 次模型回执，命令和阶段时间见原件。'];
 const text=brief.join('\n');
 const plan=['# 项目计划与记忆','',v.alias+' · '+v.id,'','## 本单需求',v.objective,'','## 架构与约定',v.plan.architecture,
   '','## 验收条件',v.plan.acceptance,'','## 继承项目记忆',...(v.memory.length?v.memory.map(m=>'- '+m.version+' · '+compact(m.objective,160)):['首次项目开发，没有旧版决策。']),
   ...((v.requests||[]).length?['','## 本期关联需求',...v.requests.flatMap(r=>['',r.id+' · '+r.priority+' · '+r.revision,r.goal,'验收 '+r.acceptance])]:[]),
   '','## 执行步骤',...v.plan.steps.flatMap((s,i)=>['','### '+(i+1)+'. '+s.title,s.goal,'前置步骤 '+(s.after.join('、')||'无'),
   '执行岗位 '+(v.done[i].role==='gpt'?'GPT':'Codex'),
   '实际改动 '+v.done[i].changed.join('、'),'设计决策 '+compact(v.done[i].summary,600)])].join('\n')+'\n';
 const testRows=suite.details.map(c=>'- '+compact(c.label,500)+' · 退出码 '+c.code+' · '+c.count+' 项'+(c.restored?' · 已恢复回执':''));
 const report=['# 持续开发执行报告','',text,'','## 运行记录（北京时间）',
   ...v.calls.map(c=>'- '+timeCN(c.begin)+' 至 '+timeCN(c.end)+' · '+(c.role==='gpt'?'GPT':'Codex')+' · '+c.label+' · '+span(c.begin,c.end)+' · '+(c.model||'型号未回传')),
   ...(v.team?['','## 独立代码审查（模型意见）',...(v.reviews||[]).flatMap(r=>[
      '- 第 '+r.round+' 轮 · 批次 '+r.part+' · '+(r.ok?'通过':'退回修复')+' · '+compact(r.summary,500),
      ...r.issues.map(z=>'  - '+z.name+' · '+compact(z.reason,280))])]:[]),
   '','## 自动测试与修复',
   ...v.results.map(r=>'- '+r.label+' · '+(r.ok?'通过 '+r.count+' 项':r.reason+' · '+r.failed.slice(0,5).join('、'))),
   ...v.results.flatMap(r=>(r.commands||[]).map(c=>'- '+r.label+' · '+compact(c.label,390)+' · 退出码 '+c.code+' · '+c.count+' 项')),
   ...testRows,'','仅对隔离副本中已识别的测试入口和可解析依赖负责。未联网安装依赖、未发布到生产环境。'].join('\n')+'\n';
 const manifest=['# 本地版本清单','',v.alias+' · '+v.id,'变更前与变更后 SHA-256。回退只在本机确认后执行。',
   ...version.changes.flatMap(c=>['','- '+c.name,'  原 '+(c.before||'新增'),'  现 '+c.after])].join('\n')+'\n';
 // 文件路径与哈希清单优先，避免超长日志导致普通里程碑无法交付。
 const limit=(s,n)=>Buffer.byteLength(s)<=n?s:Buffer.from(s).subarray(0,n-120).toString().replace(/\uFFFD+$/u,'')+'\n（篇幅较长，余下内容仅在 Windows 记录中保留。）\n';
 const files=[{name:'持续开发执行报告.md',content:limit(report,32000)},{name:'项目计划与记忆.md',content:limit(plan,26000)},
  {name:'版本变更清单.md',content:limit(manifest,66000)}];
 checkAnswer(text,files);
 const evidence={ok:true,completed:true,code:0,project:v.alias,backup,facts,tests:suite.count,stepsCompleted:v.done.length,
   repairs:v.repairs,resumes:v.resumes,modelCalls:v.calls.length,testFiles:suite.runFiles,identified:suite.suites,actualModel:v.calls.findLast(c=>c.role!=='gpt')?.model||null,
   checks:{verified:true,applied:true},commands:suite.details.slice(0,40),
   projectPaths:changed.slice(0,30).map(n=>join(project.folder,n)),answer:{text,files,proof:proof()}};
 return {evidence,version};
}
function stateOf(v,label,extra={}){
 return {alias:v.alias,phase:label,total:v.plan?.steps.length??0,completed:v.done.length,indexed:v.indexed,
   repaired:v.repairs,resumed:v.resumes,calls:v.calls.length,titles:v.plan?.steps.map(s=>compact(s.title,44))||[],
   ...(v.team?{team:true,roles:v.done.map(d=>d.role),reviews:v.reviews?.at(-1)?.round||0,
     active:v.wave?.slots.filter(s=>s.state!=='done').map(s=>({role:s.role,step:s.index+1}))||[]}:{}),...extra};
}
function freshProject(home,alias,base,generation){
 const p=prepareNewProject(home,base,alias,generation);
 return {...p,alias,names:[],bytes:0,signature:sha(p.baseIdentity),verify:async()=>p.authorized(),
   readFile:()=>{throw Error('未找到文件')},manifest:edits=>edits.map(f=>({name:f.name,before:null,after:sha(f.content)}))};
}
function combine(v,project,edits){
 const next=new Map(v.edits.map(f=>[f.name,f.content]));
 const exists=new Set(project.names);
 for(const {name,content} of edits){
   if(exists.has(name)&&project.readFile(name)===content)next.delete(name);
   else next.set(name,content);
 }
 ensure(next.size<=240&&[...next.values()].reduce((s,c)=>s+Buffer.byteLength(c),0)<=maxBytes,'当前里程碑改动过多');
 v.edits=[...next].map(([name,content])=>({name,content}));
}

// 持久化顺序为准备 → 已发起 → 已取得结构化回执 → 副本已更新 → 已验证 → 写回中 → 有版本号。
// 重启只重放纯本地操作。没有回执的模型调用，以及无法确认的写入，均不自动重复。
export async function pipeline({home,id,pair,choice,signal,authorize,invoke,notify=async()=>{},run,now=Date.now,
  base=projectBase,parentGeneration='',prior=[],recovery=false,checkpoint=async()=>{}}){
 ensure(validId(id)&&validId(pair)&&signal&&!signal.aborted&&typeof authorize==='function');
 const log=journal(home);
 let v,project;
 const active=async()=>{
   ensure(!signal.aborted&&await authorize()&&!signal.aborted,'本单授权已过期或工作台已停止');
   project?.authorized();
 };
 const saved=async phase=>{
   v.phase=phase;log.save(v);
   await checkpoint({id,phase,completed:v.done.length,repairs:v.repairs});
 };
 const emit=async(label,extra={})=>notify(stateOf(v,label,extra),v.generation);
 try{
   const existing=log.load(id,pair);
   ensure(!!existing===!!recovery||recovery&&!existing&&['项目需求','项目档案'].includes(choice.mode),'任务号已登记或检查点丢失');
   if(existing){
     v=existing;
     ensure(!['blocked','replaced'].includes(v.phase),'请在本机核对原任务');
     if(v.phase==='calling'||v.wave?.slots.some(s=>s.state==='calling'))throw Error('推理已启动但未取得完整回执，不自动重做');
     if(v.phase==='published'){
       // 有落盘版本但在进度回传前中断，重建最后状态即可，绝不重新提交代码。
       ensure(v.published?.checks?.applied&&v.suite?.ok,'已发布版本信息不全');
       await emit('已写回',{checked:v.suite.runFiles,suites:v.suite.suites}).catch(()=>{});
       return v.published;
     }
     ensure(v.phase!=='closed','原单已经完成');
     if(v.phase==='publishing')throw Error('写回状态待核对，请在本机检查备份与文件');
     v.resumes++;log.save(v);
   }else if(choice.mode==='续接项目'){
     const [source,flag,...rest]=choice.task.trim().split(/\s+/u);
     ensure(validId(source)&&!rest.length&&(!flag||flag==='允许重做未确认步骤'),'续接请只填写原任务号');
     const original=log.load(source,pair);
     ensure(original?.alias===choice.alias,'原任务与项目不匹配');
     await active();
     const current=original.create?freshProject(home,original.alias,base,original.generation):
       await indexProject(home,original.alias,{signal});
     ensure(current.generation===original.generation&&original.signature===current.signature,'项目已变化，不能使用旧检查点');
     v=log.continueFrom(original,id,!!flag);
   }
   const alias=v?.alias||choice.alias,create=v?.create??choice.mode==='新建工程';
   await active();
   if(!v)await notify({alias,phase:'索引中',total:0,completed:0,indexed:0,repaired:0,resumed:0,calls:0,titles:[]});
   project=create?freshProject(home,alias,base,v?.generation||randomUUID()):await indexProject(home,alias,{signal});
   if(parentGeneration)ensure(parentGeneration===project.generation,'登记已变化，请按项目新建任务');
   if(choice.mode!=='项目档案'){
     ensure(!log.restoring(pair,project.generation),'上次版本回退待核对，暂缓写入');
     ensure(!log.publishing(pair,project.generation),'上次写回待核对，暂缓写入');
   }
   if(!v&&choice.mode==='项目档案'){
     await active();
     return {...projectStatus(project,log,pair,choice.task),generation:project.generation};
   }
   if(!v&&choice.mode==='项目需求'){
     await active();
     return requirementOrder(project,log,pair,id,choice.task,now());
   }
   if(!v){
     const requests=selectRequirements(log.board(pair,project.generation),choice.task);
     const objective=[choice.task,...requests.map(r=>r.id+' · '+r.goal+'\n验收 '+r.acceptance)].join('\n');
     const memory=log.memory(pair,project.generation,objective);
     v={id,pair,generation:project.generation,alias,objective,create,prior,requests,team:choice.mode==='协作开发',reviews:[],
       signature:project.signature,indexed:project.names.length,memory,started:now(),edits:[],done:[],
       attempt:0,extra:[],calls:[],results:[],fixes:[],repairs:0,resumes:0};
     await saved('planning');
   }
   ensure(v.signature===project.signature&&v.generation===project.generation,'项目已变化，不能覆盖本机修改');
   validateRequirements(log.board(pair,v.generation),v.requests);
   const protectedTests=new Set(project.names.filter(isTest));
   if(recovery)await emit('已恢复检查点');
   async function ask(kind,label,data,role='codex'){
     await project.verify();await active();
     const request=JSON.stringify(data);
     ensure(safeText(request)&&Buffer.byteLength(request)<295000,'所选内容过多或含敏感内容');
     v.returnTo=v.phase;
     await saved('calling');
     const begin=now(),number=v.seq=(v.seq??v.calls.length)+1;
     log.save(v);
     const result=await invoke({id,structured:kind,request,signal,number,label,role});
     if(!result?.ok||!result.completed||result.code!==0||!safeText(result.summary)||!result.summary.trim()){
       if(result?.turnSent===false&&!result?.uncertain)await saved(v.returnTo);
       throw Error('未取得完整的会员执行回执，已停止');
     }
     v.raw=result.summary;
     v.calls.push({begin:result.launched||begin,end:result.finished||now(),label,role,
       kind:kind==='review'?'review':v.returnTo==='planning'?'plan':v.returnTo==='repair'?'repair':'edit',
       step:Number.isInteger(data.stage)?data.stage:0,model:result.actualModel||null});
     await saved('answered');
   }
   for(;;){
     ensure(!signal.aborted,'本机已停止');
     const repo=repository(project,v.edits);
     const phase=v.phase==='answered'?v.returnTo:v.phase;
     if(phase==='planning'){
       await emit('拆解需求');
       const tree=describe(repo,v.objective);
       const scope=focus(repo,v.objective);
       if(v.phase!=='answered')await ask(v.team?'teamOutline':'outline','计划',{project:alias,objective:v.objective,prior:v.prior,
         memory:v.memory,catalog:tree,sources:scope.preview.sources,dependencies:scope.edges});
       v.plan=outlineFrom(v.raw,repo);delete v.raw;
       await saved('coding');
       continue;
     }
     if(phase==='coding'&&v.team){
       const indices=waveSteps(v.plan,v.done.length,repo);
       v.wave={group:v.done.length+1,slots:indices.map((index,i)=>({index,role:i===0?'codex':'gpt',state:'ready',attempt:0,extra:[]}))};
       await saved('wave');continue;
     }
     if(phase==='wave'){
       const wave=v.wave;
       ensure(v.team&&wave?.slots?.length&&wave.slots[0].index===v.done.length);
       await project.verify();await active();
       await emit(wave.slots.length>1?'并行开发':'按依赖开发');
       // 每个岗位在同一份 repo 的不可变快照上提交补丁。两条调用分别预检、预留、记回执。
       // 在全部结果确定之前，不修改 v.edits。即使某一条失败也等待其余回执落盘。
       const work=async slot=>{
         if(slot.state==='done')return;
         const i=slot.index,s=v.plan.steps[i],role=slot.role;
         const scope=focus(repo,v.objective+'\n'+s.goal,[...slot.extra,...s.targets,...s.inputs]);
         if(slot.state==='ready'){
           const request=JSON.stringify({project:alias,objective:v.objective,plan:v.plan,stage:i+1,role,
             permitted:s.targets,memory:v.memory,previous:v.done.map(d=>compact(d.summary,380)),...scope.preview,dependencies:scope.edges});
           ensure(safeText(request)&&Buffer.byteLength(request)<295000,'所选内容过多或含敏感内容');
           ensure(!signal.aborted);
           const number=v.seq=(v.seq??v.calls.length)+1,begin=now(),label='开发 '+(i+1)+' · '+compact(s.title,44);
           slot.state='calling';slot.number=number;log.save(v);
           const r=await invoke({id,role,number,structured:role==='gpt'?'gptEdit':'teamEdit',request,label,signal});
           if(!r?.ok||!r.completed||r.code!==0||!safeText(r.summary)||!r.summary.trim()){
             if(r?.turnSent===false&&!r.uncertain){slot.state='ready';log.save(v)}
             throw Error('未取得完整的会员执行回执，已停止');
           }
           v.calls.push({role,kind:'edit',group:wave.group,step:i+1,begin:r.launched||begin,end:r.finished||now(),label,model:r.actualModel||null});
           slot.raw=r.summary;slot.state='answered';log.save(v);
           await checkpoint({id,phase:'waveAnswered',completed:v.done.length,role});
           ensure(!signal.aborted,'本机已停止');
         }
         ensure(slot.state==='answered');
         const edit=editFrom(slot.raw,{repo,targets:new Set(s.targets),sources:new Set(scope.preview.sources.map(x=>x.name)),protectedTests});
         if(edit.readMore){
           ensure(slot.attempt<2,'补读仍未定位目标，请缩小当前步骤');
           slot.extra=[...new Set([...edit.readMore,...slot.extra])];slot.attempt++;slot.state='ready';
         }else{
           ensure(edit.changed.every(f=>s.targets.includes(f.name)),'协作修改超出分工清单');
           slot.edit=edit;slot.state='done';
         }
         delete slot.raw;log.save(v);
         if(slot.state==='done'&&wave.slots.some(s=>s.state==='calling'&&s!==slot))await emit('并行开发');
       };
       const results=await Promise.allSettled(wave.slots.map(work));
       const err=results.find(r=>r.status==='rejected');
       if(err){
         if(wave.slots.some(s=>s.state==='calling')){v.returnTo='wave';await saved('calling')}
         else if(!signal.aborted&&wave.slots.some(s=>s.state==='answered'))await saved('blocked');
         throw err.reason;
       }
       if(wave.slots.some(s=>s.state!=='done'))continue;
       const changes=wave.slots.flatMap(s=>s.edit.changed);
       ensure(new Set(changes.map(x=>x.name.toLowerCase())).size===changes.length,'协作文件冲突，未合并');
       combine(v,project,changes);v.testStep=v.done.length+1;
       for(const s of wave.slots)v.done.push({role:s.role,summary:s.edit.summary,changed:s.edit.changed.map(f=>f.name),at:now()});
       delete v.wave;await saved('stageTests');await emit('已合并步骤');continue;
     }
     if(phase==='coding'||phase==='repair'){
       const fix=phase==='repair',step=v.plan.steps[v.done.length],number=v.done.length+1;
       const failed=v.failure?.failed||[];
       const permitted=fix?[...new Set([...v.edits.filter(f=>!isTest(f.name)).map(f=>f.name),
         ...v.plan.steps.slice(0,v.done.length).flatMap(s=>s.targets).filter(n=>!isTest(n))])]:step.targets;
       const related=fix?[...new Set([...failed.slice(0,8),...permitted.slice(0,14)])]:[...step.targets,...step.inputs];
       const label=fix?'修复 '+(v.repairs+1):'开发 '+number+' · '+compact(step.title,44);
       await emit(fix?(v.failure?.reason==='独立代码审查退回'?'修复审查问题':'修复失败用例'):v.extra.length?'补读依赖':'分步开发');
       const scope=focus(repo,v.objective+'\n'+(fix?failed.join('\n'):step.goal),[...v.extra,...related],[]);
       const sources=new Set(scope.preview.sources.map(n=>n.name));
       const data={project:alias,objective:v.objective,plan:v.plan,stage:fix?'修复测试':number,permitted,
         ...(fix?{failures:v.failure}:{}),memory:v.memory,previous:v.done.map(d=>compact(d.summary,380)),
         ...scope.preview,dependencies:scope.edges};
       if(v.phase!=='answered')await ask('edit',label,data);
       const edit=editFrom(v.raw,{repo,targets:new Set(permitted),sources,protectedTests:fix?
         new Set(repo.names.filter(isTest)):protectedTests});
       delete v.raw;
       if(edit.readMore){
         ensure(v.attempt<2,'补读仍未定位目标，请缩小当前步骤');
         v.attempt++;v.extra=[...new Set([...edit.readMore,...v.extra])];
         await saved(phase);continue;
       }
       const record={summary:edit.summary,changed:edit.changed.map(f=>f.name),at:now()};
       combine(v,project,edit.changed);v.attempt=0;v.extra=[];
       if(fix){
         v.repairs++;v.fixes.push(record);delete v.failure;
       }else v.done.push(record);
       if(fix&&v.testStep)await saved('stageTests');
       else if(fix)await saved('testing');
       else{
         v.testStep=v.done.length;
         await saved('stageTests');
       }
       await emit(fix?'准备复测':'已保存步骤');
       continue;
     }
     if(phase==='stageTests'){
       const i=v.testStep-1,step=v.plan.steps[i];
       const picked=new Set([...step.inputs,...step.targets,...v.done[i].changed].filter(n=>repo.set.has(n)&&isTest(n)));
       if(picked.size){
         await active();await project.verify();await emit('阶段测试');
         const suite=await verifySuite(repo,{run,signal,only:picked,subset:true,changes:v.done[i].changed});
         if(suite.runFiles||!suite.ok)v.results.push({label:'步骤 '+(i+1)+' 测试',ok:suite.ok,count:suite.count,reason:suite.reason||'',failed:suite.failed||[],commands:suite.details});
         if(!suite.ok){
           v.failure={reason:suite.reason,failed:suite.failed,diagnostics:suite.diagnostics};
           if(!suite.retryable||v.repairs>=2){await saved('blocked');throw Error('阶段测试失败，未写回项目')}
           await saved('repair');continue;
         }
       }
       if(v.testStep<v.done.length){v.testStep++;await saved('stageTests');continue}
       delete v.testStep;
       await saved(v.done.length===v.plan.steps.length?'testing':'coding');continue;
     }
     if(phase==='testing'){
       ensure(v.edits.length,'没有实际改动');
       await active();await project.verify();await emit('集成回归');
       v.testCache??={};
       const suite=await verifySuite(repo,{changes:v.edits.map(f=>f.name),run,signal,cache:v.testCache,
         saveBatch:async checked=>{
           if(Object.keys(v.testCache).length>1500)delete v.testCache[Object.keys(v.testCache)[0]];
           log.save(v);
           await checkpoint({id,phase:'regressionBatch',completed:v.done.length,checked});
           ensure(!signal.aborted,'本机已停止');
         },
         progress:async({checked,total})=>emit('集成回归',{checked,suites:total})});
       delete v.testCache;
       v.results.push({label:'第 '+(v.repairs+1)+' 轮回归',ok:suite.ok,count:suite.count,reason:suite.reason||'',failed:suite.failed||[],
         restored:suite.details.filter(c=>c.restored).length,...(!suite.ok?{commands:suite.details.slice(-5)}:{})});
       if(!suite.ok){
         v.failure={reason:suite.reason,failed:suite.failed.slice(0,36),diagnostics:suite.diagnostics};
         if(!suite.retryable||v.repairs>=2){
           await saved('blocked');
           throw Error('回归未通过，原项目未写回，请检查本机记录');
         }
         await saved('repair');continue;
       }
       v.suite=suite;
       if(v.team){v.reviewPart=0;v.round=(v.round||0)+1;await saved('review')}
       else await saved('verified');
       continue;
     }
     if(phase==='review'){
       const batches=reviewBatches(v,project),changes=batches[v.reviewPart];
       ensure(v.team&&v.suite?.ok&&changes);
       v.reviewTotal=batches.length;
       await emit('独立代码审查',{active:[{role:'gpt',step:0}],checked:v.suite.runFiles,suites:v.suite.suites,reviewPart:v.reviewPart+1,reviewTotal:v.reviewTotal});
       if(v.phase!=='answered')await ask('review','代码审查 '+v.round+' · '+(v.reviewPart+1)+'/'+v.reviewTotal,{
         objective:v.objective,architecture:v.plan.architecture,acceptance:v.plan.acceptance,
         tests:{count:v.suite.count,files:v.suite.runFiles},changes,part:v.reviewPart+1,parts:v.reviewTotal},'gpt');
       const result=readReview(v.raw,new Set(changes.map(c=>c.name)));
       delete v.raw;
       v.reviews.push({...result,round:v.round,part:++v.reviewPart});
       if(!result.ok){
         v.failure={reason:'独立代码审查退回',failed:[...new Set(result.issues.map(i=>i.name))],
           diagnostics:JSON.stringify(result.issues).slice(0,9000).toWellFormed()};
         if(v.repairs>=2||result.issues.some(i=>isTest(i.name))){await saved('blocked');throw Error('审查未通过，已保留现场，未写回')}
         delete v.suite;await saved('repair');continue;
       }
       await saved(v.reviewPart===v.reviewTotal?'verified':'review');
       continue;
     }
     ensure(phase==='verified','状态待核对，请在本机检查');
     await emit('校验版本');
     await project.verify();
     validateRequirements(log.board(pair,v.generation),v.requests);
     const {evidence,version}=delivery(v,project,home,now());
     evidence.generation=v.generation;
     v.published=evidence;v.version=version;
     await active();
     await saved('publishing');
     const applied=await project.commit(id,v.edits);
     ensure(v.edits.length===applied.changed.length&&v.edits.every(f=>applied.changed.includes(f.name)),'本机文件待核对');
     log.publish(v,version);
     await checkpoint({id,phase:v.phase,completed:v.done.length});
     await emit('已写回',{checked:v.suite.runFiles,suites:v.suite.suites}).catch(()=>{});
     return evidence;
   }
 }catch(error){
   const uncertain=!!v&&(['calling','publishing','published'].includes(v.phase)||!!v.wave?.slots.some(s=>s.state==='calling'));
   if(v&&!['closed','replaced'].includes(v.phase)){
     try{if(v.phase==='answered'&&!signal.aborted&&/清单不合规|修改已有测试|禁止改动|修改超出|原文未唯一|没有实际|未给出实际|依赖不成立/.test(error.message))v.phase='blocked';v.issue=plain(error);log.save(v)}catch{}
   }
   return {ok:false,completed:false,code:null,uncertain,error:plain(error),
    resumable:!!v&&!['publishing','blocked','published','closed','replaced'].includes(v.phase),
    phase:v?.phase,completedSteps:v?.done.length||0,checkpoint:v?.id};
 }finally{log.close()}
}
