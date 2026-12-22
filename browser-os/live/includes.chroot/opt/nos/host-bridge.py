#!/usr/bin/python3
"""nOS host bridge: lets the browser desktop see and act on the real machine.

Serves the bundled web desktop over http://127.0.0.1:8080 and exposes
read-only machine facts plus the disk installer:
  GET  /api/storage        real filesystem usage (df)
  GET  /api/disks          block devices (lsblk)
  GET  /api/files?path=    directory listing
  GET  /api/file?path=     raw file download
  DELETE /api/files?path=  delete (restricted prefixes)
  POST /api/install        {"disk": "/dev/sdX"} wipe + install nOS
  GET  /api/install/status installer progress
  POST /api/reboot         reboot the machine
"""
import base64
import fcntl
import glob
import grp
import hashlib
import html
import pwd
import json
import os
import re
import secrets
import select
import shlex
import shutil
import socket
import sqlite3
import struct
import subprocess
import tempfile
import sys
import termios
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote, urljoin, quote

DOCROOT = '/opt/nos'
TOKEN = secrets.token_hex(16)
ALLOWED_ORIGINS = ('http://127.0.0.1:8080', 'http://localhost:8080')
XENV = {'DISPLAY': ':0', 'XAUTHORITY': '/home/nos/.Xauthority',
        'XDG_RUNTIME_DIR': '/run/user/1000'}
WINDOWS = []   # native apps launched from the desktop
PORT = 8080
READ_PREFIXES = ('/home/', '/media/', '/mnt/', '/run/media/', '/opt/', '/srv/',
                 '/tmp/', '/usr/share/', '/var/', '/root/')
DELETE_PREFIXES = ('/home/', '/media/', '/tmp/')
WRITE_PREFIXES = ('/home/', '/media/', '/run/media/', '/tmp/')
SKIP_LISTING = ('/proc', '/sys', '/dev')
INSTALL_LOCK = threading.Lock()
INSTALL = {'running': False, 'done': False, 'error': '', 'step': '', 'log': []}
VERSION_FILE = '/etc/nos/version'
INSTALLED_MARKER = '/etc/nos/installed'
STATE_DIR = '/var/lib/nos/state'
USERS_FILE = '/var/lib/nos/users.json'
LINUX_USERS_FILE = '/var/lib/nos/linux-users.json'
RELEASES_URL = 'https://api.github.com/repos/lemonys-001/nOS/releases/latest'
UPDATE_URL = 'https://github.com/lemonys-001/nOS/releases/latest/download/'
UPDATE = {'running': False, 'done': False, 'stage': '', 'progress': 0, 'error': ''}
UPDATE_LOCK = threading.Lock()
LINUX_APPS = {}
LINUX_LOCK = threading.Lock()
LINUX_SEQ = [0]


def log(msg):
    # visible on the serial console (QEMU -serial file:...) and in the journal
    print('BRIDGE: ' + msg, flush=True)
    try:
        with open('/dev/ttyS0', 'a') as f:
            f.write('BRIDGE: ' + msg + '\n')
    except OSError:
        pass

def run(cmd, timeout=15, **kw):
    # own session + killpg: dbus autolaunch children keep the pipes open, so
    # a plain timeout= on subprocess.run would block forever after the kill
    # timeout is ours, not Popen's: Popen has no timeout argument
    try:
        p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             text=True, start_new_session=True, **kw)
    except FileNotFoundError:
        return subprocess.CompletedProcess(cmd, 127, '', 'tool not found')
    try:
        out, err = p.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(p.pid, 9)
        except OSError:
            p.kill()
        try:
            out, err = p.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            out, err = '', ''
            p.wait()
        return subprocess.CompletedProcess(cmd, 124, out or '', err or 'timeout')
    return subprocess.CompletedProcess(cmd, p.returncode, out or '', err or '')


def xrun(cmd, timeout=15):
    env = dict(os.environ)
    env.update(XENV)
    return run(['runuser', '-u', 'nos', '--'] + cmd, env=env, timeout=timeout)


def api_notify(title, body):
    env = dict(XENV)
    try:
        with open('/home/nos/.dbus-addr') as f:
            addr = f.read().strip()
        if addr:
            env['DBUS_SESSION_BUS_ADDRESS'] = addr
    except OSError:
        pass
    cmd = ['runuser', '-u', 'nos', '--', 'env'] + ['%s=%s' % (k, v) for k, v in env.items()] + \
        ['notify-send', '--app-name=nOS', title or 'nOS', body or '']
    r = run(cmd, timeout=10)
    return {'ok': r.returncode == 0, 'error': '' if r.returncode == 0 else (r.stderr or r.stdout or '').strip()[-160:]}


def api_brightness():
    for d in sorted(glob.glob('/sys/class/backlight/*')):
        try:
            mx = int(open(d + '/max_brightness').read().strip() or 0)
            cur = int(open(d + '/brightness').read().strip() or 0)
        except (OSError, ValueError):
            continue
        if mx:
            return {'device': os.path.basename(d), 'pct': int(round(100.0 * cur / mx)),
                    'max': mx}
    return {'device': None, 'pct': None}


def set_brightness(pct):
    for d in sorted(glob.glob('/sys/class/backlight/*')):
        try:
            mx = int(open(d + '/max_brightness').read().strip() or 0)
        except (OSError, ValueError):
            continue
        if not mx:
            continue
        pct = max(5, min(100, int(pct)))
        with open(d + '/brightness', 'w') as f:
            f.write(str(int(round(mx * pct / 100.0))))
        return api_brightness()
    # no backlight device: dim through the GPU gamma ceiling
    pct = max(20, min(100, int(pct)))
    outs = api_display()['outputs']
    if outs:
        xrun(['xrandr', '--output', outs[0]['name'], '--brightness',
              '%.2f' % (pct / 100.0)])
        return {'device': 'xrandr', 'pct': pct}
    return {'device': None, 'pct': None, 'error': 'no backlight'}


def api_volume():
    r = xrun(['pactl', 'get-sink-volume', '@DEFAULT_SINK@'])
    if r.returncode == 0:
        m = re.search(r'(\d+)%', r.stdout or '')
        m2 = xrun(['pactl', 'get-sink-mute', '@DEFAULT_SINK@'])
        return {'pct': int(m.group(1)) if m else None,
                'muted': 'yes' in (m2.stdout or ''), 'backend': 'pulse'}
    r = run(['amixer', 'get', 'Master'])
    if r.returncode == 0:
        m = re.search(r'\[(\d+)%\]', r.stdout or '')
        return {'pct': int(m.group(1)) if m else None,
                'muted': '[off]' in (r.stdout or ''), 'backend': 'alsa'}
    return {'pct': None, 'muted': False, 'backend': None}


def set_volume(pct):
    pct = max(0, min(150, int(pct)))
    if xrun(['pactl', 'set-sink-volume', '@DEFAULT_SINK@', '%d%%' % pct]).returncode == 0:
        return api_volume()
    run(['amixer', '-q', 'sset', 'Master', '%d%%' % pct])
    return api_volume()


def api_display():
    r = xrun(['xrandr', '--query'])
    out = {'outputs': [], 'current': None}
    name = None
    for line in (r.stdout or '').splitlines():
        if re.match(r'^\S+ connected', line):
            name = line.split()[0]
            m = re.search(r'(\d+x\d+)\+', line)
            out['outputs'].append({'name': name, 'modes': []})
            if m and not out['current']:
                out['current'] = m.group(1)
        elif name and re.match(r'^\s+\d+x\d+', line):
            mode = line.split()[0]
            if line.rstrip().endswith('*'):
                out['current'] = mode
            out['outputs'][-1]['modes'].append(mode)
    return out


def set_display(mode):
    outs = api_display()['outputs']
    if not outs:
        return {'error': 'no display'}
    r = xrun(['xrandr', '--output', outs[0]['name'], '--mode', mode])
    return {'ok': r.returncode == 0, 'error': (r.stderr or '')[-200:]}


SEARCH_ROOTS = ['/home', '/media', '/opt', '/srv', '/usr/share', '/var']
SKIP_DIRS = {'node_modules', '.git', '__pycache__', '.cache', 'proc', 'sys', 'dev'}


