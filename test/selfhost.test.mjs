import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {readTarget,site} from '../worker/target.mjs';
import {prepare,payload,installer,assets,sshArgs} from '../tools/deploy.mjs';

function temporary(t){
  const dir=mkdtempSync(join(tmpdir(),'office-check-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test('只允许独立裸域名，拒绝路径、端口、凭据和命令参数',()=>{
  assert.equal(site('office.example.com'),'https://office.example.com/');
  for(const input of ['localhost','127.0.0.1','https://a.test/','user@a.test','a.test/path','a.test:443',
    '-f.test','a.test;pwd','x.test\n','bad .test','abc..test','abc-.test','*.test']){
    assert.throws(()=>site(input));
  }
  for(const input of ['-X','user@host;id','root@host -i key','root@127.0.0.1:2222','root@host\n'])assert.throws(()=>sshArgs(input,'22'));
  assert.throws(()=>sshArgs('root@office.test','22 -v'));
  assert.throws(()=>sshArgs('root@office.test','65536'));
  assert.equal(sshArgs('ubuntu@192.0.2.50','2222').at(-1),'sudo -n /usr/bin/python3 -I -');
  assert.equal(sshArgs('root@office.test','22').at(-1),'/usr/bin/python3 -I -');
});
test('每台电脑使用独立凭据，同一台电脑重试不换凭据，配对说明仅含站点网址',t=>{
  const first=temporary(t),second=temporary(t),domain='office.example.test';
  const a=prepare(first,domain),b=prepare(second,domain);
  assert.notEqual(a.secret,b.secret);
  assert.deepEqual(prepare(first,domain),a);
  assert.throws(()=>prepare(first,'another.example.test'));
  assert.deepEqual(readTarget(first),a);
  const guide=readFileSync(join(first,'发给Muse.txt'),'utf8');
  assert.ok(!guide.includes(a.secret)&&!guide.includes('{{URL}}'));
  assert.ok(guide.includes(a.url+'#tasks')&&guide.includes(a.url+'#rules'));
});
test('已绑定但缺少凭据时禁止自动接管。异常配置不会改变请求目的地',t=>{
  const root=temporary(t);
  writeFileSync(join(root,'registered'),'1');
  assert.throws(()=>prepare(root,'office.example.test'));
  for(const url of ['http://office.example.test/','https://office.example.test/?url=other','https://owner@office.example.test/']){
    writeFileSync(join(root,'target.json'),JSON.stringify({url,secret:'A'.repeat(43)}));
    assert.throws(()=>readTarget(root));
  }
});
test('SSH 载荷只含中转、静态资源、系统服务和工作端校验值',t=>{
  const cfg=prepare(temporary(t),'office.example.test');
  const body=JSON.parse(gunzipSync(Buffer.from(payload(cfg),'base64')));
  assert.deepEqual(body.config,{url:cfg.url,verifier:createHash('sha256').update('Bearer '+cfg.secret).digest('base64url')});
  assert.ok(!installer(cfg).includes(cfg.secret));
  assert.equal(assets.length,18);
  assert.equal(Object.keys(body.files).length,29);
  for(const [name,encoded] of Object.entries(body.files)){
    assert.ok(!/worker\/|target\.json|\.sqlite|^\.|\\|\.\./.test(name));
    assert.ok(!Buffer.from(encoded,'base64').includes(cfg.secret));
  }
  for(const name of ['relay/server.mjs','relay/public/index.html','sj-edge.service','sj-office.service','sj-office-push.timer','Caddyfile']){
    assert.ok(body.files[name]);
  }
  assert.match(Buffer.from(body.files['sj-office.service'],'base64').toString(),/PrivateNetwork=true/);
  assert.match(Buffer.from(body.files['Caddyfile'],'base64').toString(),/unix\/\/run\/sj-office\/relay.sock/);
});
