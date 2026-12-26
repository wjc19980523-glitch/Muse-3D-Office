// 只在新建的临时目录中操作文件，不运行任何生成物、模型或网络服务。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { randomUUID } from 'node:crypto';
import { join, dirname, basename, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import fs from 'node:fs';

const processURL = new URL('../worker/process.mjs',import.meta.url).href;
const inert = 'data:text/javascript,'+encodeURIComponent(
  'export const home=".",conf=[],statusConf=[],model="mock",version="test";'+
  'export const run=()=>{throw Error("禁止调用真实 CLI")},inspect=run,isolation=run;'
);
const hook = registerHooks({
  resolve(name,context,resolve) {
    const target=resolve(name,context);
    return target.url===processURL ? {url:inert,shortCircuit:true} : target;
  }
});
let deliver,savedPaths,report;
try { ({deliver,savedPaths,report}=await import('../worker/files.mjs')); }
finally { hook.deregister(); }

const windows=process.platform==='win32';
const answer={
  text:'合成说明文字。',
  files:[{name:'示例 1.py',content:'print("example")\n'},{name:'说明.md',content:'# 仅用于测试\n'}]
};
function fixture(t) {
  const root=fs.mkdtempSync(join(tmpdir(),'数茧 文件发布-'));
  const out=join(root,'成果');
  const j={id:randomUUID(),at:Date.now()};
  const folder=join(out,j.id);
  fs.mkdirSync(out);
  const other=join(root,'.delivery-existing');
  fs.mkdirSync(other);
  fs.writeFileSync(join(other,'保留.txt'),'other');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:4}));
  function publish(data=answer) {return deliver(root,j,'测试问题',data);}
  function clean() {
    assert.deepEqual(fs.readdirSync(root).sort(),['.delivery-existing','成果'].sort());
    assert.equal(fs.readFileSync(join(other,'保留.txt'),'utf8'),'other');
  }
  function absent() {
    clean();
    assert.deepEqual(fs.readdirSync(out),[],'成果目录不能出现暂存文件或未完成目录');
  }
  return {root,out,j,folder,publish,clean,absent};
}

// 只在同步调用窗口内注入一个指定写入故障，立即恢复原生函数。
function intercept(method,handler,action) {
  const original=fs[method];
  const spy=mock.method(fs,method,(...args)=>handler(original,...args));
  syncBuiltinESMExports();
  try {return action();}
  finally {spy.mock.restore();syncBuiltinESMExports();}
}
function checkFiles(folder) {
  const text=fs.readFileSync(join(folder,'任务与答复.txt'),'utf8');
  assert.ok(text.includes('测试问题')&&text.includes(answer.text));
  for (const file of answer.files) {
    const path=join(folder,'文件',file.name);
    assert.equal(fs.readFileSync(path,'utf8'),file.content);
    if(windows)assert.equal(fs.readFileSync(path+':Zone.Identifier','ascii'),'[ZoneTransfer]\r\nZoneId=3\r\n');
  }
}

test('成果发布　完整正文、文件及 Windows 来源标记就绪后才在同盘整体发布',t=>{
  const f=fixture(t);
  let commits=0;
  const paths=intercept('renameSync',(rename,from,to)=>{
    commits++;
    assert.equal(dirname(from),f.root);
    assert.equal(to,f.folder);
    assert.equal(fs.statSync(from).dev,fs.statSync(f.out).dev);
    assert.deepEqual(fs.readdirSync(f.out),[]);
    checkFiles(from);
    return rename(from,to);
  },f.publish);
  assert.equal(commits,1);
  assert.deepEqual(paths,answer.files.map(file=>fs.realpathSync.native(join(f.folder,'文件',file.name))));
  assert.ok(paths.every(isAbsolute));
  assert.deepEqual(savedPaths(f.root,f.j.id,structuredClone(answer.files)),paths);
  assert.deepEqual(savedPaths(f.root,f.j.id,answer.files.toReversed()),paths.toReversed());
  f.clean();
  assert.deepEqual(fs.readdirSync(f.out),[f.j.id]);
  checkFiles(f.folder);
  assert.throws(()=>f.publish({text:'替换',files:[]}));
  checkFiles(f.folder);
  f.clean();
});

test('成果发布　纯文字只发布答复，保留既有目录和其他暂存区',t=>{
  const f=fixture(t);
  assert.deepEqual(f.publish({text:'纯文字',files:[]}),[]);
  assert.deepEqual(savedPaths(f.root,f.j.id,[]),[]);
  assert.deepEqual(fs.readdirSync(f.folder),['任务与答复.txt']);
  assert.ok(fs.readFileSync(join(f.folder,'任务与答复.txt'),'utf8').includes('纯文字'));
  f.clean();
});

