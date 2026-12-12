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
import glob
import pwd
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

DOCROOT = '/opt/nos'
TOKEN = secrets.token_hex(16)
ALLOWED_ORIGINS = ('http://127.0.0.1:8080', 'http://localhost:8080')
XENV = {'DISPLAY': ':0', 'XAUTHORITY': '/home/nos/.Xauthority',
        'XDG_RUNTIME_DIR': '/run/user/1000'}
WINDOWS = []   # native apps launched from the desktop
PORT = 8080
READ_PREFIXES = ('/home/', '/media/', '/opt/', '/srv/', '/tmp/', '/usr/share/', '/var/', '/root/')
DELETE_PREFIXES = ('/home/', '/media/', '/tmp/')
SKIP_LISTING = ('/proc', '/sys', '/dev')
INSTALL_LOCK = threading.Lock()
INSTALL = {'running': False, 'done': False, 'error': '', 'log': []}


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
    # created as root: hand it to the session user or scrot cannot write
    try:
        st = pwd.getpwnam('nos')
        os.chown(d, st.pw_uid, st.pw_gid)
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
        t0 = time.time()
        log('GET %s start' % self.path.split('?')[0])
        try:
            return self._do_GET()
        finally:
            log('GET %s done %dms' % (self.path.split('?')[0], (time.time() - t0) * 1000))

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
                                   'bluetooth': bt, 'online': os.path.exists('/run/nm-online') or net['state'] not in ('', 'disconnected', 'asleep')})
        if u.path == '/api/session':
            return self.send_json({'token': TOKEN})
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
                                   'log': '\n'.join(INSTALL['log'][-40:])})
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
        path = safe_path(qs, DELETE_PREFIXES)
        if not path:
            return self.send_json({'error': 'forbidden'}, 403)
        try:
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path)
            else:
                os.remove(path)
            return self.send_json({'ok': True})
        except OSError as e:
            return self.send_json({'error': str(e)}, 400)

    def do_POST(self):
        if not self.origin_ok() or not self.token_ok():
            return self.send_json({'error': 'unauthorized'}, 403)
        u = urlparse(self.path)
        length = int(self.headers.get('Content-Length') or 0)
        body = {}
        if length:
            try:
                body = json.loads(self.rfile.read(length) or b'{}')
            except ValueError:
                return self.send_json({'error': 'bad json'}, 400)
        if u.path == '/api/install':
            disk = body.get('disk', '')
            if not re.fullmatch(r'/dev/(sd[a-z]|nvme[0-9]+|vd[a-z]|mmcblk[0-9]+)', disk or ''):
                return self.send_json({'error': 'bad disk'}, 400)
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
            r = run(['nmcli', 'radio', 'wifi', 'on' if body.get('on') else 'off'])
            return self.send_json({'ok': r.returncode == 0})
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


def log(msg):
    INSTALL['log'].append('[%s] %s' % (time.strftime('%H:%M:%S'), msg))


def squashfs_source():
    for cand in ('/run/live/medium/live/filesystem.squashfs',
                 '/lib/live/medium/live/filesystem.squashfs',
                 '/run/live/patch/live/filesystem.squashfs'):
        if os.path.exists(cand):
            return cand
    return None


def do_install(disk):
    T = '/mnt/nos-target'
    try:
        log('Install target: ' + disk)
        if not os.path.exists(disk):
            raise RuntimeError('disk not found')
        r = run(['wipefs', '-a', disk])
        if r.returncode:
            raise RuntimeError('wipefs: ' + r.stderr.strip())
        for cmd in (['parted', '-s', disk, 'mklabel', 'gpt'],
                    ['parted', '-s', disk, 'mkpart', 'ESP', 'fat32', '1MiB', '513MiB'],
                    ['parted', '-s', disk, 'set', '1', 'esp', 'on'],
                    ['parted', '-s', disk, 'mkpart', 'root', 'ext4', '513MiB', '100%']):
            r = run(cmd)
            if r.returncode:
                raise RuntimeError('parted: ' + r.stderr.strip())
        r = run(['partprobe', disk])
        time.sleep(2)
        p1, p2 = disk + 'p1', disk + 'p2'
        if not os.path.exists(p1):
            p1, p2 = disk + '1', disk + '2'
        for cmd, part in ((['mkfs.vfat', '-F32', p1], p1), (['mkfs.ext4', '-F', p2], p2)):
            r = run(cmd)
            if r.returncode:
                raise RuntimeError('mkfs %s: %s' % (part, r.stderr.strip()))
        log('Partitions created')
        shutil.rmtree(T, ignore_errors=True)
        os.makedirs(T + '/boot/efi', exist_ok=True)
        r = run(['mount', p2, T])
        if r.returncode:
            raise RuntimeError('mount root: ' + r.stderr.strip())
        r = run(['mount', p1, T + '/boot/efi'])
        if r.returncode:
            raise RuntimeError('mount esp: ' + r.stderr.strip())
        src = squashfs_source()
        if not src:
            raise RuntimeError('live squashfs not found')
        log('Copying system (this takes a few minutes)...')
        r = run(['unsquashfs', '-f', '-d', T, src], timeout=3600)
        if r.returncode:
            raise RuntimeError('unsquashfs: ' + (r.stderr or r.stdout).strip()[-300:])
        log('System copied; configuring bootloader')
        ruid = run(['blkid', '-s', 'UUID', '-o', 'value', p2]).stdout.strip()
        euid = run(['blkid', '-s', 'UUID', '-o', 'value', p1]).stdout.strip()
        with open(T + '/etc/fstab', 'w') as f:
            f.write('UUID=%s / ext4 errors=remount-ro 0 1\n' % ruid)
            f.write('UUID=%s /boot/efi vfat defaults 0 2\n' % euid)
        for m in ('/dev', '/dev/pts', '/proc', '/sys'):
            r = run(['mount', '--bind', m, T + m])
            if r.returncode:
                raise RuntimeError('bind %s: %s' % (m, r.stderr.strip()))
        for cmd in (['grub-install', '--target=x86_64-efi', '--efi-directory=/boot/efi',
                     '--boot-directory=/boot', '--removable'],
                    ['grub-install', '--target=i386-pc', disk],
                    ['update-grub']):
            r = run(['chroot', T] + cmd, timeout=1200)
            if r.returncode and cmd[1] != 'i386-pc':
                raise RuntimeError(' '.join(cmd) + ': ' + r.stderr.strip()[-300:])
            log('done: ' + ' '.join(cmd))
        for m in ('/dev/pts', '/dev', '/proc', '/sys'):
            run(['umount', '-l', T + m])
        run(['umount', T + '/boot/efi'])
        run(['umount', T])
        INSTALL['done'] = True
        log('INSTALL COMPLETE - you can reboot into your new nOS now')
    except Exception as e:
        INSTALL['error'] = str(e)
        log('ERROR: ' + str(e))
        for m in ('/dev/pts', '/dev', '/proc', '/sys', '/boot/efi', T):
            run(['umount', '-l', m])
    finally:
        INSTALL['running'] = False


if __name__ == '__main__':
    os.makedirs('/opt/nos', exist_ok=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
