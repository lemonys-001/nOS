#!/usr/bin/env python3
import hashlib
import importlib.util
import os
import subprocess

here = os.path.dirname(os.path.abspath(__file__))
path = os.path.join(here, 'live/includes.chroot/opt/nos/host-bridge.py')
spec = importlib.util.spec_from_file_location('host_bridge', path)
hb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hb)

assert hb._linux_slug('Alice Smith', 'u_1') == 'alice_smith'
assert hb._linux_slug('123', 'u_1') == 'u_123'
assert hb._linux_slug('', 'u_1').startswith('u_')
res, code = hb.api_linux_user({'id': 'u_1', 'name': 'A', 'password': 'x\nroot:y'})
assert code == 400, (res, code)
_orig_identity = hb._identity_for
hb._identity_for = lambda uid: None
assert hb.api_linux_me('u_1') == ({'error': 'no session user'}, 404)
hb._identity_for = lambda uid: type('P', (), {'pw_name': 'huz', 'pw_dir': '/home/huz'})()
res, code = hb.api_linux_me('u_1')
assert code == 200 and res['user'] == 'huz' and res['home'] == '/home/huz', (res, code)
hb._identity_for = _orig_identity

res, code = hb.api_linux_launch({'cmd': '', 'name': 'x'})
assert code == 400, (res, code)
res, code = hb.api_linux_launch({'cmd': '/definitely/missing', 'name': 'x'})
assert code == 404, (res, code)
_orig_which = hb.shutil.which
hb.shutil.which = lambda name: '/usr/bin/true' if name == 'true' else None
res, code = hb.api_linux_launch({'cmd': 'true', 'name': 'x'})
assert code == 501 and 'Xvfb' in res['error'], (res, code)
hb.shutil.which = _orig_which
_orig_run = hb.run
_seen = []
hb.run = lambda *a, **k: (_seen.append(a[0]), type('R', (), {'stdout': 'source size used avail pcent target\n'}))[1]
assert hb.api_storage() == {'filesystems': []}
assert 'iso9660' in _seen[0] and 'udf' in _seen[0], _seen[0]
hb.run = _orig_run

_orig_makedirs, _orig_chown = hb.os.makedirs, hb.os.chown
_orig_getpwnam, _orig_xrun, _orig_exists = hb.pwd.getpwnam, hb.xrun, hb.os.path.exists
_owned = []
hb.os.makedirs = lambda p, exist_ok=False: None
hb.os.chown = lambda p, u, g: _owned.append(p)
hb.pwd.getpwnam = lambda name: type('P', (), {'pw_uid': 123, 'pw_gid': 456})()
hb.xrun = lambda *a, **k: type('R', (), {'stderr': ''})()
hb.os.path.exists = lambda p: False
assert hb.api_screenshot('full')['ok'] is False
assert '/home/nos/Pictures' in _owned and '/home/nos/Pictures/Screenshots' in _owned, _owned
hb.os.makedirs, hb.os.chown = _orig_makedirs, _orig_chown
hb.pwd.getpwnam, hb.xrun, hb.os.path.exists = _orig_getpwnam, _orig_xrun, _orig_exists

key = hashlib.pbkdf2_hmac('sha1', b'peanuts', b'saltysalt', 1, 16).hex()
ct = subprocess.run(['openssl', 'enc', '-aes-128-cbc', '-K', key, '-iv', '20' * 16],
                    input=b'secret-pass', stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, check=True).stdout
assert hb._chrome_decrypt(b'v10' + ct) == 'secret-pass'
assert hb._chrome_decrypt(b'') == ''
print('host bridge checks ok')
