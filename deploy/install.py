"""Received over SSH on stdin, followed by a call to install() from tools/deploy.mjs."""
import base64
import fcntl
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import pwd
import re
import socket
import subprocess
import tarfile
import tempfile
import time
import urllib.request

APP = Path('/opt/sj-office')
CONF = Path('/etc/sj-office')
STATE = Path('/var/lib/sj-office')
SOCK = Path('/run/sj-office/relay.sock')
UNITS = Path('/etc/systemd/system')
SERVICES = ['sj-office.service','sj-edge.service','sj-office-push.service','sj-office-push.timer']
NODE = '24.24.0'
CADDY = '2.11.9'
PACKAGES = {
    'x86_64': ('x64','amd64','e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17',
               '5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb'),
    'aarch64': ('arm64','arm64','1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31',
                '5e377cff994fc9362a6fcf695c53f226cfca3a3ef85bd3a3687cf252d6310165')
}

def require(value, reason):
    if not value:
        raise SystemExit(reason)

def run(*args):
    subprocess.run([str(a) for a in args], check=True, stdin=subprocess.DEVNULL)

def fetch(url, sha, member):
    with urllib.request.urlopen(url,timeout=90) as stream:
        data = stream.read(96 * 1024 * 1024)
    require(hashlib.sha256(data).hexdigest()==sha, '下载文件校验失败，未安装。')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:*') as archive:
        info = archive.getmember(member)
        require(info.isfile() and info.size<200*1024*1024, '运行时格式错误。')
        return archive.extractfile(info).read()

def write(path, data, mode=0o644, gid=0):
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    with os.fdopen(fd,'wb') as stream:
        stream.write(data)
        stream.flush()
        os.fsync(fd)
        os.fchown(fd,0,gid)
        os.fchmod(fd,mode)
    os.replace(tmp,path)

def account(name):
    try:
        a=pwd.getpwnam(name)
    except KeyError:
        run('useradd','--system','--user-group','--no-create-home','--home-dir','/var/lib/'+name,
            '--shell','/usr/sbin/nologin',name)
        a=pwd.getpwnam(name)
    require(a.pw_uid>0 and a.pw_gid>0 and a.pw_dir=='/var/lib/'+name and
            a.pw_shell=='/usr/sbin/nologin', '已有同名非专用用户，停止安装。')
    return a

def health(domain):
    for _ in range(40):
        try:
            with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as client:
                client.settimeout(2)
                client.connect(str(SOCK))
                client.sendall(('GET /api/state HTTP/1.1\r\nHost: '+domain+
                                '\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n').encode())
                if client.recv(128).startswith(b'HTTP/1.1 200 '):
                    return True
        except OSError:
            pass
        time.sleep(.3)
    return False

def install(payload):
    require(os.geteuid()==0,'需要 root 或免密 sudo 权限。')
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LANG='C.UTF-8')
    os.umask(0o077)
    packet=json.loads(gzip.decompress(base64.b64decode(payload,validate=True)))
    cfg=packet['config']
    require(sorted(cfg)==['url','verifier'] and
            re.fullmatch(r'https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}/',cfg['url']) and
            re.fullmatch(r'[A-Za-z0-9_-]{43}',cfg['verifier']), '域名或工作端校验值错误。')
    domain=cfg['url'][8:-1]
    files={f:base64.b64decode(v,validate=True) for f,v in packet['files'].items()}
    require(all(re.fullmatch(r'relay/(?:public/)?[a-z0-9][a-z0-9.-]+',f) or
                f in ['Caddyfile','iphone-sender.py']+SERVICES for f in files),'部署清单无效。')
    require(platform.machine() in PACKAGES and Path('/run/systemd/system').is_dir(),
            '请使用带 systemd 的 Ubuntu 22.04 / 24.04 或 Debian 12 / 13 云服务器。')
    lock=open('/run/sj-office-install.lock','a')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    marker=CONF/'config.json'
    fresh=not marker.exists()
    if fresh:
        require(not any(os.path.lexists(p) for p in [APP,CONF,STATE,SOCK.parent,Path('/var/lib/sj-edge')]+
                        [UNITS/u for u in SERVICES]), '发现同名文件或旧数据，不会覆盖。请使用独立空机。')
        for port in (80,443):
            try:
                with socket.socket() as probe:
                    probe.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)
                    probe.bind(('',port))
            except OSError:
                raise SystemExit('TCP '+str(port)+' 已被占用，不会停止现有网站。')
    else:
        require(not marker.is_symlink() and json.loads(marker.read_bytes())==cfg,
                '云端已绑定其他电脑或域名。保留原有配置，不会重置。')
    try:
        socket.getaddrinfo(domain,443,type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise SystemExit('域名无法解析，请在域名管理面板添加 A 记录，生效后再试。')
    print('1/3  检查服务器，下载并校验 Node.js 和 Caddy。',flush=True)
    node_arch,caddy_arch,node_sha,caddy_sha=PACKAGES[platform.machine()]
    node_name='node-v'+NODE+'-linux-'+node_arch
    node=fetch('https://nodejs.org/dist/v'+NODE+'/'+node_name+'.tar.xz',node_sha,node_name+'/bin/node')
    gateway=fetch('https://github.com/caddyserver/caddy/releases/download/v'+CADDY+
                  '/caddy_'+CADDY+'_linux_'+caddy_arch+'.tar.gz',caddy_sha,'caddy')
    print('2/3  配置独立用户、数据库、中转和通知服务。',flush=True)
    edge=account('sj-edge')
    user=account('sj-office')
    require(user.pw_uid!=edge.pw_uid and user.pw_gid!=edge.pw_gid, '服务账户必须隔离。')
    if fresh:
        CONF.mkdir()
        os.chown(CONF,0,user.pw_gid)
        os.chmod(CONF,0o750)
        write(marker,json.dumps(cfg).encode(),0o640,user.pw_gid)
    for path in (APP,APP/'relay',APP/'relay/public'):
        path.mkdir(exist_ok=True)
        os.chmod(path,0o755)
    STATE.mkdir(exist_ok=True)
    os.chown(STATE,user.pw_uid,user.pw_gid)
    os.chmod(STATE,0o700)
    caddyfile=files['Caddyfile'].replace(b'@DOMAIN@',domain.encode())
    with tempfile.TemporaryDirectory(dir=APP) as stage:
        staging=Path(stage)
        write(staging/'node',node,0o755)
        write(staging/'caddy',gateway,0o755)
        write(staging/'Caddyfile',caddyfile)
        run(staging/'caddy','validate','--config',staging/'Caddyfile','--adapter','caddyfile')
        for name,content in files.items():
            if name.startswith('relay/') and name.endswith(('.mjs','.js')):
                subprocess.run([staging/'node','--input-type=module','--check'],input=content,check=True)
        for filename in ['node','caddy','Caddyfile']:
            os.replace(staging/filename,APP/filename)
    for name,content in files.items():
        if name!='Caddyfile':
            write((UNITS if name in SERVICES else APP)/name,content)
    print('3/3  启动中转并检查站点，HTTPS 证书由 Caddy 申请和续期。',flush=True)
    run('systemctl','daemon-reload')
    run('systemctl','enable','sj-office.service','sj-edge.service','sj-office-push.timer')
    run('systemctl','restart','sj-office.service')
    require(health(domain),'中转未通过自检。请检查 journalctl -u sj-office。')
    run('systemctl','restart','sj-office-push.timer','sj-edge.service')
    run('systemctl','is-active','sj-office','sj-edge','sj-office-push.timer')
    print('云端中转已启动。正在等待外部 HTTPS 检查。',flush=True)
