import {safeText} from '../execution.mjs';
import {compact} from './scope.mjs';
import {timeCN} from '../store.mjs';

// 需求是本地事件。代码版本只引用它实际落实的修订，回退后按有效版本重算，旧单永不改写。
const check=(v,s='需求格式有误，请核对编号、优先级、目标和验收条件')=>{if(!v)throw Error(s)};
const key=/^[A-Z][A-Z0-9-]{1,30}$/;
const plain=s=>s&&s.trim()===s&&safeText(s)&&!/[|\p{Cc}\p{Cf}\u2028\u2029]/u.test(s)&&s.length<=480;
const label={open:'待开发',paused:'暂停',cancelled:'已撤销',done:'已交付'};
export function parseBatch(text){
 const lines=text.trim().split(/\r?\n/);
 check(lines.length>=1&&lines.length<=20);
 const seen=new Set();
 return lines.map(line=>{
   const [command,goal,acceptance,...rest]=line.split('|').map(s=>s.trim());
   const [op,id,priority,...tail]=command.split(/\s+/u);
   check(key.test(id||'')&&!seen.has(id)&&!rest.length&&!tail.length);
   seen.add(id);
   if(['登记','修改'].includes(op))check(/^P[0-3]$/.test(priority)&&plain(goal)&&plain(acceptance));
   else check(['暂停','恢复','撤销'].includes(op)&&priority===undefined&&goal===undefined);
   return {id,op,...(goal?{goal,acceptance,priority}:{})};
 });
}
export function materialize(events,active){
 const board=new Map();
 for(const event of events)for(const entry of event.rows)board.set(entry.id,{...entry,revision:event.id,at:event.at});
 for(const v of active){
   for(const link of v.requests||[]){
     const row=board.get(link.id);
     if(row&&row.revision===link.revision&&row.state==='open'){row.state='done';row.version=v.id}
   }
 }
 const weight={open:0,paused:1,done:2,cancelled:3};
 return [...board.values()].sort((a,b)=>weight[a.state]-weight[b.state]||a.priority.localeCompare(b.priority)||b.at-a.at||a.id.localeCompare(b.id));
}
export function applyBatch(board,text){
 const rows=parseBatch(text).map(item=>{
   const old=board.find(r=>r.id===item.id);
   check(item.op==='登记'?!old:!!old,'需求编号重复或不存在，整批未登记');
   if(item.op==='登记'||item.op==='修改'){
     check(!old||old.state==='open'||old.state==='done','暂停或撤销的需求不能直接修改');
     return {...item,state:'open'};
   }
   check(item.op==='恢复'?old.state==='paused':old.state==='open'||item.op==='撤销'&&old.state==='paused','需求状态冲突，整批未登记');
   return {...item,goal:old.goal,acceptance:old.acceptance,priority:old.priority,state:({暂停:'paused',恢复:'open',撤销:'cancelled'})[item.op]};
 });
 return rows;
}
export function selectRequirements(board,task){
 const line=task.trim().split(/\r?\n/,1)[0];
 if(!/^落实(?:\s|$)/.test(line))return [];
 const ids=line.trim().split(/\s+/u).slice(1);
 check(ids.length>0&&ids.length<=10&&ids.every(id=>key.test(id))&&ids.length===new Set(ids).size,'请在落实后填写待开发的需求编号，每项用空格分开');
 return ids.map(id=>{
   const row=board.find(r=>r.id===id);
   check(row?.state==='open','只可落实当前登记下待开发的需求，请先查项目档案');
   const {revision,goal,acceptance,priority}=row;
   return {id,revision,goal,acceptance,priority};
 });
}
export function validateRequirements(board,refs){
 for(const ref of refs||[])check(board.some(r=>r.id===ref.id&&r.state==='open'&&r.revision===ref.revision),'需求状态或修订已变化，请核对后再开发');
}
export function boardLines(board,ids=[],limit=40){
 const selected=ids.length?ids.map(id=>board.find(r=>r.id===id)).filter(Boolean):board;
 const stats=Object.entries(label).map(([state,text])=>text+' '+board.filter(r=>r.state===state).length).join(' · ');
 return ['## 需求清单','',stats,'',...selected.slice(0,limit).flatMap(r=>[
   '### '+r.id+' · '+r.priority+' · '+label[r.state],
   '目标 '+compact(r.goal,480),'验收 '+compact(r.acceptance,480),
   '修订 '+r.revision+' · '+timeCN(r.at),...(r.version?['版本 '+r.version]:[]),'']),
   ...(!selected.length?['没有匹配的需求。']:[]),
   ...(selected.length>limit?['仅展示前 '+limit+' 项。查指定需求时请在项目档案下一行填写需求和编号。']:[])];
}
export function queryIds(task){
 if(!task||task==='查看项目档案')return [];
 const [cmd,...ids]=task.trim().split(/\s+/u);
 check(cmd==='需求'&&ids.length>0&&ids.length<=20&&ids.every(n=>key.test(n)),'项目档案只支持空白或需求编号查询');
 return ids;
}
