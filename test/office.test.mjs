import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRelay } from '../relay/server.mjs';
import { Scene, Box3 } from '../relay/public/three.js';
import { makeRoom } from '../relay/public/room.js';
import { makeAgent } from '../relay/public/crew.js';

// 仅读取打包资源。合成主机名只放在请求头中，连接目标固定为回环地址。
async function office(t) {
  const origin = 'https://office.example.test', prefix = '/demo/';
  const server = createRelay({ url: origin + prefix, dbPath: ':memory:',
    secret: randomBytes(32).toString('base64url') });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (file, body, session) => new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port: server.address().port, path: prefix + file,
      agent: false, method: body ? 'POST' : 'GET',
      headers: { Host: new URL(origin).host, 'X-Forwarded-Proto': 'https',
        ...(body && { Origin: origin, 'Content-Type': 'application/json', ...session }) }
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('本地回环超时')));
    req.end(JSON.stringify(body));
  });
}

test('办公室在子路径下自托管模块、样式及回退图片，原样返回且保留同源限制', async t => {
  const get = await office(t);
  const page = await get('');
  assert.equal(page.code, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'self';/);
  assert.match(page.headers['content-security-policy'], /img-src 'self';/);
  for (const file of ['office.css', 'office.jpg', 'office.js', 'space.js', 'room.js', 'crew.js', 'three.js']) {
    const {code, headers, bytes} = await get(file);
    assert.equal(code, 200, file);
    const mime = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'image/jpeg';
    assert.equal(headers['content-type'].split(';')[0], mime, file);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.ok(bytes.length && bytes.equals(await readFile(new URL('../relay/public/' + file, import.meta.url))), file);
  }
  assert.equal((await get('server.mjs')).code, 404);
});

test('访客持有有效会话及 CSRF 也不能在配对前读写任务', async t => {
  const send = await office(t);
  const state = await send('api/state');
  assert.equal(state.code, 200);
  const info = JSON.parse(state.bytes);
  assert.equal(info.phase, 'new');
  for (const field of ['jobs', 'detail', 'pairId']) assert.ok(!(field in info));
  const session = { Cookie: state.headers['set-cookie'][0].split(';')[0], 'X-CSRF': info.csrf };
  const id = randomUUID();
  for (const action of ['read', 'ack', 'cancel', 'submit']) {
    const body = action === 'submit' ? { id, pairId: randomUUID(), box: randomBytes(48).toString('base64url') } : { id };
    const reply = await send('api/' + action, body, session);
    assert.equal(reply.code, 403, action);
    assert.deepEqual(Object.keys(JSON.parse(reply.bytes)), ['error']);
  }
});

test('无 WebGL 环境下可独立隐藏两面墙，人物在切换工作状态时保持有限的空间范围', () => {
  const scene = new Scene(), {walls} = makeRoom(scene);
  assert.equal(new Set(walls).size, 2);
  for (const wall of walls) {
    assert.equal(wall.parent, scene);
    assert.ok(!new Box3().setFromObject(wall).isEmpty());
    wall.visible = false;
  }
  let visible = 0;
  scene.traverseVisible(o => {
    if (!o.isMesh) return;
    visible++;
    for (const attr of Object.values(o.geometry.attributes)) assert.ok(attr.array.every(Number.isFinite));
  });
  assert.ok(visible > 0, '隐藏墙面不应移除地板与家具');
  for (const id of ['muse', 'codex']) {
    const {root, update} = makeAgent(id);
    let time = 0;
    for (const mode of ['idle', 'work', 'hold', 'done', 'offline', 'work']) {
      for (let i = 0; i < 30; i++) update(time += 1 / 30, mode);
      const bounds = new Box3().setFromObject(root);
      assert.ok(!bounds.isEmpty() && [...bounds.min, ...bounds.max].every(Number.isFinite), id + ' ' + mode);
    }
  }
});