test('成果发布　现有空目录或写入过程中同名目录出现时拒绝覆盖',t=>{
  const f=fixture(t);
  fs.mkdirSync(f.folder);
  assert.throws(f.publish);
  assert.deepEqual(fs.readdirSync(f.folder),[]);
  fs.rmdirSync(f.folder);
  let created=false;
  intercept('writeFileSync',(write,file,...rest)=>{
    const result=write(file,...rest);
    if (!created) {
      fs.mkdirSync(f.folder);
      write(join(f.folder,'已有内容.txt'),'原内容');
      created=true;
    }
    return result;
  },()=>assert.throws(f.publish));
  assert.ok(created);
  assert.deepEqual(fs.readdirSync(f.folder),['已有内容.txt']);
  assert.equal(fs.readFileSync(join(f.folder,'已有内容.txt'),'utf8'),'原内容');
  f.clean();
});

test('成果发布　第二个文件写入中断，未完成的正文和文件全部清理',t=>{
  const f=fixture(t);
  intercept('writeFileSync',(write,file,...rest)=>{
    if (basename(file)==='说明.md') {
      write(file,'部分内容');
      assert.deepEqual(fs.readdirSync(f.out),[]);
      throw Object.assign(Error('模拟磁盘空间不足'),{code:'ENOSPC'});
    }
    return write(file,...rest);
  },()=>assert.throws(f.publish,{code:'ENOSPC'}));
  f.absent();
});

test('成果发布　Windows 第二个 Zone.Identifier 写入失败，未标记内容不对外发布',
  {skip:!windows},t=>{
    const f=fixture(t);
    let attempts=0;
    intercept('writeFileSync',(write,file,...rest)=>{
      if (file.endsWith(':Zone.Identifier')&&++attempts===2) {
        const first=join(dirname(file),'示例 1.py:Zone.Identifier');
        assert.match(fs.readFileSync(first,'ascii'),/ZoneId=3/);
        assert.ok(fs.existsSync(join(dirname(file),'说明.md')));
        assert.deepEqual(fs.readdirSync(f.out),[]);
        throw Object.assign(Error('模拟文件系统拒绝来源标记'),{code:'EACCES'});
      }
      return write(file,...rest);
    },()=>assert.throws(f.publish,{code:'EACCES'}));
    assert.equal(attempts,2);
    f.absent();
  }
);

test('成果发布　最终重命名被占用时整批清理，不影响旁边的暂存目录',t=>{
  const f=fixture(t);
  intercept('renameSync',(_rename,from)=>{
    checkFiles(from);
    throw Object.assign(Error('模拟文件占用'),{code:'EBUSY'});
  },()=>assert.throws(f.publish,{code:'EBUSY'}));
  f.absent();
});

test('成果发布　路径、异常内容和重复文件名不能产生半份成果',t=>{
  const f=fixture(t);
  for(const files of [
    [{name:'../泄漏.md',content:'x'}],
    [{name:'不允许.txt',content:'非法\0内容'}],
    [answer.files[0],answer.files[0]]
  ]) {
    assert.throws(()=>f.publish({...answer,files}));
    f.absent();
  }
});

test('成果发布　写入返回成功但内容有误时清理暂存，不发布路径',t=>{
  const f=fixture(t);
  intercept('writeFileSync',(write,path,data,...rest)=>{
    if(basename(path)==='示例 1.py')data=data.replace('example','changed');
    return write(path,data,...rest);
  },()=>assert.throws(f.publish,/文件校验未通过/));
  f.absent();
});

test('成果发布　最终目录被改动时拒绝返回路径，并保留已发布现场',t=>{
  const f=fixture(t);
  const file=join(f.folder,'文件','说明.md');
  intercept('renameSync',(rename,from,to)=>{
    rename(from,to);
    fs.writeFileSync(file,'发布后改动');
  },()=>assert.throws(f.publish,/文件校验未通过/));
  assert.equal(fs.readFileSync(file,'utf8'),'发布后改动');
  f.clean();
});