PSEUDO_FS = {'proc', 'sysfs', 'devtmpfs', 'devpts', 'tmpfs', 'cgroup', 'cgroup2',
             'securityfs', 'pstore', 'bpf', 'debugfs', 'tracefs', 'hugetlbfs',
             'mqueue', 'configfs', 'fusectl', 'autofs', 'efivarfs', 'binfmt_misc',
             'ramfs', 'squashfs', 'overlay', 'nsfs', 'fuse.lxcfs', 'rpc_pipefs'}


def _unescape_mount(field):
    return re.sub(r'\\([0-7]{3})', lambda m: chr(int(m.group(1), 8)), field)


def api_drives():
    labels = {}
    try:
        for name in os.listdir('/dev/disk/by-label'):
            try:
                labels[os.path.realpath('/dev/disk/by-label/' + name)] = name
            except OSError:
                pass
    except OSError:
        pass
    out, seen, seen_dev = [], set(), set()
    root_dev = live_src = ''
    try:
        mounts = open('/proc/self/mounts').read().splitlines()
    except OSError:
        return {'drives': []}
    for line in mounts:
        parts = line.split()
        if len(parts) < 3:
            continue
        dev, mp, fstype = _unescape_mount(parts[0]), _unescape_mount(parts[1]), parts[2]
        if mp == '/':
            root_dev = os.path.realpath(dev)
            continue
        if mp.startswith(('/lib/live', '/run/live')):
            live_src = live_src or os.path.realpath(dev)
            continue   # live-boot's own mounts of the ISO; Machine already covers them
        real = os.path.realpath(dev)
        if (fstype in PSEUDO_FS or not mp.startswith('/') or mp in seen
                or real in seen_dev or real == root_dev
                or real == live_src or real.startswith(live_src + '/')):
            continue
        seen.add(mp)
        seen_dev.add(real)
        try:
            st = os.statvfs(mp)
            size = st.f_blocks * st.f_frsize
            free = st.f_bavail * st.f_frsize
        except OSError:
            size = free = 0
        label = labels.get(os.path.realpath(dev), '') or os.path.basename(mp) or mp
        out.append({'mount': mp, 'device': dev, 'fstype': fstype,
                    'label': label, 'size': size, 'free': free,
                    'removable': os.path.exists('/sys/block/%s/removable'
                                                % os.path.basename(dev)),
                    'readonly': 'ro' in parts[3].split(',')})
    out.sort(key=lambda d: (d['mount'] != '/', d['mount']))
    return {'drives': out}


def api_search(q, limit=40):
    q = (q or '').strip().lower()
    if len(q) < 2:
        return {'results': [], 'truncated': False}
    hits, seen, t0 = [], 0, time.time()
    for root in SEARCH_ROOTS:
        for dirpath, dirnames, filenames in os.walk(root, onerror=lambda e: None):
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith('.')]
            depth = dirpath.count('/')
            if depth > 7:
                dirnames[:] = []
            for name in dirnames + filenames:
                seen += 1
                if q in name.lower():
                    full = os.path.join(dirpath, name)
                    hits.append({'name': name, 'path': full,
                                 'dir': os.path.isdir(full),
                                 'parent': os.path.basename(dirpath) or '/'})
                    if len(hits) >= limit:
                        return {'results': hits, 'truncated': True}
            if seen > 20000 or time.time() - t0 > 2.5:
                return {'results': hits, 'truncated': True}
    return {'results': hits, 'truncated': False}


def api_screenshot(mode):
    d = '/home/nos/Pictures/Screenshots'
    os.makedirs(d, exist_ok=True)
    # created as root: hand the folders to the session user or scrot cannot write
    try:
        st = pwd.getpwnam('nos')
        for p in (os.path.dirname(d), d):
            os.chown(p, st.pw_uid, st.pw_gid)
    except (KeyError, OSError):
        pass
    path = os.path.join(d, 'Screenshot-%s.png' % time.strftime('%Y%m%d-%H%M%S'))
    cmd = ['scrot', '-o', '-q', '90']
    if mode == 'region':
        cmd.append('-s')
    elif mode == 'window':
        cmd.append('-u')
    cmd.append(path)
    r = xrun(cmd, timeout=60)
    ok = os.path.exists(path)
    if ok:
        run(['chown', 'nos:nos', path])
    return {'ok': ok, 'path': path if ok else None,
            'error': None if ok else (r.stderr or 'screenshot failed')[-200:]}


