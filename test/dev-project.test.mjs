import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join,parse} from 'node:path';
import {registerProject,unregisterProject,listProjects,openProject,prepareNewProject,allowedPath,validateFiles} from '../worker/dev/project.mjs';

const file=(name,content='测试')=>({name,content});
function fixture(t){
 const base=fs.mkdtempSync(join(tmpdir(),'数茧项目-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
 const home=join(base,'私有'),folder=join(base,'项目甲');
 fs.mkdirSync(home);fs.mkdirSync(folder);
 fs.mkdirSync(join(folder,'src'));
 const target=join(folder,'src','测试.js');
 fs.writeFileSync(target,'原文\n');
 const register=()=>registerProject(home,'demo',folder);
 const open=()=>openProject(home,'demo');
 return {base,home,folder,target,register,open};
}
test('本机预登记、只读快照、嵌套修改与新增，原文件在私有目录持久保存',t=>{
 const f=fixture(t);
 assert.throws(f.open);
 assert.equal(f.register(),'demo');
 assert.deepEqual(listProjects(f.home),[{alias:'demo',folder:f.folder}]);
 assert.throws(f.register);
 const project=f.open();
 assert.deepEqual(project.files,[file('src/测试.js','原文\n')]);
 project.files[0].content='新内容';
 project.files.push(file('文档/说明.md'));
 const id=randomUUID(),result=project.commit(id,project.files);
 assert.deepEqual(result.changed,['src/测试.js','文档/说明.md']);
 assert.equal(result.backup,join(f.home,'project-backups',id));
 assert.equal(fs.readFileSync(join(result.backup,'src','测试.js'),'utf8'),'原文\n');
 assert.equal(fs.readFileSync(f.target,'utf8'),'新内容');
 assert.equal(fs.readFileSync(join(f.folder,'文档','说明.md'),'utf8'),'测试');
 assert.deepEqual(fs.readdirSync(result.backup),['src']);
 assert.deepEqual(f.open().commit(randomUUID(),[]),{changed:[],backup:''});
 assert.equal(f.open().files.length,2);
});
test('名称、注册范围、保护目录和文件上限',t=>{
 const f=fixture(t);
 for(const name of ['C:/a.js','/test.js','x\\file.js','../test.js','x//a.js','.env','a/.git/config.json','env.json','Auth.txt','con.js','com2.txt','a./a.js','a /b.js','a~1.js','x:y.js','node_modules/a.js','src/token.json','build/f.js','x.exe']){
   assert.equal(allowedPath(name),false,name);
 }
 for(const alias of ['','A','../','ab/c','0abc','a'.repeat(33)])assert.throws(()=>registerProject(f.home,alias,f.folder));
 for(const path of [f.home,f.base,parse(f.folder).root,'relative','\\\\invalid\\share','C:foo'])assert.throws(()=>registerProject(f.home,'a',path));
 assert.ok(allowedPath('代码 甲/src/a.test.tsx'));
 for(const files of [[file('a.js'),file('A.js')],[file('a.js'),file('a.js/x.js')],[file('x.js','a'.repeat(192*1024+1))],[file('x.json','\0')],[file('x.json','password = "fake-test-00000"')],Array.from({length:401},(_,i)=>file('a'+i+'.js'))])assert.throws(()=>validateFiles(files));
});
test('撤销和重新授权均使已有快照失效',t=>{
 const f=fixture(t);f.register();
 const project=f.open();
 assert.equal(project.authorized(),true);
 assert.equal(unregisterProject(f.home,'demo'),true);
 assert.deepEqual(listProjects(f.home),[]);
 assert.throws(project.authorized);
 assert.throws(()=>project.commit(randomUUID(),[file('x.md')]));
 f.register();
 assert.throws(project.authorized);
 assert.throws(()=>project.commit(randomUUID(),[file('x.md')]));
 assert.ok(!fs.existsSync(join(f.folder,'x.md')));
});
function blankProject(t){
 const f=fixture(t),sandbox=join(f.base,'手机开发项目');
 fs.mkdirSync(sandbox);
 return {...f,sandbox,prepare:(name='sample')=>prepareNewProject(f.home,sandbox,name)};
}
test('新建项目只允许预定目录的空闲别名，预检不会写目录或登记',t=>{
 const f=blankProject(t);
 for(const name of ['aux','com1','非法','../x','a/b','a\\b','build','cache','token','secret','dist']){
   assert.throws(()=>f.prepare(name),name);
 }
 assert.throws(()=>prepareNewProject(f.home,f.home,'new'));
 assert.deepEqual(fs.readdirSync(f.sandbox),[]);
 assert.deepEqual(fs.readdirSync(f.home),[]);
 const p=f.prepare();
 assert.deepEqual(p.files,[]);
 assert.equal(p.authorized(),true);
 assert.throws(()=>p.commit(randomUUID(),[]));
 assert.throws(()=>p.commit(randomUUID(),[file('../h.txt')]));
 assert.throws(()=>p.commit(randomUUID(),Array.from({length:31},(_,i)=>file(i+'.md'))));
 assert.deepEqual(fs.readdirSync(f.sandbox),[]);
 assert.deepEqual(fs.readdirSync(f.home),[]);
});
test('新建成功后登记，可继续编辑，取消后不能接管保留下来的目录',t=>{
 const f=blankProject(t),p=f.prepare();
 const files=[file('src/a.js'),file('test/甲.test.js')];
 const result=p.commit(randomUUID(),files);
 assert.deepEqual(result.changed,files.map(x=>x.name));
 assert.deepEqual(listProjects(f.home),[{alias:'sample',folder:p.folder}]);
 assert.throws(p.authorized);
 assert.throws(()=>f.prepare());
 const opened=openProject(f.home,'sample');
 assert.deepEqual(opened.files,files);
 assert.equal(opened.authorized(),true);
 opened.commit(randomUUID(),[file('src/a.js','第二次修改')]);
 unregisterProject(f.home,'sample');
 assert.throws(()=>f.prepare());
 assert.equal(fs.readFileSync(join(p.folder,'src','a.js'),'utf8'),'第二次修改');
});
test('新建期间别名或目录被占用、固定父目录被更换时均中止',t=>{
 const f=blankProject(t),p=f.prepare();
 registerProject(f.home,'sample',f.folder);
 assert.throws(p.authorized);
 assert.throws(()=>p.commit(randomUUID(),[file('src/a.js')]));
 unregisterProject(f.home,'sample');
 fs.mkdirSync(p.folder);
 assert.throws(p.authorized);
 fs.rmdirSync(p.folder);
 fs.renameSync(f.sandbox,join(f.base,'已移走'));
 fs.mkdirSync(f.sandbox);
 assert.throws(p.authorized);
 assert.throws(()=>p.commit(randomUUID(),[file('src/a.js')]));
 assert.deepEqual(fs.readdirSync(f.sandbox),[]);
});
test('同一目录和父子目录不得用第二个别名重复授权',t=>{
 const f=blankProject(t);f.register();
 assert.throws(()=>registerProject(f.home,'another',f.folder));
 assert.throws(()=>registerProject(f.home,'sub',join(f.folder,'src')));
 registerProject(f.home,'base',f.sandbox);
 assert.throws(()=>f.prepare());
});
test('新建中途写入或最后登记失败时，不留下长期授权或占用项目名',t=>{
 const f=blankProject(t),p=f.prepare(),link=fs.linkSync;
 for(const failAt of [join(p.folder,'src','b.js'),join(f.home,'projects','project-sample.json')]){
   const spy=mock.method(fs,'linkSync',(src,dest)=>{
     if(dest===failAt)throw Error('模拟失败');
     return link(src,dest);
   });
   try{assert.throws(()=>p.commit(randomUUID(),[file('src/a.js'),file('src/b.js')]),/模拟失败/)}
   finally{spy.mock.restore()}
   assert.deepEqual(listProjects(f.home),[]);
   assert.deepEqual(fs.readdirSync(f.sandbox),[]);
   assert.equal(f.prepare().authorized(),true);
 }
});
test('新建时出现未授权内容保留原物，回滚本单，不登记',t=>{
 const f=blankProject(t),p=f.prepare(),link=fs.linkSync;
 const spy=mock.method(fs,'linkSync',(src,dest)=>{
   link(src,dest);
   if(dest===join(p.folder,'a.md'))fs.writeFileSync(join(p.folder,'.隐藏文件'),'本机额外内容');
 });
 try{assert.throws(()=>p.commit(randomUUID(),[file('a.md')]),/额外文件/)}
 finally{spy.mock.restore()}
 assert.deepEqual(listProjects(f.home),[]);
 assert.deepEqual(fs.readdirSync(p.folder),['.隐藏文件']);
 assert.equal(fs.readFileSync(join(p.folder,'.隐藏文件'),'utf8'),'本机额外内容');
});
test('登记发布后临时文件被占用时撤回本次授权和项目文件',t=>{
 const f=blankProject(t),p=f.prepare(),unlink=fs.unlinkSync;
 let block=true;
 const spy=mock.method(fs,'unlinkSync',path=>{
   if(block&&path.includes('.pending-')){block=false;throw Error('模拟登记占用')}
   unlink(path);
 });
 try{assert.throws(()=>p.commit(randomUUID(),[file('a.md')]),/模拟登记占用/)}
 finally{spy.mock.restore()}
 assert.deepEqual(listProjects(f.home),[]);
 assert.deepEqual(fs.readdirSync(join(f.home,'projects')),[]);
 assert.deepEqual(fs.readdirSync(f.sandbox),[]);
});
test('忽略点目录、依赖和敏感文件，拦截链接及不安全内容',t=>{
 const f=fixture(t);f.register();
 for(const name of ['.git','.cache','dist','node_modules']){
   const p=join(f.folder,name);fs.mkdirSync(p);fs.writeFileSync(join(p,'a.md'),'\0');
 }
 for(const name of ['.env','secrets.txt','credentials.json','a.bin'])fs.writeFileSync(join(f.folder,name),'\0');
 assert.equal(f.open().files.length,1);
 const link=join(f.folder,'link');
 fs.symlinkSync(f.home,link,process.platform==='win32'?'junction':'dir');
 try{assert.throws(f.open)}finally{fs.unlinkSync(link)}
 fs.linkSync(f.target,link);
 assert.throws(f.open);fs.unlinkSync(link);
 fs.writeFileSync(f.target,'password = "fake-test-00000"');
 assert.throws(f.open);
});
test('并发修改和新增同名目标不会被覆盖',t=>{
 const f=fixture(t);f.register();
 const project=f.open();
 fs.writeFileSync(f.target,'本机改动');
 assert.throws(()=>project.commit(randomUUID(),[file('src/测试.js')]));
 assert.equal(fs.readFileSync(f.target,'utf8'),'本机改动');
 const next=f.open();
 fs.writeFileSync(join(f.folder,'x.md'),'本机新增');
 assert.throws(()=>next.commit(randomUUID(),[file('x.md')]));
 assert.equal(fs.readFileSync(join(f.folder,'x.md'),'utf8'),'本机新增');
});
test('失败回滚已写入文件与新建目录，备份独立保留',t=>{
 const f=fixture(t);f.register();
 const project=f.open(),id=randomUUID(),link=fs.linkSync;
 const spy=mock.method(fs,'linkSync',(src,dest)=>{
   if(dest===join(f.folder,'新增','失败.md'))throw Error('模拟写入失败');
   return link(src,dest);
 });
 try{assert.throws(()=>project.commit(id,[file('src/测试.js'),file('新增/a.md'),file('新增/失败.md')]),/模拟写入失败/)}
 finally{spy.mock.restore()}
 assert.equal(fs.readFileSync(f.target,'utf8'),'原文\n');
 assert.deepEqual(fs.readdirSync(f.folder),['src']);
 assert.deepEqual(fs.readdirSync(join(f.folder,'src')),['测试.js']);
 assert.equal(fs.readFileSync(join(f.home,'project-backups',id,'src','测试.js'),'utf8'),'原文\n');
});
test('只统计真实改动，超过 30 项整批拒绝',t=>{
 const f=fixture(t);f.register();
 for(let i=0;i<35;i++)fs.writeFileSync(join(f.folder,i+'.txt'),'a');
 const p=f.open();
 assert.throws(()=>p.commit(randomUUID(),p.files.map(v=>file(v.name,'b'))));
 p.files[0].content='改动';
 assert.deepEqual(p.commit(randomUUID(),p.files).changed,[p.files[0].name]);
});
test('实际落盘保留 UTF-8 BOM 与换行，历史备份不能被重复编号覆盖',t=>{
 const f=fixture(t);f.register();
 fs.writeFileSync(f.target,'\uFEFF原文\r\n');
 const p=f.open(),id=randomUUID();
 assert.equal(p.files[0].content,'原文\r\n');
 const result=p.commit(id,[file('src/测试.js','新版\r\n')]);
 assert.equal(fs.readFileSync(f.target,'utf8'),'\uFEFF新版\r\n');
 assert.throws(()=>f.open().commit(id,[file('src/测试.js','再次写入')]));
 assert.equal(fs.readFileSync(join(result.backup,'src','测试.js'),'utf8'),'\uFEFF原文\r\n');
 assert.equal(fs.readFileSync(f.target,'utf8'),'\uFEFF新版\r\n');
});
test('目录被替换或登记目录被转向时，拒绝读取和写入其他位置',t=>{
 const f=fixture(t);f.register();
 const p=f.open(),off=join(f.base,'原目录');
 fs.renameSync(f.folder,off);
 fs.mkdirSync(f.folder);
 assert.throws(()=>p.commit(randomUUID(),[file('x.txt')]));
 assert.throws(f.open);
 fs.rmdirSync(f.folder);
 fs.renameSync(off,f.folder);
 const src=join(f.folder,'src');
 fs.renameSync(src,off);
 fs.symlinkSync(f.home,src,process.platform==='win32'?'junction':'dir');
 try{
   assert.throws(()=>p.commit(randomUUID(),[file('src/x.txt')]));
   assert.equal(fs.existsSync(join(f.home,'x.txt')),false);
 }finally{fs.unlinkSync(src)}
});
test('提交期间本机撤销授权，原文件恢复且中止其余写入',t=>{
 const f=fixture(t);f.register();
 const p=f.open(),rename=fs.renameSync;
 let revoked=false;
 const spy=mock.method(fs,'renameSync',(old,next)=>{
   rename(old,next);
   if(old===f.target)revoked=unregisterProject(f.home,'demo');
 });
 try{assert.throws(()=>p.commit(randomUUID(),[file('src/测试.js'),file('x.txt')]))}
 finally{spy.mock.restore()}
 assert.ok(revoked);
 assert.equal(fs.readFileSync(f.target,'utf8'),'原文\n');
 assert.deepEqual(fs.readdirSync(join(f.folder,'src')),['测试.js']);
 assert.equal(fs.existsSync(join(f.folder,'x.txt')),false);
});
test('发布瞬间发生并发写入，保留现场和备份，不覆盖本机新写入的内容',t=>{
 const f=fixture(t);f.register();
 const p=f.open(),id=randomUUID(),link=fs.linkSync;
 const spy=mock.method(fs,'linkSync',(src,dest)=>{
   if(dest===f.target&&!fs.existsSync(dest))fs.writeFileSync(dest,'并发内容',{flag:'wx'});
   return link(src,dest);
 });
 try{assert.throws(()=>p.commit(id,[file('src/测试.js')]),/回滚未完成/)}
 finally{spy.mock.restore()}
 assert.equal(fs.readFileSync(f.target,'utf8'),'并发内容');
 assert.equal(fs.readFileSync(join(f.home,'project-backups',id,'src','测试.js'),'utf8'),'原文\n');
 assert.ok(fs.readdirSync(join(f.folder,'src')).some(s=>s.endsWith('.old')));
});
test('全量上限和部分提交的合并上限均生效',t=>{
 const f=fixture(t);f.register();
 const batch=Array.from({length:400},(_,i)=>file('file'+i+'.txt'));
 validateFiles(batch);
 assert.throws(()=>f.open().commit(randomUUID(),batch));
 assert.throws(()=>validateFiles(Array.from({length:11},(_,i)=>file(i+'.txt','a'.repeat(192*1024)))));
 fs.writeFileSync(f.target,'a'.repeat(192*1024+1));
 assert.throws(f.open);
});
