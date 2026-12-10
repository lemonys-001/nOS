(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 2.5 15.4 0 18M12 3c-2.5 2.6-2.5 15.4 0 18"/></svg>';

  function normalize(input) {
    const value = String(input || '').trim();
    if (!value) return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return value;
    if (/^localhost(:\d+)?(\/|$)/i.test(value) || /^\d{1,3}(\.\d{1,3}){3}/.test(value)) return 'http://' + value;
    if (/^[^\s]+\.[^\s]+$/.test(value)) return 'https://' + value;
    return 'https://duckduckgo.com/?q=' + encodeURIComponent(value);
  }

  APPS.browser = {
    id: 'browser',
    name: 'nOS Browser',
    shortName: 'Browser',
    icon: ICON,
    width: 760,
    height: 520,
    singleton: true,
    desktop: true,

    mount(root, win) {
      const shell = UI.el('div', 'app');
      const body = UI.el('div', 'app-scroll br-launch');
      const status = UI.status();
      const note = UI.el('span', 'app-status-grow', 'WebKit engine — every site works');
      status.appendChild(note);
      shell.append(body, status);
      root.appendChild(shell);

      const head = UI.el('h2', 'set-h', 'Where to?');
      const sub = UI.el('p', 'set-hint', 'Pages open in the nOS Browser window. Press Esc there to come back to the desktop.');
      body.append(head, sub);

      const bar = UI.el('div', 'br-launch-bar');
      const input = UI.el('input', 'br-address');
      input.type = 'text';
      input.placeholder = 'Search or enter an address';
      input.setAttribute('aria-label', 'Address');
      const go = UI.el('button', 'btn', 'Open');
      go.type = 'button';
      bar.append(input, go);
      body.appendChild(bar);

      const launch = async () => {
        const url = normalize(input.value);
        if (!url) return;
        const r = await nosPost('/api/launch', { app: 'browser', url: url });
        if (r && r.ok) { WM.toast('Opening ' + url); refreshWindows(); }
        else WM.toast('Could not open the browser' + (r && r.error ? ': ' + r.error : ''));
      };
      go.addEventListener('click', launch);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') launch(); });

      const links = UI.el('div', 'br-quick');
      const QUICK = [
        ['Wikipedia', 'https://en.wikipedia.org'],
        ['MDN', 'https://developer.mozilla.org'],
        ['Hacker News', 'https://news.ycombinator.com'],
        ['YouTube', 'https://youtube.com'],
        ['nOS Files', 'http://127.0.0.1:8080/lemonos/index.html']
      ];
      QUICK.forEach(([label, url]) => {
        const b = UI.el('button', 'btn-ghost', label);
        b.type = 'button';
        b.addEventListener('click', () => {
          nosPost('/api/launch', { app: 'browser', url: url });
          refreshWindows();
        });
        links.appendChild(b);
      });
      body.appendChild(links);

      const openHead = UI.el('h2', 'set-h', 'Open browsers');
      const openList = UI.el('div', 'set-list');
      body.append(openHead, openList);

      async function refreshWindows() {
        const j = await nosGet('/api/windows');
        openList.textContent = '';
        const wins = (j && j.windows) || [];
        if (!wins.length) {
          openList.appendChild(UI.el('p', 'set-hint', 'Nothing open.'));
          return;
        }
        wins.forEach((w) => {
          const row = UI.el('div', 'set-row');
          const since = new Date(w.started * 1000).toLocaleTimeString();
          row.append(UI.el('span', null, w.app + ' — opened ' + since));
          const close = UI.el('button', 'btn-ghost', 'Close');
          close.type = 'button';
          close.addEventListener('click', async () => {
            await nosPost('/api/windows/close', { pid: w.pid });
            refreshWindows();
          });
          row.appendChild(close);
          openList.appendChild(row);
        });
      }

      refreshWindows();
      setTimeout(() => input.focus(), 50);
    }
  };
})();