def launch_app(app_name, url):
    targets = {
        'browser': ['/usr/bin/nos-browser-gtk'],
        'settings': ['/usr/bin/nos-browser-gtk', 'http://127.0.0.1:8080/lemonos/index.html#settings'],
    }
    base = targets.get(app_name or 'browser')
    if not base or not os.path.exists(base[0]):
        return {'error': 'app not installed'}
    env = dict(os.environ)
    env.update(XENV, NOS_START_URL=url or 'http://127.0.0.1:8080/lemonos/index.html',
               WEBKIT_DISABLE_COMPOSITING_MODE='1')
    p = subprocess.Popen(['runuser', '-u', 'nos', '--'] + base,
                         env=env, start_new_session=True,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    WINDOWS.append({'pid': p.pid, 'app': app_name or 'browser', 'started': int(time.time())})
    return {'ok': True, 'pid': p.pid}


def api_windows():
    live = []
    for w in WINDOWS:
        try:
            os.kill(w['pid'], 0)
            live.append(w)
        except OSError:
            continue
    WINDOWS[:] = live
    return {'windows': live}


def close_window(pid):
    try:
        os.kill(int(pid), 15)
        return {'ok': True}
    except (OSError, ValueError) as e:
        return {'error': str(e)}


def api_storage():
    out = []
    r = run(['df', '-B1', '-x', 'tmpfs', '-x', 'devtmpfs', '-x', 'squashfs', '-x', 'overlay',
             '-x', 'iso9660', '-x', 'udf',
             '--output=source,size,used,avail,pcent,target'])
    for line in (r.stdout or '').splitlines()[1:]:
        parts = line.split()
        if len(parts) != 6 or not parts[0].startswith('/dev/'):
            continue
        out.append({'fs': parts[0], 'total': int(parts[1]), 'used': int(parts[2]),
                    'free': int(parts[3]), 'pct': int(parts[4].rstrip('%')), 'target': parts[5]})
    return {'filesystems': out}


def api_disks():
    r = run(['lsblk', '-J', '-b', '-o', 'NAME,SIZE,TYPE,FSTYPE,MOUNTPOINT,MODEL'])
    if r.returncode == 0:
        return json.loads(r.stdout)
    return {'blockdevices': []}


def api_battery():
    out = {'batteries': [], 'ac': False}
    base = '/sys/class/power_supply'
    try:
        for name in sorted(os.listdir(base)):
            p = os.path.join(base, name)
            try:
                with open(p + '/type') as f:
                    t = f.read().strip()
            except OSError:
                continue
            if t == 'Battery':
                pct, st = 0, 'unknown'
                try:
                    with open(p + '/capacity') as f:
                        pct = int(f.read().strip())
                except (OSError, ValueError):
                    try:
                        with open(p + '/energy_now') as f:
                            now = int(f.read().strip())
                        with open(p + '/energy_full') as f:
                            full = int(f.read().strip())
                        pct = int(100 * now / full) if full else 0
                    except (OSError, ValueError):
                        pass
                try:
                    with open(p + '/status') as f:
                        st = f.read().strip().lower()
                except OSError:
                    pass
                out['batteries'].append({'name': name, 'pct': pct, 'status': st})
            elif t == 'Mains':
                try:
                    with open(p + '/online') as f:
                        if f.read().strip() == '1':
                            out['ac'] = True
                except OSError:
                    pass
    except OSError:
        pass
    return out


def api_network():
    out = {'wifi_on': False, 'state': '', 'connections': [], 'networks': []}
    r = run(['nmcli', '-t', '-f', 'STATE', 'general', 'status'])
    out['state'] = (r.stdout or '').strip().lower()
    r = run(['nmcli', '-t', 'radio', 'wifi'])
    out['wifi_on'] = 'enabled' in (r.stdout or '')
    r = run(['nmcli', '-t', '-f', 'NAME,DEVICE,TYPE', 'con', 'show', '--active'])
    for line in (r.stdout or '').splitlines():
        p = line.split(':')
        if len(p) >= 2:
            out['connections'].append({'name': p[0], 'device': p[1]})
    r = run(['nmcli', '-t', '-f', 'ACTIVE,SSID,SIGNAL,SECURITY', 'dev', 'wifi', 'list', '--rescan', 'no'])
    for line in (r.stdout or '').splitlines():
        p = line.split(':')
        if len(p) < 4:
            continue
        active = p[0] == 'yes'
        security = p[-1]
        try:
            signal = int(p[-2])
        except ValueError:
            signal = 0
        ssid = ':'.join(p[1:-2]) if len(p) > 4 else p[1]
        if ssid:
            out['networks'].append({'ssid': ssid, 'signal': signal,
                                    'security': security, 'active': active})
    seen, uniq = set(), []
    for n in out['networks']:
        if n['ssid'] not in seen:
            seen.add(n['ssid'])
            uniq.append(n)
    out['networks'] = uniq
    return out


def api_bluetooth():
    out = {'powered': False, 'adapter': False, 'devices': []}
    # no adapter in sysfs: bluetoothctl would sit in dbus activation for ~25s
    if not glob.glob('/sys/class/bluetooth/hci*'):
        return out
    r = run(['bluetoothctl', 'show'])
    if r.returncode == 0:
        out['adapter'] = True
        out['powered'] = 'Powered: yes' in (r.stdout or '')
    for sub in ('Connected', 'Devices'):
        r = run(['bluetoothctl', 'devices', sub])
        for line in (r.stdout or '').splitlines():
            p = line.split()
            if len(p) >= 3 and p[0] == 'Device':
                mac, name = p[1], ' '.join(p[2:])
                if not any(d['mac'] == mac for d in out['devices']):
                    out['devices'].append({'mac': mac, 'name': name,
                                           'connected': sub == 'Connected'})
    return out


def safe_path(qs, prefixes):
    path = os.path.realpath(unquote(qs.get('path', [''])[0]))
    if not any(path.startswith(p) for p in prefixes):
        return None
    return path


def read_version():
    try:
        with open(VERSION_FILE) as f:
            return f.read().strip() or '0.0.0'
    except OSError:
        return '0.0.0'


def is_installed():
    return os.path.exists(INSTALLED_MARKER)


def _safe_id(value):
    return bool(re.fullmatch(r'[A-Za-z0-9_.-]{1,64}', value or ''))


def _state_path(user):
    return os.path.join(STATE_DIR, user + '.json')


def load_state(user):
    try:
        with open(_state_path(user)) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(user, data):
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = _state_path(user) + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(data, f)
    os.chmod(tmp, 0o600)
    os.replace(tmp, _state_path(user))


def load_users():
    try:
        with open(USERS_FILE) as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def save_users(users):
    os.makedirs(os.path.dirname(USERS_FILE), exist_ok=True)
    tmp = USERS_FILE + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(users, f)
    os.chmod(tmp, 0o600)
    os.replace(tmp, USERS_FILE)


PROXY_SKIP_HEADERS = ('x-frame-options', 'content-security-policy',
                      'content-security-policy-report-only', 'strict-transport-security',
                      'content-encoding', 'content-length', 'transfer-encoding',
                      'connection', 'keep-alive', 'cross-origin-opener-policy',
                      'cross-origin-embedder-policy', 'cross-origin-resource-policy')


def _clean_cookie(value):
    parts = [p.strip() for p in value.split(';')]
    keep = [parts[0]]
    for p in parts[1:]:
        low = p.lower()
        if low.startswith(('domain=', 'secure', 'samesite=none')):
            continue
        keep.append(p)
    return '; '.join(keep)


def _rewrite_css_urls(text, prefix):
    return re.sub(r"""url\(\s*(['"]?)/(?!/)\s*""",
                  lambda m: 'url(' + m.group(1) + prefix + '/', text)


def proxy_rewrite(data, ctype, final_url, prefix):
    if 'html' not in ctype and 'css' not in ctype:
        return data
    text = data.decode('utf-8', 'replace')
    if 'html' in ctype:
        base = prefix + '/'
        text = re.sub(r"""(?i)(<head[^>]*>)""",
                      lambda m: m.group(1) + '<base href="' + html.escape(base, quote=True) + '">',
                      text, count=1)
        text = re.sub(r"""(\b(?:href|src|action|poster)=["'])/(?!/)""",
                      lambda m: m.group(1) + prefix + '/', text)
        text = re.sub(r"""(url\(\s*['"]?)/(?!/)""",
                      lambda m: m.group(1) + prefix + '/', text)
    else:
        text = _rewrite_css_urls(text, prefix)
    return text.encode('utf-8')


def proxy_request(method, target, req_headers, body, client):
    """Fetch target through the host and return a frameable response."""
    url = target
    headers = {'User-Agent': req_headers.get('User-Agent') or 'Mozilla/5.0 (X11; Linux x86_64) nOS',
               'Accept': req_headers.get('Accept') or '*/*',
               'Accept-Language': req_headers.get('Accept-Language') or 'en-US,en;q=0.8',
               'Accept-Encoding': 'identity'}
    for h in ('Cookie', 'Range', 'Content-Type'):
        if req_headers.get(h):
            headers[h] = req_headers[h]
    try:
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            resp = urllib.request.urlopen(req, timeout=30)
        except urllib.error.HTTPError as e:
            resp = e
        status = getattr(resp, 'status', None) or getattr(resp, 'code', 200)
        final = resp.geturl()
        up_headers = resp.headers
        raw = resp.read() if method != 'HEAD' else b''
        try:
            resp.close()
        except Exception:
            pass
    except Exception as e:  # noqa: BLE001 - surface proxy failures as JSON
        return client.send_json({'error': 'proxy failed: ' + str(e)[-160:]}, 502)
    ctype = up_headers.get('Content-Type', 'application/octet-stream')
    parsed = urlparse(final)
    prefix = '/proxy/' + parsed.scheme + '/' + parsed.netloc
    out = proxy_rewrite(raw, ctype, final, prefix)
    client.send_response(status)
    client.send_header('Content-Type', ctype)
    skip = set(PROXY_SKIP_HEADERS) | {'set-cookie', 'location', 'content-type'}
    for k, v in up_headers.items():
        if k.lower() in skip:
            continue
        client.send_header(k, v)
    loc = up_headers.get('Location')
    if loc:
        if loc.startswith('/'):
            client.send_header('Location', prefix + loc)
        elif loc.startswith(('http://', 'https://')):
            p2 = urlparse(loc)
            client.send_header('Location', '/proxy/' + p2.scheme + '/' + p2.netloc +
                               (p2.path or '/') + (('?' + p2.query) if p2.query else ''))
        else:
            client.send_header('Location', loc)
    for c in (up_headers.get_all('Set-Cookie') or []):
        client.send_header('Set-Cookie', _clean_cookie(c))
    client.send_header('Content-Length', str(len(out)))
    client.end_headers()
    if method != 'HEAD':
        client.wfile.write(out)


def _ws_frame(opcode, payload=b''):
    head = bytearray([0x80 | opcode])
    n = len(payload)
    if n < 126:
        head.append(n)
    elif n < 65536:
        head.append(126)
        head += struct.pack('>H', n)
    else:
        head.append(127)
        head += struct.pack('>Q', n)
    return bytes(head) + payload


def _ws_frames(buf):
    """Parse complete websocket frames from buf; return (frames, rest)."""
    frames = []
    while len(buf) >= 2:
        b0, b1 = buf[0], buf[1]
        opcode = b0 & 0x0F
        masked = bool(b1 & 0x80)
        length = b1 & 0x7F
        pos = 2
        if length == 126:
            if len(buf) < 4:
                break
            length = struct.unpack('>H', buf[2:4])[0]
            pos = 4
        elif length == 127:
            if len(buf) < 10:
                break
            length = struct.unpack('>Q', buf[2:10])[0]
            pos = 10
        mask = None
        if masked:
            if len(buf) < pos + 4:
                break
            mask = buf[pos:pos + 4]
            pos += 4
        if len(buf) < pos + length:
            break
        payload = bytearray(buf[pos:pos + length])
        if mask:
            for i in range(len(payload)):
                payload[i] ^= mask[i % 4]
        frames.append((opcode, bytes(payload)))
        buf = buf[pos + length:]
    return frames, buf


def _free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


def _load_linux_users():
    try:
        with open(LINUX_USERS_FILE) as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_linux_users(data):
    os.makedirs(os.path.dirname(LINUX_USERS_FILE), exist_ok=True)
    tmp = LINUX_USERS_FILE + '.tmp'
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, LINUX_USERS_FILE)


