// Windows 上的 WorkBuddy 个人 CLI 和应用 OAuth 管理。仅在命令入口交互，不从命令行或环境接收凭据。
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { existsSync, lstatSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

const local = 'http://127.0.0.1:26746';
import {readTarget} from './target.mjs';
function addresses(root){
  return [new URL('workbuddy/callback',readTarget(root).url).href,local+'/callback'];
}
const api = 'https://www.workbuddy.cn/openapi/v2/';
const scopes = ['user.localassistant.readable', 'user.localassistant.invokable'];
const hash = s => createHash('sha256').update(s).digest('hex');
const uuid = s => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const file = root => join(root, 'workbuddy.dpapi.sqlite');
function check(ok) { if (!ok) throw Error('WorkBuddy 授权无效或操作已取消。'); }
function activePair(root) {
  const path = join(root, 'dispatch.sqlite');
  check(lstatSync(path).isFile() && !existsSync(join(root, 'revoke.flag')));
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=800');
    const row = db.prepare("SELECT json_extract(value,'$.pairId') AS id, json_extract(value,'$.until') AS expiry FROM settings WHERE name='grant'").get();
    check(uuid(row?.id) && Number.isSafeInteger(row.expiry) && row.expiry > Date.now());
    return row.id;
  } finally { db.close(); }
}

// 正式开通前，必须能找到本配对、本账号经校验且已送达中转的模拟结果。
export function verifiedDelivery(root,pairId,accountKey) {
  check(uuid(pairId) && /^[a-f0-9]{64}$/.test(accountKey));
  const path = join(root,'dispatch.sqlite');
  check(lstatSync(path).isFile());
  const db = new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=800');
    return !!db.prepare(`SELECT 1 FROM jobs WHERE pair=? AND
      json_extract(payload,'$.target')='workbuddy' AND json_extract(payload,'$.buddyTest')=1 AND
      json_extract(payload,'$.buddyReserved')=1 AND json_extract(payload,'$.buddyAccount')=? AND
      json_extract(payload,'$.status')='done' AND json_extract(payload,'$.received')>0 AND
      json_array_length(payload,'$.paths')=1 LIMIT 1`).get(pairId,accountKey);
  } finally { db.close(); }
}

// 授权库与工作台锁独立。版本号只用于比较和交换，防止撤销期间的并发刷新恢复旧授权。
function vault(root, writable, run) {
  const path = file(root);
  check(lstatSync(root).isDirectory());
  if (existsSync(path)) check(lstatSync(path).isFile());
  else if (!writable) return null;
  const db = new DatabaseSync(path, { readOnly: !writable });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000');
    if (writable) db.exec(`PRAGMA secure_delete=ON; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS auth (slot INTEGER PRIMARY KEY CHECK(slot=1),
        binding TEXT NOT NULL, revision TEXT NOT NULL, sealed BLOB NOT NULL)`);
    return run(db);
  } finally { db.close(); }
}
const revision = root => vault(root, false, db => db.prepare('SELECT revision FROM auth WHERE slot=1').get()?.revision ?? null);
const cliBinding=pairId=>hash('cli\0'+pairId);
const bindingFor=data=>data.kind==='cli'?cliBinding(data.pairId):hash(data.pairId);
let checked;
export function configState(root, pairId) {
  try {
    if (!uuid(pairId)) return 'setup';
    const row=vault(root,false,db=>db.prepare(
      'SELECT binding FROM auth WHERE slot=1 AND length(sealed) BETWEEN 32 AND 131072'
    ).get());
    if (row?.binding===cliBinding(pairId)) return 'cli';
    if (row?.binding===hash(pairId)) return 'configured';
  } catch {}
  return 'setup';
}
export function unlinkBuddy(root) {
  checked=null;
  if (existsSync(file(root))) vault(root, true, db => db.exec('DELETE FROM auth'));
}

