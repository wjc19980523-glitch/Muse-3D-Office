// 独立临时项目，合成的编辑清单，真实 WSL 命令、验证与 Windows 写入。不会启动模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {mkdtempSync,mkdirSync,realpathSync,rmSync,existsSync,readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,dirname} from 'node:path';
import {prepareNewProject,openProject,listProjects} from '../worker/dev/project.mjs';
import {runJob} from '../worker/dev/job.mjs';
import {applyPlan,decodePlan} from '../worker/dev/plan.mjs';

test('新建开发项目 • 真实运行 Python，失败不登记，通过后落盘，新一单能读取并复测',
 {timeout:140000,skip:process.platform!=='win32'},async t=>{
 const temp=realpathSync.native(tmpdir());
 const dir=mkdtempSync(join(temp,'sj-python-'));
 t.after(()=>{
   assert.equal(dirname(realpathSync.native(dir)),temp);
   assert.equal(realpathSync.native(dir),dir);
   rmSync(dir,{recursive:true,maxRetries:3});
 });
 const home=join(dir,'worker'),base=join(dir,'projects');
 mkdirSync(home);mkdirSync(base);
 const alias='rolls',folder=join(base,alias);
 const code='def available(total, held):\n    return total - held\n';
 const tests='import unittest\nfrom stock import available\nclass Stock(unittest.TestCase):\n    def test_rolls(self): self.assertEqual(available(12, 2), 10)\n';
 async function perform(mode,source){
   const project=mode==='检查'?openProject(home,alias):prepareNewProject(home,base,alias);
   const choice={mode,alias,task:'隔离验证'};
   const changes=source?[{name:'stock.py',before:'',after:source},{name:'test_stock.py',before:'',after:tests}]:[];
   const bridge=async({context,invoke,started})=>{
     started(100);
     const plan=decodePlan(JSON.stringify({changes,commands:[{when:'after',argv:['python3','-c','from stock import available;print(available(12,2))']}],test:mode==='检查',summary:'测试用编辑清单'}));
     await applyPlan(plan,context,invoke,0);
     return {code:0,ok:true,completed:true,summary:plan.summary};
   };
   const outcome=await runJob({choice,project,id:randomUUID(),task:{history:[]},started:()=>{},bridge,
     signal:new AbortController().signal,authorize:async()=>true});
   return {outcome,generation:project.generation};
 }
 const bad=await perform('新建项目',code.replace(' - ',' + '));
 assert.equal(bad.outcome.ok,false);
 assert.equal(bad.outcome.commands.at(-1).code,1);
 assert.equal(existsSync(folder),false);assert.deepEqual(listProjects(home),[]);
 const added=await perform('新建项目',code);
 assert.equal(added.outcome.ok,true,added.outcome.error);
 assert.equal(added.outcome.tests,1);
 assert.equal(added.outcome.projectPaths.length,2);
 assert.match(added.outcome.answer.text,/│ 10/);
 assert.equal(readFileSync(join(folder,'stock.py'),'utf8'),code);
 const checked=await perform('检查');
 assert.equal(checked.generation,added.generation);
 assert.equal(checked.outcome.ok,true,checked.outcome.error);
 assert.equal(checked.outcome.checks.applied,false);assert.equal(checked.outcome.tests,1);
 assert.deepEqual(checked.outcome.projectPaths,[]);
 assert.match(checked.outcome.answer.text,/│ 10/);
});
