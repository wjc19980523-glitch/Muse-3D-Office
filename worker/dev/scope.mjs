// 给模型看的只是目录摘要与按任务选择的源码。沙箱总是使用同一版修改和真实的相对路径。
import {posix as path} from 'node:path';
import {createHash} from 'node:crypto';
import {validateFiles} from './project.mjs';
import {safeText} from '../execution.mjs';
import {runSandbox} from './sandbox.mjs';
import {snapshotForModel} from './plan.mjs';

export const isTest=n=>/(?:^|\/)(?:test(?:-.+)?|.+\.(?:test|spec)|test-.+)\.[cm]?js$/i.test(n)||
 /(?:^|\/)test\/[^/]+\.[cm]?js$/i.test(n)||/(?:^|\/)test[^/]*\.py$/i.test(n);
const nodeFile=/\.(?:[cm]?js|[jt]sx?|vue|svelte)$/i;
export const executable=n=>nodeFile.test(n)||/\.(?:py|rb|go|java|kt|swift|rs|c|h|cc|cpp|hpp|cs|php|lua|r|dart)$/i.test(n);
function containsChecks(name,s){
 // Node 将一个空文件也计为通过的子进程。新增入口必须真的定义用例并检查结果。
 if(name.endsWith('.py')){
   const code=s.replace(/^\s*#.*$/gm,'');
   return /\bdef\s+test\w*\s*\(/.test(code)&&/\b(?:assert\w*\s*[.(]|assert\s+|raise\s+AssertionError|fail\s*\()/.test(code);
 }
 const code=s.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,'');
 return /['"]node:test['"]/.test(code)&&/\b(?:test|it)\s*\(/.test(code)&&
   /\b(?:assert(?:\.\w+)*\s*\(|(?:strictEqual|deepStrictEqual|equal|deepEqual|throws|rejects|ok|match|fail)\s*\(|throw\s+new\s+\w*Error\s*\()/.test(code);
}
const dictionary=[
 [/入库|进货|采购/,'purchase inbound receive procurement'],[/出库|销售|发货/,'outbound shipping sales dispatch'],
 [/余额|库存|实存|盘点/,'stock inventory balance warehouse ledger'],[/订单|下单/,'order'],
 [/金额|财务|计价|成本/,'price pricing finance cost amount'],[/汇总|报表|总计/,'report summary total'],
 [/权限|角色/,'roles role permission policy access'],[/调拨/,'transfer'],[/退货/,'returns refund'],
 [/扫码|条码/,'scan barcode'],[/看板|面板/,'dashboard panel'],[/商品|货品/,'item product sku'],
 [/结算|付款/,'pay checkout payment'],[/预留/,'reserve reservation'],[/预警/,'alert warning']
];
export const compact=(s,n)=>Array.from(String(s).replace(/\s+/g,' ').trim()).slice(0,n).join('');
const requireOk=(v,m='工作集过大或不完整')=>{if(!v)throw Error(m)};
function ranked(names,task){
 const query=task.toLowerCase();
 const tokens=new Set([...query.matchAll(/[a-z][a-z0-9-]{2,45}/g)].map(m=>m[0]));
 for(const [re,words] of dictionary)if(re.test(query))for(const w of words.split(' '))tokens.add(w);
 const keys=[...tokens].slice(0,180);
 return names.map(name=>{
   const n=name.toLowerCase(),base=path.basename(n),stem=base.split('.')[0],parts=n.split(/[^a-z0-9]+/);
   let score=query.includes(n)?9000:query.includes(base)?8000:stem.length>=2&&query.includes(stem)?1000:0;
   for(const key of keys)score+=parts.includes(key)?(base.includes(key)?100:30):base.includes(key)?10:0;
   if(/^(?:readme\.md|package\.json|pyproject\.toml|architecture\.md)$/.test(n))score+=60;
   if(isTest(n))score+=6;
   return {name,score};
 }).sort((a,b)=>b.score-a.score||a.name.length-b.name.length);
}
export function repository(project,edits=[]){
 const changes=new Map(edits.map(f=>[f.name,f.content]));
 const names=[...new Set([...project.names,...changes.keys()])],set=new Set(names);
 // 同一个隔离副本的多次依赖遍历复用已校验源码，缓存限于本阶段。发送前仍核对授权和完整索引。
 const cache=new Map();let cached=0;
 const read=n=>{
   if(changes.has(n))return changes.get(n);
   if(cache.has(n))return cache.get(n);
   const s=project.readFile(n);
   if(cached+Buffer.byteLength(s)>16*1024*1024){cache.clear();cached=0}
   cache.set(n,s);cached+=Buffer.byteLength(s);
   return s;
 };
 const deps=new Map();
 function dependencies(name){
   if(deps.has(name))return deps.get(name);
   const out=new Set(),dir=path.dirname(name);
   const resolve=(file,exts)=>{
     const key=path.normalize(file);
     if(key.startsWith('../')||key.startsWith('/'))return;
     const hit=exts.map(s=>key+s).find(p=>set.has(p));
     if(hit&&hit!==name)out.add(hit);
   };
   if(nodeFile.test(name)){
     const source=read(name).replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm,'');
     for(const m of source.matchAll(/\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"](\.{1,2}\/[^'"\r\n]{1,240})['"]/g)){
       const ref=path.join(dir,m[1]);
       resolve(ref,['','.js','.mjs','.cjs','.ts','.tsx','.jsx','.json','/index.js','/index.mjs','/index.ts']);
       if(ref.endsWith('.js')&&!set.has(ref))resolve(ref.slice(0,-3),['.ts','.tsx']);
     }
     let p=dir;
     for(;;){
       resolve(path.join(p,'package.json'),['']);
       if(p==='.')break;
       p=path.dirname(p);
     }
   }else if(name.endsWith('.py')){
     const add=target=>{
       const depth=target.match(/^\.+/)?.[0].length||0;
       const rel=target.slice(depth).replaceAll('.','/');
       if(!rel)return;
       const base=depth?path.join(dir,'../'.repeat(depth-1),rel):rel;
       resolve(base,['.py','/__init__.py']);
       if(!depth)resolve(path.join(dir,rel),['.py','/__init__.py']);
     };
     for(const m of read(name).matchAll(/^\s*(?:from\s+([.\w]+)\s+)?import\s+([^\n#;]+)/gm)){
       if(m[1])add(m[1]);
       for(const s of m[2].split(',')){
         const sub=s.trim().replace(/^\(/,'').split(/\s+/)[0];
         if(/^\w+(?:\.\w+)*$/.test(sub))add(m[1]?m[1]+(m[1].endsWith('.')?'':'.')+sub:sub);
       }
     }
     for(let p=dir;p!=='.';p=path.dirname(p))resolve(path.join(p,'__init__.py'),['']);
   }
   deps.set(name,[...out]);
   return deps.get(name);
 }
 function closure(seeds,strict=true){
   const queue=[...new Set(seeds)],found=new Set();
   let bytes=0;
   for(const name of queue){
     if(!set.has(name)||found.has(name))continue;
     const content=read(name),size=Buffer.byteLength(content);
     if(found.size>=400||bytes+size>2*1024*1024){
       if(strict)throw Error('单个依赖集超过 400 个文件或 2 MiB，请按独立子模块拆分');
       break;
     }
     found.add(name);bytes+=size;
     for(const dep of dependencies(name))if(!found.has(dep))queue.push(dep);
   }
   return [...found];
 }
 function files(list){
   const result=list.map(name=>({name,content:read(name)}));
   validateFiles(result);
   return result;
 }
 return {names,set,files,closure,dependencies,read};
}

export function describe(repo,task){
 const tree=new Map();
 for(const n of repo.names){
   const dir=path.dirname(n).split('/').slice(0,2).join('/');
   tree.set(dir,1+(tree.get(dir)||0));
 }
 const rows=ranked(repo.names,task),matches=[],directories=[];
 let bytes=0;
 for(const {name} of rows){
   if((bytes+=Buffer.byteLength(name)+4)>28000||matches.length>=400)break;
   matches.push(name);
   if(directories.length<80){
     const folder=path.dirname(name).split('/').slice(0,2).join('/');
     if(!directories.some(r=>r.folder===folder))directories.push({folder,count:tree.get(folder)});
   }
 }
 for(const [folder,count] of [...tree].sort((a,b)=>b[1]-a[1])){
   if(directories.length>=100)break;
   if(!directories.some(r=>r.folder===folder))directories.push({folder,count});
 }
 return {indexed:repo.names.length,tests:repo.names.filter(isTest).length,folders:tree.size,directories,matches,
   partial:matches.length!==repo.names.length};
}
export function focus(repo,task,targets=[],extra=[]){
 const pinned=targets.filter(n=>repo.set.has(n)),chosen=new Set(pinned);
 const rankedNames=ranked(repo.names,task);
 for(const n of extra.slice(0,16))if(repo.set.has(n))chosen.add(n);
 for(const {name,score} of rankedNames){
   if(chosen.size>=Math.max(14,pinned.length+4))break;
   if(score>=10||!chosen.size)chosen.add(name);
 }
 // 精确目标及其依赖优先。候选文件只补充上下文，不扩大改写权限。
 const first=repo.closure(pinned);
 const names=repo.closure([...first,...chosen],false);
 const files=repo.files(names);
 const preview=snapshotForModel(files,targets.join('\n'));
 // 单个显式目标可大于普通的 100 KiB 预读窗口。优先给出该文件的完整内容，禁止截掉一半重写。
 if(pinned.length&&preview.sources.every(f=>f.name!==pinned[0])){
   const file=files.find(f=>f.name===pinned[0]);
   if(file&&Buffer.byteLength(JSON.stringify(file))<=218*1024)preview.sources=[file];
 }
 return {files,preview,edges:names.slice(0,50).map(n=>[n,repo.dependencies(n).slice(0,16)]).filter(x=>x[1].length)};
}

const isPy=n=>n.endsWith('.py');
function checkRun(r,python){
 const raw=r.output.replace(/\x1B\[[0-9;?]*[ -/]*[@-~]/g,'').replace(/\r\n/g,'\n');
 const hits=re=>[...raw.matchAll(re)].map(m=>Number(m[1]));
 const counts=python?hits(/^Ran (\d+) tests?\b/gm):hits(/^(?:#|ℹ)\s+tests\s+(\d+)\s*$/gm);
 const pass=python?counts:hits(/^(?:#|ℹ)\s+pass\s+(\d+)\s*$/gm);
 const bad=python?/^(?:FAILED|ERROR|FAIL):? |\bskipped=\d+|expected failures=|unexpected successes=/m:
   /^(?:(?:#|ℹ)\s+(?:fail|cancelled|skipped|todo)\s+[1-9]|not ok\b)/m;
 const ok=r.code===0&&!r.timedOut&&!r.truncated&&counts.length===1&&counts[0]>0&&pass.length===1&&
   pass[0]===counts[0]&&!bad.test(raw)&&(!python||/\nOK\s*$/.test(raw));
 const log=safeText(raw)?raw.slice(0,3500).toWellFormed():'测试输出已隐藏';
 return {ok,count:counts[0]||0,log};
}
// 每批按测试入口装入完整的本地依赖，显式点名用例文件。禁止零用例、跳过、截断或测试报告缺失。
export async function verifySuite(repo,{changes=[],run=runSandbox,signal=new AbortController().signal,progress=()=>{},subset=false,only=null,cache,saveBatch}={}){
 const all=repo.names.filter(n=>isTest(n)&&(!only||only.has(n))).sort(),groups=[];
 const covered=new Set(),impacted=new Set(changes),seen=new Set();
 const empty=all.filter(n=>impacted.has(n)&&!containsChecks(n,repo.read(n)));
 if(empty.length)return {ok:false,count:0,runFiles:0,suites:all.length,details:[],failed:empty,
   reason:'新增测试缺少可核对的用例或断言',diagnostics:'需要真实 node:test 或 unittest 用例与明确的断言',retryable:false};
 let sinceYield=0;
 let group;
 for(const test of all){
   requireOk(!signal.aborted,'已停止');
   const list=repo.closure([test]);
   if(subset&&!list.some(n=>impacted.has(n)))continue;
   for(const name of list)covered.add(name);
   const py=isPy(test);
   const size=list.reduce((s,n)=>s+Buffer.byteLength(repo.read(n)),0);
   if(!group||py||group.py||group.tests.length>=12||group.files.size+list.length>400||group.bytes+size>2*1024*1024){
     group={py,tests:[],files:new Set(),bytes:0};groups.push(group);
   }
   group.tests.push(test);
   for(const n of list)if(!group.files.has(n)){
     group.files.add(n);group.bytes+=Buffer.byteLength(repo.read(n));
   }
   sinceYield+=list.length;
   if(sinceYield>=48){sinceYield=0;await new Promise(resolve=>setImmediate(resolve))}
 }
 const untested=changes.filter(n=>executable(n)&&!covered.has(n));
 const details=[];
 const totals=()=>({suites:all.length,runFiles:seen.size,count:details.reduce((n,r)=>n+(r.ok?r.count:0),0),details});
 async function batch(tests,py){
   const names=repo.closure(tests),files=repo.files(names);
   const argv=py?['python3','-m','unittest','discover','-s',path.dirname(tests[0]),'-p',path.basename(tests[0])]:
     ['node','--test',...tests];
   requireOk(!signal.aborted,'任务已停止');
   await progress({checked:seen.size,total:all.length});
   const key=cache?createHash('sha256').update(JSON.stringify([argv,files])).digest('hex'):null;
   const prior=key&&cache[key];
   if(prior?.label===argv.join(' ')&&prior.ok===true&&prior.code===0&&prior.test&&!prior.truncated&&!prior.timedOut&&Number.isSafeInteger(prior.count)&&prior.count>0){
     details.push({...prior,restored:true});
     for(const t of tests)seen.add(t);
     return;
   }
   const result=await run({files,argv,signal,timeoutMs:30000});
   requireOk(!signal.aborted,'任务已停止');
   if(result.truncated&&tests.length>1){
     const mid=Math.floor(tests.length/2);
     return await batch(tests.slice(0,mid),py)||await batch(tests.slice(mid),py);
   }
   const {ok:passed,count,log}=checkRun(result,py);
   // Node 的 TAP 回退会把缺乏实际用例的脚本本身显示成一个通过的测试。
   const fallback=!py&&result.output.split(/\r?\n/).some(line=>{
     const clean=line.replace(/^(?:# Subtest: |ok \d+ - )(?:\/work\/)?/,'');
     return clean!==line&&tests.includes(clean);
   });
   const ok=passed&&!fallback;
   details.push({label:argv.join(' '),code:result.code,ok,count,test:true,truncated:!!result.truncated,timedOut:!!result.timedOut});
   if(!ok)return {reason:result.timedOut?'测试超时':result.truncated?'测试输出超长':fallback?'没有识别到真实测试用例':'测试未全部通过',
     failed:tests,diagnostics:log,retryable:!fallback&&result.code!==null&&!result.timedOut&&!result.truncated};
   for(const t of tests)seen.add(t);
   if(cache&&saveBatch){
     cache[key]=details.at(-1);
     await saveBatch(seen.size);
   }
 }
 for(const g of groups){
   const failed=await batch(g.tests,g.py);
   if(failed)return {...totals(),ok:false,...failed};
 }
 if(!subset&&(!all.length||untested.length))return {...totals(),ok:false,failed:untested,reason:'缺少可验证的测试依赖',
   diagnostics:'请新增带有效断言的测试，显式导入以下改动模块 '+untested.join('、'),retryable:true};
 const summary=totals();
 return {...summary,ok:subset||summary.count>0&&summary.runFiles===summary.suites};
}