def _linux_identity(user_id):
    mapping = _load_linux_users()
    username = mapping.get(str(user_id or ''))
    if not username:
        return None
    try:
        return pwd.getpwnam(username)
    except KeyError:
        return None


def _linux_slug(name, user_id):
    base = re.sub(r'[^a-z0-9_-]+', '', str(name or '').lower().replace(' ', '_'))
    if not base or not base[0].isalpha() and base[0] != '_':
        base = 'u_' + (base or re.sub(r'[^a-z0-9]+', '', str(user_id).lower()) or 'user')
    return base[:24].rstrip('_-') or 'user'


def api_linux_user(body):
    user_id = str(body.get('id') or '').strip()
    name = str(body.get('name') or '').strip()[:64]
    password = body.get('password')
    if not _safe_id(user_id) or not name or not isinstance(password, str) or not password or len(password) > 256:
        return {'error': 'bad user details'}, 400
    if '\n' in password or '\r' in password:
        return {'error': 'password cannot contain line breaks'}, 400
    mapping = _load_linux_users()
    username = mapping.get(user_id)
    created = False
    if username:
        try:
            pwd.getpwnam(username)
        except KeyError:
            mapping.pop(user_id, None)
            username = None
    if not username:
        slug = _linux_slug(name, user_id)
        username = slug
        n = 2
        while True:
            try:
                pwd.getpwnam(username)
                username = ('%s_%d' % (slug[:20], n))
                n += 1
                continue
            except KeyError:
                break
        r = run(['useradd', '-m', '-s', '/bin/bash', '-c', name, username], timeout=30)
        if r.returncode:
            return {'error': 'could not create Linux user: ' + (r.stderr or 'useradd failed').strip()[-160:]}, 500
        groups = ['sudo', 'audio', 'video', 'plugdev']
        usable = []
        for g in groups:
            try:
                grp.getgrnam(g)
                usable.append(g)
            except KeyError:
                pass
        if usable:
            run(['usermod', '-aG', ','.join(usable), username], timeout=30)
        mapping[user_id] = username
        _save_linux_users(mapping)
        created = True
    r = subprocess.run(['chpasswd'], input=('%s:%s' % (username, password)).encode(),
                       stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=20)
    if r.returncode:
        return {'error': 'could not set Linux password: ' + (r.stderr or b'chpasswd failed').decode('utf-8', 'replace').strip()[-160:]}, 500
    pw = pwd.getpwnam(username)
    run(['runuser', '-u', username, '--', 'mkdir', '-p'] +
        [os.path.join(pw.pw_dir, d) for d in ('Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos')])
    return {'ok': True, 'username': username, 'uid': pw.pw_uid, 'created': created}, 200


def _identity_for(user_id):
    pw = _linux_identity(user_id)
    if pw is None:
        try:
            pw = pwd.getpwnam('nos')
        except KeyError:
            return None
    return pw


def api_linux_me(user_id):
    pw = _identity_for(user_id)
    if pw is None:
        return {'error': 'no session user'}, 404
    return {'ok': True, 'user': pw.pw_name, 'home': pw.pw_dir}, 200


def _runtime_dir(pw):
    path = '/run/user/%d' % pw.pw_uid
    try:
        os.makedirs(path, exist_ok=True)
        os.chown(path, pw.pw_uid, pw.pw_gid)
        os.chmod(path, 0o700)
    except OSError:
        pass
    return path


def _spawn_linux(pw, env, argv, cwd):
    return subprocess.Popen(['runuser', '-u', pw.pw_name, '--', 'env'] + env + argv,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True, cwd=cwd)


def _kill_linux_procs(procs):
    for p in procs:
        try:
            os.killpg(p.pid, 15)
        except OSError:
            pass
    for p in procs:
        try:
            p.wait(timeout=3)
        except Exception:
            try:
                os.killpg(p.pid, 9)
            except OSError:
                pass


def api_linux_launch(body):
    cmd = str(body.get('cmd') or '').strip()
    name = str(body.get('name') or cmd).strip()[:60] or 'Linux app'
    if not cmd or len(cmd) > 300:
        return {'error': 'enter a command'}, 400
    try:
        argv = shlex.split(cmd)
    except ValueError as e:
        return {'error': 'bad command: ' + str(e)}, 400
    exe = argv[0] if argv else ''
    if not exe or (os.path.isabs(exe) and not os.access(exe, os.X_OK)) or \
            (not os.path.isabs(exe) and not shutil.which(exe)):
        return {'error': 'program not found: ' + exe}, 404
    for tool in ('Xvfb', 'x11vnc', 'websockify'):
        if not shutil.which(tool):
            return {'error': tool + ' is not installed on this machine'}, 501
    if not os.path.isfile('/usr/share/novnc/vnc.html'):
        return {'error': 'noVNC web files are not installed on this machine'}, 501
    with LINUX_LOCK:
        LINUX_SEQ[0] += 1
        app_id = 'x%d' % LINUX_SEQ[0]
        port = _free_port()
        vnc_port = _free_port()
        while vnc_port == port:
            vnc_port = _free_port()
        disp_num = 100 + LINUX_SEQ[0]
        disp = ':%d' % disp_num
        pw = _identity_for(body.get('user'))
        if pw is None:
            return {'error': 'no Linux user is available'}, 500
        runtime = _runtime_dir(pw)
        env = ['HOME=' + pw.pw_dir, 'USER=' + pw.pw_name, 'LOGNAME=' + pw.pw_name,
               'DISPLAY=' + disp, 'XDG_RUNTIME_DIR=' + runtime,
               'PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin']
        cwd = pw.pw_dir if os.path.isdir(pw.pw_dir) else None
        procs = []
        try:
            xvfb = _spawn_linux(pw, env, ['Xvfb', disp, '-screen', '0', '1024x768x24',
                                          '-nolisten', 'tcp', '-ac'], cwd)
            procs.append(xvfb)
        except OSError as e:
            return {'error': 'could not start Xvfb: ' + str(e)}, 500
        sock = '/tmp/.X11-unix/X%d' % disp_num
        deadline = time.time() + 10
        while time.time() < deadline and not os.path.exists(sock):
            if xvfb.poll() is not None:
                _kill_linux_procs(procs)
                return {'error': 'Xvfb exited before the display was ready'}, 500
            time.sleep(0.1)
        if not os.path.exists(sock):
            _kill_linux_procs(procs)
            return {'error': 'timed out waiting for the Xvfb display'}, 504
        try:
            procs.append(_spawn_linux(pw, env, ['x11vnc', '-display', disp,
                                                '-rfbport', str(vnc_port), '-localhost',
                                                '-nopw', '-forever', '-shared', '-quiet',
                                                '-noxdamage'], cwd))
            procs.append(_spawn_linux(pw, env, ['websockify', '--web=/usr/share/novnc',
                                                '127.0.0.1:%d' % port, '127.0.0.1:%d' % vnc_port], cwd))
            app = _spawn_linux(pw, env, argv, cwd)
            procs.append(app)
        except OSError as e:
            _kill_linux_procs(procs)
            return {'error': 'could not start the display bridge: ' + str(e)}, 500
        url = ('http://127.0.0.1:%d/vnc.html?autoconnect=true&resize=scale'
               '&reconnect=true&path=websockify' % port)
        LINUX_APPS[app_id] = {'pid': app.pid, 'procs': procs, 'port': port,
                              'vnc_port': vnc_port, 'display': disp,
                              'cmd': cmd, 'name': name, 'proc': app, 'url': url,
                              'owner': pw.pw_name}
        threading.Thread(target=_reap_linux, args=(app_id, app), daemon=True).start()
    deadline = time.time() + 15
    while time.time() < deadline:
        if any(p.poll() is not None for p in procs):
            with LINUX_LOCK:
                LINUX_APPS.pop(app_id, None)
            _kill_linux_procs(procs)
            return {'error': 'the display bridge exited before it was ready'}, 500
        ready = True
        for pnum in (port, vnc_port):
            s = socket.socket()
            s.settimeout(0.5)
            try:
                if s.connect_ex(('127.0.0.1', pnum)) != 0:
                    ready = False
            finally:
                s.close()
        if ready:
            return {'ok': True, 'id': app_id, 'name': name, 'url': url, 'cmd': cmd}, 200
        time.sleep(0.3)
    with LINUX_LOCK:
        LINUX_APPS.pop(app_id, None)
    _kill_linux_procs(procs)
    return {'error': 'timed out waiting for the Linux display'}, 504


