(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M8 10l2 2-2 2M13 14h3"/></svg>';
  const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock';
  const SHORTCUTS = 'linuxShortcuts';

  function sessionUserId() {
    const s = Auth.getSession();
    return s && !s.ephemeral && s.userId && s.userId !== 'guest' ? s.userId : '';
  }

  function launch(cmd, name) {
    return nosPost('/api/linux/launch', { cmd, name, user: sessionUserId() });
  }

  function shortcutId(cmd, name) {
    const raw = (name + '\u0000' + cmd);
    let h = 0;
    for (let i = 0; i < raw.length; i += 1) h = ((h << 5) - h + raw.charCodeAt(i)) | 0;
    return 'lnx_' + Math.abs(h).toString(36);
  }

  let refreshRunning = null;

  function stopById(id) {
    if (typeof nosPost !== 'function' || !id) return;
    nosPost('/api/linux/stop', { id }).then(() => {
      if (refreshRunning) refreshRunning();
    }).catch(() => {});
  }

  function openLinuxWindow(rec) {
    const appId = 'linux_' + rec.id;
    CUSTOM_APPS[appId] = {
      id: appId,
      name: rec.name || rec.cmd,
      shortName: (rec.name || rec.cmd || 'Linux').slice(0, 20),
      icon: ICON,
      width: 960,
      height: 640,
      singleton: true,
      desktop: false,
      mount(root, win) {
        const shell = UI.el('div', 'app');
        const frame = UI.el('iframe', 'emb-frame');
        frame.setAttribute('sandbox', SANDBOX);
        frame.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');
        frame.setAttribute('title', rec.name || rec.cmd);
        frame.src = rec.url;
        shell.appendChild(frame);
        root.appendChild(shell);
        win.setTitle(rec.name || rec.cmd);
        let stopped = false;
        if (win && win.onClose) {
          win.onClose(() => {
            if (stopped) return;
            stopped = true;
            stopById(rec.id);
            delete CUSTOM_APPS[appId];
          });
        }
      }
    };
    WM.open(appId);
  }

  function shortcutList() {
    const prefs = WM.getPrefs ? WM.getPrefs() : {};
    const list = Array.isArray(prefs[SHORTCUTS]) ? prefs[SHORTCUTS] : [];
    return list.filter((sc) => sc && sc.id && sc.cmd && sc.name);
  }

  function saveShortcuts(list) {
    if (WM.setPref) WM.setPref(SHORTCUTS, list);
  }

  function registerShortcut(sc) {
    CUSTOM_APPS[sc.id] = {
      id: sc.id,
      name: sc.name,
      shortName: sc.name.slice(0, 20),
      icon: ICON,
      width: 960,
      height: 640,
      singleton: true,
      desktop: true,
      linuxShortcut: true,
      mount(root, win) {
        const shell = UI.el('div', 'app');
        const loading = UI.el('div', 'app-empty');
        loading.appendChild(UI.el('strong', '', 'Starting ' + sc.name));
        loading.appendChild(UI.el('p', '', 'Opening the Linux app in its own window…'));
        const frame = UI.el('iframe', 'emb-frame');
        frame.hidden = true;
        frame.setAttribute('sandbox', SANDBOX);
        frame.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');
        frame.setAttribute('title', sc.name);
        shell.append(loading, frame);
        root.appendChild(shell);
        win.setTitle(sc.name);
        let closed = false;
        let rec = null;
        if (win && win.onClose) {
          win.onClose(() => {
            closed = true;
            if (rec) stopById(rec.id);
          });
        }
        launch(sc.cmd, sc.name).then((r) => {
          if (closed) { if (r && r.ok) stopById(r.id); return; }
          if (!r || !r.ok || !r.url) {
            loading.textContent = '';
            loading.appendChild(UI.el('strong', '', 'Could not start ' + sc.name));
            loading.appendChild(UI.el('p', '', (r && r.error) || 'The Linux app did not start.'));
            return;
          }
          rec = r;
          frame.src = r.url;
          frame.hidden = false;
          loading.hidden = true;
        }).catch(() => {
          if (closed) return;
          loading.textContent = '';
          loading.appendChild(UI.el('strong', '', 'Could not start ' + sc.name));
          loading.appendChild(UI.el('p', '', 'The host bridge did not respond.'));
        });
      }
    };
  }

  function restoreShortcuts() {
    Object.keys(CUSTOM_APPS).forEach((id) => {
      if (id.indexOf('lnx_') === 0) delete CUSTOM_APPS[id];
    });
    shortcutList().forEach(registerShortcut);
  }

  function addShortcut(name, cmd) {
    const id = shortcutId(cmd, name);
    const list = shortcutList();
    if (list.some((sc) => sc.id === id)) return false;
    const sc = { id, name: name || cmd, cmd };
    list.push(sc);
    saveShortcuts(list);
    registerShortcut(sc);
    if (WM.refreshLauncher) WM.refreshLauncher();
    return true;
  }

  function removeShortcut(appId) {
    saveShortcuts(shortcutList().filter((sc) => sc.id !== appId));
    delete CUSTOM_APPS[appId];
    if (WM.refreshLauncher) WM.refreshLauncher();
  }

  window.LinuxApps = {
    restore: restoreShortcuts,
    shortcutList,
    launchShortcut(appId) {
      if (!CUSTOM_APPS[appId]) restoreShortcuts();
      WM.open(appId);
    },
    addShortcut,
    removeShortcut
  };

  APPS.linux = {
    id: 'linux',
    name: 'Linux apps',
    shortName: 'Linux',
    icon: ICON,
    width: 720,
    height: 520,
    singleton: true,
    desktop: true,

    mount(root, win) {
      const shell = UI.el('div', 'app');
      const body = UI.el('div', 'app-scroll br-launch');
      const status = UI.status();
      const note = UI.el('span', 'app-status-grow', 'Linux apps streamed on this machine');
      status.appendChild(note);
      shell.append(body, status);
      root.appendChild(shell);
      win.setTitle('Linux apps');

      body.append(
        UI.el('h2', 'set-h', 'Run a Linux app'),
        UI.el('p', 'set-hint', 'Enter a program installed on this machine. It opens in a window streamed from this machine.'));
      const bar = UI.el('div', 'br-launch-bar');
      const input = UI.el('input', 'br-address');
      input.type = 'text';
      input.placeholder = 'e.g. xterm, xclock, xeyes';
      input.setAttribute('aria-label', 'Program command');
      const go = UI.el('button', 'btn', 'Launch');
      go.type = 'button';
      bar.append(input, go);
      body.appendChild(bar);

      const runningHead = UI.el('h2', 'set-h', 'Running');
      const runningList = UI.el('div', 'set-list');
      body.append(runningHead, runningList);

      async function refresh() {
        const j = await nosGet('/api/linux/list');
        runningList.textContent = '';
        const apps = (j && j.apps) || [];
        if (!apps.length) {
          runningList.appendChild(UI.el('p', 'set-hint', 'Nothing running.'));
          return;
        }
        apps.forEach((a) => {
          const row = UI.el('div', 'set-row');
          row.append(UI.el('span', null, a.name + ' — ' + a.cmd));
          const open = UI.el('button', 'btn-ghost', 'Show');
          open.type = 'button';
          open.addEventListener('click', () => openLinuxWindow(a));
          const pin = UI.el('button', 'btn-ghost', 'Add to desktop');
          pin.type = 'button';
          pin.addEventListener('click', () => {
            if (addShortcut(a.name, a.cmd)) statusNote('Added ' + a.name + ' to the desktop');
            else statusNote(a.name + ' is already on the desktop');
          });
          const stop = UI.el('button', 'btn-ghost', 'Stop');
          stop.type = 'button';
          stop.addEventListener('click', async () => {
            await nosPost('/api/linux/stop', { id: a.id });
            refresh();
          });
          row.append(open, pin, stop);
          runningList.appendChild(row);
        });
      }

      const start = async () => {
        const cmd = input.value.trim();
        if (!cmd) return;
        go.disabled = true;
        statusNote('Starting ' + cmd + '…');
        const r = await launch(cmd, cmd);
        go.disabled = false;
        if (r && r.ok && r.url) {
          statusNote('Running ' + (r.name || cmd));
          openLinuxWindow(r);
          refresh();
        } else {
          statusNote((r && r.error) || 'Could not launch ' + cmd);
        }
      };
      go.addEventListener('click', start);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });

      function statusNote(text) { note.textContent = text; }

      refreshRunning = refresh;
      refresh();
      setTimeout(() => input.focus(), 50);
    }
  };
})();
