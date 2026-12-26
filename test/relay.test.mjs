// 合成密钥、合成时钟、本机临时回环和独立 SQLite，不读取本机用户数据或调用 CLI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { createECDH, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRelay } from '../relay/server.mjs';
import { makeKeys, connect } from '../relay/public/secure.mjs';

const DAY = 86400000, origin = 'https://dispatch.example.test', prefix = '/check/path/';
const key = () => createECDH('prime256v1').generateKeys('base64url');
const box = (n = 48) => randomBytes(n).toString('base64url');
const uuid = randomUUID;
const many = (n, fn) => Promise.all(Array.from({ length: n }, fn));
function ok(reply) {
  assert.equal(reply.status, 200, reply.data?.error ?? '请求未成功');
  return reply.data;
}
function reject(reply, status) {
  if (status) assert.equal(reply.status, status);
  else assert.ok(reply.status >= 400 && reply.status < 429, '应拒绝该请求');
  assert.deepEqual(Object.keys(reply.data), ['error']);
}

async function setup(t, { persistent = false, verifier = false, workerKey = key(), unixOnly = false, seed } = {}) {
  let time = Date.UTC(2026, 0, 1), server;
  const pairId = uuid();
  const secret = box(32), auth = 'Bearer ' + secret;
  const hash = createHash('sha256').update(auth).digest('base64url');
  const dir = persistent ? mkdtempSync(join(tmpdir(), '正式派单 独立回归-')) : '';
  const dbPath = persistent ? join(dir, 'test.sqlite') : ':memory:';
  function inspect(query) {
    assert.ok(persistent);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { return db.prepare(query).all(); } finally { db.close(); }
  }
  if (seed) {
    assert.ok(persistent);
    const db = new DatabaseSync(dbPath);
    try { seed(db, { workerKey, pairId, time }); } finally { db.close(); }
  }
  async function close() {
    if (!server?.listening) return;
    const done = once(server, 'close');
    server.close();
    await done;
  }
  async function restart() {
    await close();
    server = createRelay({ url: origin + prefix, dbPath, now: () => time, unixOnly,
      ...(verifier ? { verifier: hash } : { secret }) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(async () => {
    await close();
    if (dir) {
      unlinkSync(dbPath);
      unlinkSync(join(dir,'iphone-state.json'));
      rmdirSync(join(dir,'iphone'));
      rmdirSync(dir);
    }
  });
  await restart();
  function send(path, payload, headers = {}) {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const reqHeaders = { Host: new URL(origin).host, 'X-Forwarded-Proto': 'https', 'X-Real-IP': '192.0.2.5',
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers };
    for (const k of Object.keys(reqHeaders)) if (reqHeaders[k] == null) delete reqHeaders[k];
    return new Promise((resolve, fail) => {
      const req = request({ host: '127.0.0.1', port: server.address().port, agent: false, headers: reqHeaders,
        path: path.startsWith('/') ? path : prefix + path, method: data === undefined ? 'GET' : 'POST' }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', s => { text += s; });
        res.on('error', fail);
        res.on('end', () => {
          if (text.includes(secret) || text.includes(hash)) return fail(new Error('响应包含工作凭据'));
          let json;
          try { if (res.headers['content-type']?.includes('application/json')) json = JSON.parse(text); }
          catch { return fail(new Error('响应格式错误')); }
          resolve({ status: res.statusCode, data: json, text, headers: res.headers });
        });
      });
      req.on('error', fail);
      req.setTimeout(5000, () => req.destroy(new Error('回环请求超时')));
      req.end(data);
    });
  }
  function browser() {
    const session = {};
    async function raw(action, data, extra = {}) {
      const res = await send('api/' + action, data, { Cookie: session.cookie,
        ...(data === undefined ? {} : { 'X-CSRF': session.csrf, Origin: origin }), ...extra });
      if (res.status === 200) {
        assert.match(res.headers['cache-control'], /no-store/);
        const changed = res.headers['set-cookie']?.[0];
        if (changed) session.cookie = changed.split(';')[0];
        session.csrf = res.data.csrf;
        assert.ok(session.csrf && session.cookie);
      }
      return res;
    }
    const post = async (action, data) => ok(await raw(action, data));
    return { session, raw, post, state: () => post('state') };
  }
  const raw = (action, body = {}, extra = {}) => send('api/worker/' + action,
    { workerKey, ...body }, { Authorization: auth, ...extra });
  const work = async (action, body) => {
    const reply = ok(await raw(action, body));
    assert.equal(typeof reply.paired, 'boolean');
    assert.ok(Array.isArray(reply.pending));
    return reply;
  };
  const poll = (ready = true) => work('poll', { ready });
  const b = browser();
  const pair = async (clientKey = key()) => {
    await poll();
    assert.equal((await b.state()).workerKey, workerKey);
    assert.equal((await b.post('pair', { pairId, clientKey })).phase, 'pending');
    const approval = await work('approve', { pairId, clientKey });
    assert.equal(approval.paired, true);
    const state = await b.state();
    assert.equal(state.phase, 'paired');
    assert.equal(state.pairId, pairId);
    assert.equal(state.workerKey, workerKey);
    return state;
  };
  const submit = async (id = uuid(), data = box()) => {
    await b.post('submit', { id, box: data, pairId });
    return id;
  };
  const claim = () => work('claim', { pairId });
  const finish = (id, status = 'done', result = box()) => work('finish', { id, pairId, status, result });
  return { workerKey, pairId, raw, work, poll, b, browser, pair, submit, claim, finish, send, restart, inspect,
    verifierAsToken: 'Bearer ' + hash, get now() { return time; }, tick(ms) { time += ms; } };
}

async function occupied(r, visitor, presence, online = true) {
  const state = await visitor.state();
  const token = visitor.session.cookie.split('=')[1];
  const csrf = createHash('sha256').update('dispatch-csrf:' + token).digest('base64url');
  assert.deepEqual(state, { phase: 'occupied', online, presence, csrf });
  assert.notEqual(csrf, r.b.session.csrf);
  return state;
}

test('协作 HTTP　单主单逐阶段交接，访客看不到成员授权、主单、阶段或额度', async t => {
  const r = await setup(t, {persistent:true}), visitor = r.browser();
  const pairId = r.pairId, id = uuid(), crew = 'ready,ready,ready,ready';
  const heartbeat = {ready:true, workbuddy:'ready', crew};
  const packet = {pairId, id, target:'teamplus', box:box()};
  const step = stage => r.work('poll', {...heartbeat, stage:id+'|'+stage});
  const dispatch = (gpt, gemini, codex, workbuddy) => occupied(r, visitor,
    {muse:'dispatching',gpt,gemini,codex,workbuddy});
  await r.pair();
  await r.work('poll', heartbeat);
  const submitted = await r.b.post('submit', packet);
  for (const name of ['gpt','gemini','team','teamplus']) assert.equal(submitted[name],'ready');
  assert.equal(submitted.jobs.length,1);
  assert.equal(submitted.jobs[0].target,'teamplus');
  assert.ok(!Object.hasOwn(submitted.jobs[0],'stage'));
  await dispatch('queued','queued','queued','queued');
  reject(await visitor.raw('read',{id}),403);
  reject(await visitor.raw('submit', packet),403);
  reject(await r.raw('poll',{...heartbeat,stage:id+'|gpt'}),409);
  assert.equal((await r.claim()).claim,undefined);
  const claimed = await r.work('claim',{pairId,crew});
  assert.equal(claimed.runningId,id);
  assert.deepEqual(claimed.claim,{id,box:packet.box,target:'teamplus',createdAt:new Date(r.now).toISOString()});
  await dispatch('running','queued','queued','queued');
  assert.equal((await r.b.post('read',{id})).detail.stage,'gpt');
  assert.equal((await step('gemini')).activeCount,1);
  await dispatch('idle','running','queued','queued');
  await r.restart();
  assert.equal((await r.work('claim',{pairId,crew})).runningId,id);
  assert.equal((await r.b.state()).jobs[0].stage,'gemini');
  assert.equal((await step('gemini')).runningId,id);
  reject(await r.raw('poll',{...heartbeat,stage:id+'|gpt'}),409);
  reject(await r.raw('poll',{...heartbeat,stage:uuid()+'|codex'}),409);
  for (const stage of ['codex',id+'|other',id+'|gpt|codex',id+'|Gemini',true]) {
    reject(await r.raw('poll',{...heartbeat,stage}),400);
  }
  assert.equal((await r.b.post('read',{id})).detail.stage,'gemini');
  await step('codex');
  await dispatch('idle','idle','running','queued');
  await step('workbuddy');
  await dispatch('idle','idle','idle','running');
  assert.equal((await r.b.state()).jobs[0].stage,'workbuddy');
  const result=box();
  await r.finish(id,'done',result);
  reject(await r.raw('poll',{...heartbeat,stage:id+'|workbuddy'}),409);
  const detail=(await r.b.post('read',{id})).detail;
  assert.equal(detail.result,result); assert.equal(detail.box,packet.box);
  assert.ok(!Object.hasOwn(detail,'stage'));
  const ack = await r.b.post('ack',{id});
  const reply=await r.work('poll',heartbeat);
  assert.equal(reply.activeCount,0);
  assert.deepEqual(reply.acknowledged,[{id,ackAt:ack.jobs[0].ackAt}]);
  assert.equal(r.inspect('SELECT count(*) AS n FROM jobs')[0].n,1);
  assert.equal(r.inspect('SELECT count(*) AS n FROM used_ids')[0].n,1);
  await occupied(r,visitor,{muse:'paired',codex:'idle',workbuddy:'idle',gpt:'idle',gemini:'idle'});
  await r.poll();
  await occupied(r,visitor,{muse:'paired',codex:'idle',workbuddy:'offline'});
});

test('访客 HTTP 白名单仅含公开状态和各自的 CSRF，配对前后进入的访客一致', async t => {
  const r = await setup(t), before = r.browser(), after = r.browser();
  const absent = { muse: 'unpaired', codex: 'offline', workbuddy: 'offline' };
  const anonymous = await before.state();
  assert.deepEqual(anonymous.presence, absent);
  await r.pair();
  const poll = (ready, workbuddy) => r.work('poll', { ready, workbuddy });
  await poll(true, 'test');
  const both = { muse: 'paired', codex: 'idle', workbuddy: 'idle' };
  const first = await occupied(r, before, both), second = await occupied(r, after, both);
  assert.equal(first.csrf, anonymous.csrf);
  assert.notEqual(first.csrf, second.csrf);
  assert.equal((await r.b.state()).workbuddy, 'test');
  await poll(true, 'ready');
  assert.equal((await r.b.state()).workbuddy, 'ready');
  assert.deepEqual(await after.state(), second);
  r.tick(20000);
  await occupied(r, after, { ...absent, muse: 'paired' }, false);
  await poll(false, 'setup');
  const paused = await occupied(r, after, { muse: 'paired', codex: 'paused', workbuddy: 'paused' });
  await poll(false, 'paused');
  assert.deepEqual(await after.state(), paused);
  await r.b.post('revoke', { pairId: r.pairId });
  const cleared = await after.state();
  assert.equal(cleared.phase, 'new');
  assert.deepEqual(cleared.presence, absent);
});

test('访客知道任务号和配对号也不能代发、取阅、取消、确认或撤销，结果和路径始终私有', async t => {
  const r = await setup(t), guest = r.browser(), clientKey = key(), pairId = r.pairId;
  await r.pair(clientKey);
  await r.work('poll', { ready: true, workbuddy: 'ready' });
  const idle = await occupied(r, guest, { muse: 'paired', codex: 'idle', workbuddy: 'idle' });
  const id = uuid(), payload = box(), result = box(), pathBox = box();
  const ticket = { pairId, id, box: payload, target: 'workbuddy' };
  const dispatching = { muse: 'dispatching', codex: 'idle', workbuddy: 'queued' };
  const denied = async (action, body, status = 403) => {
    const reply = await guest.raw(action, body);
    reject(reply, status);
    for (const value of [clientKey, pairId, r.workerKey, r.b.session.csrf, id, payload, result, pathBox]) {
      assert.ok(!reply.text.includes(value), '错误响应不得回显私有字段');
    }
    return reply.data;
  };
  await r.b.post('submit', ticket);
  await occupied(r, guest, dispatching);
  await denied('pair', { pairId: uuid(), clientKey: key() }, 409);
  await denied('submit', ticket);
  await denied('submit', { ...ticket, id: uuid() });
  await denied('submit', { pairId, id: uuid(), box: box() });
  await denied('cancel', { id });
  await denied('revoke', { pairId });
  assert.deepEqual(await denied('read', { id }), await denied('read', { id: uuid() }));
  reject(await guest.raw('cancel', { id }, { 'X-CSRF': r.b.session.csrf }), 403);
  reject(await r.b.raw('cancel', { id }, { 'X-CSRF': guest.session.csrf }), 403);
  assert.equal((await r.claim()).claim.id, id);
  await occupied(r, guest, { ...dispatching, workbuddy: 'running' });
  await r.finish(id, 'done', result);
  assert.deepEqual(await guest.state(), idle);
  await r.work('paths', { pairId, id, pathBox });
  await denied('read', { id });
  await denied('ack', { id });
  const detail = (await r.b.post('read', { id })).detail;
  assert.equal(detail.box, payload);
  assert.equal(detail.result, result);
  assert.equal(detail.pathBox, pathBox);
  assert.ok(!detail.ackAt);
  const ack = await r.b.post('ack', { id });
  assert.equal(ack.jobs.length, 1);
  assert.ok(ack.jobs[0].ackAt);
  assert.deepEqual(await guest.state(), idle);
  await occupied(r, r.browser(), idle.presence);
});

test('正式入口仅开放四个静态文件，反代路径和 HTTPS 来源验证', async t => {
  const r = await setup(t);
  for (const file of ['', 'index.html', 'app.js', 'secure.mjs', 'style.css']) {
    const res = await r.send(file);
    assert.equal(res.status, 200, file);
    assert.ok(res.text.length);
    assert.match(res.headers['content-security-policy'], /frame-ancestors 'none'/);
  }
  for (const p of ['server.mjs', 'container.mjs', 'round.mjs', 'api/state?token=123', '/api/state']) reject(await r.send(p));
  reject(await r.send('api/state', undefined, { Host: 'other.test' }), 403);
  reject(await r.send('api/state', undefined, { 'X-Forwarded-Proto': 'http' }), 403);
  const unix = await setup(t, { unixOnly: true });
  reject(await unix.send('api/state'), 403);
});

test('工作凭证只认原值，拒绝摘要直传、浏览器上下文和未授权请求', async t => {
  const r = await setup(t, { verifier: true });
  for (const headers of [{ Authorization: null }, { Authorization: r.verifierAsToken },
    { Authorization: 'Bearer ' + box(32) }, { Origin: origin }, { Cookie: 'a=b' }, { 'Sec-Fetch-Site': 'same-origin' }]) {
    reject(await r.raw('poll', { ready: true }, headers), 401);
  }
  assert.equal((await r.poll()).paired, false);
  reject(await r.raw('poll', { ready: 'true' }), 400);
  reject(await r.raw('poll', { ready: true, command: 'extra' }), 400);
  reject(await r.raw('start'), 404);
});

test('空库或超过 30 天的撤销可以安全重传，不得撤销其他工作端的配对', async t => {
  const r = await setup(t);
  assert.equal((await r.work('stop')).paired, false);
  assert.equal((await r.work('revoke')).paired, false);
  await r.pair();
  reject(await r.raw('revoke', { workerKey: key() }), 409);
  assert.equal((await r.poll()).paired, true);
  r.tick(30 * DAY + 1);
  assert.equal((await r.work('revoke')).paired, false);
  assert.equal((await r.b.state()).phase, 'new');
});

test('新 Cookie、CSRF、跨站和请求体限制，错误响应不含状态', async t => {
  const r = await setup(t);
  await r.poll();
  const res = await r.b.raw('state');
  const cookie = res.headers['set-cookie'][0];
  assert.match(cookie, /^__Secure-dispatch_/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=' + prefix]) assert.ok(cookie.includes('; ' + flag));
  const p = { pairId: r.pairId, clientKey: key() };
  for (const extra of [{ Origin: null }, { Origin: 'https://other.test' }, { Cookie: null }, { 'X-CSRF': 'wrong' },
    { 'X-CSRF': null }, { 'Sec-Fetch-Site': 'cross-site' }]) reject(await r.b.raw('pair', p, extra), 403);
  for (const invalid of ['[1]', '{', '{"x":null}', { ...p, nested: {} }, { ...p, extra: 'extra' },
    JSON.stringify(p).replace('{', '{"pairId":"duplicate",')]) reject(await r.b.raw('pair', invalid), 400);
  reject(await r.b.raw('pair', p, { 'Content-Type': 'text/plain' }), 415);
  reject(await r.b.raw('pair', { ...p, x: 'x'.repeat(4096) }), 413);
  assert.deepEqual((await r.poll()).pending, []);
});

test('拒绝非规范 P-256 公钥、短键、错误格式 UUID 和非本机心跳', async t => {
  const r = await setup(t);
  const invalid = ['', 'x'.repeat(87), box(33), Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url')];
  for (const workerKey of invalid) reject(await r.raw('poll', { workerKey, ready: true }), 400);
  await r.poll();
  await r.b.state();
  for (const clientKey of [...invalid, r.workerKey]) reject(await r.b.raw('pair', { pairId: r.pairId, clientKey }), 400);
  reject(await r.b.raw('pair', { pairId: 'invalid', clientKey: key() }), 400);
  const other = key();
  reject(await r.raw('poll', { workerKey: other, ready: true }), 409);
  await r.b.post('pair', { pairId: r.pairId, clientKey: key() });
  r.tick(20_000);
  reject(await r.raw('poll', { workerKey: other, ready: true }), 409);
  r.tick(5 * 60_000);
  assert.equal((await r.work('poll', { workerKey: other, ready: true })).pending.length, 0);
  assert.equal((await r.b.state()).workerKey, other);
});

test('离线拒绝配对，申请 5 分钟过期，限定 12 个候选并限制频率', async t => {
  const r = await setup(t);
  await r.b.state();
  const p = { pairId: r.pairId, clientKey: key() };
  reject(await r.b.raw('pair', p), 409);
  await r.poll(false);
  const pending = await r.b.post('pair', p);
  assert.equal(Date.parse(pending.expiresAt), r.now + 300000);
  for (let i = 0; i < 11; ++i) {
    const b = r.browser();
    await b.state();
    await b.post('pair', { pairId: uuid(), clientKey: key() });
  }
  const extra = r.browser();
  await extra.state();
  reject(await extra.raw('pair', { pairId: uuid(), clientKey: key() }), 429);
  assert.equal((await r.poll()).pending.length, 12);
  r.tick(300000);
  assert.equal((await r.poll()).pending.length, 0);
  reject(await r.raw('approve', p), 403);
  assert.equal((await r.b.state()).phase, 'new');
});

test('配对只绑定指定公钥与请求，批准后并发 GET 轮换一次并保持固定 30 天', async t => {
  const r = await setup(t);
  await r.poll();
  const other = r.browser();
  await r.b.state(); await other.state();
  const old = { ...r.b.session };
  const p = { pairId: r.pairId, clientKey: key() }, q = { pairId: uuid(), clientKey: key() };
  await r.b.post('pair', p); await other.post('pair', q);
  assert.equal((await r.poll()).pending.length, 2);
  reject(await r.raw('approve', { ...p, clientKey: q.clientKey }), 403);
  const approved = await r.work('approve', p);
  assert.equal(approved.clientKey, p.clientKey);
  assert.deepEqual(approved.pending, []);
  reject(await r.raw('approve', q), 403);
  const until = r.now + 30 * DAY;
  assert.equal(Date.parse(approved.expiresAt), until);
  r.tick(2000);
  const replies = await many(2, () => r.b.raw('state'));
  assert.deepEqual(replies.map(x => x.status).sort(), [200, 409]);
  assert.ok(!replies.find(x => x.status === 409).headers['set-cookie']);
  assert.ok(replies.find(x => x.status === 200).headers['set-cookie'][0].includes('Max-Age=2591998'));
  assert.ok(old.cookie !== r.b.session.cookie && old.csrf !== r.b.session.csrf);
  reject(await r.send('api/revoke', { pairId: r.pairId }, { Cookie: old.cookie, 'X-CSRF': old.csrf, Origin: origin }), 403);
  assert.equal((await other.state()).phase, 'occupied');
  assert.equal(Date.parse((await r.work('approve', p)).expiresAt), until);
  r.tick(until - r.now - 1);
  assert.equal((await r.b.state()).phase, 'paired');
  reject(await r.raw('poll', { workerKey: key(), ready: true }), 409);
  r.tick(1);
  const expired = await r.b.state();
  assert.equal(expired.phase, 'new');
  assert.ok(!expired.jobs && !expired.pairId);
  assert.equal((await r.poll()).paired, false);
});

test('双端 Web Crypto 互通，密文仅交付原浏览器及原工作端，回执幂等', async t => {
  const worker = await makeKeys(), browser = await makeKeys();
  const r = await setup(t, { workerKey: worker.publicKey, verifier: true });
  await r.pair(browser.publicKey);
  const args = [worker.publicKey, browser.publicKey, r.pairId];
  const sender = await connect(browser.privateKey, ...args), receiver = await connect(worker.privateKey, ...args, 'worker');
  assert.ok(sender.code === receiver.code);
  const id = uuid(), clear = { text: '离线模拟的中文任务', parent: '', at: r.now };
  const requestBox = await sender.seal('request', id, clear);
  await r.submit(id, requestBox);
  const claimed = await r.claim();
  assert.equal(claimed.runningId, id);
  assert.equal(claimed.claim.id, id);
  assert.deepEqual(await receiver.open('request', id, claimed.claim.box), clear);
  const message = { text: '合成结果', proof: '仅用于离线测试', files: ['短文.txt'] };
  const result = await receiver.seal('result', id, message);
  assert.equal((await r.finish(id, 'done', result)).confirmed, id);
  const state = await r.b.state();
  assert.ok(!state.detail && !state.jobs[0].box && !state.jobs[0].result && !state.jobs[0].ackAt);
  const read = await r.b.post('read', { id });
  assert.equal(read.detail.box, requestBox);
  assert.deepEqual(await sender.open('result', id, read.detail.result), message);
  const ack = (await r.b.post('ack', { id })).jobs[0].ackAt;
  r.tick(1200);
  assert.equal((await r.b.post('ack', { id })).jobs[0].ackAt, ack);
  const other = r.browser();
  const visitor = await other.state();
  assert.equal(visitor.phase, 'occupied');
  assert.ok(!visitor.jobs && !visitor.detail && !visitor.pairId);
  for (const name of ['read','ack','cancel']) reject(await other.raw(name, { id }), 403);
  reject(await other.raw('revoke', { pairId: r.pairId }), 403);
  reject(await other.raw('submit', { pairId: r.pairId, id, box: requestBox }), 403);
});

test('密文长度边界、无效字段与空结果校验', async t => {
  const r = await setup(t);
  await r.pair();
  for (const x of [box(29), box(49153), 'x'.repeat(41), '*'.repeat(40), '', true]) {
    reject(await r.b.raw('submit', { pairId: r.pairId, id: uuid(), box: x }), 400);
  }
  reject(await r.b.raw('submit', { pairId: r.pairId, id: uuid(), box: box(), text: '无效附加值' }), 400);
  reject(await r.b.raw('submit', { pairId: uuid(), id: uuid(), box: box() }), 403);
  const first = await r.submit(uuid(), box(30));
  const second = await r.submit(uuid(), box(49152));
  assert.equal((await r.claim()).claim.box.length, 40);
  const packet = { pairId: r.pairId, id: first, status: 'done' };
  for (const result of ['', box(29), box(147457), 'x'.repeat(41)]) reject(await r.raw('finish', { ...packet, result }), 400);
  reject(await r.raw('finish', { ...packet, result: box(157000) }), 413);
  await r.finish(first, 'done', box(147456));
  assert.equal((await r.b.post('read', { id: first })).detail.result.length, 196608);
  assert.equal((await r.claim()).claim.box.length, 65536);
  await r.finish(second, 'failed', '');
  assert.equal((await r.b.post('read', { id: second })).detail.status, 'failed');
  assert.ok((await r.b.post('ack', { id: second })).jobs[0].ackAt);
});

test('并发提交、并发领取、进程重启和结果重传只产生一次领取', async t => {
  const r = await setup(t, { persistent: true });
  await r.pair();
  const p = { id: uuid(), pairId: r.pairId, box: box() };
  const responses = await many(8, () => r.b.post('submit', p));
  assert.ok(responses.every(x => x.jobs.length === 1 && x.jobs[0].id === p.id));
  reject(await r.b.raw('submit', { ...p, box: box() }), 409);
  reject(await r.raw('claim', { pairId: uuid() }), 403);
  const claims = await many(8, () => r.claim());
  assert.equal(claims.filter(x => !!x.claim).length, 1);
  assert.ok(claims.every(x => x.runningId === p.id));
  await r.restart();
  assert.equal((await r.poll()).runningId, p.id);
  assert.ok(!(await r.claim()).claim);
  reject(await r.b.raw('cancel', { id: p.id }), 409);
  const result = box();
  await r.finish(p.id, 'done', result);
  const completed = (await r.b.state()).jobs[0].completedAt;
  r.tick(1000);
  await r.restart();
  assert.equal((await r.finish(p.id, 'done', result)).confirmed, p.id);
  reject(await r.raw('finish', { id: p.id, pairId: r.pairId, status: 'done', result: box() }), 409);
  reject(await r.raw('finish', { id: p.id, pairId: r.pairId, status: 'failed', result: '' }), 409);
  assert.equal((await r.b.post('submit', p)).jobs[0].completedAt, completed);
  assert.ok(!(await r.claim()).claim);
  t.diagnostic('8 次并发提交、8 次并发领取、2 次重启，领取总数为 1。');
});

test('队列五条含运行中，按提交顺序领取，取消仅影响排队项', async t => {
  const r = await setup(t);
  await r.pair();
  const ids = [];
  for (let i = 0; i < 5; ++i) ids.push(await r.submit());
  assert.equal((await r.b.state()).ready, false);
  const packet = { pairId: r.pairId, id: uuid(), box: box() };
  reject(await r.b.raw('submit', packet), 409);
  assert.equal((await r.claim()).claim.id, ids[0]);
  reject(await r.b.raw('submit', packet), 409);
  await r.b.post('cancel', { id: ids[1] });
  reject(await r.b.raw('ack', { id: ids[1] }), 409);
  assert.equal((await r.b.state()).ready, true);
  await r.b.post('submit', packet);
  await r.finish(ids[0]);
  for (const id of [...ids.slice(2), packet.id]) {
    assert.equal((await r.claim()).claim.id, id);
    assert.ok(!(await r.claim()).claim);
    await r.finish(id);
  }
  assert.ok(!(await r.claim()).claim);
});

test('并发取消与领取只有一种结果，重传原始提交不复活取消单', async t => {
  const r = await setup(t);
  await r.pair();
  for (let i = 0; i < 6; ++i) {
    const packet = { pairId: r.pairId, id: uuid(), box: box() };
    const { id } = packet;
    await r.b.post('submit', packet);
    const cancel = () => r.b.raw('cancel', { id });
    const [reply, taken] = i % 2
      ? await Promise.all([cancel(), r.claim()])
      : (await Promise.all([r.claim(), cancel()])).reverse();
    const repeated = (await r.b.post('submit', packet)).jobs[0];
    assert.equal(repeated.id, id);
    assert.ok(!(await r.claim()).claim);
    if (taken.claim) {
      reject(reply, 409);
      assert.equal(taken.runningId, id);
      assert.equal(repeated.status, 'running');
      await r.finish(id);
    } else {
      ok(reply);
      assert.equal(repeated.status, 'cancelled');
    }
  }
});

test('心跳离线或预检未就绪时允许查原单，禁止新单和领取', async t => {
  const r = await setup(t);
  await r.pair();
  const p = { id: uuid(), pairId: r.pairId, box: box() };
  await r.b.post('submit', p);
  for (const mode of ['offline', 'not ready']) {
    if (mode === 'offline') r.tick(20_000);
    else await r.poll(false);
    const state = await r.b.post('submit', p);
    assert.equal(state.ready, false);
    assert.equal(state.online, mode === 'not ready');
    assert.equal(state.jobs[0].id, p.id);
    reject(await r.b.raw('submit', { ...p, id: uuid() }), 409);
    reject(await r.raw('claim', { pairId: r.pairId }), 409);
  }
  await r.poll();
  assert.equal((await r.claim()).claim.id, p.id);
});

test('12 分钟看门狗标记待核对，拒绝迟到覆盖，下一单仍可处理', async t => {
  const r = await setup(t);
  await r.pair();
  const id = await r.submit(), next = await r.submit();
  await r.claim();
  r.tick(720000 - 1);
  assert.equal((await r.poll()).runningId, id);
  r.tick(1);
  assert.equal((await r.poll()).runningId, undefined);
  assert.equal((await r.b.post('read', { id })).detail.status, 'uncertain');
  reject(await r.raw('finish', { id, pairId: r.pairId, status: 'done', result: box() }), 409);
  assert.equal((await r.finish(id, 'uncertain', '')).confirmed, id);
  await r.b.post('ack', { id });
  assert.equal((await r.claim()).claim.id, next);
});

test('停止取消排队、运行中待核对，恢复心跳不会恢复旧任务', async t => {
  const r = await setup(t);
  await r.pair();
  const id = await r.submit();
  await r.submit();
  await r.claim();
  assert.ok((await r.work('stop')).paired);
  const s = await r.b.state();
  assert.equal(s.online, false);
  assert.deepEqual(s.jobs.map(x => x.status), ['cancelled', 'uncertain']);
  assert.equal(s.jobs[1].id, id);
  await r.poll();
  assert.ok(!(await r.claim()).claim);
});

for (const side of ['browser', 'worker']) {
  test('并发轮询时撤销授权并清空密文，旧申请和任务不复活 · ' + side, async t => {
    const r = await setup(t);
    const clientKey = key();
    await r.pair(clientKey);
    const id = await r.submit();
    await r.submit();
    await r.claim();
    await Promise.all([many(5, () => r.poll()), side === 'browser'
      ? r.b.post('revoke', { pairId: r.pairId }) : r.work('revoke')]);
    const s = await r.b.state();
    assert.equal(s.phase, 'new');
    assert.ok(!s.jobs && !s.detail);
    assert.equal((await r.poll()).paired, false);
    reject(await r.raw('approve', { pairId: r.pairId, clientKey }), 403);
    reject(await r.raw('finish', { id, status: 'done', result: box(), pairId: r.pairId }), 403);
    reject(await r.raw('claim', { pairId: r.pairId }), 403);
    reject(await r.b.raw('pair', { pairId: r.pairId, clientKey }), 409);
    const next = { pairId: uuid(), clientKey: key() };
    await r.b.post('pair', next);
    await r.work('approve', next);
    assert.deepEqual((await r.b.state()).jobs, []);
    reject(await r.b.raw('read', { id }), 404);
    reject(await r.b.raw('submit', { pairId: r.pairId, id, box: box() }), 403);
  });
}

test('仅列最近 50 条，24 小时按各自提交时间清除详情且迟到重传不能再次执行', async t => {
  const r = await setup(t);
  await r.pair();
  const data = box(), id = await r.submit(uuid(), data);
  await r.claim(); await r.finish(id);
  r.tick(1000);
  const list = [];
  for (let i = 0; i < 50; ++i) {
    const next = await r.submit();
    list.unshift(next);
    await r.b.post('cancel', { id: next });
  }
  assert.deepEqual((await r.b.state()).jobs.map(x => x.id), list);
  r.tick(DAY - 1001);
  assert.equal((await r.b.post('read', { id })).detail.box, data);
  r.tick(1);
  await r.poll();
  reject(await r.b.raw('read', { id }), 404);
  reject(await r.b.raw('submit', { pairId: r.pairId, id, box: data }), 410);
  assert.equal((await r.b.state()).jobs.length, 50);
  r.tick(1000);
  assert.deepEqual((await r.b.state()).jobs, []);
  assert.ok(!(await r.claim()).claim);
});

test('轮询只为当前配对提供任务计数、已读时间和待补路径，列表有上限且按时间倒序', async t => {
  const r = await setup(t);
  const fresh = await r.poll();
  for (const k of ['activeCount', 'acknowledged', 'missingPaths']) assert.ok(!(k in fresh));
  await r.pair();
  assert.equal((await r.poll()).activeCount, 0);
  const read = [], missing = [];
  for (let i = 0; i < 102; ++i) {
    r.tick(1000);
    if (i % 10 === 0) await r.poll();
    const id = await r.submit();
    await r.claim();
    const status = i === 100 ? 'failed' : i === 101 ? 'uncertain' : 'done';
    await r.finish(id, status);
    await r.b.post('ack', { id });
    read.unshift({ id, ackAt: new Date(r.now).toISOString() });
    if (status === 'done') missing.unshift(id);
  }
  const id = await r.submit();
  await r.submit();
  assert.equal((await r.poll()).activeCount, 2);
  assert.equal((await r.claim()).claim.id, id);
  const state = await r.poll(false);
  assert.equal(state.activeCount, 2);
  assert.equal(state.runningId, id);
  assert.deepEqual(state.acknowledged, read.slice(0, 100));
  assert.deepEqual(state.missingPaths, missing.slice(0, 50));
  await r.work('paths', { pairId: r.pairId, id: missing[0], pathBox: box() });
  assert.deepEqual((await r.poll()).missingPaths, missing.slice(1, 51));
  assert.equal((await r.b.state()).acknowledged, undefined);
});

test('补充路径只能用于原配对完成单，严格限制字段、密文格式和长度', async t => {
  const r = await setup(t);
  const packet = { pairId: r.pairId, id: uuid(), pathBox: box() };
  await r.poll();
  reject(await r.raw('paths', packet), 403);
  await r.pair();
  reject(await r.raw('paths', packet), 404);
  await r.submit(packet.id);
  reject(await r.raw('paths', packet), 409);
  await r.claim();
  reject(await r.raw('paths', packet), 409);
  await r.finish(packet.id);
  reject(await r.raw('paths', packet, { Authorization: null }), 401);
  reject(await r.raw('paths', { ...packet, workerKey: key() }), 409);
  reject(await r.raw('paths', { ...packet, pairId: uuid() }), 403);
  reject(await r.raw('paths', { ...packet, id: 'bad' }), 400);
  reject(await r.raw('paths', { ...packet, extra: 'x' }), 400);
  reject(await r.b.raw('paths', packet), 404);
  for (const pathBox of [true, '', box(29), 'x'.repeat(41), '*'.repeat(40), box(12289)]) {
    reject(await r.raw('paths', { ...packet, pathBox }), 400);
  }
  reject(await r.raw('paths', { ...packet, pathBox: box(13500) }), 413);
  for (const status of ['failed', 'uncertain', 'cancelled']) {
    const id = await r.submit();
    if (status === 'cancelled') await r.b.post('cancel', { id });
    else { await r.claim(); await r.finish(id, status); }
    reject(await r.raw('paths', { ...packet, id }), 409);
  }
  assert.deepEqual((await r.poll()).missingPaths, [packet.id]);
  for (const size of [30, 12288]) {
    const id = size === 30 ? packet.id : await r.submit();
    if (id !== packet.id) { await r.claim(); await r.finish(id); }
    const pathBox = box(size);
    assert.equal((await r.work('paths', { ...packet, id, pathBox })).pathsConfirmed, id);
    assert.equal((await r.b.post('read', { id })).detail.pathBox, pathBox);
  }
});

test('相同附加密文可并发重传，冲突被拒绝，重启后保留结果与原确认时间', async t => {
  const r = await setup(t, { persistent: true });
  await r.pair();
  const id = await r.submit(), result = box(), pathBox = box(128);
  await r.claim();
  await r.finish(id, 'done', result);
  const before = await r.b.post('ack', { id });
  const original = (await r.b.post('read', { id })).detail;
  const snapshot = r.inspect('SELECT * FROM jobs');
  assert.ok(!('hasPaths' in before.jobs[0]) && !('hasPaths' in original) && !('pathBox' in original));
  r.tick(1234);
  const data = { pairId: r.pairId, id, pathBox };
  const replies = await many(6, () => r.work('paths', data));
  assert.ok(replies.every(reply => reply.pathsConfirmed === id && !reply.pathBox));
  await r.restart();
  reject(await r.raw('paths', { ...data, pathBox: box() }), 409);
  assert.equal((await r.work('paths', data)).pathsConfirmed, id);
  await r.finish(id, 'done', result);
  const updated = await r.b.post('read', { id });
  assert.deepEqual(updated.detail, { ...original, hasPaths: true, pathBox });
  assert.deepEqual(updated.jobs[0], { ...before.jobs[0], hasPaths: true });
  assert.deepEqual(r.inspect('SELECT * FROM jobs'), snapshot);
  const p = await r.poll();
  assert.deepEqual(p.missingPaths, []);
  assert.deepEqual(p.acknowledged, [{ id, ackAt: original.ackAt }]);
  assert.equal(p.activeCount, 0);
  assert.ok(!JSON.stringify(await r.b.state()).includes(pathBox));
  const other = r.browser();
  await other.state();
  reject(await other.raw('read', { id }), 403);
});

test('原任务过期或撤销时同步删除附加密文，重新配对不继承任何原单统计', async t => {
  const r = await setup(t, { persistent: true });
  await r.pair();
  const attach = async () => {
    const id = await r.submit();
    await r.claim(); await r.finish(id);
    await r.b.post('ack', { id });
    await r.work('paths', { pairId: r.pairId, id, pathBox: box() });
    return id;
  };
  const first = await attach();
  r.tick(1000);
  const second = await attach();
  r.tick(DAY - 1000);
  assert.deepEqual((await r.poll()).acknowledged.map(j => j.id), [second]);
  assert.deepEqual(r.inspect('SELECT id FROM job_paths').map(j => j.id), [second]);
  reject(await r.raw('paths', { pairId: r.pairId, id: first, pathBox: box() }), 404);
  await r.b.post('revoke', { pairId: r.pairId });
  assert.deepEqual(r.inspect('SELECT * FROM job_paths'), []);
  await r.poll();
  const next = { pairId: uuid(), clientKey: key() };
  await r.b.post('pair', next);
  await r.work('approve', next);
  assert.deepEqual((await r.b.state()).jobs, []);
  const p = await r.poll();
  assert.deepEqual(p.acknowledged, []);
  assert.deepEqual(p.missingPaths, []);
  assert.equal(p.activeCount, 0);
  reject(await r.raw('paths', { pairId: next.pairId, id: second, pathBox: box() }), 404);
});

test('旧库原位增加附表，保留原授权、密文、已读状态和运行中任务', async t => {
  const token = box(32), hash = data => createHash('sha256').update(data).digest('base64url');
  const digest = hash('dispatch-session:' + token), clientKey = key();
  const done = uuid(), running = uuid(), saved = box();
  function seed(db, { workerKey, pairId, time }) {
    const until = time + 25 * DAY;
    db.exec(`
      CREATE TABLE dispatch(k INTEGER PRIMARY KEY CHECK(k=1),data TEXT NOT NULL);
      CREATE TABLE visitors(digest TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE used_ids(id TEXT PRIMARY KEY);
      CREATE TABLE jobs(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, grant_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','running','done','failed','uncertain','cancelled')),
        created INTEGER NOT NULL,started INTEGER,ended INTEGER,acked INTEGER,box TEXT NOT NULL,result TEXT);
    `);
    db.prepare('INSERT INTO dispatch VALUES(1,?)').run(JSON.stringify({
      workerKey, keyUntil: until, seen: time, ready: true, pending: [],
      owner: { pairId, clientKey, until, digest, rotate: false }
    }));
    db.prepare('INSERT INTO visitors VALUES(?,?)').run(digest, until);
    const insert = db.prepare('INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?,?)');
    insert.run(1, done, pairId, 'done', time-5000, time-4000, time-3000, time-2000, box(), saved);
    insert.run(2, running, pairId, 'running', time-1000, time-500, null, null, box(), null);
    db.exec('INSERT INTO used_ids SELECT id FROM jobs');
  }
  const r = await setup(t, { persistent: true, seed });
  r.b.session.cookie = '__Secure-dispatch_' + hash(origin + prefix).slice(0,12) + '=' + token;
  const state = await r.b.state();
  assert.equal(state.phase, 'paired');
  assert.equal(state.pairId, r.pairId);
  assert.equal(state.expiresAt, new Date(r.now + 25 * DAY).toISOString());
  assert.deepEqual(state.jobs.map(j => j.id), [running, done]);
  const snapshot = r.inspect('SELECT * FROM jobs ORDER BY seq');
  const p = await r.poll();
  assert.deepEqual(p.missingPaths, [done]);
  assert.deepEqual(p.acknowledged, [{ id: done, ackAt: new Date(r.now - 2000).toISOString() }]);
  assert.equal(p.activeCount, 1);
  assert.equal(p.runningId, running);
  assert.ok(!(await r.claim()).claim);
  const pathBox = box();
  await r.work('paths', { id: done, pairId: r.pairId, pathBox });
  await r.restart();
  const { detail } = await r.b.post('read', { id: done });
  assert.equal(detail.result, saved);
  assert.equal(detail.pathBox, pathBox);
  assert.deepEqual(r.inspect('SELECT * FROM jobs ORDER BY seq'), snapshot);
  assert.equal((await r.poll()).runningId, running);
});

test('v4.2 真实 HTTP 接口传递开发能力及加密里程碑，恢复中转后不重领，结束后删除临时进度',async t=>{
 const r=await setup(t,{persistent:true});
 await r.pair();
 const crew='ready,ready,ready,ready,v38',info={ready:true,crew,workbuddy:'ready',projects:'v42'};
 reject(await r.raw('poll',{...info,projects:42}));
 await r.work('poll',info);
 assert.equal((await r.b.state()).projects,42);
 const id=await r.submit();
 assert.equal((await r.work('claim',{pairId:r.pairId,crew})).claim.id,id);
 const progressBox=box(4096),data={pairId:r.pairId,id,progressBox};
 reject(await r.raw('project',data,{Authorization:'Bearer '+box(32)}),401);
 reject(await r.raw('project',{...data,progressBox:box(7000)}));
 reject(await r.raw('project',{...data,title:'明文标题'}));
 reject(await r.raw('project',{...data,id:uuid()}));
 assert.equal((await r.work('project',data)).projectConfirmed,id);
 assert.equal((await r.b.state()).jobs[0].projectBox,progressBox);
 assert.equal(JSON.stringify(await r.browser().state()).includes(progressBox),false);
 await r.restart();
 r.tick(20*60000);
 assert.equal((await r.work('poll',info)).runningId,id);
 assert.equal((await r.b.state()).jobs[0].projectBox,progressBox);
 assert.equal((await r.work('project',data)).projectConfirmed,id);
 await r.finish(id);
 reject(await r.raw('project',data),409);
 assert.equal(r.inspect('SELECT * FROM project_runs').length,0);
 assert.equal((await r.b.state()).jobs[0].projectBox,undefined);
 await r.poll();
 assert.equal((await r.b.state()).projects,undefined);
});

test('v4.2 退出与中断超时立即清掉仅在运行时需要的进度密文，原任务和防重记录仍在',async t=>{
 const r=await setup(t,{persistent:true});
 await r.pair();
 const crew='ready,ready,ready,ready,v38',info={ready:true,crew,workbuddy:'ready',projects:'v42'};
 for(const stop of [true,false]){
   await r.work('poll',info);
   const id=await r.submit();
   await r.work('claim',{pairId:r.pairId,crew});
   await r.work('project',{pairId:r.pairId,id,progressBox:box()});
   assert.equal(r.inspect('SELECT count(*) AS n FROM project_runs')[0].n,1);
   if(stop)await r.work('stop');
   else {r.tick(46*60000);await r.work('poll',info)}
   assert.equal((await r.b.state()).jobs.find(j=>j.id===id).status,'uncertain');
   assert.equal(r.inspect('SELECT count(*) AS n FROM project_runs')[0].n,0);
   assert.ok(r.inspect('SELECT id FROM used_ids').some(row=>row.id===id));
 }
});
