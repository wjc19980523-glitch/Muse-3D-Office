# Trusted WSL bridge. Project data is never passed to a host command line or filesystem.
import base64
import json
import os
import select
import subprocess
import time

LIMIT = 16 * 1024
READY = b"project-ready\n"

# This bootstrap only runs after bwrap has established the private namespaces and mounts.
INNER = r'''
import ctypes as c
import json, os, re, resource, sys

if os.getuid() != 65534 or os.getgid() != 65534 or os.getcwd() != '/work':
    raise SystemExit(125)
os.umask(0o077)
for key, value in [
    (resource.RLIMIT_CORE, 0), (resource.RLIMIT_NOFILE, 128), (resource.RLIMIT_NPROC, 48),
    (resource.RLIMIT_FSIZE, 8 << 20), (resource.RLIMIT_AS, 1024 << 20),
    (resource.RLIMIT_CPU, 30), (resource.RLIMIT_MEMLOCK, 0)
]:
    resource.setrlimit(key, (value, value))
os.sched_setaffinity(0, sorted(os.sched_getaffinity(0))[:2])

# Only local IPC sockets are permitted. Use the installed libseccomp and fail closed.
class Comparison(c.Structure):
    _fields_ = [('index', c.c_uint), ('op', c.c_uint), ('a', c.c_uint64), ('b', c.c_uint64)]
sec = c.CDLL('libseccomp.so.2')
sec.seccomp_init.restype = c.c_void_p
sec.seccomp_rule_add_array.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint, c.POINTER(Comparison)]
sec.seccomp_load.argtypes = [c.c_void_p]
sec.seccomp_release.argtypes = [c.c_void_p]
ctx = sec.seccomp_init(0x7fff0000)
if not ctx or c.CDLL(None).prctl(38, 1, 0, 0, 0) != 0:
    raise SystemExit(125)
for name in ('socket', 'socketpair', 'io_uring_setup', 'ptrace', 'setns', 'unshare',
             'mount', 'bpf', 'keyctl', 'add_key', 'request_key', 'sched_setaffinity'):
    nr = sec.seccomp_syscall_resolve_name(name.encode())
    cmp = Comparison(0, 1, 1, 0) if name in ('socket', 'socketpair') else None
    if nr < 0 or sec.seccomp_rule_add_array(ctx, 0x50001, nr, int(cmp is not None),
                                          c.byref(cmp) if cmp is not None else None):
        raise SystemExit(125)
if sec.seccomp_load(ctx) != 0:
    raise SystemExit(125)
sec.seccomp_release(ctx)

data = json.load(sys.stdin.buffer)
args = data['argv']
if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.+-]{0,79}', args[0]):
    raise SystemExit(125)
for f in data['files']:
    name = f['name']
    if '\\' in name or ':' in name or any(p in ('', '.', '..') for p in name.split('/')):
        raise SystemExit(125)
    parent = os.path.dirname(name)
    if parent:
        os.makedirs(parent, mode=0o700, exist_ok=True)
    with open(name, 'xb') as target:
        target.write(f['content'].encode('utf8'))
os.write(1, b'project-ready\n')
try:
    os.execv('/usr/bin/' + args[0], args)
except OSError:
    os.write(2, '指定命令不可用\n'.encode())
    raise SystemExit(127)
'''

def run():
    if os.getuid() != 65534 or os.getgid() != 65534:
        raise RuntimeError()
    # Windows holds stdin open for cancellation. A disconnected parent also cancels.
    packet = bytearray()
    while not packet.endswith(b'\n'):
        part = os.read(0, 65536)
        if not part or len(packet) + len(part) > 8 * 1024 * 1024:
            raise RuntimeError()
        packet.extend(part)
        if b'\n' in part and not packet.endswith(b'\n'):
            raise RuntimeError()
    timeout = json.loads(packet)['timeoutMs']
    if type(timeout) is not int or not 1 <= timeout <= 30000:
        raise RuntimeError()
    if select.select([0], [], [], 0)[0]:
        # Cancelled while WSL was starting. Never launch a project after its caller left.
        raise RuntimeError()
    cmd = ['/usr/bin/bwrap', '--unshare-all', '--unshare-user', '--disable-userns',
           '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--hostname', 'isolated']
    for path in ('/usr/bin', '/usr/lib', '/usr/lib64', '/usr/share/nodejs'):
        cmd.extend(['--ro-bind', path, path])
    for link in ('bin', 'lib', 'lib64'):
        cmd.extend(['--symlink', 'usr/' + link, '/' + link])
    cmd.extend(['--proc', '/proc', '--remount-ro', '/proc', '--dev', '/dev',
                '--size', str(8 << 20), '--tmpfs', '/dev/shm', '--remount-ro', '/dev',
                '--size', str(16 << 20), '--tmpfs', '/tmp',
                '--size', str(64 << 20), '--tmpfs', '/work', '--remount-ro', '/',
                '--chdir', '/work', '--clearenv'])
    for k, v in [('PATH','/usr/bin'), ('HOME','/tmp'), ('LANG','C.UTF-8'), ('TMPDIR','/tmp'),
                 ('NODE_OPTIONS','--max-old-space-size=128'), ('GIT_CONFIG_NOSYSTEM','1')]:
        cmd.extend(['--setenv', k, v])
    cmd.extend(['--', '/usr/bin/python3', '-I', '-S', '-c', INNER])
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, env={'PATH':'/usr/bin'},
                            start_new_session=True, close_fds=True)
    output = bytearray()
    timed_out = truncated = cancelled = False
    maximum = LIMIT + len(READY)
    try:
        proc.stdin.write(packet)
        proc.stdin.close()
        deadline = time.monotonic() + timeout / 1000
        streams = [0, proc.stdout]
        while True:
            if len(streams) == 1 and proc.poll() is not None:
                break
            left = deadline - time.monotonic()
            if left <= 0:
                timed_out = True
                break
            readable, _, _ = select.select(streams, [], [], left if len(streams) > 1 else min(0.05, left))
            if 0 in readable:
                cancelled = True
                break
            if proc.stdout in readable:
                chunk = os.read(proc.stdout.fileno(), 65536)
                if not chunk:
                    streams.remove(proc.stdout)
                    continue
                remaining = maximum - len(output)
                truncated |= len(chunk) > remaining
                output.extend(chunk[:remaining])
    finally:
        if proc.poll() is None:
            proc.kill()
        proc.wait(timeout=3)
        proc.stdout.close()
    if not output.startswith(READY) and not (timed_out or cancelled):
        raise RuntimeError()
    return {'code': None if timed_out or cancelled else proc.returncode,
            'output': base64.b64encode(output[len(READY):]).decode('ascii'),
            'timedOut': timed_out, 'truncated': truncated}

try:
    print(json.dumps(run(), separators=(',', ':')), flush=True)
except Exception:
    raise SystemExit(125)
