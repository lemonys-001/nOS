(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>';
  const STORE = 'files';

  function currentUserId() {
    try {
      const s = (typeof Auth !== 'undefined' && Auth.getSession && Auth.getSession()) || null;
      return (s && s.userId) || '';
    } catch (e) { return ''; }
  }

  const docIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h9l4 4v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"/><path d="M14 3v5h5"/></svg>';
  const sheetIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9.5h16M4 15h16M10 4v16"/></svg>';
  const slideIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="11" rx="2"/><path d="M12 16v3M9 21h6"/></svg>';
  const noteIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 4h14v10l-5 5H5z"/><path d="M19 14h-5v5"/></svg>';
  const upIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V5M6.5 10.5 12 5l5.5 5.5"/><path d="M5 19h14"/></svg>';
  const backIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6"/></svg>';
  const uploadIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M6.5 9.5 12 4l5.5 5.5"/><path d="M5 20h14"/></svg>';

  function placeFromApp(key, label, appId, icon, nameField) {
    return {
      key,
      label,
      icon,
      isApp: true,
      appId,
      nameField,
      async load() {
        const index = (await Store.get(appId, 'index', [])) || [];
        return index.map((it) => ({
          id: it.id,
          name: (nameField === 'title' ? it.title : it.name) || 'Untitled',
          updated: it.updated || 0,
          kind: appId
        })).sort((a, b) => b.updated - a.updated);
      },
      async rename(item, name) {
        const index = (await Store.get(appId, 'index', [])) || [];
        const entry = index.find((x) => x.id === item.id);
        if (!entry) return;
        if (nameField === 'title') entry.title = name; else entry.name = name;
        await Store.set(appId, 'index', index);
        const record = await Store.get(appId, item.id, null);
        if (record) {
          if (nameField === 'title') record.title = name; else record.name = name;
          await Store.set(appId, item.id, record);
        }
      },
      async remove(item) {
        const index = (await Store.get(appId, 'index', [])) || [];
        await Store.set(appId, 'index', index.filter((x) => x.id !== item.id));
        await Store.del(appId, item.id);
      },
      open(item) {
        if (typeof WM !== 'undefined' && APPS[appId]) WM.open(appId, { key: item.id });
      },
      create() {
        if (typeof WM !== 'undefined' && APPS[appId]) WM.open(appId);
      }
    };
  }

  function localPlace() {
    return {
      key: 'local',
      label: 'nOS Files',
      icon: docIcon,
      isApp: false,
      browsable: false,
      upload: true,
      async load() {
        const index = (await Store.get(STORE, 'uploads', [])) || [];
        return index.map((it) => ({
          id: 'l:' + it.id,
          lid: it.id,
          name: it.name || 'Untitled',
          updated: it.updated || 0,
          size: it.size || 0,
          type: it.type || '',
          kind: 'local',
          typeLabel: 'file'
        })).sort((a, b) => b.updated - a.updated);
      },
      async rename(item, name) {
        const index = (await Store.get(STORE, 'uploads', [])) || [];
        const entry = index.find((x) => x.id === item.lid);
        if (!entry) return;
        entry.name = name;
        await Store.set(STORE, 'uploads', index);
      },
      async remove(item) {
        const index = (await Store.get(STORE, 'uploads', [])) || [];
        await Store.set(STORE, 'uploads', index.filter((x) => x.id !== item.lid));
        await Store.del(STORE, 'blob_' + item.lid);
      },
      open(item) {
        WM.open('viewer', { source: 'local', key: item.lid, name: item.name });
      }
    };
  }

  function machineLike(key, label, path, icon) {
    return {
      key,
      label,
      icon,
      isApp: false,
      browsable: true,
      path,
      history: [],
      async load() {
        const r = await fetch('/api/files?path=' + encodeURIComponent(this.path));
        if (!r.ok) return [];
        const j = await r.json();
        const list = (j.entries || []).map((e) => ({
          id: 'm:' + e.path,
          name: e.name,
          updated: e.mtime || 0,
          size: e.dir ? 0 : e.size,
          type: 'file',
          kind: 'machine',
          dir: e.dir,
          mpath: e.path,
          typeLabel: e.dir ? 'folder' : 'file'
        }));
        return list.sort((a, b) => {
          if (a.dir !== b.dir) return a.dir ? -1 : 1;
          return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
      },
      async rename(item, name) {
        const r = await nosPost('/api/files/rename', { path: item.mpath, name: name, user: currentUserId() });
        if (!r || !r.ok) UI.toast('Could not rename: ' + ((r && r.error) || 'error'));
      },
      async remove(item) {
        await nosDelete('/api/files?path=' + encodeURIComponent(item.mpath) + '&u=' + encodeURIComponent(currentUserId()));
      },
      async open(item) {
        if (item.dir) {
          this.history.push(this.path);
          this.path = item.mpath;
          return 'navigated';
        }
        WM.open('viewer', { source: 'machine', path: item.mpath, name: item.name });
      }
    };
  }

  function guessType(name, type) {
    if (type && type !== 'application/octet-stream') return type;
    const ext = String(name || '').toLowerCase().split('.').pop();
    const types = {
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
      webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', pdf: 'application/pdf',
      mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm'
    };
    return types[ext] || type || 'application/octet-stream';
  }

  function places() {
    const list = [];
    if (APPS.notes) list.push(placeFromApp('notes', 'Notes', 'notes', noteIcon, 'title'));
    list.push(localPlace());
    list.push(machineLike('machine', 'Machine', '/home/nos', upIcon));
    return list;
  }

  APPS.viewer = {
    id: 'viewer',
    name: 'Preview',
    shortName: 'Preview',
    icon: docIcon,
    width: 680,
    height: 540,
    singleton: false,
    desktop: false,
    hidden: true,
    mount(root, win) {
      const shell = UI.el('div', 'app');
      const bodyWrap = UI.el('div', 'app-scroll fl-preview');
      const status = UI.status();
      const info = UI.el('span', 'app-status-grow', '');
      status.appendChild(info);
      shell.append(bodyWrap, status);
      root.appendChild(shell);

      const payload = win.payload || {};
      const name = payload.name || 'file';
      let objectUrl = '';

      async function readLocal(id) {
        const blob = await Store.get(STORE, 'blob_' + id, null);
        if (!blob || !blob.dataUrl) return null;
        const response = await fetch(blob.dataUrl);
        return { blob: await response.blob(), type: blob.type || '' };
      }

      async function readMachine(path) {
        const r = await fetch('/api/file?path=' + encodeURIComponent(path));
        if (!r.ok) return null;
        const blob = await r.blob();
        return { blob, type: blob.type || '' };
      }

      (async () => {
        let data = null;
        try {
          if (payload.source === 'machine') data = await readMachine(payload.path);
          else data = await readLocal(payload.key);
        } catch (e) { data = null; }
        if (!data) { bodyWrap.appendChild(UI.empty('File not found', 'It may have been moved or deleted.')); return; }
        const type = guessType(name, data.type);
        win.setTitle(name);
        info.textContent = type || 'file';
        if (/^image\//.test(type)) {
          objectUrl = URL.createObjectURL(data.blob);
          const img = UI.el('img', 'fl-preview-img');
          img.src = objectUrl;
          img.alt = name;
          bodyWrap.appendChild(img);
          win.onClose(() => { if (objectUrl) URL.revokeObjectURL(objectUrl); });
        } else if (UI.isTextFile(name, type)) {
          const text = await data.blob.text();
          const actions = UI.el('div', 'fl-preview-actions');
          const notesBtn = UI.btn('Open in Notes');
          notesBtn.addEventListener('click', () => WM.open('notes', { importText: text, name }));
          const codeBtn = UI.btn('Open in Code', 'primary');
          codeBtn.addEventListener('click', () => WM.open('code', { importText: text, name }));
          actions.append(notesBtn, codeBtn);
          const pre = UI.el('pre', 'fl-preview-text');
          pre.textContent = text;
          const wrap = UI.el('div', 'fl-preview-doc');
          wrap.append(actions, pre);
          bodyWrap.appendChild(wrap);
        } else {
          const empty = UI.empty('No inline preview', 'This file type can be downloaded instead.');
          const dl = UI.btn('Download', 'primary');
          dl.addEventListener('click', () => UI._downloadBlob(name, data.blob));
          empty.appendChild(dl);
          bodyWrap.appendChild(empty);
        }
      })();
    }
  };

  APPS.files = {
    id: 'files',
    name: 'nOS Files',
    shortName: 'Files',
    icon: ICON,
    width: 900,
    height: 600,
    singleton: false,
    desktop: true,

    mount(root, win) {
      const shell = UI.el('div', 'app');
      const bar = UI.el('div', 'app-bar');
      const split = UI.el('div', 'app-split');
      const aside = UI.el('aside', 'app-side');
      const main = UI.el('section', 'app-main');
      const nav = UI.el('div', 'fl-nav');
      const backBtn = UI.iconBtn('Back', backIcon);
      const upBtn = UI.iconBtn('Up one folder', upIcon);
      const crumbs = UI.el('div', 'fl-path');
      nav.append(backBtn, upBtn, crumbs);
      const listEl = UI.el('div', 'app-list fl-list');
      const status = UI.status();
      const usage = UI.el('span', 'fl-usage');
      const usageText = UI.el('span', 'fl-usage-text', '');
      const usageTrack = UI.el('span', 'fl-usage-track');
      const usageFill = UI.el('span', 'fl-usage-fill');
      usageTrack.appendChild(usageFill);
      usage.append(usageText, usageTrack);
      const statusCount = UI.el('span', null, '');
      const statusNote = UI.el('span', 'app-status-grow', '');
      status.append(usage, statusCount, statusNote);
      const upload = UI.el('input', 'fl-upload');
      upload.type = 'file';
      upload.multiple = true;

      const placeList = places();
      let place = placeList[0];
      if (win.payload && win.payload.path) {
        const machinePlace = placeList.find((p) => p.key === 'machine');
        if (machinePlace) { machinePlace.path = win.payload.path; place = machinePlace; }
      }
      let items = [];
      let selected = null;

      fetch('/api/drives').then((r) => r.ok ? r.json() : null).then((j) => {
        const drives = (j && j.drives) || [];
        let added = false;
        drives.forEach((d) => {
          if (placeList.some((p) => p.key === 'drive:' + d.mount)) return;
          const label = (d.label || d.mount) + (d.readonly ? ' (ro)' : '');
          placeList.push(machineLike('drive:' + d.mount, label, d.mount, upIcon));
          added = true;
        });
        if (added) renderSidebar();
      }).catch(() => {});

      function renderSidebar() {
        aside.textContent = '';
        aside.appendChild(UI.el('div', 'app-side-head', 'Places'));
        const list = UI.el('div', 'app-list');
        placeList.forEach((p) => {
          const row = UI.el('div', 'app-row' + (p.key === place.key ? ' sel' : ''));
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          const ico = UI.el('span', 'app-row-ico');
          ico.innerHTML = p.icon;
          const body = UI.el('div', 'app-row-body');
          body.appendChild(UI.el('span', 'app-row-title', p.label));
          row.append(ico, body);
          row.addEventListener('click', () => selectPlace(p));
          row.addEventListener('keydown', (e) => { if (e.key === 'Enter') selectPlace(p); });
          list.appendChild(row);
        });
        aside.append(list);
      }

      function renderCrumbs() {
        crumbs.textContent = '';
        if (!place.browsable) { crumbs.textContent = place.label; return; }
        const root = UI.el('button', 'fl-crumb', '/');
        root.type = 'button';
        root.addEventListener('click', () => goPath('/'));
        crumbs.appendChild(root);
        const parts = String(place.path || '').split('/').filter(Boolean);
        let prefix = '';
        parts.forEach((part) => {
          prefix += '/' + part;
          const target = prefix;
          const sep = UI.el('span', 'fl-crumb-sep', '/');
          const btn = UI.el('button', 'fl-crumb', part);
          btn.type = 'button';
          btn.addEventListener('click', () => goPath(target));
          crumbs.append(sep, btn);
        });
        crumbs.title = place.path || '/';
      }

      function updateNav() {
        const browsable = !!place.browsable;
        nav.hidden = !browsable;
        backBtn.disabled = !browsable || !place.history.length;
        upBtn.disabled = !browsable || place.path === '/';
        if (browsable) renderCrumbs();
        newBtn.hidden = !!place.upload;
        uploadBtn.hidden = !place.upload;
      }

      async function goPath(path) {
        if (!place.browsable) return;
        if (path !== place.path) place.history.push(place.path);
        place.path = path || '/';
        selected = null;
        renderCrumbs();
        updateNav();
        await refresh();
      }

      async function selectPlace(p) {
        place = p;
        selected = null;
        renderSidebar();
        updateNav();
        await refresh();
      }

      async function refresh() {
        items = await place.load();
        if (!place.browsable) {
          // keep app lists freshest-first; files keep folders first
          if (place.isApp) items.sort((a, b) => (b.updated || 0) - (a.updated || 0));
        }
        renderList();
        refreshUsage();
      }

      async function refreshUsage() {
        if (place.upload) {
          const u = await Store.usage();
          if (u && u.local) {
            usageText.textContent = 'On this device · ' + UI.fmtBytes(u.used);
            usageTrack.hidden = true;
            return;
          }
          if (u) {
            usageText.textContent = UI.fmtBytes(u.used) + ' of ' + UI.fmtBytes(u.quota);
            const pct = u.quota ? Math.min(1, u.used / u.quota) : 0;
            usageTrack.hidden = false;
            usageFill.style.transform = 'scaleX(' + pct + ')';
            usageFill.classList.toggle('full', pct >= 0.9);
            return;
          }
        }
        let m = null;
        try {
          const r = await fetch('/api/storage');
          if (r.ok) m = await r.json();
        } catch (e) {}
        if (m && m.filesystems && m.filesystems.length) {
          const isDrive = place.key.indexOf('drive:') === 0;
          const f = (isDrive && m.filesystems.find((x) => x.target === place.path)) || m.filesystems[0];
          usageText.textContent = (isDrive ? place.label : 'Machine') + ' · ' + UI.fmtBytes(f.used) + ' of ' + UI.fmtBytes(f.total);
          usageTrack.hidden = false;
          usageFill.style.transform = 'scaleX(' + Math.min(1, f.used / f.total) + ')';
          usageFill.classList.toggle('full', f.pct >= 90);
          return;
        }
        const u = await Store.usage();
        if (!u) {
          usageText.textContent = 'Storage unavailable';
          usageTrack.hidden = true;
          return;
        }
        usageText.textContent = 'On this device · ' + UI.fmtBytes(u.used);
        usageTrack.hidden = true;
      }

      async function openItem(item) {
        if (item.dir) {
          await place.open(item);
          selected = null;
          updateNav();
          await refresh();
          return;
        }
        await place.open(item);
      }

      async function renameItem(item) {
        const name = await UI.prompt('Rename "' + item.name + '"', { value: item.name, confirmLabel: 'Rename' });
        if (!name || name === item.name) return;
        await place.rename(item, name);
        await refresh();
      }

      async function deleteItem(item) {
        const ok = await UI.confirm('Delete "' + item.name + '"? This cannot be undone.', { confirmLabel: 'Delete' });
        if (!ok) return;
        await place.remove(item);
        if (selected && selected.id === item.id) selected = null;
        await refresh();
      }

      function itemMenu(item, x, y) {
        const list = [
          { label: item.dir ? 'Open' : 'Preview', action: () => openItem(item) },
          { label: 'Rename', action: () => renameItem(item) },
          '-',
          { label: 'Delete', danger: true, action: () => deleteItem(item) }
        ];
        if (item.mpath) {
          list.splice(2, 0, { label: 'Copy path', action: () => UI.copy(item.mpath) });
        }
        WM.contextMenu(x, y, list);
      }

      function renderList() {
        listEl.textContent = '';
        if (!items.length) {
          const title = place.upload ? 'No files in nOS Files yet'
            : place.isApp ? 'Nothing in ' + place.label
            : 'This folder is empty';
          const body = place.upload ? 'Use Upload to add photos, documents and other files from this device.'
            : place.isApp ? 'Create something in ' + place.label + ' and it will show up here.'
            : 'Use New to create a folder.';
          const empty = UI.empty(title, body);
          if (place.isApp) {
            const start = UI.btn('New in ' + place.label, 'primary');
            start.addEventListener('click', () => place.create());
            empty.appendChild(start);
          } else if (place.upload) {
            const add = UI.btn('Upload files', 'primary');
            add.addEventListener('click', () => upload.click());
            empty.appendChild(add);
          }
          listEl.appendChild(empty);
          statusCount.textContent = '';
          return;
        }
        items.forEach((item) => {
          const row = UI.el('div', 'app-row' + (selected && selected.id === item.id ? ' sel' : ''));
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          const ico = UI.el('span', 'app-row-ico');
          ico.innerHTML = item.dir ? ICON : (place.isApp ? place.icon : docIcon);
          const body = UI.el('div', 'app-row-body');
          body.appendChild(UI.el('span', 'app-row-title', item.name));
          const meta = [UI.fmtDate(item.updated)];
          if (item.size) meta.push(UI.fmtBytes(item.size));
          if (item.dir) meta.push('Folder');
          body.appendChild(UI.el('span', 'app-row-meta', meta.join(' · ')));
          row.append(ico, body);
          row.addEventListener('click', () => { selected = item; renderList(); });
          row.addEventListener('dblclick', () => openItem(item));
          row.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            selected = item;
            renderList();
            itemMenu(item, e.clientX, e.clientY);
          });
          row.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); openItem(item); }
            else if (e.key === 'F2') { e.preventDefault(); renameItem(item); }
            else if (e.key === 'Delete') { e.preventDefault(); deleteItem(item); }
          });
          listEl.appendChild(row);
        });
        statusCount.textContent = items.length + (items.length === 1 ? ' item' : ' items');
      }

      const newBtn = UI.btn('New', 'primary');
      newBtn.addEventListener('click', async () => {
        if (place.isApp) { place.create(); return; }
        const name = await UI.prompt('New folder name', { value: 'New folder', confirmLabel: 'Create' });
        if (!name) return;
        const r = await nosPost('/api/files', { dir: place.path, name: name, user: currentUserId() });
        if (!r || !r.ok) { UI.toast('Could not create folder: ' + ((r && r.error) || 'error')); return; }
        await refresh();
      });
      const openBtn = UI.btn('Open');
      openBtn.addEventListener('click', async () => {
        if (!selected) { UI.toast('Select an item first.'); return; }
        await openItem(selected);
      });
      const renameBtn = UI.btn('Rename');
      renameBtn.addEventListener('click', async () => {
        if (!selected) { UI.toast('Select an item first.'); return; }
        await renameItem(selected);
      });
      const delBtn = UI.btn('Delete');
      delBtn.addEventListener('click', async () => {
        if (!selected) { UI.toast('Select an item first.'); return; }
        await deleteItem(selected);
      });
      const refreshBtn = UI.iconBtn('Refresh', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-.7 4.6"/><path d="M20 5v6h-6"/></svg>');
      refreshBtn.addEventListener('click', refresh);
      const uploadBtn = UI.btn('Upload');
      uploadBtn.addEventListener('click', () => upload.click());
      upload.addEventListener('change', async () => {
        const files = Array.from(upload.files || []);
        if (!files.length) return;
        statusNote.textContent = 'Uploading ' + files.length + (files.length === 1 ? ' file…' : ' files…');
        let saved = 0;
        for (const file of files) {
          if (await UI._saveToFiles(file.name, file)) saved += 1;
        }
        upload.value = '';
        statusNote.textContent = saved === files.length
          ? 'Uploaded ' + saved + (saved === 1 ? ' file' : ' files')
          : 'Uploaded ' + saved + ' of ' + files.length + ' files';
        await refresh();
      });

      backBtn.addEventListener('click', async () => {
        if (!place.browsable || !place.history.length) return;
        place.path = place.history.pop();
        selected = null;
        updateNav();
        await refresh();
      });
      upBtn.addEventListener('click', async () => {
        if (!place.browsable) return;
        const parent = place.path.replace(/\/+$/, '').replace(/\/[^/]*$/, '') || '/';
        if (parent !== place.path) await goPath(parent);
      });

      bar.append(newBtn, UI.sep(), openBtn, renameBtn, delBtn, UI.sep(), uploadBtn, refreshBtn);
      split.append(aside, main);
      main.append(nav, listEl, upload);
      shell.append(bar, split, status);
      root.appendChild(shell);

      (async () => {
        const machinePlace = placeList.find((p) => p.key === 'machine');
        if (machinePlace && !(win.payload && win.payload.path)) {
          try {
            const r = await fetch('/api/linux/me?u=' + encodeURIComponent(currentUserId()));
            if (r.ok) {
              const me = await r.json();
              if (me && me.home) machinePlace.path = me.home;
            }
          } catch (e) {}
        }
        renderSidebar();
        updateNav();
        await refresh();
      })();
    }
  };
})();
