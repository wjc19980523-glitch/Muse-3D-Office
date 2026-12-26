import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createStore, Refusal, requireThat } from './round.mjs';
import { resources } from './resources.mjs';

const assets = new Map([
  ['resources.html','text/html'],['resources.css','text/css'],['resources.js','text/javascript'],
  ['index.html', 'text/html'], ['app.js', 'text/javascript'],
  ['secure.mjs', 'text/javascript'], ['style.css', 'text/css'], ['office.css', 'text/css'],
  ['office.jpg','image/jpeg'], ...['office','space','room','crew','three'].map(n=>[n+'.js','text/javascript'])
]);
const phoneFiles=new Map([
  ['resources/iphone-sw.js','text/javascript'],['resources/iphone.webmanifest','application/manifest+json'],
  ['resources/iphone.svg','image/svg+xml'],['resources/iphone.png','image/png']
]);
const workerPaths = new Set(['resource-code', 'poll', 'approve', 'claim', 'finish', 'project', 'paths', 'reader', 'log', 'packet', 'stop', 'revoke']);
const browserPaths = new Set(['state', 'pair', 'submit', 'read', 'packet', 'ack', 'cancel', 'revoke']);
export const SOCKET_PATH = '/run/sj-office/relay.sock';
const hash = data => createHash('sha256').update(data).digest('base64url');
const digest = token => hash('dispatch-session:' + token);
const csrf = token => hash('dispatch-csrf:' + token);
const matches = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b)
  && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function workerVerifier(secret, verifier) {
  // 两种部署二选一。摘要也不允许用作 Bearer 凭证直接登录。
  if (secret !== undefined && verifier === undefined && typeof secret === 'string' &&
      /^[\w-]{32,128}$/.test(secret)) return hash('Bearer ' + secret);
  if (secret === undefined && typeof verifier === 'string' && /^[\w-]{43}$/.test(verifier) &&
      Buffer.from(verifier, 'base64url').toString('base64url') === verifier) return verifier;
  throw new Error('工作凭证格式错误');
}

function getCookie(header, name) {
  const found = (header || '').split(';').map(x => x.trim()).filter(x => x.startsWith(name + '='));
  if (found.length !== 1) return null;
  const token = found[0].slice(name.length + 1);
  return /^[a-zA-Z0-9_-]{43}$/.test(token) ? token : null;
}

async function readJSON(req, limit = 2048, maxFields = 6) {
  const h = req.headers;
  requireThat(!h['content-encoding'] && /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type']),
    415, '仅接收 UTF-8 JSON');
  requireThat(Number(h['content-length'] ?? '0') <= limit, 413, '请求超过大小限制');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    requireThat(size <= limit, 413, '请求超过大小限制');
    chunks.push(chunk);
  }
  let text, body;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    body = JSON.parse(text);
  } catch {
    throw new Refusal(400, 'JSON 格式错误');
  }
  requireThat(body && typeof body === 'object' && !Array.isArray(body));
  // 协议只允许平铺的 UUID、枚举、布尔量或 base64url，键和值均不含冒号。
  // 限定字段数并拒绝重复键，避免同一密文被多次解析或覆盖。
  const count = Object.keys(body).length;
  requireThat(count <= maxFields && text.split(':', maxFields + 2).length === count + 1 &&
    Object.values(body).every(x => typeof x === 'string' || typeof x === 'boolean'));
  return body;
}

function createLimiter(now) {
  const counters = new Map();
  let reset = now() + 60000;
  return (key, max) => {
    const t = now();
    if (t >= reset) { counters.clear(); reset = t + 60000; }
    const hits = counters.get(key) || 0;
    requireThat(hits < max && (hits || counters.size < 4096), 429, '请求频繁，请稍后再试');
    counters.set(key, hits + 1);
  };
}

const protection = {
  'Cache-Control': 'no-store, private',
  'Pragma': 'no-cache',
  'Content-Security-Policy': "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()'
};

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

