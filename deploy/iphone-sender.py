"""Send one already encrypted Web Push message. No credentials or command-line input."""
import base64
import http.client
import json
import os
from pathlib import Path
import re
import signal
import ssl
import stat
import tempfile
import time

ROOT = Path('/var/lib/sj-office/iphone')
HOST = 'web.push.apple.com'
ENDPOINT = re.compile(r'https://web\.push\.apple\.com/([A-Za-z0-9._~-]{16,1800})')
AUTH = re.compile(r'vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+')
ID = re.compile(r'[0-9a-f]{32}')
FIELDS = {'id', 'endpoint', 'authorization', 'body', 'expiresAt', 'ttl'}


def check(value):
    if not value:
        raise ValueError()


def unique(pairs):
    fields = dict(pairs)
    check(len(fields) == len(pairs))
    return fields


def read(path, limit):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 < info.st_size <= limit)
    if os.name == 'posix':
        check(info.st_uid == os.geteuid() and not info.st_mode & 0o077)
    flags = (os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0) |
             getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NONBLOCK', 0))
    with os.fdopen(os.open(path, flags), 'rb') as file:
        check(os.path.samestat(info, os.fstat(file.fileno())))
        raw = file.read(limit + 1)
        check(len(raw) == info.st_size and os.path.samestat(info, path.lstat()))
        return raw


def publish(path, data):
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix='.push-')
    try:
        with os.fdopen(fd, 'wb') as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, path)
        if os.name == 'posix':
            parent = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(parent)
            finally:
                os.close(parent)
    finally:
        try:
            os.unlink(temp)
        except FileNotFoundError:
            pass


def validate(job):
    check(type(job) is dict and set(job) == FIELDS and ID.fullmatch(job['id']))
    match = ENDPOINT.fullmatch(job['endpoint'])
    check(match and len(job['authorization']) <= 4096 and AUTH.fullmatch(job['authorization']))
    check(type(job['expiresAt']) is int and job['expiresAt'] > 0)
    check(type(job['ttl']) is int and job['ttl'] in (300, 900))
    encoded = job['body']
    check(re.fullmatch(r'[A-Za-z0-9_-]+', encoded))
    body = base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4))
    check(base64.urlsafe_b64encode(body).rstrip(b'=') == encoded.encode('ascii'))
    return '/' + match[1], body


def post(path, body, auth, ttl):
    # HTTPSConnection uses the fixed destination directly. No proxy lookup or redirects.
    conn = http.client.HTTPSConnection(HOST, 443, context=ssl.create_default_context(), timeout=7)
    try:
        conn.request('POST', path, body=body, headers={
            'Authorization': auth, 'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream', 'TTL': str(ttl), 'Urgency': 'high'
        })
        status = conn.getresponse().status
        return status if type(status) is int and 100 <= status <= 599 else 0
    finally:
        conn.close()


def now_ms():
    return int(time.time() * 1000)


def deliver(root, now=now_ms):
    """Caller holds an exclusive lock on the private, fixed queue directory."""
    outbox, receipt, marker = root / 'outbox.json', root / 'receipt.json', root / '.sending'
    raw = read(outbox, 32768)
    if raw is None:
        return
    job = json.loads(raw.decode('utf-8'), object_pairs_hook=unique)
    path, body = validate(job)
    ident = job['id']
    previous = read(receipt, 512)
    if previous is not None and json.loads(previous, object_pairs_hook=unique)['id'] == ident:
        return
    # Commit the attempt before I/O. After a crash we cannot know whether Apple
    # accepted it. Report an unknown outcome, never repeat an existing attempt.
    status = 0
    if now() < job['expiresAt'] and read(marker, 32) != ident.encode('ascii'):
        publish(marker, ident.encode('ascii'))
        if read(outbox, 32768) != raw:
            return
        if now() < job['expiresAt']:
            try:
                status = post(path, body, job['authorization'], job['ttl'])
            except Exception:
                status = 0
    if read(outbox, 32768) == raw:
        data = {'id': ident, 'status': status, 'at': now()}
        publish(receipt, json.dumps(data, separators=(',', ':')).encode('ascii'))


def timeout(*_):
    raise TimeoutError()


def main():
    import fcntl
    check(os.geteuid() != 0 and Path.cwd() == ROOT)
    fd = os.open('.', os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        check(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        signal.signal(signal.SIGALRM, timeout)
        signal.alarm(14)
        try:
            deliver(Path('.'))
        finally:
            signal.alarm(0)
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Never log the endpoint, VAPID material, body or a path from an exception.
        raise SystemExit(1) from None
