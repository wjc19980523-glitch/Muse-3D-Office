// 已有目录只能在本机登记。新项目只在指定的空闲子目录内创建，完成写入后才启用登记。
import fs from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import {dirname,join,parse,resolve,sep,isAbsolute} from 'node:path';
import {tmpdir} from 'node:os';
import {safeText,validId} from '../execution.mjs';

const workbench=resolve(import.meta.dirname,'../..');
const lower=s=>s.toLowerCase();
const check=(ok,message='项目路径或文件校验未通过')=>{if(!ok)throw Error(message)};
const aliasOK=a=>typeof a==='string'&&/^[a-z][a-z0-9-]{0,31}$/.test(a);
const assignable=a=>aliasOK(a)&&!/^(?:con|aux|prn|nul|com\d|lpt\d)$/.test(a);
const inside=(p,dir)=>lower(p)===lower(dir)||lower(p).startsWith(lower(dir)+sep);
const overlap=(a,b)=>inside(a,b)||inside(b,a);
const identity=st=>[st.dev,st.ino,st.birthtimeNs].join(':');
const stat=p=>fs.lstatSync(p,{bigint:true,throwIfNoEntry:false});
const excluded=/^(?:node_modules|bower_components|vendor|dist|out|build|target|coverage|bin|obj|cache|tmp|temp|logs?|venv|__pycache__|site-packages|packages\.cache|windows|system32|program files(?: \(x86\))?|programdata|appdata|system volume information|shujian-muse)$/i;
const privateName=/(?:^|[._ -])(?:auth|credentials?|secrets?|passwords?|passwd|cookies?|sessions?|tokens?|id_(?:rsa|ed25519|dsa|ecdsa)|api[_-]?keys?|private[_-]?keys?|service[_-]?account|env|keystore|ntuser|desktop\.ini|authorized_keys|keyfile)(?:[._ -]|$)|密码|密钥|凭据/i;
const component=s=>s.length<=100&&Buffer.byteLength(s)<=255&&s.normalize('NFKC')===s&&/^[a-zA-Z0-9_\p{Script=Han}][a-zA-Z0-9_ .()\-+\p{Script=Han}]*$/u.test(s)
  &&!/[. ]$| \.|\.{2}|\p{Default_Ignorable_Code_Point}/u.test(s)&&!/^(?:con|aux|nul|prn|com\d|lpt\d)(?:\.|$)/i.test(s)
  &&!excluded.test(s)&&!privateName.test(s);