// 生产入口仅接受回环或指定的 Unix 套接字，由反代重写 Host、X-Forwarded-Proto、X-Real-IP。
// local 仅供进程内无模型回环测试，不能由 HTTP 请求选择。
export function createRelay({ url, secret, verifier, dbPath, now = Date.now, local = false, unixOnly = false, metrics }) {
  const base = new URL(url);
  const prefix = base.pathname;
  if (base.search || base.hash || base.username || base.password ||
      !/^\/(?:[a-zA-Z0-9._~-]+\/)*$/.test(prefix) ||
      (local ? base.protocol !== 'http:' || base.hostname !== '127.0.0.1' : base.protocol !== 'https:')) {
    throw new Error('派单网址应为固定 HTTPS 地址并以 / 结尾，本地测试仅允许 HTTP 回环');
  }
  if (typeof unixOnly !== 'boolean' || (unixOnly && local)) throw new Error('监听模式无效');
  const expected = workerVerifier(secret, verifier);
  const cookieName = (local ? '' : '__Secure-') + 'dispatch_' + hash(base.href).slice(0, 12);
  const rate = createLimiter(now);
  let panel;
  const store = createStore(dbPath, now, (owner,notice,until)=>panel.task(owner,notice,until));
  panel=resources({store,dbPath,metrics,now,base,local,rate,getCookie,readJSON,json,tag:hash(base.href).slice(0,12)});
  store.sweep();
  async function handle(req, res) {
    for (const [header, value] of Object.entries(protection)) res.setHeader(header, value);
    const h = req.headers;
    const allowedTransport = unixOnly
      ? process.platform === 'linux' && req.socket.remoteAddress === undefined && server.address() === SOCKET_PATH
      : ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    requireThat(allowedTransport &&
      h.host?.toLowerCase() === base.host && (local || h['x-forwarded-proto'] === 'https'),
      403, '请从指定网址访问');
    const ip = !local && isIP(h['x-real-ip']) ? h['x-real-ip'] : req.socket.remoteAddress ?? 'unix';
    const get = req.method === 'GET';
    requireThat(!get || (!h['transfer-encoding'] && !Number(h['content-length'])), 400);
    if (get && prefix !== '/' && req.url === prefix.slice(0, -1)) {
      res.writeHead(308, { Location: prefix });
      return res.end();
    }
    requireThat(req.url.startsWith(prefix), 404, '地址无效');
    const relative = req.url.slice(prefix.length);
    const path = relative==='resources/'?'resources.html':relative||'index.html';
    if(path.startsWith('api/resources/'))return panel.handle(req,res,path.slice('api/resources/'.length),ip);
    if (path === 'api/pickup') {
      // 独立只读能力，忽略所有派单 Cookie，不创建或续期任何浏览器会话。
      requireThat(req.method === 'POST', 405, '请求方法无效');
      rate('pickup:' + ip, 48);
      rate('pickup-total', 240);
      requireThat(h.origin === base.origin && h['x-shujian-pickup'] === '1' &&
        (!h['sec-fetch-site'] || h['sec-fetch-site'] === 'same-origin'), 403, '无法读取资料');
      return json(res,200,store.pickup(await readJSON(req,256,3)));
    }
    // Only forward an ephemeral OAuth response to the fixed loopback listener.
    // The WorkBuddy app secret, access/refresh tokens and cookie remain on Windows.
    if (get && path.startsWith('workbuddy/callback?')) {
      res.setHeader('Referrer-Policy','no-referrer');
      rate('oauth:'+ip,15);
      const query=new URLSearchParams(path.slice(path.indexOf('?')+1));
      const state=query.get('state'),code=query.get('code');
      requireThat([...query].length===2 && typeof state==='string' && /^[A-Za-z0-9_-]{43}$/.test(state)
        && typeof code==='string' && /^[A-Za-z0-9._~-]{1,2048}$/.test(code),400,'授权未完成，请回到 Windows');
      res.writeHead(303,{Location:'http://127.0.0.1:26746/callback?'+new URLSearchParams({code,state})});
      return res.end();
    }
    if(path==='resources.html'||phoneFiles.has(path)){
      res.setHeader('Content-Security-Policy',protection['Content-Security-Policy']+"; manifest-src 'self'; worker-src 'self'");
    }
    if (assets.has(path)||phoneFiles.has(path)) {
      requireThat(get || req.method === 'HEAD', 405, '请求方法无效');
      rate('static:' + ip, 120);
      const mime = assets.get(path)??phoneFiles.get(path);
      const file = phoneFiles.has(path)?path.slice('resources/'.length):path;
      const data = readFileSync(new URL('./public/' + file, import.meta.url));
      res.writeHead(200, { 'Content-Type': mime.startsWith('image/') ? mime : mime + '; charset=utf-8', 'Content-Length': data.length });
      return res.end(get ? data : undefined);
    }
    if (path.startsWith('api/worker/')) {
      const action = path.slice('api/worker/'.length);
      requireThat(workerPaths.has(action), 404, '地址无效');
      requireThat(req.method === 'POST', 405, '请求方法无效');
      const auth = h.authorization ?? '';
      if (h.origin || h.cookie || h['sec-fetch-site'] ||
          !matches(hash(auth), expected) || !/^Bearer [\w-]{32,128}$/.test(auth)) {
        rate('denied:' + ip, 10);
        throw new Refusal(401, '工作端未获授权');
      }
      if(action==='resource-code'){
        rate('resource-issue',6);
        return json(res,200,panel.issue(await readJSON(req,512)));
      }
      rate('worker', 240);
      if (action === 'approve') rate('approve', 12);
      const limit = action === 'packet' ? 518 * 1024 : action === 'reader' ? 65 * 1024 : action === 'log' ? 17 * 1024 :
        action === 'project' ? 10 * 1024 : action === 'finish' ? 200 * 1024 : action === 'paths' ? 17 * 1024 : 2048;
      const result=store.worker(action, await readJSON(req,limit,action === 'packet' ? 7 : 6));
      if(action==='revoke')panel.binding();
      return json(res,200,result);
    }
    const action = path.slice(4);
    requireThat(path.startsWith('api/') && browserPaths.has(action), 404, '地址无效');
    requireThat(req.method === (action === 'state' ? 'GET' : 'POST'), 405, '请求方法无效');
    rate('browser:' + ip, 180);
    requireThat((get && !h.origin || h.origin === base.origin) &&
      (!h['sec-fetch-site'] || h['sec-fetch-site'] === 'same-origin' || get && h['sec-fetch-site'] === 'none'),
      403, '仅允许派单页面请求');
    const token = getCookie(h.cookie, cookieName);
    if (!get) {
      requireThat(token && matches(h['x-csrf'], csrf(token)), 403, '浏览器会话无效，请刷新页面');
      if (action === 'pair') rate('pair:' + ip, 16);
      if (action === 'packet') rate('packet:' + ip, 48);
    }
    const replacement = randomBytes(32).toString('base64url');
    const { renew, state, maxAge } = store.browser(action, get ? {} : await readJSON(req, action === 'submit' ? 66 * 1024 : 2048),
      token && digest(token), digest(replacement));
    if(action==='revoke')panel.binding();
    const active = renew ? replacement : token;
    if (renew) {
      res.setHeader('Set-Cookie', cookieName + '=' + active + '; Path=' + prefix +
        '; Max-Age=' + maxAge + '; HttpOnly; SameSite=Strict' + (local ? '' : '; Secure'));
    }
    return json(res, 200, { ...state, csrf: csrf(active) });
  }

  const server = createServer({
    maxHeaderSize: 8192, headersTimeout: 8000, requestTimeout: 12000, keepAliveTimeout: 4000,
    connectionsCheckingInterval: 2000
  }, (req, res) => {
    handle(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!req.complete || !req.readableEnded) {
        res.setHeader('Connection', 'close');
        req.resume();
      }
      if (error instanceof Refusal) return json(res, error.status, { error: error.message });
      json(res, 500, { error: '中转暂不可用，请稍后刷新' });
    });
  });
  server.maxConnections = 128;
  server.maxRequestsPerSocket = 200;
  const purge = setInterval(() => {
    try { panel.tick(); } catch { /* Monitoring must not interrupt the scheduled sweep. */ }
    try { store.sweep(); } catch { console.error('清理派单记录失败，请检查数据库权限和可用空间'); }
  }, 30000);
  purge.unref();
  server.once('close', () => { clearInterval(purge); panel.close(); store.close(); });
  return server;
}
