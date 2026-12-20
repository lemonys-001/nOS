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

key = hashlib.pbkdf2_hmac('sha1', b'peanuts', b'saltysalt', 1, 16).hex()
ct = subprocess.run(['openssl', 'enc', '-aes-128-cbc', '-K', key, '-iv', '20' * 16],
                    input=b'secret-pass', stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, check=True).stdout
assert hb._chrome_decrypt(b'v10' + ct) == 'secret-pass'
assert hb._chrome_decrypt(b'') == ''
print('host bridge checks ok')