const ext=/\.(?:txt|md|markdown|htm|html|css|scss|sass|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|java|kt|swift|rs|c|h|cc|cpp|hpp|cs|php|lua|r|dart|sql|json|jsonl|yaml|yml|toml|xml|csv|tsv|tex|rst|graphql|proto)$/i;
export function allowedPath(name){
 if(typeof name!=='string'||name.length>240||!ext.test(name)||/(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|[^/]*\.min\.\w+)$/i.test(name))return false;
 const parts=name.split('/');
 return parts.length<=16&&parts.every(component);
}
export function validateFiles(files){
 check(Array.isArray(files)&&files.length<=400,'项目文件数量超限');
 const paths=new Map(),dirs=new Map();
 let bytes=0;
 for(const f of files){
   check(f&&Object.keys(f).sort().join(',')==='content,name'&&allowedPath(f.name)&&typeof f.content==='string');
   const size=Buffer.byteLength(f.content);
   bytes+=size;
   check(size<=192*1024&&bytes<=2*1024*1024&&safeText(f.content),'项目文件大小或内容不符合要求');
   const k=lower(f.name);
   check(!paths.has(k)&&!dirs.has(k));
   paths.set(k,f.name);
   for(let i=f.name.indexOf('/');i>=0;i=f.name.indexOf('/',i+1)){
     const p=f.name.slice(0,i),key=lower(p);
     check(!paths.has(key)&&(!dirs.has(key)||dirs.get(key)===p));
     dirs.set(key,p);
   }
 }
}
function local(path){
 check(typeof path==='string'&&isAbsolute(path)&&!/^[/\\]{2}/.test(path));
 if(process.platform==='win32')check(/^[A-Za-z]:[\\/]/.test(path));
 const body=path.slice(parse(path).root.length);
 check(!body.split(/[\\/]/).some(s=>/[. ]$|[:~\x00-\x1f]/.test(s)));
 const p=resolve(path);
 check(p!==parse(p).root);
 return p;
}
function dir(p){
 const st=stat(p);
 check(st?.isDirectory()&&!st.isSymbolicLink()&&fs.realpathSync.native(p)===p);
 return identity(st);
}
function root(path){
 const p=local(path),parts=[];
 for(let q=p;q!==dirname(q);q=dirname(q))parts.unshift(q);
 let canonical=p;
 for(const part of parts){
   const st=stat(part);
   check(st?.isDirectory()&&!st.isSymbolicLink());
   canonical=fs.realpathSync.native(part);
   check(process.platform==='win32'?lower(canonical)===lower(part):canonical===part);
 }
 return canonical;
}
function permitted(home,folder){
 const p=local(folder);
 check(!overlap(p,home)&&!overlap(p,workbench));
 const temp=resolve(tmpdir());
 const protectedDirs=['SystemRoot','ProgramData','ProgramFiles','ProgramFiles(x86)','APPDATA','CODEX_HOME'];
 for(const key of protectedDirs)if(process.env[key])check(!overlap(p,resolve(process.env[key])));
 const user=process.env.USERPROFILE;
 if(user){
   check(!inside(resolve(user),p));
   for(const name of ['Desktop','Documents','Downloads','Pictures','Music','Videos','OneDrive'])check(lower(p)!==lower(resolve(user,name)));
 }
 const localData=process.env.LOCALAPPDATA;
 if(localData&&!inside(p,temp))check(!overlap(p,resolve(localData)));
 check(!inside(temp,p));
 const rest=inside(p,temp)?p.slice(temp.length+1):p.slice(parse(p).root.length);
 check(!rest.split(sep).some(s=>s.startsWith('.')||excluded.test(s)||privateName.test(s)));
 return root(p);
}
function mkdir(p){
 if(!stat(p))fs.mkdirSync(p,{mode:0o700});
 dir(p);
 return p;
}
function put(path,content){
 fs.writeFileSync(path,content,{flag:'wx',mode:0o600,flush:true});
}
function read(path,max=192*1024){
 const st=stat(path);
 check(st?.isFile()&&!st.isSymbolicLink()&&st.nlink===1n&&st.size<=BigInt(max)&&fs.realpathSync.native(path)===path);
 const fd=fs.openSync(path,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
 const verify=s=>check(s&&identity(st)===identity(s)&&s.nlink===1n&&s.size===st.size&&s.mtimeNs===st.mtimeNs);
 try{
   verify(fs.fstatSync(fd,{bigint:true}));
   const data=Buffer.alloc(Number(st.size));
   let offset=0;
   while(offset<data.length){
     const n=fs.readSync(fd,data,offset,data.length-offset,offset);
     check(n>0);offset+=n;
   }
   verify(fs.fstatSync(fd,{bigint:true}));verify(stat(path));
   return {data,key:identity(st)};
 }finally{fs.closeSync(fd)}
}
function registry(home,alias,create=false){
 check(aliasOK(alias),'无效项目别名');
 const base=join(root(home),'projects');
 if(create)mkdir(base);else if(stat(base))dir(base);
 return join(base,'project-'+alias+'.json');
}
function registration(home,alias){
 const r=JSON.parse(read(registry(home,alias),16384).data.toString('utf8'));
 check(r.alias===alias&&validId(r.grant));
 return r;
}
function available(home,alias,folder){
 check(!listProjects(home).some(r=>r.alias===alias||overlap(r.folder,folder)),'项目别名或目录范围已经登记');
}
function enroll(home,alias,folder,key,grant=randomUUID()){
 available(home,alias,folder);
 const path=registry(home,alias,true),pending=join(dirname(path),'.pending-'+randomUUID());
 const data=Buffer.from(JSON.stringify({alias,folder,grant,identity:key}));
 check(data.length<=16384);
 put(pending,data);
 const staged=read(pending,16384);
 const removeOwn=file=>{
   const st=stat(file);
   if(st&&identity(st)===staged.key)fs.unlinkSync(file);
 };
 let linked=false;
 try{
   check(staged.data.equals(data)&&dir(folder)===key);
   fs.linkSync(pending,path);linked=true;
   removeOwn(pending);
   const saved=read(path,16384);
   check(saved.key===staged.key&&saved.data.equals(data)&&dir(folder)===key);
 }catch(error){
   // 若发布后发生文件占用或登记变化，只撤回本次登记，不能删除其他窗口重建的授权。
   if(linked)removeOwn(path);
   removeOwn(pending);
   throw error;
 }
 return alias;
}
export function registerProject(home,alias,absoluteFolder){
 check(assignable(alias),'无效项目别名');
 const folder=permitted(root(home),absoluteFolder);
 return enroll(home,alias,folder,dir(folder));
}
export function unregisterProject(home,alias){
 const path=registry(home,alias);
 if(!stat(path))return false;
 fs.unlinkSync(path);
 return true;
}
export function listProjects(home){
 const base=join(root(home),'projects');
 if(!stat(base))return [];
 dir(base);
 return fs.readdirSync(base).sort().flatMap(name=>{
   const a=/^project-([a-z][a-z0-9-]{0,31})\.json$/.exec(name)?.[1];
   if(!a)return [];
   const {alias,folder}=registration(home,a);
   return [{alias,folder}];
 });
}
function snapshot(folder){
 const files=[],map=new Map(),dirs=new Map();
 let total=0,visited=0;
 function visit(p,prefix){
   const expected=dir(p);
   dirs.set(lower(prefix),{prefix,key:expected});
   const stream=fs.opendirSync(p);
   try{
     for(let entry;(entry=stream.readSync());){
       check(++visited<=10000,'项目目录条目过多');
       if(!component(entry.name))continue;
       const name=prefix+entry.name,path=join(p,entry.name);
       check(!entry.isSymbolicLink());
       if(entry.isDirectory()){
         check(name.length<=240&&name.split('/').length<16);
         visit(path,name+'/');continue;
       }
       if(!allowedPath(name))continue;
       check(files.length<400,'项目文件数量超限');
       const item=read(path);
       total+=item.data.length;
       check(total<=2*1024*1024,'项目内容超限');
       const content=new TextDecoder('utf-8',{fatal:true}).decode(item.data);
       check(safeText(content),'项目存在不适合传送的内容');
       files.push({name,content});
       map.set(lower(name),{...item,name,content});
     }
   }finally{stream.closeSync()}
   check(dir(p)===expected);
 }
 visit(folder,'');validateFiles(files);
 files.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 return {files,map,dirs};
}
function unchanged(path,prior){
 if(!prior){check(!stat(path),'目标文件已存在');return}
 const current=read(path);
 check(current.key===prior.key&&current.data.equals(prior.data),'项目已变化，请重新打开');
}
function parents(base,name,known,created){
 let prefix='',p=base;
 for(const part of name.split('/').slice(0,-1)){
   p=join(p,part);prefix+=part+'/';
   const old=known.get(lower(prefix));
   if(!old){
     check(!stat(p));fs.mkdirSync(p,{mode:0o700});
     known.set(lower(prefix),{prefix,key:dir(p)});
     created?.push({path:p,key:dir(p)});
   }else check(old.prefix===prefix&&dir(p)===old.key);
 }
 return p;
}
export function openProject(home,alias){
 home=root(home);
 const grant=registration(home,alias),folder=permitted(home,grant.folder);
 function authorized(){
   const current=registration(home,alias);
   check(current.grant===grant.grant&&current.folder===folder&&root(folder)===folder&&dir(folder)===grant.identity,'项目授权或目录已变化');
   return true;
 }
 authorized();
 const initial=snapshot(folder);
 authorized();
 return {...writableProject(home,folder,grant.identity,authorized,initial),generation:grant.grant};
}
// 新建前、执行期间、写入前均检查固定父目录的身份。只在提交时独占创建目录，绝不接管已有目录。
export function prepareNewProject(home,base,alias,continuation){
 if(continuation)check(validId(continuation));
 check(assignable(alias)&&component(alias),'无效新项目别名');
 home=root(home);base=permitted(home,base);
 const homeKey=dir(home),baseKey=dir(base),folder=join(base,alias),generation=continuation||randomUUID();
 function availableBase(){
   check(root(home)===home&&dir(home)===homeKey&&root(base)===base&&dir(base)===baseKey,'项目根目录已变化');
   available(home,alias,folder);
 }
 function authorized(){
   availableBase();
   check(!stat(folder),'项目目录已存在');
   return true;
 }
 authorized();
 function commit(id,files){
   if(continuation)validateChangeSet(files);else validateFiles(files);
   check(validId(id)&&files.length>0&&(!!continuation||files.length<=30));
   authorized();
   fs.mkdirSync(folder,{mode:0o700});
   const key=dir(folder);
   function active(){
     availableBase();
     check(dir(folder)===key,'项目目录已变化');
     return true;
   }
   function activate(touched){
     // 拒绝把写入中途出现的其他文件或目录纳入本次持久授权，包括被常规扫描忽略的项。
     const expected=new Map([[folder,new Set()]]);
     for(const {name} of touched){
       const parts=name.split('/');
       let p=folder;
       for(const part of parts.slice(0,-1)){
         expected.get(p).add(part);p=join(p,part);
         if(!expected.has(p))expected.set(p,new Set());
       }
       expected.get(p).add(parts.at(-1));
     }
     for(const [path,names] of expected){
       dir(path);
       const entries=fs.readdirSync(path);
       check(entries.length===names.size&&entries.every(n=>names.has(n)),'项目目录出现额外文件');
     }
     active();
     enroll(home,alias,folder,key,generation);
   }
   try{
     active();check(!fs.readdirSync(folder).length);
     const initial={map:new Map(),dirs:new Map(),files:[],indexed:!!continuation,empty:true};
     return writableProject(home,folder,key,active,initial,activate).commit(id,files);
   }catch(error){
     // 仅删除仍由本单独占的空目录。若有并发写入或回滚不完整，保留现场。
     try{if(dir(base)===baseKey&&dir(folder)===key)fs.rmdirSync(folder)}catch{}
     throw error;
   }
 }
 return {folder,files:[],authorized,commit,generation,baseIdentity:baseKey};
}
const rollbackKey=Symbol('仅限本机版本回退');
function writableProject(home,folder,folderKey,authorized,initial,activate){
 function commit(id,files,restore,key){
   check(!restore||key===rollbackKey&&initial.indexed);
   check(validId(id));
   if(initial.indexed)validateChangeSet(files,!!restore);else validateFiles(files);
   authorized();
   const changes=[],all=new Map(initial.map);
   for(const {name,content} of files){
     const prior=initial.load?initial.load(name):initial.map.get(lower(name));
     check(!prior||prior.name===name);
     if(restore){
       check(prior&&restore.has(name));
       changes.push({name,prior,data:restore.get(name)});continue;
     }
     if(prior?.content===content)continue;
     const bytes=Buffer.from(content);
     const bom=prior?.data.subarray(0,3).equals(Buffer.from([239,187,191]));
     const data=bom?Buffer.concat([prior.data.subarray(0,3),bytes]):bytes;
     check(data.length<=192*1024);
     changes.push({name,prior,data});all.set(lower(name),{name,content,data});
   }
   if(initial.indexed){
     if(initial.empty)check(fs.readdirSync(folder).length===0);
     else initial.recheck(changes.map(f=>f.name));
   }else{
   check(changes.length<=30,'每次最多改动 30 个文件');
   validateFiles([...all.values()].map(({name,content})=>({name,content})));
   check([...all.values()].reduce((n,f)=>n+f.data.length,0)<=2*1024*1024,'项目内容超限');
   const current=snapshot(folder);
   check(current.map.size===initial.map.size,'项目已变化，请重新打开');
   for(const [key,old] of initial.map){
     const now=current.map.get(key);
     check(now?.name===old.name&&now.key===old.key&&now.data.equals(old.data),'项目已变化，请重新打开');
   }
   }
   if(!changes.length)return {changed:[],backup:''};
   authorized();
   const backup=join(mkdir(join(home,'project-backups')),id),backupDirs=new Map();
   fs.mkdirSync(backup,{mode:0o700});dir(backup);
   for(const {name,prior} of changes)if(prior){
     parents(backup,name,backupDirs);
     const dest=join(backup,name);put(dest,prior.data);
     check(read(dest).data.equals(prior.data));
   }
   const created=[],touched=[],known=new Map(initial.dirs);
   try{
     for(const {name,prior,data} of changes){
       authorized();
       const parent=parents(folder,name,known,created),path=join(folder,name);
       unchanged(path,prior);
       const tmp=join(parent,'.sj-'+randomUUID()),original=tmp+'.old';
       const step={name,path,tmp,original,prior,data};touched.push(step);
       if(data===null&&restore&&prior){
         fs.renameSync(path,original);step.moved=true;
         unchanged(original,prior);unchanged(path,null);
         continue;
       }
       put(tmp,step.data);
       const staged=read(tmp);step.key=staged.key;
       check(staged.data.equals(step.data));
       authorized();parents(folder,name,known);
       unchanged(path,prior);
       // 先独占原文件再校验。以不覆盖方式原子挂入新文件，阻止检查后出现的新目标被替换。
       if(prior){
         fs.renameSync(path,original);step.moved=true;
         unchanged(original,prior);
       }
       authorized();parents(folder,name,known);
       fs.linkSync(tmp,path);step.installed=true;
       fs.unlinkSync(tmp);
       unchanged(path,step);
     }
     authorized();
     for(const step of touched){
       parents(folder,step.name,known);unchanged(step.path,step.data===null?null:step);
       if(step.moved)unchanged(step.original,step.prior);
     }
     if(activate)activate(touched);
   }catch(error){
     let failed=false;
     for(const step of touched.reverse()){
       try{
         check(dir(folder)===folderKey);parents(folder,step.name,known);
         if(stat(step.tmp)&&step.key&&identity(stat(step.tmp))===step.key)fs.unlinkSync(step.tmp);
         if(step.installed){unchanged(step.path,step);fs.unlinkSync(step.path)}
         if(step.moved){fs.linkSync(step.original,step.path);fs.unlinkSync(step.original)}
       }catch{failed=true}
     }
     for(const d of created.reverse())try{if(dir(d.path)===d.key)fs.rmdirSync(d.path)}catch{failed=true}
     if(failed)throw Error('项目回滚未完成，已保留现场与备份，请在本机核对');
     throw error;
   }
   for(const step of touched)if(step.moved){
     parents(folder,step.name,known);unchanged(step.original,step.prior);fs.unlinkSync(step.original);
   }
   return {changed:changes.map(f=>f.name),backup};
 }
 return {folder,files:initial.files,authorized,commit};
}

// v4.2 索引只持有路径和版本戳。文件内容在被选入工作集时才读取。
// 旧单的整库上限与扫描方式保持不变；大型项目的每个隔离副本仍通过 validateFiles。
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const revision=st=>[identity(st),st.size,st.mtimeNs,st.ctimeNs].join(':');
function validateChangeSet(files,restore=false){
 check(Array.isArray(files)&&files.length<=(restore?50000:240),'本里程碑变更过多');
 let bytes=0;
 const paths=new Map();
 for(const f of files){
   validateFiles([f]);
   check((bytes+=Buffer.byteLength(f.content))<=8*1024*1024&&(!restore||f.content===''),'本里程碑内容过多');
   const parts=f.name.split('/');
   for(let i=1;i<=parts.length;i++){
     const p=parts.slice(0,i).join('/'),k=lower(p),last=i===parts.length;
     check(!paths.has(k)||(!last&&paths.get(k)===p+'/'),'存在大小写或目录冲突');
     paths.set(k,p+(last?'':'/'));
   }
 }
}
async function indexTree(folder,signal){
 const map=new Map(),dirs=new Map(),loaded=new Map();
 let bytes=0,visited=0,cachedBytes=0;
 const scan=async(p,prefix)=>{
   const key=dir(p);
   check(!dirs.has(lower(prefix)));
   dirs.set(lower(prefix),{prefix,key});
   const it=fs.opendirSync(p);
   try{
     for(let e;(e=it.readSync());){
       check(!signal?.aborted&&++visited<=120000,'已停止或目录条目过多');
       if(visited%128===0)await new Promise(resolve=>setImmediate(resolve));
       if(!component(e.name))continue;
       check(!e.isSymbolicLink(),'目录含链接，已阻止处理');
       const name=prefix+e.name,path=join(p,e.name),k=lower(name);
       if(e.isDirectory()){
         check(name.length<=240&&name.split('/').length<16&&!map.has(k));
         await scan(path,name+'/');continue;
       }
       if(!allowedPath(name))continue;
       const st=stat(path);
       check(st?.isFile()&&st.nlink===1n&&!st.isSymbolicLink()&&!map.has(k)&&!dirs.has(k+'/'),'索引中有链接或路径冲突');
       check(map.size<50000,'项目超过五万个合格文件，请缩小授权目录');
       const size=Number(st.size);bytes+=size;
       check(Number.isSafeInteger(bytes)&&bytes<=1024**3,'项目合格文件合计超过 1 GiB');
       map.set(k,{name,size,version:revision(st)});
     }
   }finally{it.closeSync()}
   check(dir(p)===key);
 };
 await scan(folder,'');
 const names=[...map.values()].map(e=>e.name).sort();
 const signature=digest(JSON.stringify(names.map(n=>[n,map.get(lower(n)).version])));
 function verifyParents(name){
   let prefix='';
   for(const part of name.split('/').slice(0,-1)){
     prefix+=part+'/';
     const d=dirs.get(lower(prefix));
     check(d?.prefix===prefix&&dir(join(folder,prefix.slice(0,-1)))===d.key,'项目目录已变化');
   }
 }
 function load(name){
   check(allowedPath(name));
   const meta=map.get(lower(name));
   if(!meta)return;
   check(meta.name===name,'文件名大小写不一致');
   if(loaded.has(name))return loaded.get(name);
   verifyParents(name);
   const path=join(folder,name),item=read(path);
   check(revision(stat(path))===meta.version,'项目已变化，请重新索引');
   const content=new TextDecoder('utf-8',{fatal:true}).decode(item.data);
   check(safeText(content),'所选文件包含敏感或无效内容');
   const file={...item,name,content};
   // 即使整库达到索引上限，工作台也不把整份工程装进内存。
   if(cachedBytes+item.data.length>16*1024*1024){loaded.clear();cachedBytes=0}
   loaded.set(name,file);cachedBytes+=item.data.length;
   return file;
 }
 function recheck(names){
   // 全库签名已在提交入口重查，变更目标在暂存与备份前再按字节核对。
   for(const name of names){
     const prior=load(name);
     if(prior){verifyParents(name);unchanged(join(folder,name),prior)}
   }
 }
 return {indexed:true,files:[],map,dirs,names,signature,bytes,load,recheck,loaded};
}
export async function indexProject(home,alias,{signal}={}){
 home=root(home);
 const grant=registration(home,alias),folder=permitted(home,grant.folder);
 const authorized=()=>{
   const current=registration(home,alias);
   check(!signal?.aborted&&current.grant===grant.grant&&current.folder===folder&&
     root(folder)===folder&&dir(folder)===grant.identity,'项目授权或目录已变化');
   return true;
 };
 authorized();
 const initial=await indexTree(folder,signal);
 authorized();
 const {names,signature,map,bytes,load,loaded}=initial;
 const readFile=name=>{
   authorized();
   const item=load(name);
   check(item,'文件未收录');
   return item.content;
 };
 const verify=async()=>{
   authorized();
   const latest=await indexTree(folder,signal);
   authorized();
   check(latest.signature===signature,'项目已变化，请重新索引');
 };
 const writer=writableProject(home,folder,grant.identity,authorized,initial);
 const manifest=files=>{
   validateChangeSet(files);
   return files.map(({name,content})=>{
     const before=load(name)?.data;
     const bom=before?.subarray(0,3).equals(Buffer.from([239,187,191]));
     const after=Buffer.from((bom?'\uFEFF':'')+content);
     check(after.length<=192*1024);
     return {name,before:before?digest(before):null,after:digest(after)};
   });
 };
 return {alias,folder,generation:grant.grant,names,signature,bytes,authorized,readFile,verify,manifest,
   loaded:()=>loaded.size,size:n=>map.get(lower(n))?.size,
   commit:async(id,files)=>{await verify();return writer.commit(id,files)}};
}
// 只有 Windows 本机的显式恢复入口能调用。不能从模型清单传入删除标记。
// 先逐字节验证当前版本和每份旧备份，再备份当前版本，任何中途异常走同一套反向恢复逻辑。
export async function restoreVersion(home,alias,version,restoreId){
 return restoreChain(home,alias,[version],restoreId);
}
// newest → oldest, compose one atomic change set. Reversing A, B must never
// leave the project at B if a backup from A is unavailable.
export async function restoreChain(home,alias,versions,restoreId,verifyGrant=()=>true){
 check(validId(restoreId)&&Array.isArray(versions)&&versions.length&&versions.every(v=>validId(v.id)&&v.id!==restoreId));
 const version=versions[0];
 home=root(home);
 const grant=registration(home,alias),folder=permitted(home,grant.folder);
 function authorized(){
   const current=registration(home,alias);
   check(verifyGrant()&&grant.grant===version.generation&&current.grant===version.generation&&current.folder===folder&&root(folder)===folder&&dir(folder)===grant.identity);
 }
 authorized();
 const initial=await indexTree(folder),restores=new Map(),seen=new Set();
 for(const v of versions){
   check(v.generation===version.generation&&!seen.has(v.id)&&(!v.alias||v.alias===alias));
   seen.add(v.id);
   const backup=join(home,'project-backups',v.id);
   const part=v.changes.map(({name})=>({name,content:''}));
   validateChangeSet(part,true);check(part.length);
   for(const {name,before,after} of v.changes){
     const current=restores.has(name)?restores.get(name):initial.load(name)?.data;
     check(current&&digest(current)===after,'文件已被修改，不能覆盖');
     let data=null;
     if(before!==null){
       dir(dirname(backup));dir(backup);
       let p=backup;
       for(const component of name.split('/').slice(0,-1)){p=join(p,component);dir(p)}
       data=read(join(backup,name)).data;
       check(digest(data)===before,'旧备份与版本不一致');
     }
     restores.set(name,data);
   }
 }
 const files=[...restores.keys()].map(name=>({name,content:''}));
 authorized();
 return writableProject(home,folder,grant.identity,authorized,initial).commit(restoreId,files,restores,rollbackKey);
}
