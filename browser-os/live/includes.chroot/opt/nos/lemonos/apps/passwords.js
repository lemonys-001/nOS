(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><path d="M12 14v2"/></svg>';

  function hostOf(origin) {
    try { return new URL(origin).host || origin; } catch (e) { return origin || 'Unknown site'; }
  }

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(String(text || ''));
      if (typeof nosNotify === 'function') nosNotify('Copied', label + ' copied to the clipboard');
    } catch (e) {
      if (typeof UI.toast === 'function') UI.toast('Could not copy');
    }
  }

  APPS.passwords = {
    id: 'passwords',
    name: 'Passwords',
    shortName: 'Passwords',
    icon: ICON,
    width: 760,
    height: 600,
    singleton: true,
    desktop: true,

    mount(root, win) {
      const shell = UI.el('div', 'app');
      const bar = UI.el('div', 'app-bar');
      const title = UI.el('strong', 'app-title', 'Saved passwords');
      const refresh = UI.el('button', 'btn-ghost', 'Refresh');
      refresh.type = 'button';
      const main = UI.el('section', 'app-main');
      const list = UI.el('div', 'app-list');
      const status = UI.status();
      const note = UI.el('span', 'app-status-grow', '');
      status.appendChild(note);
      bar.append(title, refresh);
      main.appendChild(list);
      shell.append(bar, main, status);
      root.appendChild(shell);

      let rows = [];
      let revealed = new Set();
      let loading = false;

      function render() {
        list.textContent = '';
        if (loading) {
          note.textContent = 'Loading saved passwords…';
          return;
        }
        if (!rows.length) {
          const empty = UI.el('div', 'app-empty');
          empty.appendChild(UI.el('strong', '', 'No saved passwords yet'));
          empty.appendChild(UI.el('p', '', 'Sign in to nOS and websites in the nOS browser; saved logins appear here.'));
          list.appendChild(empty);
          note.textContent = 'Nothing saved';
          return;
        }
        note.textContent = rows.length + (rows.length === 1 ? ' password' : ' passwords');
        rows.forEach((row) => {
          const item = UI.el('div', 'app-row');
          const body = UI.el('div', 'app-row-body');
          body.appendChild(UI.el('span', 'app-row-title', hostOf(row.origin)));
          const user = row.username || '(no username)';
          const shown = revealed.has(row.origin + '\u0000' + row.username)
            ? (row.password || 'Unavailable') : '••••••••';
          body.appendChild(UI.el('span', 'app-row-meta', user + '  ·  ' + shown));
          const actions = UI.el('div', 'app-row-actions');
          const reveal = UI.el('button', 'btn-ghost', revealed.has(row.origin + '\u0000' + row.username) ? 'Hide' : 'Show');
          reveal.type = 'button';
          reveal.addEventListener('click', () => {
            const key = row.origin + '\u0000' + row.username;
            if (revealed.has(key)) revealed.delete(key); else revealed.add(key);
            render();
          });
          const copyPass = UI.el('button', 'btn-ghost', 'Copy password');
          copyPass.type = 'button';
          copyPass.addEventListener('click', () => copy(row.password, 'Password'));
          actions.append(reveal, copyPass);
          item.append(body, actions);
          item.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            WM.contextMenu(e.clientX, e.clientY, [
              { label: 'Open website', action: () => { if (window.Embed) Embed.openWindow(row.origin, hostOf(row.origin)); else WM.open('browser'); } },
              { label: 'Copy username', action: () => copy(row.username, 'Username') },
              { label: 'Copy password', action: () => copy(row.password, 'Password') }
            ]);
          });
          list.appendChild(item);
        });
      }

      async function load() {
        loading = true;
        render();
        try {
          const t = await nosToken();
          const r = await fetch('/api/passwords', { headers: { 'X-NOS-Token': t || '' } });
          const j = r.ok ? await r.json() : { error: 'Could not read saved passwords' };
          rows = (j && j.passwords) || [];
          note.textContent = j && j.error ? j.error : '';
        } catch (e) {
          rows = [];
          note.textContent = 'Could not read saved passwords';
        }
        loading = false;
        render();
      }

      refresh.addEventListener('click', load);
      win.setTitle('Passwords');
      load();
    }
  };
})();
