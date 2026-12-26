// Linux 容器入口。--network none，仅通过固定 Unix 套接字接受反向代理流量。
import { constants, openSync, closeSync, fstatSync, lstatSync, readFileSync, chmodSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { createRelay, SOCKET_PATH } from './server.mjs';

function configuration() {
  if (process.platform !== 'linux') throw new Error();
  const uid = process.getuid(), gid = process.getgid();
  if (!uid || !gid) throw new Error();
  const state = lstatSync('/var/lib/sj-office');
  if (!state.isDirectory() || state.uid !== uid || (state.mode & 0o7777) !== 0o700) throw new Error();
  const sockets = lstatSync('/run/sj-office');
  // 只有本进程的独立 UID 能在此目录创建、重命名或删除文件。
  if (!sockets.isDirectory() || sockets.uid !== uid || (sockets.mode & 0o022)) throw new Error();
  const fd = openSync('/etc/sj-office/config.json', constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4096 || info.uid !== 0 ||
        info.gid !== gid || (info.mode & 0o7777) !== 0o640) throw new Error();
    const config = JSON.parse(readFileSync(fd, 'utf8'));
    if (Object.keys(config).sort().join(',') !== 'url,verifier' ||
        typeof config.verifier !== 'string' || typeof config.url !== 'string' ||
        !config.url.endsWith('/')) throw new Error();
    return config;
  } finally {
    closeSync(fd);
  }
}

async function removeStaleSocket() {
  const prior = lstatSync(SOCKET_PATH, { throwIfNoEntry: false });
  if (!prior) return;
  if (!prior.isSocket() || prior.uid !== process.getuid()) throw new Error();
  // 仅在确认没有其他实例监听时移除自己的残留套接字。
  const code = await new Promise(resolve => {
    const probe = createConnection({ path: SOCKET_PATH });
    probe.once('connect', () => { probe.destroy(); resolve('live'); });
    probe.once('error', error => resolve(error.code));
    probe.setTimeout(1500, () => { probe.destroy(); resolve('timeout'); });
  });
  if (code === 'ENOENT') return;
  if (code !== 'ECONNREFUSED') throw new Error();
  const current = lstatSync(SOCKET_PATH, { throwIfNoEntry: false });
  if (!current) return;
  if (!current.isSocket() || current.uid !== process.getuid() ||
      current.dev !== prior.dev || current.ino !== prior.ino) throw new Error();
  unlinkSync(SOCKET_PATH);
}

function fail() {
  // 解析异常可能包含配置原文，禁止直接输出。
  console.error('派单容器启动或运行失败，请检查配置、身份、挂载权限和套接字状态。');
  process.exit(1);
}

try {
  process.umask(0o077);
  const { url, verifier } = configuration();
  await removeStaleSocket();
  const server = createRelay({ url, verifier, unixOnly: true, dbPath: '/var/lib/sj-office/dispatch.sqlite' });
  server.on('error', fail);
  server.listen(SOCKET_PATH, () => {
    try {
      const socket = lstatSync(SOCKET_PATH);
      if (!socket.isSocket() || socket.uid !== process.getuid() || server.address() !== SOCKET_PATH) fail();
      chmodSync(SOCKET_PATH, 0o660);
    } catch { fail(); }
  });
  const shutdown = () => server.close();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
} catch { fail(); }
