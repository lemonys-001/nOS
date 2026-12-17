(function () {
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m5 16 4.5-5 3 3.2L16 10l3 4"/><circle cx="8.5" cy="9" r="1.2"/></svg>';

  function imageOf(value) {
    if (typeof value === 'string' && value.indexOf('data:image/') === 0) {
      return { dataUrl: value, type: value.slice(5, value.indexOf(';')) };
    }
    if (value && typeof value === 'object' && typeof value.dataUrl === 'string'
      && value.dataUrl.indexOf('data:image/') === 0) {
      return { dataUrl: value.dataUrl, type: value.type || value.dataUrl.slice(5, value.dataUrl.indexOf(';')) };
    }
    return null;
  }

  function bytesOf(dataUrl) {
    const comma = dataUrl.indexOf(',');
    return comma < 0 ? 0 : Math.round((dataUrl.length - comma - 1) * 3 / 4);
  }

  APPS.photo = {
    id: 'photo',
    name: 'Lemon Photos',
    shortName: 'Photos',
    icon: ICON,
    width: 920,
    height: 620,
    singleton: false,
    desktop: true,

    mount(root, win) {
      const shell = UI.el('div', 'app');
      const bar = UI.el('div', 'app-bar');
      const main = UI.el('section', 'app-main ph-main');
      const status = UI.status();
      const statusCount = UI.el('span', null, '');
      const statusNote = UI.el('span', 'app-status-grow', '');
      status.append(statusCount, statusNote);

      let photos = [];
      let viewing = -1;
      let lightbox = null;

      function prefix() {
        const session = typeof Auth !== 'undefined' ? Auth.getSession() : null;
        return session ? Auth._localPrefix(session.userId) : 'lemon:local:none:';
      }

      function readJson(key, fallback) {
        try {
          const raw = localStorage.getItem(key);
          return raw === null ? fallback : JSON.parse(raw);
        } catch (e) {
          return fallback;
        }
      }

      function readMeta(pre) {
        const meta = {};
        const lib = readJson(pre + 'photos:library', []);
        if (Array.isArray(lib)) lib.forEach((m) => { if (m && m.id) meta['photos:img_' + m.id] = m; });
        const up = readJson(pre + 'files:uploads', []);
        if (Array.isArray(up)) up.forEach((m) => { if (m && m.id) meta['files:blob_' + m.id] = m; });
        return meta;
      }

      function renderGallery() {
        main.textContent = '';
        lightbox = null;
        if (!photos.length) {
          const empty = UI.empty('No photos yet', 'Images saved by nOS apps and Files show up here automatically.');
          main.appendChild(empty);
        } else {
          const grid = UI.el('div', 'ph-grid');
          photos.forEach((p, i) => {
            const cell = UI.el('button', 'ph-cell');
            cell.type = 'button';
            cell.title = p.name;
            const img = UI.el('img', 'ph-thumb');
            img.loading = 'lazy';
            img.alt = p.name;
            img.src = p.dataUrl;
            cell.appendChild(img);
            cell.addEventListener('click', () => openLightbox(i));
            grid.appendChild(cell);
          });
          main.appendChild(grid);
        }
        statusCount.textContent = photos.length + (photos.length === 1 ? ' photo' : ' photos');
      }

      function openLightbox(i) {
        viewing = i;
        if (!lightbox) {
          lightbox = UI.el('div', 'ph-lightbox');
          main.appendChild(lightbox);
        }
        paintLightbox();
      }

      function closeLightbox() {
        viewing = -1;
        if (lightbox) { lightbox.remove(); lightbox = null; }
      }

      function paintLightbox() {
        if (!lightbox || viewing < 0) return;
        const p = photos[viewing];
        lightbox.textContent = '';
        const img = UI.el('img', 'ph-full');
        img.alt = p.name;
        img.src = p.dataUrl;
        const bar2 = UI.el('div', 'ph-lb-bar');
        const prev = UI.iconBtn('Previous', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>');
        const next = UI.iconBtn('Next', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>');
        const dl = UI.btn('Download');
        const del = UI.btn('Delete');
        const close = UI.btn('Close');
        prev.addEventListener('click', () => step(-1));
        next.addEventListener('click', () => step(1));
        dl.addEventListener('click', () => download(p));
        del.addEventListener('click', () => remove(p));
        close.addEventListener('click', closeLightbox);
        const meta = UI.el('span', 'ph-lb-meta', (viewing + 1) + ' / ' + photos.length + ' · ' + UI.fmtBytes(p.size));
        bar2.append(prev, next, meta, dl, del, close);
        const cap = UI.el('div', 'ph-lb-cap', p.name);
        lightbox.append(img, bar2, cap);
      }

      function step(dir) {
        if (!photos.length) return;
        viewing = (viewing + dir + photos.length) % photos.length;
        paintLightbox();
      }

      function download(p) {
        UI.saveFile(p.name, p.dataUrl, p.type);
      }

      async function remove(p) {
        const ok = await UI.confirm('Delete "' + p.name + '"? This removes the original from nOS storage.', { confirmLabel: 'Delete' });
        if (!ok) return;
        const pre = prefix();
        localStorage.removeItem(pre + p.key);
        if (p.key.indexOf('photos:img_') === 0) {
          const id = p.key.slice('photos:img_'.length);
          const lib = readJson(pre + 'photos:library', []);
          localStorage.setItem(pre + 'photos:library', JSON.stringify(lib.filter((m) => m.id !== id)));
        } else if (p.key.indexOf('files:blob_') === 0) {
          const id = p.key.slice('files:blob_'.length);
          const up = readJson(pre + 'files:uploads', []);
          localStorage.setItem(pre + 'files:uploads', JSON.stringify(up.filter((m) => m.id !== id)));
        }
        closeLightbox();
        await load();
      }

      function onKey(e) {
        if (viewing < 0) return;
        if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      }
      shell.tabIndex = -1;
      shell.addEventListener('keydown', onKey);

      const refreshBtn = UI.iconBtn('Refresh', '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-.7 4.6"/><path d="M20 5v6h-6"/></svg>');
      refreshBtn.addEventListener('click', load);

      bar.append(refreshBtn);
      shell.append(bar, main, status);
      root.appendChild(shell);

      async function load() {
        const pre = prefix();
        const meta = readMeta(pre);
        const out = [];
        const seen = {};
        for (let i = 0; i < localStorage.length; i++) {
          const key = localStorage.key(i);
          if (!key || key.indexOf(pre) !== 0) continue;
          const rel = key.slice(pre.length);
          if (rel === 'photos:library' || rel === 'files:uploads') continue;
          let val;
          try { val = JSON.parse(localStorage.getItem(key)); } catch (e) { continue; }
          const img = imageOf(val);
          if (!img || seen[img.dataUrl]) continue;
          seen[img.dataUrl] = true;
          const m = meta[rel] || {};
          const section = rel.slice(0, rel.indexOf(':'));
          const baseId = rel.slice(rel.indexOf(':') + 1).replace(/^(img_|blob_)/, '');
          let name = m.name;
          if (!name) {
            const label = section === 'photos' ? 'Photo' : section === 'files' ? 'Image' : section;
            name = label + ' ' + baseId.slice(0, 6);
          }
          out.push({
            key: rel,
            name: name,
            type: img.type || 'image/*',
            size: bytesOf(img.dataUrl),
            updated: m.updated || 0,
            dataUrl: img.dataUrl
          });
        }
        out.sort((a, b) => (b.updated || 0) - (a.updated || 0) || a.name.localeCompare(b.name));
        photos = out;
        renderGallery();
      }

      (async () => { await load(); })();
    }
  };
})();
