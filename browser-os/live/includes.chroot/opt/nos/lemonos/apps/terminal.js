(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/></svg>';
  const XTERM_VERSION = '5.5.0';
  const FIT_VERSION = '0.10.0';
  let loading = null;

  function withFallback(local, remote) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = local;
      script.async = false;
      script.onload = resolve;
      script.onerror = () => {
        script.onerror = null;
        script.src = remote;
        script.onload = resolve;
        script.onerror = reject;
      };
      document.head.appendChild(script);
    });
  }

  function ensureXterm() {
    if (window.Terminal && window.FitAddon) return Promise.resolve();
    if (loading) return loading;
    if (!document.getElementById('xterm-css')) {
      const link = document.createElement('link');
      link.id = 'xterm-css';
      link.rel = 'stylesheet';
      link.href = 'vendor/xterm.css';
      link.onerror = () => {
        link.href = 'https://unpkg.com/@xterm/xterm@' + XTERM_VERSION + '/css/xterm.css';
      };
      document.head.appendChild(link);
    }
    const base = 'https://unpkg.com/@xterm/';
    loading = withFallback('vendor/xterm.js', base + 'xterm@' + XTERM_VERSION + '/lib/xterm.js')
      .then(() => withFallback('vendor/addon-fit.js', base + 'addon-fit@' + FIT_VERSION + '/lib/addon-fit.js'));
    return loading;
  }

  APPS.terminal = {
    id: 'terminal',
    name: 'Terminal',
    shortName: 'Terminal',
    icon: ICON,
    width: 780,
    height: 480,
    singleton: true,
    desktop: true,

    async mount(root, win) {
      const shell = UI.el('div', 'app term-app');
      const host = UI.el('div', 'term-host');
      const status = UI.status();
      const note = UI.el('span', 'app-status-grow', 'Host shell');
      status.appendChild(note);
      {
        const s0 = (typeof Auth !== 'undefined' && Auth.getSession && Auth.getSession()) || null;
        const uid0 = s0 && !s0.ephemeral ? s0.userId : '';
        fetch('/api/linux/me?u=' + encodeURIComponent(uid0 || ''))
          .then((r) => r.ok ? r.json() : null)
          .then((me) => { if (me && me.user) note.textContent = 'Host shell as ' + me.user; })
          .catch(() => {});
      }
      shell.append(host, status);
      root.appendChild(shell);
      win.setTitle('Terminal');

      try {
        await ensureXterm();
      } catch (e) {
        host.appendChild(UI.el('div', 'app-error', 'The terminal needs the nOS desktop system.'));
        return;
      }

      const term = new window.Terminal({
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 13,
        cursorBlink: true,
        theme: { background: '#0b0c0f', foreground: '#e8e9ec', cursor: '#f5d547' }
      });
      const fit = new window.FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open(host);
      try { fit.fit(); } catch (e) { /* hidden */ }

      const token = (typeof nosToken === 'function') ? await nosToken() : '';
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      let ws = null;
      let closed = false;

      function sendResize() {
        if (!ws || ws.readyState !== 1) return;
        try {
          fit.fit();
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        } catch (e) { /* ignore */ }
      }

      function connect() {
        try {
          const s = (typeof Auth !== 'undefined' && Auth.getSession && Auth.getSession()) || null;
          const uid = s && !s.ephemeral && s.userId && s.userId !== 'guest' ? s.userId : '';
          ws = new WebSocket(proto + '//' + location.host + '/ws/terminal?t=' + encodeURIComponent(token || '') + '&u=' + encodeURIComponent(uid));
        } catch (e) {
          term.writeln('\x1b[31mWebSocket unavailable\x1b[0m');
          return;
        }
        ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
          sendResize();
          term.focus();
        };
        ws.onmessage = (ev) => {
          if (typeof ev.data === 'string') term.write(ev.data);
          else term.write(new Uint8Array(ev.data));
        };
        ws.onclose = () => {
          if (!closed) term.writeln('\r\n\x1b[2m[session ended]\x1b[0m');
        };
        ws.onerror = () => {
          if (!closed) term.writeln('\r\n\x1b[31m[connection failed]\x1b[0m');
        };
      }

      const enc = new TextEncoder();
      term.onData((data) => {
        if (ws && ws.readyState === 1) ws.send(enc.encode(data));
      });

      let ro = null;
      if (window.ResizeObserver) {
        ro = new ResizeObserver(UI.debounce(sendResize, 120));
        ro.observe(host);
      }
      const onWinResize = UI.debounce(sendResize, 120);
      window.addEventListener('resize', onWinResize);

      const cleanup = () => {
        closed = true;
        if (ro) ro.disconnect();
        window.removeEventListener('resize', onWinResize);
        if (ws) { try { ws.close(); } catch (e) { /* ignore */ } }
        term.dispose();
      };
      if (win && win.onClose) win.onClose(cleanup);

      connect();
    }
  };
})();
