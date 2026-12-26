import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isUtf8 } from 'node:buffer';

const limit = 16 * 1024;
const closed = (output, timedOut = false) => ({ code: null, output, timedOut, truncated: false });
const failed = () => closed('隔离环境不可用或初始化失败，已阻止执行。');
const cancelled = () => closed('操作已取消。');
function validate(files, argv, timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
      !Array.isArray(files) || files.length > 1024 || !Array.isArray(argv) ||
      !argv.length || argv.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9_.+-]{0,79}$/.test(argv[0]) ||
      !argv.every(x => typeof x === 'string' && !x.includes('\0') && Buffer.byteLength(x) <= 16384)) return false;
  const names = new Set();
  let bytes = 0;
  for (const f of files) {
    if (!f || typeof f.name !== 'string' || typeof f.content !== 'string' ||
        Buffer.byteLength(f.name) > 1024 || /[\\:\x00-\x1f\x7f]/.test(f.name) ||
        f.name.split('/').some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || Buffer.byteLength(p) > 255) ||
        names.has(f.name) || (bytes += Buffer.byteLength(f.content)) > 4 * 1024 * 1024) return false;
    names.add(f.name);
  }
  return true;
}

export async function runSandbox({files, argv, signal, timeoutMs = 30000}) {
  if (signal?.aborted) return cancelled();
  if (!validate(files, argv, timeoutMs)) return closed('项目路径、大小、参数或时间限制无效。');
  if (process.platform !== 'win32') return failed();
  const payload = Buffer.from(JSON.stringify({files: files.map(({name,content}) => ({name,content})), argv, timeoutMs}) + '\n');
  if (payload.length > 8 * 1024 * 1024) return closed('项目数据过大。');
  let child;
  try {
    // -c 仅含本地固定包装器，所有项目字节和命令参数只通过标准输入传入。
    const source = readFileSync(new URL('./sandbox.py', import.meta.url)).toString('base64');
    const { SystemRoot, USERPROFILE, LOCALAPPDATA } = process.env;
    const wsl = join(SystemRoot, 'System32', 'wsl.exe');
    child = spawn(wsl, ['-d', 'Ubuntu', '-u', 'nobody', '--cd', '/', '--exec', '/usr/bin/python3',
      '-I', '-S', '-c', "import base64;exec(base64.b64decode('" + source + "'))"], {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { SystemRoot, WINDIR: SystemRoot, USERPROFILE, LOCALAPPDATA, PATH: join(SystemRoot, 'System32') }
    });
  } catch { return failed(); }
  return new Promise(resolve => {
    let bytes = 0, bad = false, forced = false, fallback;
    const output = [];
    const cancel = () => {
      if (!child.stdin.destroyed) child.stdin.end();
      fallback ??= setTimeout(() => child.kill(), 4000);
    };
    // WSL 冷启动单独留时，实际命令时限由 Linux 监督进程计量。
    const deadline = setTimeout(() => { forced = true; cancel(); }, timeoutMs + 35000);
    child.stdin.on('error', () => {});
    child.stdout.on('error', () => { bad = true; cancel(); });
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 32768) { bad = true; cancel(); }
      else output.push(chunk);
    });
    child.once('error', () => { bad = true; cancel(); });
    child.once('close', code => {
      clearTimeout(deadline);
      clearTimeout(fallback);
      signal?.removeEventListener('abort', cancel);
      if (signal?.aborted) return resolve(cancelled());
      if (forced) return resolve(closed('隔离环境启动超时。', true));
      if (code !== 0 || bad) return resolve(failed());
      try {
        const r = JSON.parse(Buffer.concat(output).toString('utf8'));
        if (!(r.code === null || Number.isInteger(r.code)) || typeof r.output !== 'string' ||
            typeof r.timedOut !== 'boolean' || typeof r.truncated !== 'boolean') return resolve(failed());
        let data = Buffer.from(r.output, 'base64');
        if (data.length > limit || data.toString('base64') !== r.output) return resolve(failed());
        // 输出边界按字节计。截断到半个汉字时只保留完整前缀。
        if (r.truncated && !isUtf8(data)) {
          for (let i = 1; i <= 3; i++) {
            if (isUtf8(data.subarray(0, -i))) { data = data.subarray(0, -i); break; }
          }
        }
        let text = data.toString('utf8');
        if (Buffer.byteLength(text) > limit) {
          text = new TextDecoder().decode(Buffer.from(text).subarray(0, limit), {stream:true});
          r.truncated = true;
        }
        resolve({code: r.code, output: text, timedOut: r.timedOut, truncated: r.truncated});
      } catch { resolve(failed()); }
    });
    if (signal?.aborted) cancel();
    else {
      signal?.addEventListener('abort', cancel, { once: true });
      child.stdin.write(payload);
    }
  });
}