// 固定脚本，无用户字符串拼接。DPAPI 输入和输出仅通过匿名管道传输。
const ps = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$op=[Console]::ReadLine()
$inputBytes=[Convert]::FromBase64String([Console]::ReadLine())
$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser
$entropy=[Text.Encoding]::UTF8.GetBytes('MuseOffice-Selfhost/WorkBuddy/v1')
if($op -eq 'lock'){
  $bytes=[Security.Cryptography.ProtectedData]::Protect($inputBytes,$entropy,$scope)
} elseif ($op -eq 'unlock'){
  $bytes=[Security.Cryptography.ProtectedData]::Unprotect($inputBytes,$entropy,$scope)
} else {exit 1}
[Console]::Write([Convert]::ToBase64String($bytes))`;
async function dpapi(op, data, signal) {
  check(process.platform === 'win32' && data.length <= 131072);
  const {SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, TMP, TEMP} = process.env;
  const system = join(SystemRoot,'System32');
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error('Windows 无法处理本机授权。'));
    const child = spawn(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true, cwd: system, stdio: ['pipe','pipe','ignore'], timeout: 12000, signal,
        env: {SystemRoot, WINDIR:SystemRoot, USERPROFILE, LOCALAPPDATA, APPDATA, TMP, TEMP, PATH:system}
      });
    let text = '';
    child.on('error', fail);
    child.stdin.on('error', fail);
    child.stdout.on('error', fail);
    child.stdout.setEncoding('ascii');
    child.stdout.on('data', chunk => { text += chunk; if (text.length > 180000) child.kill(); });
    child.once('close', code => {
      if (code !== 0 || !/^[A-Za-z0-9+/]+=*$/.test(text)) return fail();
      resolve(Buffer.from(text, 'base64'));
    });
    child.stdin.end(op + '\n' + data.toString('base64') + '\n');
  });
}

function validate(data) {
  const token = s => typeof s === 'string' && /^[A-Za-z0-9._~+/-]{1,16384}={0,2}$/.test(s);
  check(uuid(data.pairId) && ['test','enabled'].includes(data.mode));
  if (data.kind==='cli') {
    check(Object.keys(data).sort().join(',')==='accountKey,kind,mode,pairId');
    check(typeof data.accountKey==='string' && /^[a-f0-9]{64}$/.test(data.accountKey));
    return;
  }
  check(data.kind===undefined);
  check(typeof data.clientId === 'string' && /^[A-Za-z0-9_.-]{1,256}$/.test(data.clientId));
  check(typeof data.secret === 'string' && /^[!-~]{1,2048}$/.test(data.secret));
  check(token(data.token) && token(data.refresh) && Number.isSafeInteger(data.expiry));
  check(typeof data.accountKey === 'string' && /^[a-f0-9]{64}$/.test(data.accountKey));
  check(data.scope === scopes.join(' '));
}
async function load(root, pairId, signal) {
  check(activePair(root) === pairId);
  const row = vault(root, false, db => db.prepare('SELECT revision,sealed,binding FROM auth WHERE binding IN (?,?) AND length(sealed) BETWEEN 32 AND 131072').get(hash(pairId),cliBinding(pairId)));
  check(row);
  const plain = await dpapi('unlock', Buffer.from(row.sealed), signal);
  try {
    const data = JSON.parse(plain.toString());
    validate(data);
    check(row.binding===bindingFor(data) && data.pairId === pairId && revision(root) === row.revision && activePair(root) === pairId);
    return {data, rev: row.revision};
  } finally { plain.fill(0); }
}
async function save(root, data, expected, signal) {
  validate(data);
  const plain = Buffer.from(JSON.stringify(data));
  let sealed;
  try { sealed = await dpapi('lock', plain, signal); } finally { plain.fill(0); }
  signal?.throwIfAborted();
  const rev = randomBytes(16).toString('hex');
  vault(root, true, db => {
    check(activePair(root) === data.pairId);
    const row = [bindingFor(data), rev, sealed];
    const result = expected === null
      ? db.prepare('INSERT OR IGNORE INTO auth VALUES(1,?,?,?)').run(...row)
      : db.prepare('UPDATE auth SET binding=?,revision=?,sealed=? WHERE slot=1 AND revision=?').run(...row, expected);
    check(result.changes === 1);
  });
  return rev;
}

// 授权码和刷新令牌仅发往官方固定令牌端点，不跟随 HTTP 重定向。
async function exchange(data, grant, signal) {
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0');
  const started = Date.now();
  const timeout = AbortSignal.timeout(15000);
  const response = await fetch(api+'token', {
    method:'POST', redirect:'error', credentials:'omit', cache:'no-store',
    signal: signal ? AbortSignal.any([signal,timeout]) : timeout,
    headers:{Accept:'application/json', 'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({...grant, client_id:data.clientId, client_secret:data.secret})
  });
  check(response.status === 200 && /^application\/json\b/i.test(response.headers.get('content-type') ?? ''));
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size <= 65536);
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString());
  const granted = result.scope?.split(' ');
  check(result.token_type === 'Bearer' && granted?.length === scopes.length && scopes.every(s => granted.includes(s)));
  check(typeof result.open_id === 'string' && /^[!-~]{1,512}$/.test(result.open_id));
  const accountKey = hash('WorkBuddy\0' + result.open_id);
  check(!data.accountKey || data.accountKey === accountKey);
  check(Number.isSafeInteger(result.expires_in) && result.expires_in > 60);
  const next = {...data, accountKey, scope:scopes.join(' '), token:result.access_token,
    refresh:result.refresh_token === undefined ? data.refresh : result.refresh_token,
    expiry:started + result.expires_in*1000};
  validate(next);
  return next;
}
export async function credentials(root, pairId, signal) {
  try {
    signal?.throwIfAborted();
    if (configState(root, pairId) === 'setup') return null;
    let {data,rev} = await load(root, pairId, signal);
    if (data.kind==='cli') {
      // 仅缓存状态探测。真正的提问在同一进程内再次比对账号，绝不沿用探测结果发送。
      if(!checked||checked.rev!==rev||checked.root!==root||checked.until<=Date.now()){
        const current=await (await import('./buddy-cli.mjs')).exchange({root,signal});
        check(current&&current===data.accountKey);
        checked={rev,root,until:Date.now()+5*60000};
      }
      check(!signal?.aborted&&activePair(root)===pairId&&revision(root)===rev);
      return {kind:'cli',accountKey:data.accountKey,mode:data.mode};
    }
    if (data.expiry <= Date.now()+60000) {
      data = await exchange(data, {grant_type:'refresh_token',refresh_token:data.refresh}, signal);
      rev = await save(root, data, rev, signal);
    }
    signal?.throwIfAborted();
    check(data.expiry > Date.now() && activePair(root) === pairId && revision(root) === rev);
    return {token:data.token, mode:data.mode, accountKey:data.accountKey};
  } catch { return null; }
}

export function consentListener(clientId, redirect, open, port = 26746, root=join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost')) {
  check(addresses(root).includes(redirect) && /^[A-Za-z0-9_.-]{1,256}$/.test(clientId));
  const state = randomBytes(32).toString('base64url'), cookie = 'wb_login='+randomBytes(32).toString('base64url');
  const query = new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:redirect,
    scope:scopes.join(' '),state,prompt:'consent'});
  return new Promise((resolve,reject) => {
    let started = false, ended = false;
    const end = code => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      server.close();
      code ? resolve(code) : reject(Error('本次授权已取消或超时。'));
    };
    const server = createServer({headersTimeout:5000,requestTimeout:8000,keepAliveTimeout:1000}, (req,res) => {
      const reply = (status, text, headers={}) => {
        res.writeHead(status, {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store',
          'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer',
          'X-Content-Type-Options':'nosniff',Connection:'close',...headers});
        res.end(text);
      };
      if (ended || req.socket.remoteAddress !== '127.0.0.1' || req.method !== 'GET' ||
          req.headers.host !== '127.0.0.1:'+server.address().port || req.url.length > 4096)
        return reply(403,'无效请求。');
      if (!started && req.url === '/') {
        started = true;
        return reply(303,'', {Location:api+'authorize?'+query, 'Set-Cookie':cookie+'; Path=/callback; Max-Age=300; HttpOnly; SameSite=Lax'});
      }
      if (!started || !req.url.startsWith('/callback?') || !req.headers.cookie?.split(/;\s*/).includes(cookie))
        return reply(403,'请在发起授权的浏览器中完成操作。');
      const params = new URLSearchParams(req.url.slice('/callback?'.length));
      if (params.getAll('state').length !== 1 || params.get('state') !== state)
        return reply(403,'授权请求不匹配。');
      const code = params.get('code');
      if (params.has('error') || params.getAll('code').length !== 1 || !/^[\w.~-]{1,2048}$/.test(code ?? '')) {
        reply(400,'授权已取消或无效。');
        return end();
      }
      reply(200,'已收到回调。请关闭此页，在授权窗口查看结果。请勿分享地址。', {
        'Set-Cookie':'wb_login=; Path=/callback; Max-Age=0; HttpOnly; SameSite=Lax'});
      end(code);
    });
    const timer = setTimeout(() => end(), 300000);
    server.maxConnections = 12;
    server.on('error', () => end());
    server.listen(port,'127.0.0.1', () => Promise.resolve().then(() => open('http://127.0.0.1:'+server.address().port+'/')).catch(() => end()));
  });
}

// 直接读取本机控制台，不回显输入，不保留命令历史，拒绝多行粘贴。
function hidden(prompt) {
  const input = process.stdin;
  process.stdout.write(prompt);
  return new Promise((resolve, reject) => {
    let text = '';
    const finish = ok => {
      input.off('data', read);
      input.pause();
      input.setRawMode(false);
      process.stdout.write('\n');
      ok ? resolve(text) : reject(Error('已取消。'));
    };
    const read = chunk => {
      const value = chunk.toString('utf8');
      for (let i=0; i<value.length; i++) {
        const c = value[i];
        if (c === '\r' || c === '\n') return finish(i === value.length-1);
        if (c === '\b' || c === '\x7f') text = text.slice(0,-1);
        else if (c < ' ' || c > '~' || text.length >= 2048) return finish(false);
        else text += c;
      }
    };
    input.setRawMode(true);
    input.on('data', read);
    input.resume();
  });
}
export async function bindPersonal(root,probe=async()=>(await import('./buddy-cli.mjs')).exchange({root})) {
  const pairId=activePair(root),rev=revision(root);
  check(rev===null||configState(root,pairId)==='cli');
  const accountKey=await probe();
  check(accountKey && activePair(root)===pairId&&revision(root)===rev);
  if(rev!==null){
    const previous=await load(root,pairId);
    check(previous.rev===rev&&previous.data.accountKey===accountKey);
    return previous.data.mode;
  }
  await save(root,{kind:'cli',pairId,accountKey,mode:'test'},null);
  return 'test';
}
export async function manageBuddy(root, ask, tell, consent) {
  tell('WorkBuddy 授权管理。所有输入均不回显，请勿向聊天或他人发送密钥、授权码或回调地址。');
  const option = await ask('4 个人会员登录与绑定（推荐）    2 启用正式派单    3 停用并解绑\n1 已有获批应用的第三方接口    其他退出\n请选择  ');
  if (option === '3') {
    unlinkBuddy(root);
    tell('工作台授权已清除。已发出的任务可能继续运行。腾讯客户端的登录状态独立保留。如需彻底撤销，请在腾讯侧退出登录或取消对应应用授权。');
    return;
  }
  if (!['1','2','4'].includes(option)) return;
  const pairId = activePair(root);
  const initial = revision(root);
  tell('仅允许使用现有个人积分。请在 WorkBuddy 中核实个人账户、可用余额、自动扣费和充值设置。');
  tell('本程序无法查验余额或扣费开关。若已开通自动扣费、按量付费或无法确认，请直接退出。');
  if (await ask('确认仅用已有个人积分，未启用自动扣费或充值，输入 POINTS  ') !== 'POINTS') return;
  if (option === '4') {
    tell('通过腾讯官方 WorkBuddy Code 中国站登录。请使用同一会员账号。只允许单次合成文件验收，不自动派单。');
    if (await ask('同意测试请输入 TEST  ') !== 'TEST') return;
    const cli=await import('./buddy-cli.mjs');
    if(!await cli.exchange({root})){
      tell('选择 Chinese Site，在浏览器登录，回到登录窗口后输入 /exit 退出。');
      await cli.openLogin(root);
    }
    check(activePair(root)===pairId&&revision(root)===initial);
    const mode=await bindPersonal(root);
    tell(mode==='test'?'个人会员已绑定。只允许一次模拟文件验收，重新绑定不重置次数。':'已绑定并正式启用。');
    return;
  }
  if (option === '2') {
    const {data,rev} = await load(root,pairId);
    check(rev === initial && data.mode === 'test');
    if (!verifiedDelivery(root,pairId,data.accountKey)) {
      tell('尚未找到当前配对和当前账号已校验并送达的模拟结果。未启用，请先核对原任务，勿重复派单。');
      return;
    }
    if(data.kind==='cli')check(await (await import('./buddy-cli.mjs')).exchange({root})===data.accountKey);
    tell('每次正式任务会发送 WorkBuddy资料 目录内全部支持文件的文本和同员工追问上下文。请先移走不愿分享的资料。');
    tell('启用后，当前配对可以向 WorkBuddy 发送正式任务，本机不设每日次数上限，可能消耗个人积分。');
    if (await ask('已核验模拟文件结果并同意启用，输入 ENABLE5  ') !== 'ENABLE5') return;
    await save(root,{...data,mode:'enabled'},rev);
    tell('已为当前配对启用正式任务，可随时选择 3 停用。');
    return;
  }
  tell('仅请求本地助理读取和调用权限，包括消息历史。授权完成后只允许一次“模拟文件验收”，不会自动执行。');
  if (await ask('同意绑定当前配对并授权一次测试，输入 TEST  ') !== 'TEST') return;
  tell('请使用自己在 WorkBuddy 开放平台创建的应用。登记的 OAuth 回调须与以下选项完全一致。');
  const redirects=addresses(root);
  tell('1  '+redirects[0]+'  由数茧中转转回本机\n2  '+redirects[1]+'  直接回本机');
  const choice = await ask('输入 1 或回车使用 HTTPS，输入 2 直接回本机  ');
  check(['','1','2'].includes(choice));
  const redirect = redirects[choice === '2' ? 1 : 0];
  const clientId = await ask('Client ID  ');
  const secret = await ask('Client Secret  ');
  check(/^[A-Za-z0-9_.-]{1,256}$/.test(clientId) && /^[!-~]{1,2048}$/.test(secret));
  const code = await consent(clientId,redirect);
  check(activePair(root) === pairId && revision(root) === initial);
  const data = await exchange({clientId,secret,pairId,mode:'test'}, {grant_type:'authorization_code',code,redirect_uri:redirect});
  await save(root,data,initial);
  tell('绑定成功。仅允许单次“模拟文件验收”。若此前已用完测试次数，重新授权不会重置。');
}
if (import.meta.main) {
  try {
    check(process.platform === 'win32' && process.stdin.isTTY && process.stdout.isTTY && process.argv.length === 2);
    const root = join(process.env.LOCALAPPDATA,'MuseOffice-Selfhost');
    await manageBuddy(root,hidden,console.log,(id,redirect) => consentListener(id,redirect, url => {
      console.log('请在此电脑的浏览器中打开 '+url+' ，5 分钟内完成授权。请勿关闭本窗口。');
    }));
  } catch {
    console.error('操作未完成。请核对工作台配对、应用权限、回调地址、网络和本机端口后重试。未确认的操作不会启用派单。');
    process.exitCode = 1;
  }
}
