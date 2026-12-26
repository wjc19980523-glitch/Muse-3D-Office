import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSandbox } from '../worker/dev/sandbox.mjs';

const run = (argv, files=[], opts={}) => runSandbox({files,argv,...opts});
const py = source => ['python3','-c',source];
const sandbox = (name, fn) => test(name,{skip:process.platform!=='win32',timeout:90000},fn);

test('拒绝绝对路径、上级目录、反斜线、盘符、空段、同名覆盖与异常参数', async () => {
  for (const name of ['/tmp/file','../foo','a/../b','a/./b','a//b','a\\b','D:/file','a\0b']) {
    const r = await run(['ls'],[{name,content:''}]);
    assert.equal(r.code,null);
  }
  const f={name:'x',content:''};
  assert.equal((await run(['ls'],[f,f])).code,null);
  for(const args of [[],['/bin/sh'],['../bad'],['ls',null],['ls','z\0z']]) assert.equal((await run(args)).code,null);
  assert.equal((await run(['ls'],[],{timeoutMs:30001})).code,null);
});

sandbox('工作区非特权，限制资源、私有挂载与网络，输出不混 WSL 宿主警告',async()=>{
  const source = `
import os, resource, socket
assert os.getcwd() == '/work' and os.getuid() == os.getgid() == 65534
assert os.environ['HOME'] == '/tmp' and 'WSL_INTEROP' not in os.environ
assert all(not os.path.exists(p) for p in ('/mnt','/root','/home','/init','/etc','/run','/usr/local'))
assert os.statvfs('/usr/bin').f_flag & os.ST_RDONLY
assert os.statvfs('/proc').f_flag & os.ST_RDONLY
assert not any('drvfs' in l or ' /mnt/' in l for l in open('/proc/self/mountinfo'))
assert int(open('/proc/self/status').read().split('CapEff:')[1].splitlines()[0],16)==0
assert resource.getrlimit(resource.RLIMIT_AS)[1] == 1024*1024*1024
assert resource.getrlimit(resource.RLIMIT_NPROC)[1] == 48
for family in (socket.AF_INET,socket.AF_INET6):
    try:
        s=socket.socket(family)
    except PermissionError: pass
    else: raise AssertionError('unexpected network capability')
print('isolated')
`;
  const result=await run(py(source));
  assert.deepEqual(result,{code:0,output:'isolated\n',timedOut:false,truncated:false});
});

sandbox('中文及含空格项目、原样参数、合并错误输出，临时写入不跨任务保留',async()=>{
  const name='示例 目录/数据.txt', arg='文字 $(不是命令); a&b';
  const r=await run([...py(`import sys
assert open(sys.argv[1]).read()=='中文内容'
open('generated','w').write('demo')
print(sys.argv[2], flush=True)
print('stderr',file=sys.stderr)
sys.exit(9)`),name,arg],[{name,content:'中文内容'}]);
  assert.equal(r.code,9);
  assert.equal(r.output,arg+'\nstderr\n');
  const ls=await run(['ls','-la']);
  assert.equal(ls.code,0);
  assert.doesNotMatch(ls.output,/generated|示例/);
});

sandbox('Node 测试发现与成功、失败退出码',async()=>{
  for(const pass of [true,false]){
    const files=[{name:'src/sum.js',content:'module.exports=(a,b)=>a+b;'},
      {name:'sum.test.js',content:`require('node:test')('sum',()=>require('node:assert/strict').equal(require('./src/sum')(2,3),${pass?5:6}));`}];
    const r=await run(['node','--test'],files);
    assert.equal(r.code,pass?0:1,r.output);
    assert.match(r.output,pass?/ok 1 - sum/:/not ok 1 - sum/);
  }
});

sandbox('Python unittest 成功和失败均可区分',async()=>{
  for(const pass of [true,false]){
    const r=await run(['python3','-m','unittest','discover'],[{name:'test_sum.py',content:
      `import unittest\nclass Test(unittest.TestCase):\n    def test_sum(self): self.assertEqual(5, ${pass?5:6})\n`}]);
    assert.equal(r.code,pass?0:1,r.output);
    assert.match(r.output,pass?/OK/:/FAILED/);
  }
});

sandbox('合并输出限 16 KiB，中文截断无半字符',async()=>{
  const r=await run(py("print('字'*50000)"));
  assert.equal(r.code,0);
  assert.ok(r.truncated);
  assert.equal(Buffer.byteLength(r.output),16383);
  assert.doesNotMatch(r.output,/�/);
});

sandbox('超时或中途取消只终止本次任务，后续任务可用',async()=>{
  const sleeper=py("import time; time.sleep(8)");
  const timed=await run(sleeper,[],{timeoutMs:200});
  assert.equal(timed.code,null);
  assert.equal(timed.timedOut,true);
  const ctl=new AbortController();
  const started=Date.now();
  const task=run(sleeper,[],{signal:ctl.signal});
  setTimeout(()=>ctl.abort(),250);
  const aborted=await task;
  assert.equal(aborted.code,null);
  assert.equal(aborted.timedOut,false);
  assert.ok(Date.now()-started<6000);
  assert.equal((await run(['pwd'])).output,'/work\n');
});
