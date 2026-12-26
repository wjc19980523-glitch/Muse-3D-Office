// Only this explicit manifest can travel over SSH. No project, worker or account files.
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {spawn} from 'node:child_process';
import {gzipSync} from 'node:zlib';
import {randomBytes,createHash} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {readTarget,site} from '../worker/target.mjs';

const root=resolve(import.meta.dirname,'..');
const file=name=>readFileSync(join(root,name));
const sha=bytes=>createHash('sha256').update(bytes).digest('base64url');
export const assets='app.js crew.js index.html iphone-sw.js iphone.png iphone.svg iphone.webmanifest office.css office.jpg office.js resources.css resources.html resources.js room.js secure.mjs space.js style.css three.js'.split(' ');
const paths=['Caddyfile','sj-office.service','sj-edge.service','sj-office-push.service','sj-office-push.timer','iphone-sender.py',
  ...['container','server','round','push','resources'].map(s=>'relay/'+s+'.mjs'), ...assets.map(n=>'relay/public/'+n)];
export function payload({url,secret}){
  if(site(new URL(url).hostname)!==url||!/^[\w-]{43}$/.test(secret))throw Error('无效站点配置');
  const config={url,verifier:sha('Bearer '+secret)};
  const files=Object.fromEntries(paths.map(name=>[name,file(name.startsWith('relay/')?name:'deploy/'+name).toString('base64')]));
  return gzipSync(JSON.stringify({config,files})).toString('base64');
}
export function installer(target){
  return Buffer.from(file('deploy/install.py').toString('utf8')+'\ninstall("'+payload(target)+'")\n');
}
export function prepare(home,domain) {
  const url=site(domain);
  const destination=join(home,'target.json');
  if(!existsSync(destination)){
    if(['registered','dispatch.sqlite'].some(f=>existsSync(join(home,f))))throw Error('工作端凭据缺失，请从本机备份恢复，不能自动重新绑定。');
    writeFileSync(destination,JSON.stringify({url,secret:randomBytes(32).toString('base64url')}),{flag:'wx',flush:true,mode:0o600});
  }
  const target=readTarget(home);
  if(target.url!==url)throw Error('本机已有其他站点，请使用原域名，原有凭据已保留。');
  const guide=file('tools/muse.txt').toString('utf8').replaceAll('{{URL}}',url);
  writeFileSync(join(home,'发给Muse.txt'),'\uFEFF'+guide,{flush:true});
  return target;
}
export function sshArgs(host,port,identity){
  if(!/^[a-z_][a-z0-9_-]{0,31}@[a-z0-9][a-z0-9.-]{0,252}$/i.test(host)||
     !/^[1-9]\d{0,4}$/.test(port)||Number(port)>65535)throw Error('请检查 SSH 用户名、主机和端口。');
  const args=['-T','-o','ConnectTimeout=15','-o','ForwardAgent=no','-o','ClearAllForwardings=yes','-p',port];
  if(identity){
    const path=resolve(identity);
    if(!existsSync(path))throw Error('找不到选择的 SSH 密钥文件。');
    args.push('-o','IdentitiesOnly=yes','-i',path);
  }
  return [...args,host,host.startsWith('root@')?'/usr/bin/python3 -I -':'sudo -n /usr/bin/python3 -I -'];
}
async function upload(target,host,port,identity){
  const data=installer(target);
  const args=sshArgs(host,port,identity);
  const ssh=join(process.env.SystemRoot,'System32','OpenSSH','ssh.exe');
  if(!existsSync(ssh))throw Error('请在 Windows 可选功能安装 OpenSSH 客户端。');
  await new Promise((ok,fail)=>{
    const proc=spawn(ssh,args,{shell:false,stdio:['pipe','inherit','inherit']});
    proc.on('error',()=>fail(Error('无法启动 Windows OpenSSH。')));
    proc.stdin.on('error',()=>{});
    proc.once('close',code=>code===0?ok():fail(Error('部署中断。请核对上方 SSH、sudo 或下载提示，修复后重试。')));
    proc.stdin.end(data);
  });
}
async function verify(home,target){
  const {url}=target;
  const download=async path=>{
    const r=await fetch(new URL(path,url),{redirect:'error',signal:AbortSignal.timeout(6500)});
    if(!r.ok)throw Error('站点响应错误 '+r.status);
    return r;
  };
  const end=Date.now()+150000;
  let ready=false;
  while(Date.now()<end){
    try{
      const page=await download('');
      if(sha(new Uint8Array(await page.arrayBuffer()))!==sha(file('relay/public/index.html')))throw Error();
      ready=true;
      break;
    }catch{await wait(3000);}
  }
  if(!ready)throw Error('尚未验证 HTTPS。请检查域名、80/443 端口和证书，稍后重试，凭据已保留。');
  for(const name of assets.filter(n=>n!=='index.html')){
    const urlPath=name.startsWith('iphone')?'resources/'+name:name;
    const bytes=await (await download(urlPath)).arrayBuffer();
    if(sha(new Uint8Array(bytes))!==sha(file('relay/public/'+name)))throw Error('网站文件与本机不一致，停止绑定。请关闭 CDN 改写或缓存。');
  }
  const state=await (await download('api/state')).json();
  if(!state.csrf)throw Error('中转接口未就绪。');
  const {store}=await import('../worker/store.mjs');
  const {channel}=await import('../worker/channel.mjs');
  const db=await store(home);
  try{
    await channel(db.publicKey)('poll',{ready:false});
    writeFileSync(join(home,'registered'),'1',{flush:true});
  }finally{db.close()}
  console.log('已通过 HTTPS、3D 页面、资源文件和工作端身份检查。');
}
async function main(){
  const [op,domain,host,port='22',key]=process.argv.slice(2);
  if(process.platform!=='win32')throw Error('请在普通用户的 Windows 电脑上运行。');
  const home=join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost');
  if(op==='preflight'){
    const {preflight}=await import('../worker/meter.mjs');
    const {isUsable}=await import('../worker/dispatch.mjs');
    const report=await preflight();
    if(!isUsable(report))throw Error([...report.data.stop,...report.data.review,'预检未通过。请先处理提示，未发送模型任务。'].join('。'));
    console.log('本机账号、模型和额度预检通过。');
    return;
  }
  if(op==='local'){await verify(home,readTarget(home));return}
  if(op!=='install')throw Error('请使用安装入口。');
  sshArgs(host,port,key);
  const target=prepare(home,domain);
  await upload(target,host,port,key);
  await verify(home,target);
}
if(import.meta.main)main().catch(e=>{console.error(e instanceof SyntaxError?'配置格式有误，请检查本机文件。':e.message);process.exitCode=1});
