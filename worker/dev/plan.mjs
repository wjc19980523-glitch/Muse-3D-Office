// 将同一轮的结构化编辑指令交给本机工作区，模型输出不能直接触达宿主机或覆盖源文件。
import {safeText} from '../execution.mjs';
import {allowedPath} from './project.mjs';
const str={type:'string'};
const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
export const planSchema=object({
 summary:str,
 changes:{type:'array',items:object({name:str,before:str,after:str})},
 commands:{type:'array',items:object({when:{type:'string',enum:['before','after']},argv:{type:'array',items:str}})},
 test:{type:'boolean'}
});
export const planRules=[
 '任务中包含 manifest 文件清单及 sources 中的完整源码，均由本机预读。首选直接在唯一最终 JSON 中填写编辑和命令，工作台会实际执行。即使无任何工具也可完成本单，不必请求终端权限。若可调用项目工具，也可按需补读或交互测试，已经执行过的修改和命令不要重复列入 JSON。',
 'changes 按顺序修改。name 是项目相对路径。改已有文件时 before 必须是文件中唯一匹配的原文（保留原缩进和换行），after 是替换内容。新文件用空 before、完整 after。只读检查必须返回空 changes。不要删除或弱化现有测试，项目没有测试时为修改补充有效断言。',
 'commands 的每项用 when 指定 before（修改前）或 after（修改后），argv 逐个传入程序名和参数，如 ["node","--version"]。不用 shell。测试使用 test=true，自动运行 node --test 或 python3 -m unittest discover，无需再列入 commands。需要复现失败时可在 before 单列 ["node","--test"]。有改动强制执行最终测试。仅检查时至少给出一项实际命令或测试。',
 'summary 只写简短中文的修改说明、已知限制，不要预言命令输出、测试结果或是否写回，工作台会提供实测结果。无法完成则返回空数组与 test=false，说明原因。未提供的文件切勿猜测或覆盖。'
].join('\n');

export function snapshotForModel(files,task){
 const rank=f=>task.includes(f.name)||task.includes(f.name.split('/').at(-1))?0:
  /\.(?:[cm]?js|jsx|[cm]?ts|tsx|py|html|css|vue|go|rs|java)$/i.test(f.name)?1:2;
 let left=100*1024;
 const sources=[];
 for(const f of [...files].sort((a,b)=>rank(a)-rank(b))){
   const size=Buffer.byteLength(JSON.stringify(f));
   if(size>left)continue;
   sources.push(f);left-=size;
 }
 return {manifest:files.map(f=>f.name),sources};
}
function check(b){if(!b)throw Error('编辑清单未通过校验')}
const exact=(o,schema)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===schema.required.length&&schema.required.every(k=>Object.hasOwn(o,k));
export function decodePlan(raw){
 check(typeof raw==='string'&&Buffer.byteLength(raw)<=512*1024);
 const p=JSON.parse(raw);
 check(exact(p,planSchema)&&safeText(p.summary)&&p.summary.trim()&&p.summary.length<=16000&&typeof p.test==='boolean');
 check(Array.isArray(p.changes)&&p.changes.length<=36&&Array.isArray(p.commands)&&p.commands.length<=8);
 // JSON.parse 会合并重复键，按固定结构核对键总数。
 const keys=raw.replace(/"(?:[^"\\]|\\.)*"/gu,'').split(':').length-1;
 check(keys===4+3*p.changes.length+2*p.commands.length);
 for(const c of p.changes)check(exact(c,planSchema.properties.changes.items)&&allowedPath(c.name)&&
   safeText(c.before)&&safeText(c.after)&&c.before!==c.after&&c.after.trim());
 for(const c of p.commands)check(exact(c,planSchema.properties.commands.items)&&['before','after'].includes(c.when)&&
   Array.isArray(c.argv)&&c.argv.length>0&&c.argv.length<=48&&c.argv.every(s=>safeText(s)&&s.length<=2000&&!/[\r\n]/.test(s)));
 return p;
}
export async function applyPlan(p,context,invoke,usedTools){
 const {manifest,sources,readOnly}=context;
 check((usedTools||p.test||p.changes.length||p.commands.length)&&(!readOnly||!p.changes.length));
 const listed=new Set(manifest),read=new Set(sources.map(f=>f.name)),loaded=new Set();
 const run=async(when)=>{
   for(const c of p.commands.filter(x=>x.when===when)){
     const full=['node --test','python3 -m unittest discover'].includes(c.argv.join(' '));
     const r=full?await invoke('project_test',{}):await invoke('project_run',{argv:c.argv});
     if(!r.ok){
       if(full&&when==='before'&&p.changes.length){
         const before=JSON.parse(r.text);
         if(Array.isArray(before)&&before.some(t=>t.code===1)&&
           before.every(t=>(t.ok||t.code===1)&&t.count>0&&!t.timedOut&&!t.truncated))continue;
       }
       throw Error('指定命令未通过');
     }
   }
 };
 await run('before');
 for(const {name,before,after} of p.changes){
   if(before){
     if(!loaded.has(name)){
       check(read.has(name)||context.opened.has(name));
       check((await invoke('project_read',{name,offset:0})).ok);
       loaded.add(name);
     }
     check((await invoke('project_replace',{name,before,after})).ok);
   }else{
     check(!listed.has(name)&&!context.opened.has(name));
     check((await invoke('project_write',{name,content:after})).ok);
     listed.add(name);loaded.add(name);
   }
 }
 await run('after');
 if(p.test)check((await invoke('project_test',{})).ok);
}
