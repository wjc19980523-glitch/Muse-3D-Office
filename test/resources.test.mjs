// 独立内存数据库、合成主机指标和时钟。HTTP 只监听并连接本机随机回环端口。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { once } from 'node:events';
import { createRelay } from '../relay/server.mjs';

const origin = 'https://panel.example.test', prefix = '/dispatch/';
const hour = 3600000, MiB = 1024 ** 2;
const limits = { dataBytes: 100 * MiB, diskPct: 80, memAvailable: 500 * MiB };
const sizes = { files: '2', bytes: '3', backupFiles: '0', backupBytes: '0' };
const cleanup = { confirm: 'expired-only' };
const key = () => createECDH('prime256v1').generateKeys('base64url');
const opaque = () => randomBytes(48).toString('base64url');
const cookie = r => r.headers['set-cookie'][0].split(';')[0];
function ok(r) {
  assert.equal(r.status, 200, r.data?.error);
  return r.data;
}
function denied(r, ...statuses) {
  assert.ok((statuses.length ? statuses : [403, 429]).includes(r.status), '意外响应 ' + r.status);
  assert.deepEqual(Object.keys(r.data), ['error']);
}
function keys(obj, fields) {
  assert.deepEqual(Object.keys(obj).sort(), fields.split(' ').sort());
}

