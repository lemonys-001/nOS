(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"/></svg>';
  const DATA_APPS = ['word', 'sheets', 'slides', 'files', 'notes', 'code', 'photo', 'appstore', 'browser', 'chat'];
  const PREFS_KEY = 'lemon.prefs';

  function photoToDataUrl(file) {
    return new Promise((resolve, reject) => {
      if (!file || (file.type && !/^image\//i.test(file.type))) {
        reject(new Error('Choose an image file.'));
        return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        try {
          if (!img.naturalWidth || !img.naturalHeight) throw new Error('Could not read that image.');
          const scale = Math.min(1, 1920 / img.naturalWidth, 1080 / img.naturalHeight);
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Could not process that image.');
          ctx.fillStyle = '#0c0d10';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          URL.revokeObjectURL(url);
          resolve(dataUrl);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
      img.src = url;
    });
  }

  function cfg() {
    return typeof CONFIG !== 'undefined' ? CONFIG : {};
  }

  const SECTIONS = [
    { id: 'appearance', label: 'Appearance', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"/><path d="M3 14l4.5-4 3.5 3 3-3L21 15"/><circle cx="8" cy="8.5" r="1.2"/></svg>' },
    { id: 'display', label: 'Display', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/></svg>' },
    { id: 'sound', label: 'Sound', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 9a4 4 0 0 1 0 6"/></svg>' },
    { id: 'power', label: 'Power', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v8"/><path d="M6.5 6.5a8 8 0 1 0 11 0"/></svg>' },
    { id: 'network', label: 'Network', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9a12 12 0 0 1 16 0M7 12.5a8 8 0 0 1 10 0M10 16a4 4 0 0 1 4 0"/><circle cx="12" cy="19" r="1"/></svg>' },
    { id: 'storage', label: 'Storage', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3"/></svg>' },
    { id: 'install', label: 'Install', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v11"/><path d="M7.5 9.5 12 14l4.5-4.5"/><path d="M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2"/></svg>' },
    { id: 'system', label: 'System', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="4"/><path d="M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/></svg>' },
    { id: 'about', label: 'About', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>' }
  ];

  APPS.settings = {
    id: 'settings',
    name: 'Settings',
    shortName: 'Settings',
    icon: ICON,
    width: 860,
    height: 620,
    singleton: true,
    desktop: true,

    mount(root, win) {
      const c = cfg();
      const shell = UI.el('div', 'app');
      const split = UI.el('div', 'app-split');
      const aside = UI.el('aside', 'app-side');
      const main = UI.el('section', 'app-main');
      const status = UI.status();
      const statusNote = UI.el('span', 'app-status-grow', '');
      status.appendChild(statusNote);

      let section = (win && win.payload && win.payload.section) || 'appearance';
      let panel = null;
      let live = false;
      let installTimer = null;
      let sysTimer = null;
      window.addEventListener('nos:settings', (e) => {
        if (!main || !e.detail) return;
        section = e.detail;
        renderNav();
        renderMain();
      });
      nosGet('/api/install/status').then((st) => {
        if (st && st.live && !live) {
          live = true;
          renderNav();
        }
      }).catch(() => {});

      function wm() {
        return typeof WM !== 'undefined' ? WM : null;
      }

      function prefs() {
        const w = wm();
        if (w && w.getPrefs) return w.getPrefs();
        try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (e) { return {}; }
      }

      function renderNav() {
        aside.textContent = '';
        aside.appendChild(UI.el('div', 'app-side-head', 'Settings'));
        const list = UI.el('div', 'app-list');
        SECTIONS.filter((s) => s.id !== 'install' || live).forEach((s) => {
          const row = UI.el('div', 'app-row' + (s.id === section ? ' sel' : ''));
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          const ico = UI.el('span', 'app-row-ico');
          ico.innerHTML = s.icon;
          const body = UI.el('div', 'app-row-body');
          body.appendChild(UI.el('span', 'app-row-title', s.label));
          row.append(ico, body);
          const go = () => { section = s.id; renderNav(); renderMain(); };
          row.addEventListener('click', go);
          row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
          list.appendChild(row);
        });
        aside.appendChild(list);
      }

      function block(title, hint) {
        const sec = UI.el('section', 'set-block');
        sec.appendChild(UI.el('h2', 'set-h', title));
        if (hint) sec.appendChild(UI.el('p', 'set-hint', hint));
        return sec;
      }

      function renderAppearance() {
        const p = prefs();
        const wallpapers = c.wallpapers || [];

        const wallSec = block('Wallpaper', 'Applies to the desktop behind every window. Photos are stored in this browser.');
        const grid = UI.el('div', 'wp-grid');
        wallpapers.forEach((w) => {
          const btn = UI.el('button', 'wp-swatch' + (p.wallpaperId === w.id ? ' sel' : ''));
          btn.type = 'button';
          btn.title = w.label;
          const prev = UI.el('span', 'wp-prev');
          prev.style.background = w.css;
          btn.append(prev, UI.el('span', 'wp-label', w.label));
          btn.addEventListener('click', () => {
            wm().setWallpaper(w.css, w.id);
            renderMain();
          });
          grid.appendChild(btn);
        });
        wallSec.appendChild(grid);

        const custom = UI.el('div', 'set-row');
        const color = UI.el('input', 'set-color');
        color.type = 'color';
        color.value = p.wallpaperColor || '#1c2030';
        color.setAttribute('aria-label', 'Custom background colour');
        const useBtn = UI.btn('Use colour');
        useBtn.addEventListener('click', () => {
          const css = 'radial-gradient(1200px 900px at 50% 12%, ' + color.value + ' 0%, #0a0b0e 72%)';
          wm().setWallpaper(css, 'custom');
          wm().setPref('wallpaperColor', color.value);
          renderMain();
        });
        custom.append(UI.el('span', 'set-row-label', 'Custom'), color, useBtn);
        wallSec.appendChild(custom);

        const photoRow = UI.el('div', 'set-row');
        photoRow.appendChild(UI.el('span', 'set-row-label', 'Photo'));
        const file = UI.el('input', 'visually-hidden');
        file.type = 'file';
        file.accept = 'image/*';
        file.tabIndex = -1;
        file.setAttribute('aria-hidden', 'true');
        if (p.wallpaperPhoto) {
          const preview = UI.el('span', 'wp-prev wp-photo-prev');
          preview.style.backgroundImage = 'url("' + String(p.wallpaperPhoto).replace(/["\\\n\r]/g, '\\$&') + '")';
          preview.setAttribute('role', 'img');
          preview.setAttribute('aria-label', 'Current wallpaper photo');
          photoRow.appendChild(preview);
          if (p.wallpaperId !== 'photo') {
            const useBtn = UI.btn('Use photo');
            useBtn.addEventListener('click', () => {
              if (wm().setWallpaper(p.wallpaperCss || '', 'photo')) renderMain();
            });
            photoRow.appendChild(useBtn);
          } else {
            photoRow.appendChild(UI.el('span', 'set-hint', 'Applied'));
          }
        }
        const choose = UI.btn(p.wallpaperPhoto ? 'Change photo' : 'Choose photo');
        choose.addEventListener('click', () => file.click());
        photoRow.append(choose);
        if (p.wallpaperPhoto) {
          const remove = UI.btn('Remove photo');
          remove.addEventListener('click', () => {
            wm().setWallpaper(p.wallpaperCss || '', '', '');
            renderMain();
          });
          photoRow.appendChild(remove);
        }
        photoRow.append(file);
        wallSec.appendChild(photoRow);

        file.addEventListener('change', async () => {
          const selected = file.files && file.files[0];
          file.value = '';
          if (!selected) return;
          choose.disabled = true;
          choose.textContent = 'Reading…';
          try {
            const dataUrl = await photoToDataUrl(selected);
            if (!wm().setWallpaper(p.wallpaperCss || '', 'photo', dataUrl)) {
              choose.disabled = false;
              choose.textContent = p.wallpaperPhoto ? 'Change photo' : 'Choose photo';
              UI.toast('That photo is too large to save in browser storage.');
              return;
            }
            renderMain();
            UI.toast('Wallpaper set from photo.');
          } catch (err) {
            choose.disabled = false;
            choose.textContent = p.wallpaperPhoto ? 'Change photo' : 'Choose photo';
            UI.toast(err && err.message ? err.message : 'Could not read that image.');
          }
        });

        const accSec = block('Accent', 'Used for highlights, focus rings, and the clock.');
        const accRow = UI.el('div', 'accent-row');
        (c.accents || []).forEach((a) => {
          const btn = UI.el('button', 'accent-swatch' + (p.accentId === a.id ? ' sel' : ''));
          btn.type = 'button';
          btn.title = a.label;
          btn.style.background = a.accent;
          btn.addEventListener('click', () => { wm().setAccent(a.id); renderMain(); });
          accRow.appendChild(btn);
        });
        accSec.appendChild(accRow);

        const resetRow = UI.el('div', 'set-row');
        const reset = UI.btn('Reset appearance');
        reset.addEventListener('click', () => {
          wm().setWallpaper('', '', '');
          wm().setAccent('');
          wm().setPref('wallpaperColor', null);
          renderMain();
        });
        resetRow.appendChild(reset);
        accSec.appendChild(resetRow);

        panel.append(wallSec, accSec);
      }
      async function collect() {
        const data = {};
        let items = 0;
        for (const app of DATA_APPS) {
          const keys = (await Store.list(app)) || [];
          const bucket = {};
          for (const k of keys) {
            bucket[k] = await Store.get(app, k, null);
            items += 1;
          }
          if (keys.length) data[app] = bucket;
        }
        return { data, items, apps: Object.keys(data).length };
      }

      async function wipe() {
        for (const app of DATA_APPS) {
          const keys = (await Store.list(app)) || [];
          for (const k of keys) await Store.del(app, k);
        }
      }

      function renderStorage() {
        const sec = block('Storage', 'Everything nOS has saved on this device.');
        const meter = UI.el('div', 'set-meter');
        const meterTop = UI.el('div', 'set-meter-top');
        const meterLabel = UI.el('span', 'set-meter-label', 'Checking usage…');
        const meterAmount = UI.el('span', 'set-meter-amount', '');
        meterTop.append(meterLabel, meterAmount);
        const track = UI.el('div', 'set-meter-track');
        const fill = UI.el('span', 'set-meter-fill');
        track.appendChild(fill);
        meter.append(meterTop, track);
        sec.appendChild(meter);
        const summary = UI.el('p', 'set-hint', 'Counting…');
        sec.appendChild(summary);
        const row = UI.el('div', 'set-row');
        const exportBtn = UI.btn('Export JSON', 'primary');
        const deleteBtn = UI.btn('Delete all data', 'danger');
        row.append(exportBtn, deleteBtn);
        sec.appendChild(row);
        panel.appendChild(sec);

        (async () => {
          const use = await Store.usage();
          if (use && use.quota) {
            const pct = Math.min(100, Math.round((use.used / use.quota) * 100));
            meterLabel.textContent = 'Used';
            meterAmount.textContent = UI.fmtBytes(use.used) + ' of ' + UI.fmtBytes(use.quota);
            fill.style.transform = 'scaleX(' + (Math.max(pct, use.used ? 2 : 0) / 100) + ')';
            if (pct >= 90) fill.classList.add('full');
          } else if (use && use.used) {
            meterLabel.textContent = 'On this device';
            meterAmount.textContent = UI.fmtBytes(use.used);
            fill.style.transform = 'scaleX(0)';
          } else {
            meterLabel.textContent = 'Used';
            meterAmount.textContent = '—';
          }
          const res = await collect();
          summary.textContent = res.items === 0
            ? 'No saved data yet.'
            : res.items + ' item' + (res.items === 1 ? '' : 's') + ' across ' + res.apps + ' app' + (res.apps === 1 ? '' : 's') + '.';
        })();

        exportBtn.addEventListener('click', async () => {
          statusNote.textContent = 'Preparing export…';
          const res = await collect();
          const payload = {
            app: c.name || 'nOS',
            version: c.version || '1.0.0',
            exported: new Date().toISOString(),
            account: (typeof Auth !== 'undefined' && Auth.getSession()) || null,
            prefs: prefs(),
            data: res.data
          };
          UI.saveFile('lemonos-export-' + new Date().toISOString().slice(0, 10) + '.json',
            JSON.stringify(payload, null, 2), 'application/json');
          statusNote.textContent = 'Prepared ' + res.items + ' items for export.';
        });

        deleteBtn.addEventListener('click', async () => {
          const ok = await UI.confirm('Delete every document, sheet, deck, note, photo, and message saved on this device? This cannot be undone.', { confirmLabel: 'Delete everything' });
          if (!ok) return;
          statusNote.textContent = 'Deleting…';
          await wipe();
          statusNote.textContent = 'All saved data deleted.';
          renderMain();
        });
      }

      function machineSlider(label, value, onCommit, disabled) {
        const wrap = UI.el('div', 'set-slider');
        const l = UI.el('label', 'set-slider-label', label + ': ' + (value == null ? '—' : value + '%'));
        const input = UI.el('input');
        input.type = 'range';
        input.min = '0';
        input.max = '100';
        input.value = String(value == null ? 50 : value);
        input.disabled = !!disabled;
        input.setAttribute('aria-label', label);
        input.addEventListener('input', () => { l.textContent = label + ': ' + input.value + '%'; });
        input.addEventListener('change', () => onCommit(Number(input.value)));
        wrap.append(l, input);
        return wrap;
      }

      async function renderDisplay() {
        const b = await nosGet('/api/brightness');
        const d = await nosGet('/api/display');
        const p = panel;
        p.appendChild(UI.el('h2', 'set-h', 'Display'));
        const info = UI.el('p', 'set-hint', b && b.pct != null
          ? 'Backlight: ' + (b.device || 'unknown')
          : 'No backlight device found; brightness falls back to GPU gamma.');
        p.appendChild(info);
        p.appendChild(machineSlider('Brightness', b ? b.pct : null, async (pct) => {
          await nosPost('/api/brightness', { pct: pct });
          UI.toast('Brightness ' + pct + '%');
        }, !b || b.pct == null));
        if (d && d.outputs && d.outputs.length) {
          const sec = block('Resolution', 'Current: ' + (d.current || 'unknown'));
          const row = UI.el('div', 'set-row');
          const sel = UI.el('select', 'set-select');
          const modes = d.outputs[0].modes || [];
          modes.forEach((m) => {
            const o = UI.el('option', null, m);
            o.value = m;
            if (m === d.current) o.selected = true;
            sel.appendChild(o);
          });
          const apply = UI.el('button', 'btn', 'Apply');
          apply.type = 'button';
          apply.addEventListener('click', async () => {
            const r = await nosPost('/api/display', { mode: sel.value });
            UI.toast(r && r.ok ? 'Resolution set to ' + sel.value : 'Could not change resolution');
          });
          row.append(sel, apply);
          sec.appendChild(row);
          p.appendChild(sec);
        }
      }

      async function renderSound() {
        const v = await nosGet('/api/volume');
        panel.appendChild(UI.el('h2', 'set-h', 'Sound'));
        panel.appendChild(UI.el('p', 'set-hint', v && v.backend
          ? 'Output: ' + v.backend : 'No audio output detected.'));
        panel.appendChild(machineSlider('Volume', v ? v.pct : null, async (pct) => {
          await nosPost('/api/volume', { pct: pct });
        }, !v || v.pct == null));
        if (v && v.pct != null) {
          const btn = UI.el('button', 'btn-ghost', v.muted ? 'Unmute' : 'Mute');
          btn.type = 'button';
          btn.addEventListener('click', async () => {
            await nosPost('/api/volume', { muted: !v.muted });
            section = 'sound'; renderMain();
          });
          panel.appendChild(btn);
        }
      }

      async function renderPower() {
        panel.appendChild(UI.el('h2', 'set-h', 'Power'));
        const st = await nosGet('/api/status');
        const batts = (st && st.battery && st.battery.batteries) || [];
        if (batts.length) {
          batts.forEach((b) => panel.appendChild(UI.el('p', 'set-hint',
            b.name + ': ' + b.pct + '% — ' + b.status)));
        } else {
          panel.appendChild(UI.el('p', 'set-hint',
            st && st.battery && st.battery.ac ? 'Running on AC power.' : 'No battery detected.'));
        }
        const sec = block('Session', 'Changes take effect immediately.');
        const mk = (label, action, cls) => {
          const b = UI.el('button', cls || 'btn-ghost', label);
          b.type = 'button';
          b.addEventListener('click', async () => {
            const r = await nosPost('/api/power', { action: action });
            if (r && r.ok) UI.toast(label + '…');
            else UI.toast('Power action failed');
          });
          return b;
        };
        const row = UI.el('div', 'set-row');
        row.append(mk('Suspend', 'suspend'), mk('Restart', 'reboot'), mk('Power off', 'poweroff', 'btn danger'));
        sec.appendChild(row);
        panel.appendChild(sec);
      }

      async function renderNetwork() {
        const net = (await nosGet('/api/network')) || {};
        panel.appendChild(UI.el('h2', 'set-h', 'Network'));
        panel.appendChild(UI.el('p', 'set-hint',
          'State: ' + (net.state || 'unknown') + ' — Wi-Fi ' + (net.wifi_on ? 'on' : 'off')));
        const toggle = UI.el('button', 'btn-ghost', net.wifi_on ? 'Turn Wi-Fi off' : 'Turn Wi-Fi on');
        toggle.type = 'button';
        toggle.addEventListener('click', async () => {
          await nosPost('/api/wifi/toggle', { on: !net.wifi_on });
          section = 'network'; renderMain();
        });
        panel.appendChild(toggle);
        const list = UI.el('div', 'set-list');
        (net.networks || []).forEach((n) => {
          const row = UI.el('div', 'set-row');
          row.append(UI.el('span', null, n.ssid + '  (' + n.signal + '%)'));
          const btn = UI.el('button', 'btn-ghost', n.active ? 'Connected' : 'Connect');
          btn.type = 'button';
          btn.disabled = !!n.active;
          btn.addEventListener('click', async () => {
            const pass = /^(--|)$/.test(n.security || '') ? '' : (window.prompt('Password for ' + n.ssid) || '');
            const r = await nosPost('/api/wifi/connect', { ssid: n.ssid, pass: pass });
            UI.toast(r && r.ok ? 'Connected to ' + n.ssid : 'Could not connect');
            section = 'network'; renderMain();
          });
          row.appendChild(btn);
          list.appendChild(row);
        });
        if (!(net.networks || []).length) list.appendChild(UI.el('p', 'set-hint', 'No networks found.'));
        panel.appendChild(list);
      }

      function renderAbout() {
        const sec = block('About');
        const dl = UI.el('dl', 'set-facts');
        const fact = (k, v) => {
          const row = UI.el('div', 'set-fact');
          row.appendChild(UI.el('dt', null, k));
          row.appendChild(UI.el('dd', null, v));
          dl.appendChild(row);
        };
        fact('Product', c.name || 'nOS');
        fact('Version', c.version || '1.0.0');
        fact('Shell', 'Vanilla JavaScript, no build step');
        fact('Backend', 'Cloudflare Worker + Workers KV');
        sec.appendChild(dl);
        const row = UI.el('div', 'set-row');
        const open = UI.btn('Open About', 'primary');
        open.addEventListener('click', () => { if (typeof WM !== 'undefined') WM.open('about'); });
        row.appendChild(open);
        sec.appendChild(row);
        panel.appendChild(sec);
      }

      async function renderInstall() {
        const st = (await nosGet('/api/install/status')) || {};
        live = !!st.live;
        panel.appendChild(UI.el('h2', 'set-h', 'Install nOS'));

        if (!live) {
          panel.appendChild(UI.el('p', 'set-hint',
            'nOS is already installed on this machine. Reinstalling is only offered when you boot the ISO.'));
          return;
        }
        if (st.running) {
          const sec = block('Installing', 'Leave the machine on until this finishes.');
          const phase = UI.el('p', 'set-hint', st.step || 'Starting…');
          const logEl = UI.el('pre', 'set-log', st.log || '');
          const bar = UI.el('div', 'fl-progress');
          const fill = UI.el('span', 'fl-progress-fill');
          bar.appendChild(fill);
          bar.hidden = false;
          fill.style.transform = 'scaleX(0.15)';
          sec.append(phase, bar, logEl);
          panel.appendChild(sec);
          clearTimeout(installTimer);
          installTimer = setTimeout(async () => {
            const n = (await nosGet('/api/install/status')) || {};
            if (!n.running) {
              WM.toast(n.done ? 'nOS installed — reboot to boot from the disk' : 'Install failed');
              if (n.done) nosNotify('Installation complete', 'Restart the computer to boot nOS from the disk.');
              else nosNotify('Installation failed', n.error || 'See Settings for details.');
              section = 'install';
              renderMain();
              return;
            }
            phase.textContent = n.step || 'Working…';
            logEl.textContent = n.log || '';
            fill.style.transform = 'scaleX(0.6)';
            section = 'install';
            renderMain();
          }, 2500);
          return;
        }
        if (st.done) {
          const sec = block('Finished', 'The disk now boots nOS on its own. Remove the ISO and reboot.');
          const row = UI.el('div', 'set-row');
          const rb = UI.btn('Reboot now', 'primary');
          rb.addEventListener('click', () => nosPost('/api/power', { action: 'reboot' }));
          row.appendChild(rb);
          sec.appendChild(row);
          panel.appendChild(sec);
        }
        if (st.error) {
          panel.appendChild(UI.el('p', 'set-hint', 'Last attempt failed: ' + st.error));
        }

        const j = (await nosGet('/api/disks')) || {};
        const disks = (j.blockdevices || []).filter((d) => d.type === 'disk');
        const sec = block('Choose a disk',
          'Everything on the selected disk is erased. The disk nOS booted from is never offered.');
        if (!disks.length) {
          sec.appendChild(UI.el('p', 'set-hint', 'No installable disks found. Attach a disk and reopen Settings.'));
        }
        disks.forEach((d) => {
          const row = UI.el('div', 'set-row');
          const txt = UI.el('div', 'set-disk');
          txt.append(UI.el('strong', null, '/dev/' + d.name),
            UI.el('span', 'set-hint',
              '  ' + (d.model || 'disk') + (d.size ? ' · ' + UI.fmtBytes(d.size) : '')));
          const go = UI.btn('Install nOS', 'primary');
          go.addEventListener('click', async () => {
            const ok = await UI.confirm(
              'Erase /dev/' + d.name + ' (' + (d.model || 'disk') + ') and install nOS?\n\nAll data on it is lost.',
              { confirmLabel: 'Erase and install' });
            if (!ok) return;
            const r = await nosPost('/api/install', { disk: '/dev/' + d.name });
            if (!r || !r.ok) UI.toast((r && r.error) || 'Could not start the install');
            renderMain();
          });
          row.append(txt, go);
          sec.appendChild(row);
        });
        panel.appendChild(sec);
      }

      async function renderSystem() {
        const ver = (await nosGet('/api/version')) || {};
        const info = block('nOS', 'System version and updates.');
        const facts = UI.el('dl', 'set-facts');
        const fact = (k, v) => {
          const row = UI.el('div', 'set-fact');
          row.appendChild(UI.el('dt', null, k));
          row.appendChild(UI.el('dd', null, v));
          facts.appendChild(row);
        };
        fact('Version', ver.version || c.version || '—');
        fact('State', ver.installed ? 'Installed on this machine' : 'Live session (not installed)');
        info.appendChild(facts);
        panel.appendChild(info);

        if (!ver.version) {
          panel.appendChild(UI.el('p', 'set-hint', 'System controls are only available on the nOS desktop.'));
          return;
        }

        const upd = block('System update', 'Downloads the latest nOS image, verifies its checksum, installs it and restarts.');
        const checkBtn = UI.btn('Check for updates');
        const msg = UI.el('p', 'set-hint', '');
        const installBtn = UI.btn('Download and install', 'primary');
        installBtn.hidden = true;
        const prog = UI.el('p', 'set-hint', '');
        const row = UI.el('div', 'set-row');
        row.append(checkBtn, installBtn);
        upd.append(row, msg, prog);
        panel.appendChild(upd);

        let latest = null;

        checkBtn.addEventListener('click', async () => {
          checkBtn.disabled = true;
          msg.textContent = 'Checking for updates…';
          const r = await nosGet('/api/update/check');
          checkBtn.disabled = false;
          if (!r || !r.ok) {
            msg.textContent = (r && r.error) || 'Could not check for updates.';
            return;
          }
          latest = r;
          if (!r.available) {
            msg.textContent = 'nOS ' + r.current + ' is up to date.';
            installBtn.hidden = true;
            return;
          }
          msg.textContent = 'Version ' + r.latest + ' is available' + (r.published ? ' (released ' + new Date(r.published).toLocaleDateString() + ')' : '') + '.' +
            (r.notes ? ' ' + r.notes.replace(/\s+/g, ' ').slice(0, 300) : '');
          if (!r.installed) {
            msg.textContent += ' Install nOS to the disk to receive updates.';
            return;
          }
          installBtn.hidden = false;
        });

        const status = await nosGet('/api/update/status');
        const applyStatus = (st) => {
          if (!st) return;
          if (st.running) {
            prog.textContent = (st.stage || 'Working…') + (st.progress ? ' — ' + st.progress + '%' : '');
            checkBtn.disabled = true;
            installBtn.hidden = true;
          } else if (st.error) {
            prog.textContent = 'Update failed: ' + st.error;
            checkBtn.disabled = false;
          } else if (st.done) {
            prog.textContent = st.stage || 'Update complete.';
            checkBtn.disabled = false;
          }
        };
        applyStatus(status);

        const pollUpdate = async () => {
          clearTimeout(sysTimer);
          const st = await nosGet('/api/update/status');
          applyStatus(st);
          if (st && st.running) {
            sysTimer = setTimeout(pollUpdate, 2000);
          } else if (st && st.done && !st.error) {
            UI.toast(st.stage || 'Update installed');
          }
        };
        if (status && status.running) pollUpdate();

        installBtn.addEventListener('click', async () => {
          const ok = await UI.confirm('Download and install nOS ' + (latest ? latest.latest : '') + '? The computer will restart when it finishes. Your files stay in place.', { confirmLabel: 'Install update' });
          if (!ok) return;
          const r = await nosPost('/api/update/install', {});
          if (!r || !r.ok) {
            prog.textContent = (r && r.error) || 'Could not start the update.';
            return;
          }
          pollUpdate();
        });

        const pw = block('Powerwash', 'Resets this PC: removes every account, app setting and file stored on this machine, then restarts.');
        const pwBtn = UI.btn('Powerwash this PC', 'danger');
        const pwMsg = UI.el('p', 'set-hint', '');
        pwBtn.addEventListener('click', async () => {
          const ok = await UI.confirm('Powerwash removes all accounts, documents, settings and downloaded apps on this machine. This cannot be undone.', { confirmLabel: 'Powerwash' });
          if (!ok) return;
          pwBtn.disabled = true;
          pwMsg.textContent = 'Powerwashing…';
          try { localStorage.clear(); } catch (e) { /* ignore */ }
          const r = await nosPost('/api/powerwash', {});
          if (!r || !r.ok) {
            pwBtn.disabled = false;
            pwMsg.textContent = (r && r.error) || 'Could not start the powerwash.';
          }
        });
        pw.append(pwBtn, pwMsg);
        panel.appendChild(pw);
      }

      function renderMain() {
        clearTimeout(installTimer);
        clearTimeout(sysTimer);
        main.textContent = '';
        panel = UI.el('div', 'app-scroll set-scroll');
        main.appendChild(panel);
        if (section === 'appearance') renderAppearance();
        else if (section === 'display') renderDisplay();
        else if (section === 'sound') renderSound();
        else if (section === 'power') renderPower();
        else if (section === 'network') renderNetwork();
        else if (section === 'storage') renderStorage();
        else if (section === 'install') renderInstall();
        else if (section === 'system') renderSystem();
        else renderAbout();
        win.setTitle('Settings');
      }

      renderNav();
      renderMain();
      shell.append(split, status);
      split.append(aside, main);
      root.appendChild(shell);

      const navStatus = UI.el('span', null, 'Local preferences apply instantly');
      status.insertBefore(navStatus, statusNote);
    }
  };
})();