def _reap_linux(app_id, proc):
    proc.wait()
    with LINUX_LOCK:
        rec = LINUX_APPS.get(app_id)
        if not rec or rec.get('proc') is not proc:
            return
        LINUX_APPS.pop(app_id, None)
        others = [p for p in rec.get('procs', []) if p is not proc]
    _kill_linux_procs(others)


def api_linux_stop(app_id):
    with LINUX_LOCK:
        rec = LINUX_APPS.pop(str(app_id or ''), None)
    if not rec:
        return {'ok': True}
    procs = rec.get('procs') or ([rec['proc']] if rec.get('proc') else [])
    _kill_linux_procs(procs)
    return {'ok': True}


def api_linux_list():
    with LINUX_LOCK:
        return {'apps': [{'id': k, 'name': v['name'], 'cmd': v['cmd'],
                          'port': v['port'],
                          'url': v.get('url') or 'http://127.0.0.1:%d/' % v['port'],
                          'owner': v.get('owner', 'nos')}
                         for k, v in LINUX_APPS.items()]}


def _chrome_decrypt(blob):
    if not isinstance(blob, (bytes, bytearray)):
        return ''
    if not blob:
        return ''
    if blob[:3] not in (b'v10', b'v11'):
        try:
            return blob.decode('utf-8')
        except UnicodeDecodeError:
            return ''
    key = hashlib.pbkdf2_hmac('sha1', b'peanuts', b'saltysalt', 1, 16).hex()
    r = subprocess.run(['openssl', 'enc', '-d', '-aes-128-cbc', '-K', key,
                        '-iv', '20' * 16], input=bytes(blob[3:]),
                       stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
    if r.returncode != 0:
        return ''
    try:
        return r.stdout.decode('utf-8')
    except UnicodeDecodeError:
        return ''


def api_passwords():
    paths = sorted(glob.glob('/home/nos/.config/chromium/*/Login Data'))
    out = []
    for db in paths:
        tmp = tempfile.mkdtemp(prefix='nos-pass-')
        try:
            copy = os.path.join(tmp, 'Login Data')
            shutil.copy2(db, copy)
            for suffix in ('-wal', '-shm'):
                if os.path.exists(db + suffix):
                    shutil.copy2(db + suffix, copy + suffix)
            con = sqlite3.connect(copy)
            con.row_factory = sqlite3.Row
            rows = con.execute(
                "SELECT origin_url, username_value, password_value, date_last_used "
                "FROM logins WHERE blacklisted_by_user = 0 OR blacklisted_by_user IS NULL"
            ).fetchall()
            con.close()
            for row in rows:
                out.append({
                    'origin': row['origin_url'] or '',
                    'username': row['username_value'] or '',
                    'password': _chrome_decrypt(row['password_value']),
                    'last_used': row['date_last_used'] or 0,
                })
        except (OSError, sqlite3.Error):
            pass
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    out.sort(key=lambda x: (-int(x.get('last_used') or 0), x['origin']))
    return {'ok': True, 'passwords': out, 'profile': paths[0] if paths else ''}


def _ver_tuple(v):
    nums = [int(x) for x in re.findall(r'\d+', str(v or ''))][:3]
    nums += [0] * (3 - len(nums))
    return tuple(nums)


def _release_info():
    req = urllib.request.Request(RELEASES_URL, headers={
        'User-Agent': 'nOS-updater', 'Accept': 'application/vnd.github+json'})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = json.load(r)
    tag = str(data.get('tag_name') or '')
    assets = data.get('assets') or []
    iso = next((a for a in assets if a.get('name') == 'nOS-browser-amd64.iso'), None)
    sums = next((a for a in assets if a.get('name') == 'SHA256SUMS'), None)
    return {'tag': tag, 'version': tag.lstrip('vV'), 'notes': data.get('body') or '',
            'published': data.get('published_at') or '',
            'iso': iso.get('browser_download_url') if iso else None,
            'iso_size': iso.get('size') if iso else 0,
            'sums': sums.get('browser_download_url') if sums else None}


def api_update_check():
    cur = read_version()
    try:
        rel = _release_info()
    except Exception as e:  # noqa: BLE001
        return {'ok': False, 'current': cur, 'installed': is_installed(),
                'error': 'could not reach GitHub: ' + str(e)[-160:]}
    if not rel['iso']:
        return {'ok': False, 'current': cur, 'installed': is_installed(),
                'error': 'the latest release has no ISO asset'}
    return {'ok': True, 'current': cur, 'latest': rel['version'], 'tag': rel['tag'],
            'installed': is_installed(),
            'available': _ver_tuple(rel['version']) > _ver_tuple(cur),
            'notes': rel['notes'][:600], 'published': rel['published']}


def api_update_install():
    if not is_installed():
        return {'error': 'updates apply to an installed nOS; boot the installed system first'}, 400
    with UPDATE_LOCK:
        if UPDATE['running']:
            return {'error': 'an update is already running'}, 409
        UPDATE.update(running=True, done=False, stage='checking', progress=0, error='')
    threading.Thread(target=do_update, daemon=True).start()
    return {'ok': True}, 200


def _set_update(**kw):
    with UPDATE_LOCK:
        UPDATE.update(kw)


def do_update():
    log('update: start')
    try:
        _set_update(stage='checking for the latest release')
        rel = _release_info()
        if _ver_tuple(rel['version']) <= _ver_tuple(read_version()):
            _set_update(running=False, done=True, stage='already up to date')
            return
        if not rel['iso'] or not rel['sums']:
            raise RuntimeError('release is missing the ISO or checksums')
        iso_path = '/var/tmp/nos-update.iso'
        _set_update(stage='downloading ' + rel['version'], progress=0)
        total = int(rel['iso_size'] or 0)
        got = 0
        req = urllib.request.Request(rel['iso'], headers={'User-Agent': 'nOS-updater'})
        with urllib.request.urlopen(req, timeout=60) as r, open(iso_path, 'wb') as f:
            while True:
                chunk = r.read(1 << 20)
                if not chunk:
                    break
                f.write(chunk)
                got += len(chunk)
                if total:
                    _set_update(progress=int(100 * got / total))
        h = hashlib.sha256()
        with open(iso_path, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                h.update(chunk)
        digest = h.hexdigest()
        _set_update(stage='verifying checksum', progress=100)
        req = urllib.request.Request(rel['sums'], headers={'User-Agent': 'nOS-updater'})
        with urllib.request.urlopen(req, timeout=30) as r:
            sums = r.read().decode('utf-8', 'replace')
        expected = ''
        for line in sums.splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[-1].lstrip('*') == 'nOS-browser-amd64.iso':
                expected = parts[0].lower()
        if not expected or expected != digest:
            raise RuntimeError('SHA256SUMS does not match the downloaded ISO')
        _set_update(stage='installing the system image', progress=100)
        subprocess.run(['systemctl', 'stop', 'nos-session'], timeout=30)
        mnt = '/mnt/nos-update'
        newroot = '/var/tmp/nos-newroot'
        os.makedirs(mnt, exist_ok=True)
        shutil.rmtree(newroot, ignore_errors=True)
        os.makedirs(newroot, exist_ok=True)
        if subprocess.run(['mount', '-o', 'loop,ro', iso_path, mnt]).returncode != 0:
            raise RuntimeError('could not mount the downloaded ISO')
        try:
            sq = os.path.join(mnt, 'live', 'filesystem.squashfs')
            r = subprocess.run(['unsquashfs', '-f', '-d', newroot, sq],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if r.returncode != 0:
                raise RuntimeError('could not unpack the new system image')
            r = subprocess.run(['rsync', '-aHAX', '--delete',
                                '--exclude=/home', '--exclude=/var/lib/nos',
                                '--exclude=/var/tmp', '--exclude=/proc', '--exclude=/sys',
                                '--exclude=/dev', '--exclude=/run', '--exclude=/tmp',
                                '--exclude=/mnt', '--exclude=/media', '--exclude=/lost+found',
                                '--exclude=/boot/grub', '--exclude=/boot/efi',
                                '--exclude=/etc/fstab', '--exclude=/etc/fstab.d',
                                '--exclude=/etc/nos/installed',
                                newroot + '/', '/'])
            if r.returncode != 0:
                raise RuntimeError('rsync failed with code %s' % r.returncode)
        finally:
            subprocess.run(['umount', mnt], timeout=30)
        os.remove(iso_path)
        shutil.rmtree(newroot, ignore_errors=True)
        with open(VERSION_FILE, 'w') as f:
            f.write(rel['version'] + '\n')
        _set_update(stage='restarting into ' + rel['version'], progress=100, done=True)
        subprocess.run(['sync'], timeout=60)
        log('update: installed ' + rel['version'] + ', rebooting')
        subprocess.Popen(['systemctl', 'reboot'])
    except Exception as e:  # noqa: BLE001 - report any failure to the UI
        log('update: ERROR ' + str(e))
        _set_update(running=False, error=str(e), stage='failed')


POWERWASH = {'running': False, 'error': ''}


def do_powerwash():
    log('powerwash: wiping user data')
    try:
        for name in os.listdir('/var/lib/nos'):
            p = os.path.join('/var/lib/nos', name)
            if os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p, ignore_errors=True)
            else:
                try:
                    os.remove(p)
                except OSError:
                    pass
        home = '/home/nos'
        for name in os.listdir(home):
            p = os.path.join(home, name)
            if os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p, ignore_errors=True)
            else:
                try:
                    os.remove(p)
                except OSError:
                    pass
        pw = pwd.getpwnam('nos')
        os.chown(home, pw.pw_uid, pw.pw_gid)
        os.chmod(home, 0o750)
        subprocess.run(['sync'], timeout=60)
        subprocess.Popen(['systemctl', 'reboot'])
    except Exception as e:  # noqa: BLE001
        POWERWASH['error'] = str(e)
        log('powerwash: ERROR ' + str(e))
    POWERWASH['running'] = False


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        pass

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def origin_ok(self):
        o = self.headers.get('Origin')
        return not o or o in ALLOWED_ORIGINS

    def token_ok(self):
        return self.headers.get('X-NOS-Token') == TOKEN

    def do_GET(self):
        if not self.origin_ok():
            return self.send_json({'error': 'bad origin'}, 403)
        u0 = urlparse(self.path)
        if u0.path.startswith('/proxy/'):
            target, _ = self._proxy_target(u0)
            if not target:
                return self.send_json({'error': 'bad proxy target'}, 400)
            return proxy_request('GET', target, self.headers, None, self)
        if u0.path == '/ws/terminal':
            return self.ws_terminal(parse_qs(u0.query))
        t0 = time.time()
        log('GET %s start' % self.path.split('?')[0])
        try:
            return self._do_GET()
        finally:
            log('GET %s done %dms' % (self.path.split('?')[0], (time.time() - t0) * 1000))

    def _proxy_target(self, u):
        rest = u.path[len('/proxy/'):]
        parts = rest.split('/', 2)
        if len(parts) < 2 or parts[0] not in ('http', 'https') or not parts[1]:
            return None, None
        scheme, netloc = parts[0], parts[1]
        path = '/' + parts[2] if len(parts) > 2 else '/'
        target = scheme + '://' + netloc + path
        if u.query:
            target += '?' + u.query
        return target, '/proxy/' + scheme + '/' + netloc

    def proxy_post(self, u):
        target, _ = self._proxy_target(u)
        if not target:
            return self.send_json({'error': 'bad proxy target'}, 400)
        length = int(self.headers.get('Content-Length') or 0)
        if length > 16 * 1024 * 1024:
            return self.send_json({'error': 'body too large'}, 413)
        body = self.rfile.read(length) if length else None
        return proxy_request('POST', target, self.headers, body, self)

    def ws_terminal(self, qs):
        key = self.headers.get('Sec-WebSocket-Key')
        if (not key or self.headers.get('Upgrade', '').lower() != 'websocket'
                or qs.get('t', [''])[0] != TOKEN):
            return self.send_json({'error': 'unauthorized'}, 403)
        accept = base64.b64encode(hashlib.sha1(
            (key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        self.send_response(101)
        self.send_header('Upgrade', 'websocket')
        self.send_header('Connection', 'Upgrade')
        self.send_header('Sec-WebSocket-Accept', accept)
        self.end_headers()
        self.close_connection = True
        pw = _identity_for(qs.get('u', [''])[0])
        if pw is None:
            return
        pid, fd = __import__('pty').fork()
        if pid == 0:
            try:
                try:
                    os.setgroups(os.getgrouplist(pw.pw_name, pw.pw_gid))
                except OSError:
                    try:
                        os.setgroups([])
                    except OSError:
                        pass
                os.setgid(pw.pw_gid)
                os.setuid(pw.pw_uid)
                os.chdir(pw.pw_dir)
                os.environ.clear()
                os.environ.update({'HOME': pw.pw_dir, 'USER': pw.pw_name, 'LOGNAME': pw.pw_name,
                                   'SHELL': '/bin/bash', 'TERM': 'xterm-256color',
                                   'XDG_RUNTIME_DIR': '/run/user/%d' % pw.pw_uid,
                                   'PATH': '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
                                   'LANG': 'C.UTF-8'})
                os.execv('/bin/bash', ['-bash'])
            finally:
                os._exit(127)
        try:
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
        except OSError:
            pass
        buf = b''
        sock = self.connection
        try:
            while True:
                r, _, _ = select.select([sock, fd], [], [], 1.0)
                if sock in r:
                    chunk = sock.recv(65536)
                    if not chunk:
                        break
                    buf += chunk
                    frames, buf = _ws_frames(buf)
                    for opcode, payload in frames:
                        if opcode == 0x8:
                            raise SystemExit
                        if opcode == 0x9:
                            sock.sendall(_ws_frame(0xA, payload))
                            continue
                        if opcode == 0xA:
                            continue
                        if opcode == 0x1 and payload[:1] == b'{':
                            try:
                                msg = json.loads(payload.decode('utf-8'))
                            except ValueError:
                                msg = None
                            if isinstance(msg, dict) and msg.get('type') == 'resize':
                                cols = max(2, min(500, int(msg.get('cols') or 80)))
                                rows = max(1, min(200, int(msg.get('rows') or 24)))
                                try:
                                    fcntl.ioctl(fd, termios.TIOCSWINSZ,
                                                struct.pack('HHHH', rows, cols, 0, 0))
                                except OSError:
                                    pass
                                continue
                        if opcode in (0x0, 0x1, 0x2):
                            os.write(fd, payload)
                if fd in r:
                    try:
                        out = os.read(fd, 65536)
                    except OSError:
                        break
                    if not out:
                        break
                    sock.sendall(_ws_frame(0x2, out))
        except (SystemExit, OSError):
            pass
        finally:
            try:
                sock.sendall(_ws_frame(0x8))
            except OSError:
                pass
            try:
                os.close(fd)
            except OSError:
                pass
            try:
                os.kill(pid, 15)
            except OSError:
                pass
            try:
                os.waitpid(pid, 0)
            except OSError:
                pass

    def _do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path == '/api/storage':
            return self.send_json(api_storage())
        if u.path == '/api/disks':
            return self.send_json(api_disks())
        if u.path == '/api/battery':
            return self.send_json(api_battery())
        if u.path == '/api/network':
            return self.send_json(api_network())
        if u.path == '/api/bluetooth':
            return self.send_json(api_bluetooth())
        if u.path == '/api/status':
            net = api_network()
            bt = api_bluetooth()
            bt.pop('devices', None)   # tray only needs powered/adapter; keep status fast
            return self.send_json({'battery': api_battery(), 'network': net,
                                   'bluetooth': bt,
                                   'install_live': live_medium() is not None,
                                   'installed': is_installed(),
                                   'version': read_version(),
                                   'online': os.path.exists('/run/nm-online') or net['state'] not in ('', 'disconnected', 'asleep')})
        if u.path == '/api/session':
            return self.send_json({'token': TOKEN})
        if u.path == '/api/drives':
            return self.send_json(api_drives())
        if u.path == '/api/version':
            return self.send_json({'version': read_version(), 'installed': is_installed()})
        if u.path == '/api/users':
            return self.send_json({'ok': True, 'users': load_users()})
        if u.path.startswith('/api/state/'):
            user = unquote(u.path[len('/api/state/'):])
            if not _safe_id(user):
                return self.send_json({'error': 'bad user'}, 400)
            return self.send_json({'ok': True, 'data': load_state(user)})
        if u.path == '/api/linux/list':
            return self.send_json(api_linux_list())
        if u.path == '/api/linux/me':
            res, code = api_linux_me(qs.get('u', [''])[0])
            return self.send_json(res, code)
        if u.path == '/api/passwords':
            if not self.token_ok():
                return self.send_json({'error': 'unauthorized'}, 403)
            self.send_response(200)
            data = json.dumps(api_passwords()).encode()
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)
            return
        if u.path == '/api/update/status':
            with UPDATE_LOCK:
                st = dict(UPDATE)
            st.update({'ok': True, 'current': read_version(), 'installed': is_installed()})
            return self.send_json(st)
        if u.path == '/api/update/check':
            return self.send_json(api_update_check())
        if u.path == '/api/powerwash/status':
            return self.send_json({'ok': True, 'running': POWERWASH['running'], 'error': POWERWASH['error']})
        if u.path == '/api/brightness':
            return self.send_json(api_brightness())
        if u.path == '/api/volume':
            return self.send_json(api_volume())
        if u.path == '/api/display':
            return self.send_json(api_display())
        if u.path == '/api/search':
            return self.send_json(api_search(qs.get('q', [''])[0],
                                             int(qs.get('limit', ['40'])[0] or 40)))
        if u.path == '/api/windows':
            return self.send_json(api_windows())
        if u.path == '/api/install/status':
            return self.send_json({**{k: v for k, v in INSTALL.items()},
                                   'live': live_medium() is not None,
                                   'log': '\n'.join(INSTALL['log'][-60:])})
        if u.path == '/api/files':
            path = safe_path(qs, READ_PREFIXES)
            if not path or any(path == p or path.startswith(p + '/') for p in SKIP_LISTING):
                return self.send_json({'error': 'forbidden'}, 403)
            if not os.path.isdir(path):
                return self.send_json({'error': 'not found'}, 404)
            entries = []
            try:
                for name in sorted(os.listdir(path), key=str.lower):
                    if name.startswith('.'):
                        continue
                    full = os.path.join(path, name)
                    st = os.lstat(full)
                    entries.append({'name': name, 'path': full, 'dir': os.path.isdir(full)
                                    and not os.path.islink(full), 'size': st.st_size,
                                    'mtime': int(st.st_mtime)})
                entries.sort(key=lambda e: (not e['dir'], e['name'].lower()))
            except PermissionError:
                return self.send_json({'error': 'permission denied'}, 403)
            return self.send_json({'path': path, 'entries': entries})
        if u.path == '/api/file':
            path = safe_path(qs, READ_PREFIXES)
            if not path or not os.path.isfile(path):
                return self.send_json({'error': 'not found'}, 404)
            try:
                with open(path, 'rb') as f:
                    data = f.read()
            except PermissionError:
                return self.send_json({'error': 'permission denied'}, 403)
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Disposition', 'attachment; filename="%s"'
                             % os.path.basename(path).replace('"', ''))
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if u.path == '/' or u.path == '/index.html':
            self.send_response(302)
            self.send_header('Location', '/lemonos/index.html')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        return self.serve_static(u.path)

    def serve_static(self, path):
        rel = os.path.normpath(unquote(path)).lstrip('/')
        full = os.path.realpath(os.path.join(DOCROOT, rel))
        if os.path.isdir(full):
            full = os.path.join(full, 'index.html')
        if not full.startswith(DOCROOT + '/') or not os.path.isfile(full):
            return self.send_json({'error': 'not found'}, 404)
        ctype = 'application/octet-stream'
        if full.endswith(('.html', '.htm')):
            ctype = 'text/html; charset=utf-8'
        elif full.endswith('.css'):
            ctype = 'text/css'
        elif full.endswith('.js'):
            ctype = 'application/javascript'
        elif full.endswith('.svg'):
            ctype = 'image/svg+xml'
        elif full.endswith(('.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico')):
            ctype = 'image/' + full.rsplit('.', 1)[1].replace('jpg', 'jpeg')
        elif full.endswith('.json'):
            ctype = 'application/json'
        elif full.endswith('.woff2'):
            ctype = 'font/woff2'
        with open(full, 'rb') as f:
            data = f.read()
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        self.wfile.write(data)

    def do_DELETE(self):
        if not self.origin_ok() or not self.token_ok():
            return self.send_json({'error': 'unauthorized'}, 403)
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        if u.path.startswith('/api/state/'):
            parts = u.path[len('/api/state/'):].split('/')
            user = unquote(parts[0])
            if not _safe_id(user):
                return self.send_json({'error': 'bad user'}, 400)
            if len(parts) == 1:
                try:
                    os.remove(_state_path(user))
                except OSError:
                    pass
                return self.send_json({'ok': True})
            app = unquote(parts[1])
            key = unquote('/'.join(parts[2:]))
            data = load_state(user)
            if isinstance(data.get(app), dict):
                data[app].pop(key, None)
                save_state(user, data)
            return self.send_json({'ok': True})
        path = safe_path(qs, DELETE_PREFIXES)
        if not path:
            return self.send_json({'error': 'forbidden'}, 403)
        pw = _identity_for(qs.get('u', [''])[0])
        if not pw:
            return self.send_json({'error': 'no session user'}, 404)
        r = run(['runuser', '-u', pw.pw_name, '--', 'rm', '-rf', '--', path])
        if r.returncode:
            return self.send_json({'error': (r.stderr or 'delete failed').strip()[-200:]}, 400)
        return self.send_json({'ok': True})

    def do_POST(self):
        u = urlparse(self.path)
        if u.path.startswith('/proxy/'):
            if not self.origin_ok():
                return self.send_json({'error': 'bad origin'}, 403)
            return self.proxy_post(u)
        if not self.origin_ok() or not self.token_ok():
            return self.send_json({'error': 'unauthorized'}, 403)
        length = int(self.headers.get('Content-Length') or 0)
        body = {}
        if length:
            try:
                body = json.loads(self.rfile.read(length) or b'{}')
            except ValueError:
                return self.send_json({'error': 'bad json'}, 400)
        if u.path == '/api/files':
            parent = os.path.realpath(str(body.get('dir', '')))
            name = str(body.get('name', '')).strip()
            if not name or '/' in name or name in ('.', '..') or name.startswith('.'):
                return self.send_json({'error': 'bad name'}, 400)
            if not any(parent.startswith(p) for p in WRITE_PREFIXES):
                return self.send_json({'error': 'forbidden'}, 403)
            dest = os.path.join(parent, name)
            if os.path.exists(dest):
                return self.send_json({'error': 'already exists'}, 409)
            pw = _identity_for(str(body.get('user') or ''))
            if not pw:
                return self.send_json({'error': 'no session user'}, 404)
            r = run(['runuser', '-u', pw.pw_name, '--', 'mkdir', '--', dest])
            if r.returncode:
                return self.send_json({'error': (r.stderr or 'mkdir failed').strip()[-200:]}, 400)
            return self.send_json({'ok': True, 'path': dest})
        if u.path == '/api/files/rename':
            src = os.path.realpath(str(body.get('path', '')))
            name = str(body.get('name', '')).strip()
            if not name or '/' in name or name in ('.', '..') or name.startswith('.'):
                return self.send_json({'error': 'bad name'}, 400)
            if not any(src.startswith(p) for p in WRITE_PREFIXES) or not os.path.exists(src):
                return self.send_json({'error': 'forbidden'}, 403)
            dest = os.path.join(os.path.dirname(src), name)
            if os.path.exists(dest):
                return self.send_json({'error': 'already exists'}, 409)
            r = run(['runuser', '-u', 'nos', '--', 'mv', '--', src, dest])
            if r.returncode:
                return self.send_json({'error': (r.stderr or 'rename failed').strip()[-200:]}, 400)
            return self.send_json({'ok': True, 'path': dest})
        if u.path == '/api/users':
            if not isinstance(body, list) or len(body) > 50:
                return self.send_json({'error': 'bad users'}, 400)
            clean = []
            for item in body:
                if (isinstance(item, dict) and isinstance(item.get('id'), str)
                        and _safe_id(item['id']) and isinstance(item.get('name'), str)
                        and isinstance(item.get('salt'), str) and isinstance(item.get('hash'), str)):
                    clean.append({k: item[k] for k in ('id', 'name', 'salt', 'hash', 'created')
                                  if k in item})
            save_users(clean)
            return self.send_json({'ok': True})
        if u.path.startswith('/api/state/'):
            parts = u.path[len('/api/state/'):].split('/')
            user = unquote(parts[0])
            if not _safe_id(user) or len(parts) < 3:
                return self.send_json({'error': 'bad state key'}, 400)
            app = unquote(parts[1])
            key = unquote('/'.join(parts[2:]))
            data = load_state(user)
            bucket = data.get(app) if isinstance(data.get(app), dict) else {}
            bucket[key] = body
            data[app] = bucket
            save_state(user, data)
            return self.send_json({'ok': True})
        if u.path == '/api/linux/user':
            res, code = api_linux_user(body)
            return self.send_json(res, code)
        if u.path == '/api/linux/launch':
            res, code = api_linux_launch(body)
            return self.send_json(res, code)
        if u.path == '/api/linux/stop':
            return self.send_json(api_linux_stop(body.get('id', '')))
        if u.path == '/api/update/install':
            res, code = api_update_install()
            return self.send_json(res, code)
        if u.path == '/api/powerwash':
            if POWERWASH['running']:
                return self.send_json({'error': 'powerwash already running'}, 409)
            POWERWASH.update(running=True, error='')
            threading.Thread(target=do_powerwash, daemon=True).start()
            return self.send_json({'ok': True})
        if u.path == '/api/install':
            disk = body.get('disk', '')
            if not re.fullmatch(r'/dev/(sd[a-z]|nvme[0-9]+|vd[a-z]|mmcblk[0-9]+)', disk or ''):
                return self.send_json({'error': 'bad disk'}, 400)
            if live_medium() is None:
                return self.send_json({'error': 'not running from the install ISO'}, 400)
            with INSTALL_LOCK:
                if INSTALL['running']:
                    return self.send_json({'error': 'install already running'}, 409)
                INSTALL.update(running=True, done=False, error='', log=[])
            threading.Thread(target=do_install, args=(disk,), daemon=True).start()
            return self.send_json({'ok': True})
        if u.path == '/api/brightness':
            return self.send_json(set_brightness(body.get('pct', 50)))
        if u.path == '/api/volume':
            if body.get('muted') is not None:
                xrun(['pactl', 'set-sink-mute', '@DEFAULT_SINK@',
                     '1' if body['muted'] else '0'])
                return self.send_json(api_volume())
            return self.send_json(set_volume(body.get('pct', 50)))
        if u.path == '/api/display':
            return self.send_json(set_display(body.get('mode', '')))
        if u.path == '/api/power':
            act = body.get('action', '')
            if act == 'poweroff':
                subprocess.Popen(['systemctl', 'poweroff'])
            elif act == 'suspend':
                subprocess.Popen(['systemctl', 'suspend'])
            elif act == 'reboot':
                subprocess.Popen(['systemctl', 'reboot'])
            elif act == 'logout':
                subprocess.Popen(['systemctl', 'restart', 'nos-session'])
            else:
                return self.send_json({'error': 'bad action'}, 400)
            return self.send_json({'ok': True})
        if u.path == '/api/screenshot':
            return self.send_json(api_screenshot(body.get('mode', 'full')))
        if u.path == '/api/launch':
            return self.send_json(launch_app(body.get('app', 'browser'), body.get('url')))
        if u.path == '/api/windows/close':
            return self.send_json(close_window(body.get('pid')))
        if u.path == '/api/reboot':
            subprocess.Popen(['systemctl', 'reboot'])
            return self.send_json({'ok': True})
        if u.path == '/api/wifi/connect':
            ssid, pw = body.get('ssid', ''), body.get('pass', '')
            if not ssid:
                return self.send_json({'error': 'no ssid'}, 400)
            cmd = ['nmcli', 'dev', 'wifi', 'connect', ssid]
            if pw:
                cmd += ['password', pw]
            r = run(cmd, timeout=60)
            if r.returncode:
                return self.send_json({'error': (r.stderr or r.stdout).strip()[-200:]}, 400)
            return self.send_json({'ok': True})
        if u.path == '/api/wifi/toggle':
            want = bool(body.get('on'))
            r = run(['nmcli', 'radio', 'wifi', 'on' if want else 'off'])
            if r.returncode:
                r = run(['rfkill', 'unblock' if want else 'block', 'wifi'])
            state = api_network()
            err = '' if r.returncode == 0 else (r.stderr or r.stdout or 'failed').strip()[-160:]
            return self.send_json({'ok': r.returncode == 0 and state['wifi_on'] == want,
                                   'wifi_on': state['wifi_on'], 'error': err})
        if u.path == '/api/bluetooth/toggle':
            r = run(['bluetoothctl', 'power', 'on' if body.get('on') else 'off'], timeout=15)
            return self.send_json({'ok': r.returncode == 0})
        if u.path == '/api/bluetooth/scan':
            run(['bluetoothctl', 'scan', 'on'], timeout=2)
            time.sleep(6)
            run(['bluetoothctl', 'scan', 'off'], timeout=5)
            return self.send_json(api_bluetooth())
        if u.path == '/api/bluetooth/connect':
            mac = body.get('mac', '')
            if not re.fullmatch(r'([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}', mac or ''):
                return self.send_json({'error': 'bad mac'}, 400)
            r = run(['bluetoothctl', 'connect', mac], timeout=30)
            if r.returncode:
                run(['bluetoothctl', 'trust', mac], timeout=15)
                r = run(['bluetoothctl', 'connect', mac], timeout=30)
            if r.returncode:
                return self.send_json({'error': (r.stderr or r.stdout).strip()[-200:] or 'connection failed'}, 400)
            return self.send_json({'ok': True})
        return self.send_json({'error': 'not found'}, 404)


def live_medium():
    for cand in ('/lib/live/mount/medium', '/run/live/medium',
                 '/lib/live/medium'):
        if os.path.isdir(os.path.join(cand, 'live')):
            return cand
    return None


def ilog(msg):
    INSTALL['log'].append('[%s] %s' % (time.strftime('%H:%M:%S'), msg))
    log('install: ' + msg)


def do_install(disk):
    INSTALL['step'] = ''
    INSTALL['log'] = []
    ilog('installing to ' + disk)
    try:
        p = subprocess.Popen(['/bin/sh', '/opt/nos/install.sh', disk],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             text=True, bufsize=1, start_new_session=True,
                             env=dict(os.environ, PATH='/usr/sbin:/usr/bin:/sbin:/bin'))
        for line in p.stdout:
            line = line.rstrip()
            if not line:
                continue
            if line.startswith('STEP: '):
                INSTALL['step'] = line[6:]
            ilog(line)
        code = p.wait(timeout=5400)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(p.pid, 9)
        except OSError:
            pass
        code = -1
        INSTALL['error'] = 'installer timed out'
        ilog('ERROR: installer timed out')
    except Exception as e:  # noqa: BLE001 - surface anything as install state
        code = -1
        INSTALL['error'] = str(e)
        ilog('ERROR: ' + str(e))
    finally:
        INSTALL['running'] = False
    if code == 0 and not INSTALL['error']:
        INSTALL['done'] = True
        ilog('install complete: reboot to boot from the disk')
    elif not INSTALL['error']:
        INSTALL['error'] = 'installer exited with code %s' % code
        ilog('ERROR: installer exited with code %s' % code)


if __name__ == '__main__':
    os.makedirs('/opt/nos', exist_ok=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
