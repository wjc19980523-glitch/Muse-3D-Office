import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { mkdirSync,mkdtempSync,writeFileSync,rmSync,symlinkSync,readFileSync } from 'node:fs';
import { ownerCode, inventory } from '../worker/resource-owner.mjs';

function fixture(t,until=Date.now()+50000) {
  const root=mkdtempSync(join(tmpdir(),'sj-inventory-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const db=new DatabaseSync(join(root,'dispatch.sqlite'));
  const id=randomUUID();
  db.exec('CREATE TABLE settings(name TEXT,value TEXT); CREATE TABLE jobs(id TEXT,time INTEGER,payload TEXT);');
  const add=db.prepare('INSERT INTO settings VALUES(?,?)');
  add.run('key',JSON.stringify({publicKey:'mock-public'}));
  add.run('grant',JSON.stringify({until}));
  db.prepare('INSERT INTO jobs VALUES(?,?,?)').run(id,Date.UTC(2026,11,25,23),JSON.stringify({project:'sample',target:'workbuddy',private:'local-only'}));
  db.close();
  const result=join(root,'成果',id,'文件'),backup=join(root,'project-backups',id);
  for (const dir of [backup,result])mkdirSync(dir,{recursive:true});
  writeFileSync(join(result,'sample.txt'),'mock');
  writeFileSync(join(backup,'sample.bak'),'sample');
  return {id,root,result,backup};
}
test('本机汇总只上报四个计数，明细留在 Windows，备份和成果均不改变',async t=>{
  const {id,root,result,backup}=fixture(t);
  const record=await ownerCode(root,key=>async(op,body)=>{
    assert.equal(key,'mock-public');
    assert.equal(op,'resource-code');
    assert.deepEqual(body,{files:'1',bytes:'4',backupFiles:'1',backupBytes:'6'});
    return {code:'mock',expiresAt:Date.now()+5000};
  });
  assert.equal(record.rows.length,2);
  assert.ok(record.rows.every(r=>r.id===id&&r.employee==='WorkBuddy'&&r.project==='sample'&&r.date==='2026-12-26'));
  assert.equal(readFileSync(join(result,'sample.txt'),'utf8'),'mock');
  assert.equal(readFileSync(join(backup,'sample.bak'),'utf8'),'sample');
});
test('不跟随成果目录内的联接，不误计其他目录',t=>{
  const {root,result,backup}=fixture(t);
  symlinkSync(backup,join(result,'linked'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual(inventory(root).totals,{files:'1',bytes:'4',backupFiles:'1',backupBytes:'6'});
});
test('本机过期或已撤销的配对不能申请资源访问', async t=>{
  const old=fixture(t,Date.now()-1),revoked=fixture(t);
  writeFileSync(join(revoked.root,'revoke.flag'),'');
  let count=0;
  for(const root of [old.root,revoked.root])
    await assert.rejects(ownerCode(root,()=>{count++;throw Error('unexpected')}),/配对/);
  assert.equal(count,0);
});