test('历史回填　限定原任务和扁平文件名，不接受目录、路径、重复项和错误任务号',t=>{
  const f=fixture(t);
  const paths=f.publish();
  const [first]=answer.files;
  for(const name of ['../任务与答复.txt',paths[0],'..\\说明.md','说明.md:Zone.Identifier','示例 1.PY']){
    assert.throws(()=>savedPaths(f.root,f.j.id,[{name,content:first.content}]));
  }
  for(const id of ['../'+f.j.id,join(f.out,f.j.id),randomUUID()]){
    assert.throws(()=>savedPaths(f.root,id,answer.files));
  }
  assert.throws(()=>savedPaths(f.root,f.j.id,[first,first]));
  assert.throws(()=>savedPaths(f.root,f.j.id,[first,{...first,name:'示例 1.PY'}]));
  assert.throws(()=>savedPaths(f.root,f.j.id,null));
  const task=join(f.folder,'任务与答复.txt');
  fs.writeFileSync(task,'\uFEFF任务号 '+randomUUID()+'\r\n');
  assert.throws(()=>savedPaths(f.root,f.j.id,answer.files));
  fs.unlinkSync(task);
  assert.throws(()=>savedPaths(f.root,f.j.id,answer.files));
});

test('历史回填　以原始字节逐一比对，拒绝任何变更、缺失或目录替代',t=>{
  const f=fixture(t);
  const [path]=f.publish();
  const verify=()=>savedPaths(f.root,f.j.id,answer.files);
  const original=answer.files[0].content;
  for(const body of [original.replace('example','changed'),original.replace('\n','\r\n'),'\uFEFF'+original,'']){
    fs.writeFileSync(path,body);
    assert.throws(verify);
  }
  fs.unlinkSync(path);
  assert.throws(verify);
  fs.mkdirSync(path);
  assert.throws(verify);
});

test('历史回填　拒绝硬链接和指向任务以外位置的目录联接，即使内容相同',t=>{
  const f=fixture(t);
  const paths=f.publish();
  const verify=()=>savedPaths(f.root,f.j.id,answer.files);
  const link=join(f.root,'额外链接.py');
  fs.linkSync(paths[0],link);
  assert.throws(verify);
  fs.unlinkSync(link);
  assert.deepEqual(verify(),paths);
  for(const dir of [join(f.folder,'文件'),f.folder,f.out]){
    const other=join(f.root,'临时转移');
    fs.renameSync(dir,other);
    fs.symlinkSync(other,dir,windows?'junction':'dir');
    try {assert.throws(verify);}
    finally {fs.unlinkSync(dir);fs.renameSync(other,dir);}
    assert.deepEqual(verify(),paths);
  }
});

test('历史回填　空文件、换行和多字节文本按原样核对，仅公布本单成果文件',t=>{
  const f=fixture(t);
  const files=[{name:'空白.txt',content:''},{name:'换行.csv',content:'列名,中文\r\n1,🌻\n'}];
  const paths=f.publish({text:'已生成',files});
  assert.deepEqual(savedPaths(f.root,f.j.id,files),paths);
  assert.equal(paths.length,2);
  assert.ok(paths.every(path=>dirname(path)===fs.realpathSync.native(join(f.folder,'文件'))));
  assert.deepEqual(paths.map(p=>basename(p)),files.map(file=>file.name));
});

test('工作台记录　区分未回传、中转已收和已读，按北京时间到秒列示，并保留本机真实路径',t=>{
  const f=fixture(t);
  const paths=f.publish();
  const ackAt=Date.parse('2030-06-01T17:23:45.987Z');
  const done={...f.j,status:'done',received:ackAt-5000,ackAt,paths,proof:'SJ-123456ABCDEF'};
  const received={...f.j,status:'failed',id:randomUUID(),received:ackAt-5000};
  const pending={...f.j,status:'uncertain',id:randomUUID(),outbox:{result:'不可展示'}};
  const jobs=[done,received,pending];
  report(f.root,{recent:()=>jobs,count:()=>3},'模拟运行');
  const text=fs.readFileSync(join(f.root,'工作台记录.txt'),'utf8');
  const row=j=>text.split('\r\n').find(line=>line.includes('  '+j.id+'  '));
  assert.match(text,/已读时间（北京时间）/);
  assert.match(row(done),/  已读  2030-06-02 01:23:45  SJ-123456ABCDEF  /);
  assert.match(row(received),/  中转已收  —  /);
  assert.match(row(pending),/  未回传  —  /);
  const details=text.split('\r\n'+done.id+'\r\n')[1];
  assert.ok(details);
  assert.deepEqual(details.split('\r\n').filter(line=>line.startsWith('  成果文件 ')),paths.map(p=>'  成果文件 '+p));
  assert.doesNotMatch(text,/任务与答复\.txt|不可展示|测试问题|仅用于测试|\.delivery-/);
});