async function setup(t, paired = true) {
  const secret = opaque(), workerKey = key(), clientKey = key(), pairId = randomUUID();
  const host = { cpuPct: 12, memTotal: 2048 * MiB, memAvailable: 900 * MiB,
    diskTotal: 40000 * MiB, diskAvailable: 20000 * MiB, diskPct: 50 };
  const relay = { cpuPct: 1, cpuLimit: 0.5, memUsed: 39 * MiB, memLimit: 160 * MiB, dataBytes: MiB };
  let time = Date.UTC(2026, 0, 1), server, muse, csrf;
  async function close() {
    if (!server?.listening) return;
    const done = once(server, 'close');
    server.close();
    await done;
  }
  async function start() {
    await close();
    server = createRelay({ url: origin + prefix, secret, dbPath: ':memory:', now: () => time,
      metrics: () => ({ host: { ...host }, relay: { ...relay } }) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(close);
  await start();
  async function send(path, data, extra = {}) {
    const headers = { host: new URL(origin).host, 'x-forwarded-proto': 'https', 'x-real-ip': '192.0.2.9',
      ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...extra };
    for (const k in headers) if (headers[k] == null) delete headers[k];
    const req = request({ host: '127.0.0.1', port: server.address().port, agent: false, headers,
      method: data === undefined ? 'GET' : 'POST', path: prefix + 'api/' + path });
    const response = once(req, 'response');
    req.setTimeout(5000, () => req.destroy(new Error('回环超时')));
    req.end(JSON.stringify(data));
    const [res] = await response;
    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) text += chunk;
    assert.match(res.headers['cache-control'], /no-store/);
    assert.ok(!text.includes(secret));
    return { status: res.statusCode, headers: res.headers, data: JSON.parse(text) };
  }
  const work = (action, data = {}, headers) => send('worker/' + action, { workerKey, ...data },
    { authorization: 'Bearer ' + secret, ...headers });
  const issue = (data, headers) => work('resource-code', { ...sizes, ...data }, headers);
  const panel = (action, cookie, data, extra) => send('resources/' + action, data, {
    cookie, 'x-resource-panel': '1', ...(data === undefined ? {} : { origin }), ...extra });
  const login = (code, headers) => panel('login', null, { code }, headers);
  async function owner() {
    const r = await login(ok(await issue()).code);
    ok(r);
    return cookie(r);
  }
  async function browser(action = 'state', data) {
    const r = await send(action, data, { cookie: muse, origin, 'x-csrf': csrf });
    if (r.headers['set-cookie']) muse = cookie(r);
    if (r.status === 200) csrf = r.data.csrf;
    return r;
  }
  const poll = () => work('poll', { ready: true, workbuddy: 'ready' });
  async function pair(id = pairId) {
    ok(await poll());
    ok(await browser());
    ok(await browser('pair', { pairId: id, clientKey }));
    ok(await work('approve', { pairId: id, clientKey }));
    assert.equal(ok(await browser()).phase, 'paired');
  }
  if (paired) await pair();
  return { host, relay, pairId, workerKey, clientKey, send, work, issue, panel, login, owner, browser, poll, pair, start,
    get muse() { return muse; }, get now() { return time; }, tick(ms) { time += ms; } };
}

test('iPhone · 只有本人会话可订阅或停用，注销不取消通知，撤销配对后清除',async t=>{
  const f=await setup(t),owner=await f.owner();
  const body={token:opaque(),p256dh:key(),auth:randomBytes(16).toString('base64url')};
  for(const op of ['subscribe','unsubscribe','push-test']){
    for(const who of [f.muse,null]) denied(await f.panel(op,who,op==='subscribe'?body:{}),403);
    denied(await f.panel(op,owner,{}, {origin:'https://other.example'}),403);
  }
  const state=ok(await f.panel('subscribe',owner,body)).push;
  keys(state,'enabled available publicKey updatedAt last');
  assert.equal(state.enabled,true);assert.equal(state.last.state,'queued');
  assert.ok(!JSON.stringify(state).includes(body.token));
  denied(await f.panel('subscribe',owner,{...body,token:opaque()}),409);
  ok(await f.panel('logout',owner,{}));
  const current=await f.owner();
  assert.equal(ok(await f.panel('status',current)).push.enabled,true);
  ok(await f.panel('push-receipt',null,{ack:'0'.repeat(32)}));
  assert.equal(ok(await f.panel('status',current)).push.last.state,'queued');
  assert.equal(ok(await f.panel('unsubscribe',current,{})).push.enabled,false);
  ok(await f.panel('subscribe',current,body));
  ok(await f.work('revoke'));await f.pair(randomUUID());
  const fresh=await f.owner();
  assert.equal(ok(await f.panel('status',fresh)).push.enabled,false);
  denied(await f.panel('push-test',current,{}),403);
});

test('资源码仅限已获批的原工作端，拒绝浏览器头、统计格式错误或夹带路径', async t => {
  const f = await setup(t, false);
  ok(await f.poll());
  denied(await f.issue(), 403, 409);
  await f.pair();
  for (const headers of [{ authorization: null }, { authorization: 'Bearer ' + opaque() },
    { origin }, { cookie: f.muse }, { 'sec-fetch-site': 'same-origin' }]) {
    denied(await f.issue({}, headers), 401, 403);
  }
  denied(await f.issue({ workerKey: key() }), 403, 409);
  f.tick(60000);
  for (const data of [{ files: 2 }, { bytes: '-1' }, { backupFiles: '1.5' }, { backupBytes: '1e4' },
    { files: undefined }, { name: 'PRIVATE_FIXTURE.txt' }]) denied(await f.issue(data), 400);
  f.tick(60000);
  const issued = ok(await f.issue());
  keys(issued, 'code expiresAt');
  assert.equal(typeof issued.code, 'string');
  assert.match(issued.code, /^\d{12}$/);
  assert.equal(issued.expiresAt, f.now + 180000);
});

test('待配对和已批准但原浏览器尚未轮换 Cookie 时不能签发资源码', async t => {
  const f = await setup(t, false), request = { pairId: f.pairId, clientKey: f.clientKey };
  ok(await f.poll());
  ok(await f.browser());
  ok(await f.browser('pair', request));
  denied(await f.issue(), 403, 409);
  ok(await f.work('approve', request));
  denied(await f.issue(), 403, 409);
  assert.equal(ok(await f.browser()).phase, 'paired');
  ok(await f.issue());
});

test('访客、配对 Muse 与面板会话相互隔离，写入需同源 JSON 和面板请求头', async t => {
  const f = await setup(t);
  const visitor = await f.send('state');
  keys(ok(visitor), 'phase presence online csrf');
  for (const token of [null, cookie(visitor), f.muse]) {
    denied(await f.panel('status', token));
    denied(await f.panel('cleanup', token, cleanup));
  }
  const { code } = ok(await f.issue());
  for (const headers of [{ origin: null }, { origin: 'https://other.example.test' }, { 'x-resource-panel': null }])
    denied(await f.login(code, headers));
  denied(await f.login(code, { 'content-type': 'text/plain' }), 403, 415);
  const result = await f.login(code);
  ok(result);
  const owner = cookie(result), header = result.headers['set-cookie'][0];
  for (const flag of [/HttpOnly/i, /SameSite=Strict/i, /;\s*Secure\b/i, /Max-Age=28800/i]) assert.match(header, flag);
  assert.ok(header.includes('Path=' + prefix + 'api/resources/;'));
  assert.notEqual(owner.split('=')[0], f.muse.split('=')[0]);
  keys(ok(await f.send('state', undefined, { cookie: owner })), 'phase presence online csrf');
  denied(await f.panel('status', owner, undefined, { 'x-resource-panel': '0' }));
  denied(await f.panel('status', owner, undefined, { 'sec-fetch-site': 'cross-site' }));
  denied(await f.panel('status', owner + '; ' + owner));
  denied(await f.panel('status', owner, {}), 405);
  denied(await f.panel('cleanup', owner), 405);
  denied(await f.panel('unknown', owner), 404);
  denied(await f.panel('cleanup', owner, cleanup, { origin: null }));
  denied(await f.panel('cleanup', owner, cleanup, { 'x-resource-panel': null }));
  denied(await f.panel('cleanup', owner, { confirm: 'all' }), 400, 403);
  denied(await f.panel('cleanup', owner, { ...cleanup, path: 'PRIVATE_FIXTURE' }), 400);
  denied(await f.panel('logout', owner, {}, { origin: 'https://other.example.test' }));
  assert.deepEqual(ok(await f.panel('status', owner)), result.data);
  assert.deepEqual(ok(await f.panel('logout', owner, {})), { ok: true });
  denied(await f.panel('status', owner));
  assert.equal(ok(await f.browser()).phase, 'paired');
});

test('同一资源码连续八次错误后作废，频繁尝试受限，重新发码可恢复', async t => {
  const f = await setup(t), { code } = ok(await f.issue());
  const wrong = (code[0] === '0' ? '1' : '0') + code.slice(1);
  for (let i = 0; i < 8; i++) denied(await f.login(wrong), 403);
  denied(await f.login(code), 403);
  denied(await f.login(code), 403);
  denied(await f.login(code), 429);
  f.tick(60000);
  await f.owner();
});

test('资源码并发登录仅一次成功，8 小时会话不因访问续期', async t => {
  const f = await setup(t), { code } = ok(await f.issue());
  const replies = await Promise.all([f.login(code), f.login(code)]);
  assert.equal(replies.filter(r => r.status === 200).length, 1);
  denied(replies.find(r => r.status !== 200));
  const result = replies.find(r => r.status === 200), owner = cookie(result);
  assert.equal(result.data.expiresAt, f.now + 8 * hour);
  f.tick(8 * hour - 1);
  assert.equal(ok(await f.panel('status', owner)).expiresAt, f.now + 1);
  f.tick(1);
  denied(await f.panel('status', owner));
  denied(await f.panel('cleanup', owner, cleanup));
});

test('三分钟过期码失效，撤销后即使同一台机器重新配对也无法再用原码和会话', async t => {
  const f = await setup(t), first = ok(await f.issue());
  f.tick(180000);
  denied(await f.login(first.code));
  ok(await f.poll());
  const owner = await f.owner();
  f.host.diskPct = 81;
  assert.ok(ok(await f.panel('cleanup', owner, cleanup)).lastAlert);
  f.host.diskPct = 50;
  const fresh = ok(await f.issue());
  ok(await f.work('revoke'));
  const nextPair = randomUUID();
  await f.pair(nextPair);
  denied(await f.login(fresh.code));
  denied(await f.panel('status', owner));
  const next = await f.owner();
  const clean = ok(await f.panel('status', next));
  assert.equal(clean.lastAlert, null);
  assert.equal(clean.cleanup, null);
  // 重建完全相同的模拟配对号和工作端公钥，排除因身份不同而被拒绝。
  await f.start();
  await f.pair(nextPair);
  denied(await f.panel('status', next));
});

test('状态仅含聚合字段，数据、磁盘、可用内存分别在边界触发告警', async t => {
  const f = await setup(t), issued = ok(await f.issue()), login = await f.login(issued.code);
  const state = ok(login), owner = cookie(login);
  keys(state, 'at expiresAt host relay limits alerts lastAlert windows cleanup push');
  keys(state.relay, 'cpuPct cpuLimit memUsed memLimit dataBytes taskCount activeCount dbBytes freeBytes cipherBytes');
  assert.equal(state.at, f.now);
  assert.deepEqual(state.host, f.host);
  for (const [k, v] of Object.entries(f.relay)) assert.equal(state.relay[k], v);
  assert.deepEqual(state.limits, limits);
  assert.deepEqual(state.alerts, []);
  assert.equal(state.lastAlert, null);
  assert.deepEqual(state.windows, { at: f.now, files: 2, bytes: 3, backupFiles: 0, backupBytes: 0 });
  assert.equal(state.cleanup, null);
  assert.ok(state.relay.dbBytes > 0 && state.relay.freeBytes >= 0);
  assert.ok(state.relay.freeBytes <= state.relay.dbBytes);
  for (const field of ['taskCount', 'activeCount', 'cipherBytes']) assert.equal(state.relay[field], 0);
  for (const sensitive of [f.workerKey, f.clientKey, f.pairId, issued.code, owner.split('=')[1]]) {
    assert.ok(!JSON.stringify(state).includes(sensitive));
  }
  const alerts = async (dataBytes, diskPct, memAvailable) => {
    f.relay.dataBytes = dataBytes;
    Object.assign(f.host, { diskPct, diskAvailable: f.host.diskTotal * (100 - diskPct) / 100, memAvailable });
    return ok(await f.panel('status', owner)).alerts;
  };
  const { dataBytes: d, diskPct: p, memAvailable: m } = limits;
  assert.deepEqual(await alerts(d - 1, p - 1, m), []);
  const singles = [];
  for (const args of [[d, p - 1, m], [d - 1, p, m], [d - 1, p - 1, m - 1]]) {
    const warnings = await alerts(...args);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /\p{Script=Han}/u);
    singles.push(warnings[0]);
  }
  assert.equal(new Set(singles).size, 3);
  const combined = await alerts(d, p, m - 1);
  assert.deepEqual([...combined].sort(), singles.sort());
  const at = f.now;
  f.tick(1500);
  assert.deepEqual(await alerts(d - 1, p - 1, m), []);
  assert.deepEqual(ok(await f.panel('status', owner)).lastAlert, { at, alerts: combined });
  Object.assign(f.host, { memAvailable: -1, diskPct: NaN, path: 'PRIVATE_FIXTURE' });
  Object.assign(f.relay, { dataBytes: Infinity, privateField: 'PRIVATE_FIXTURE' });
  const missing = ok(await f.panel('status', owner));
  assert.deepEqual([missing.host.memAvailable, missing.host.diskPct, missing.relay.dataBytes], [null, null, null]);
  assert.equal(JSON.stringify(missing).includes('PRIVATE_FIXTURE'), false);
  assert.equal(missing.alerts.length, 1);
  assert.match(missing.alerts[0], /不可用|不完整/);
});

test('排队或执行期间禁止清理，资源面板从不返回任务编号、授权和密文', async t => {
  const f = await setup(t), owner = await f.owner();
  const job = { pairId: f.pairId, id: randomUUID(), box: opaque(), target: 'workbuddy' };
  ok(await f.browser('submit', job));
  for (const phase of ['queued', 'running']) {
    if (phase === 'running') assert.equal(ok(await f.work('claim', { pairId: f.pairId })).claim.id, job.id);
    denied(await f.panel('cleanup', owner, cleanup), 409);
    const status = ok(await f.panel('status', owner));
    assert.equal(status.cleanup, null);
    assert.equal(status.relay.taskCount, 1);
    assert.equal(status.relay.activeCount, 1);
    assert.equal(status.relay.cipherBytes, job.box.length);
    for (const field of Object.values(job)) assert.ok(!JSON.stringify(status).includes(field));
    assert.equal(ok(await f.browser('read', { id: job.id })).detail.status, phase);
  }
});

test('清理只删除已满 24 小时的原单、附加路径和过期访客，保留配对、去重和有效单的已读', async t => {
  const f = await setup(t), pairId = f.pairId;
  async function done() {
    const id = randomUUID(), box = opaque(), result = opaque(), pathBox = opaque();
    ok(await f.browser('submit', { id, pairId, box }));
    assert.equal(ok(await f.work('claim', { pairId })).claim.id, id);
    ok(await f.work('finish', { id, pairId, status: 'done', result }));
    ok(await f.work('paths', { id, pairId, pathBox }));
    ok(await f.browser('ack', { id }));
    return ok(await f.browser('read', { id })).detail;
  }
  const old = await done();
  f.tick(23 * hour);
  ok(await f.poll());
  const valid = await done(), owner = await f.owner();
  const guest = await f.send('state');
  assert.equal(ok(guest).phase, 'occupied');
  const bytes = j => j.box.length + j.result.length + j.pathBox.length;
  const before = ok(await f.panel('status', owner));
  assert.equal(before.relay.cipherBytes, bytes(old) + bytes(valid));
  assert.equal(before.relay.taskCount, 2);
  f.tick(hour);
  const after = ok(await f.panel('cleanup', owner, cleanup));
  assert.deepEqual(after.cleanup, { at: f.now, jobs: 1, sessions: 1, bytes: bytes(old) });
  assert.equal(after.relay.taskCount, 1);
  assert.equal(after.relay.activeCount, 0);
  assert.equal(after.relay.cipherBytes, bytes(valid));
  for (const j of [old, valid]) for (const value of [j.id, j.box, j.result, j.pathBox])
    assert.ok(!JSON.stringify(after).includes(value));
  assert.deepEqual(ok(await f.panel('status', owner)).cleanup, after.cleanup);
  const activePair = ok(await f.poll());
  assert.equal(activePair.pairId, pairId);
  assert.deepEqual(activePair.acknowledged, [{ id: valid.id, ackAt: valid.ackAt }]);
  assert.deepEqual(ok(await f.browser('read', { id: valid.id })).detail, valid);
  denied(await f.browser('read', { id: old.id }), 404);
  denied(await f.browser('submit', { id: old.id, pairId, box: old.box }), 410);
  const again = ok(await f.panel('cleanup', owner, cleanup));
  assert.deepEqual(again.cleanup, { at: f.now, jobs: 0, sessions: 0, bytes: 0 });
});
