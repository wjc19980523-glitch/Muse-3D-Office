// 仅本机。并行岗位各自使用独立会话，输入取自同一个只读基线，合并时按计划顺序验证所有修改。
import {safeText} from '../execution.mjs';
import {isTest} from './scope.mjs';
const check=(ok,message='协作回执不完整')=>{if(!ok)throw Error(message)};
export function waveSteps(plan,i,repo){
 const one=plan.steps[i],two=plan.steps[i+1],result=[i];
 if(!two||two.after.some(j=>j>i))return result;
 const read=s=>{
  const names=[...s.targets,...s.inputs];
  return new Set([...names,...repo.closure(names.filter(n=>repo.set.has(n)),false)].map(n=>n.toLowerCase()));
 };
 const a=read(one),b=read(two);
 if(one.targets.some(n=>b.has(n.toLowerCase()))||two.targets.some(n=>a.has(n.toLowerCase())))return result;
 return [i,i+1];
}
export function readReview(raw,files){
 check(safeText(raw)&&raw.length<24000);
 const p=JSON.parse(raw);
 check(p&&Object.keys(p).sort().join()==='issues,summary,verdict'&&
   raw.replace(/"(?:[^"\\]|\\.)*"/gu,'').split(':').length-1===3+2*p.issues?.length&&
   ['pass','revise'].includes(p.verdict)&&safeText(p.summary)&&p.summary.trim()&&p.summary.length<=1200&&
   Array.isArray(p.issues)&&p.issues.length<=16&&(p.verdict==='pass')===(p.issues.length===0),'审查清单不合规');
 for(const row of p.issues)check(row&&Object.keys(row).sort().join()==='name,reason'&&files.has(row.name)&&safeText(row.reason)&&
   row.reason.trim()&&row.reason.length<=700,'审查清单不合规');
 return {ok:p.verdict==='pass',summary:p.summary,issues:p.issues};
}
// 不截断后声称已审完。大文件按代码点分段；审查以变更前后源码为依据。
export function reviewBatches(v,project){
 const groups=[];let group=[],size=0;
 const add=row=>{
   const n=Buffer.byteLength(JSON.stringify(row));
   check(n<=148000,'审查片段过大');
   if(size+n>148000||group.length>=24){groups.push(group);group=[];size=0}
   group.push(row);size+=n;
 };
 const all=new Set(project.names);
 for(const e of v.edits){
   const before=all.has(e.name)?project.readFile(e.name):null;
   const row={name:e.name,before,after:e.content,test:isTest(e.name)};
   if(Buffer.byteLength(JSON.stringify(row))<=144000){add(row);continue}
   const a=Array.from(before??''),b=Array.from(e.content);
   const parts=Math.ceil(Math.max(a.length,b.length)/11000);
   for(let i=0;i<parts;i++)add({name:e.name,part:i+1,parts,test:row.test,
      before:before===null?null:a.slice(i*11000,i*11000+11000).join(''),after:b.slice(i*11000,i*11000+11000).join('')});
 }
 if(group.length)groups.push(group);
 check(groups.length>0);
 return groups;
}
export function collectFacts(v){
 const s=v.suite;
 const passed=commands=>commands?.length&&commands.every(c=>c.ok&&c.code===0&&!c.timedOut&&!c.truncated&&c.count>0);
 check(s?.ok&&s.suites===s.runFiles&&s.runFiles>0&&passed(s.details)&&
  s.details.reduce((a,c)=>a+c.count,0)===s.count,'全量回归缺少有效命令回执');
 const stages=[];
 for(const r of v.results){
   const i=r.label.match(/^步骤 (\d+) 测试$/);
   if(!i||!r.commands?.length)continue;
   if(r.ok)check(passed(r.commands)&&r.commands.reduce((a,c)=>a+c.count,0)===r.count,'阶段测试与命令回执不一致');
   stages.push({step:Number(i[1]),ok:r.ok,count:r.count,batches:r.commands.length});
 }
 const actions=v.calls.map(c=>({role:c.role||'codex',kind:c.kind||'edit',step:c.step||0,at:c.begin,end:c.end,actualModel:c.model??null})).sort((a,b)=>a.at-b.at);
 const overlaps=new Set();
 for(const a of v.calls)for(const b of v.calls){
   if(a.group&&a.group===b.group&&a.kind==='edit'&&b.kind==='edit'&&a.role!==b.role&&
     Math.max(a.begin,b.begin)<Math.min(a.end,b.end))overlaps.add(a.group);
 }
 const last=v.reviews?.at(-1)?.round??0;
 const reviews=v.reviews?.filter(r=>r.round===last)||[];
 const reviewed=!!(reviews.length&&reviews.length===v.reviewTotal&&reviews.every((r,i)=>r.ok&&r.part===i+1));
 check(!v.team||reviewed,'最新改动缺少完整代码审查');
 check(v.plan?.steps?.length===v.done.length&&v.done.length>0&&v.edits?.length>0&&
   v.calls.length>0&&v.results.at(-1)?.ok&&v.results.at(-1)?.count===s.count,'步骤、回归或变更凭据不完整');
 return {type:'development',applied:true,team:!!v.team,changed:v.edits.length,indexed:v.indexed,from:v.from||null,
    steps:v.done.length,calls:v.calls.length,repairs:v.repairs,resumes:v.resumes,memory:v.memory.map(r=>r.version),
    requests:(v.requests||[]).map(r=>r.id),stages,files:s.runFiles,total:s.suites,count:s.count,batches:s.details.length,
    restored:s.details.filter(c=>c.restored).length,
    overlaps:overlaps.size,reviews:last,reviewed,actions:v.team?actions:[]};
}
