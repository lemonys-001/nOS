(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M8 10l2 2-2 2M13 14h3"/></svg>';
  const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-pointer-lock';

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
        if (win && win.onClose) {
          win.onClose(() => {
            if (typeof nosPost === 'function') nosPost('/api/linux/stop', { id: rec.id });
            delete CUSTOM_APPS[appId];
          });
        }
      }
    };
    WM.open(appId);
  }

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
      const note = UI.el('span', 'app-status-grow', 'Xpra streamed apps on this machine');
      status.appendChild(note);
      shell.append(body, status);
      root.appendChild(shell);
      win.setTitle('Linux apps');

      body.append(
        UI.el('h2', 'set-h', 'Run a Linux app'),
        UI.el('p', 'set-hint', 'Enter a program installed on this machine. It opens in a window streamed by xpra.'));
      const bar = UI.el('div', 'br-launch-bar');
      const input = UI.el('input', 'br-address');
      input.type = 'text';
      input.placeholder = 'e.g. gimp, xterm, firefox';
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
          const stop = UI.el('button', 'btn-ghost', 'Stop');
          stop.type = 'button';
          stop.addEventListener('click', async () => {
            await nosPost('/api/linux/stop', { id: a.id });
            refresh();
          });
          row.append(open, stop);
          runningList.appendChild(row);
        });
      }

      const launch = async () => {
        const cmd = input.value.trim();
        if (!cmd) return;
        go.disabled = true;
        statusNote('Starting ' + cmd + '…');
        const r = await nosPost('/api/linux/launch', { cmd: cmd });
        go.disabled = false;
        if (r && r.ok && r.url) {
          statusNote('Running ' + (r.name || cmd));
          openLinuxWindow(r);
          refresh();
        } else {
          statusNote((r && r.error) || 'Could not launch ' + cmd);
        }
      };
      go.addEventListener('click', launch);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') launch(); });

      function statusNote(text) { note.textContent = text; }

      refresh();
      setTimeout(() => input.focus(), 50);
    }
  };
})();
