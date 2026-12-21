const WM = (() => {
  const els = {};
  const windows = new Map();
  let zTop = 100;
  let cascade = 0;
  let idSeq = 0;

  const DESKTOP_MIN_W = 320;
  const DESKTOP_MIN_H = 200;
  const SNAP_GAP = 8;
  const SNAP_EDGE = 32;
  const SNAP_CORNER = 64;

  const SNAP_LAYOUTS = [
    { id: 'halves', label: 'Side by side', zones: [
      { x: 0, y: 0, w: 0.5, h: 1, label: 'Left half' },
      { x: 0.5, y: 0, w: 0.5, h: 1, label: 'Right half' }] },
    { id: 'rows', label: 'Stacked', zones: [
      { x: 0, y: 0, w: 1, h: 0.5, label: 'Top half' },
      { x: 0, y: 0.5, w: 1, h: 0.5, label: 'Bottom half' }] },
    { id: 'wide-left', label: 'Wide left', zones: [
      { x: 0, y: 0, w: 2 / 3, h: 1, label: 'Left two-thirds' },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 1, label: 'Right third' }] },
    { id: 'wide-right', label: 'Wide right', zones: [
      { x: 0, y: 0, w: 1 / 3, h: 1, label: 'Left third' },
      { x: 1 / 3, y: 0, w: 2 / 3, h: 1, label: 'Right two-thirds' }] },
    { id: 'thirds', label: 'Three columns', zones: [
      { x: 0, y: 0, w: 1 / 3, h: 1, label: 'Left third' },
      { x: 1 / 3, y: 0, w: 1 / 3, h: 1, label: 'Middle third' },
      { x: 2 / 3, y: 0, w: 1 / 3, h: 1, label: 'Right third' }] },
    { id: 'quad', label: 'Four quadrants', zones: [
      { x: 0, y: 0, w: 0.5, h: 0.5, label: 'Top left' },
      { x: 0.5, y: 0, w: 0.5, h: 0.5, label: 'Top right' },
      { x: 0, y: 0.5, w: 0.5, h: 0.5, label: 'Bottom left' },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5, label: 'Bottom right' }] },
    { id: 'main-left', label: 'Main left, split right', zones: [
      { x: 0, y: 0, w: 0.5, h: 1, label: 'Left half' },
      { x: 0.5, y: 0, w: 0.5, h: 0.5, label: 'Top right' },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5, label: 'Bottom right' }] },
    { id: 'main-right', label: 'Split left, main right', zones: [
      { x: 0, y: 0, w: 0.5, h: 0.5, label: 'Top left' },
      { x: 0, y: 0.5, w: 0.5, h: 0.5, label: 'Bottom left' },
      { x: 0.5, y: 0, w: 0.5, h: 1, label: 'Right half' }] },
    { id: 'top-two', label: 'Two top, one bottom', zones: [
      { x: 0, y: 0, w: 0.5, h: 0.5, label: 'Top left' },
      { x: 0.5, y: 0, w: 0.5, h: 0.5, label: 'Top right' },
      { x: 0, y: 0.5, w: 1, h: 0.5, label: 'Bottom half' }] },
    { id: 'bottom-two', label: 'One top, two bottom', zones: [
      { x: 0, y: 0, w: 1, h: 0.5, label: 'Top half' },
      { x: 0, y: 0.5, w: 0.5, h: 0.5, label: 'Bottom left' },
      { x: 0.5, y: 0.5, w: 0.5, h: 0.5, label: 'Bottom right' }] }
  ];

  const snapState = { record: null, anchor: null };
  let snapOpenTimer = 0;
  let snapCloseTimer = 0;

  function $(id) {
    return document.getElementById(id);
  }

  function resolveApp(appId) {
    return APPS[appId] || CUSTOM_APPS[appId] || null;
  }

  function defaultIcon(label) {
    const ch = (label || '?').trim().charAt(0).toUpperCase() || '?';
    return (
      '<svg viewBox="0 0 32 32" role="img" aria-hidden="true">' +
      '<rect x="2" y="2" width="28" height="28" rx="8" fill="#262a33"/>' +
      '<text x="16" y="21" text-anchor="middle" font-family="system-ui,sans-serif" font-size="15" font-weight="700" fill="#f5d547">' +
      ch +
      '</text></svg>'
    );
  }

  function iconMarkup(app) {
    return app && app.icon ? app.icon : defaultIcon(app ? app.name : '');
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function desktopRect() {
    return els.desktop.getBoundingClientRect();
  }

  function focusWindow(record) {
    if (record.state === 'closed') return;
    zTop += 1;
    record.el.style.zIndex = String(zTop);
    windows.forEach((rec) => rec.el.classList.toggle('focused', rec === record));
    record.taskEl.classList.add('active');
    record.taskEl.classList.remove('minimized');
  }

  function createTaskItem(record) {
    const btn = el('button', 'task-item');
    btn.type = 'button';
    btn.setAttribute('aria-label', record.app.name);
    btn.dataset.appId = record.appId;
    const iconWrap = document.createElement('span');
    iconWrap.innerHTML = iconMarkup(record.app);
    if (iconWrap.firstElementChild) btn.appendChild(iconWrap.firstElementChild);
    btn.appendChild(el('span', 'ti-label', record.app.name));
    btn.addEventListener('click', () => {
      const active = btn.classList.contains('active') && !btn.classList.contains('minimized');
      if (active) minimizeWindow(record);
      else restoreWindow(record);
    });
    els.taskItems.appendChild(btn);
    return btn;
  }

  function setTitle(record, title) {
    record.title = title || record.app.name;
    record.titleEl.textContent = record.title;
    const label = record.taskEl.querySelector('.ti-label');
    if (label) label.textContent = record.title;
  }

  function placeWindow(record, desk, saved) {
    const app = record.app;
    const width = Math.min((saved && saved.width) || app.width || 760, Math.max(DESKTOP_MIN_W, desk.width - 36));
    const height = Math.min((saved && saved.height) || app.height || 500, Math.max(DESKTOP_MIN_H, desk.height - 36));
    if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
      const left = Math.max(0, Math.min(desk.width - width, saved.left));
      const top = Math.max(0, Math.min(desk.height - height, saved.top));
      record.el.style.width = width + 'px';
      record.el.style.height = height + 'px';
      record.el.style.left = left + 'px';
      record.el.style.top = top + 'px';
      return;
    }
    const offset = (cascade % 6) * 26;
    cascade += 1;
    const left = Math.max(12, Math.min(desk.width - width - 12, Math.round((desk.width - width) / 2) + offset - 60));
    const top = Math.max(12, Math.min(desk.height - height - 12, Math.round((desk.height - height) / 2.4) + offset - 40));
    record.el.style.width = width + 'px';
    record.el.style.height = height + 'px';
    record.el.style.left = left + 'px';
    record.el.style.top = top + 'px';
  }

  function saveGeometry(record) {
    if (record.maximized || record.snap) return;
    const prefs = readPrefs();
    const geo = (prefs.geometry && typeof prefs.geometry === 'object') ? prefs.geometry : {};
    const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
    if (!record.el.style.width) return;
    geo[record.appId] = {
      left: num(record.el.style.left),
      top: num(record.el.style.top),
      width: num(record.el.style.width),
      height: num(record.el.style.height)
    };
    prefs.geometry = geo;
    writePrefs(prefs);
  }

  function snapTargetAt(desk, x, y) {
    if (!desk.width || !desk.height) return null;
    const layout = (id) => SNAP_LAYOUTS.find((item) => item.id === id);
    const nearLeft = x <= SNAP_EDGE;
    const nearRight = x >= desk.width - SNAP_EDGE;
    const nearTop = y <= SNAP_EDGE;
    const cornerLeft = x <= SNAP_CORNER;
    const cornerRight = x >= desk.width - SNAP_CORNER;
    const cornerTop = y <= SNAP_CORNER;
    const cornerBottom = y >= desk.height - SNAP_CORNER;
    if (cornerLeft && cornerTop) return { type: 'snap', layout: layout('quad'), zoneIndex: 0 };
    if (cornerRight && cornerTop) return { type: 'snap', layout: layout('quad'), zoneIndex: 1 };
    if (cornerLeft && cornerBottom) return { type: 'snap', layout: layout('quad'), zoneIndex: 2 };
    if (cornerRight && cornerBottom) return { type: 'snap', layout: layout('quad'), zoneIndex: 3 };
    if (nearLeft) return { type: 'snap', layout: layout('halves'), zoneIndex: 0 };
    if (nearRight) return { type: 'snap', layout: layout('halves'), zoneIndex: 1 };
    if (nearTop) return { type: 'max' };
    return null;
  }

  function snapRect(desk, zone, gap) {
    const inner = gap / 2;
    const x1 = zone.x + zone.w;
    const y1 = zone.y + zone.h;
    const atXStart = zone.x === 0;
    const atXEnd = Math.abs(x1 - 1) < 1e-9;
    const atYStart = zone.y === 0;
    const atYEnd = Math.abs(y1 - 1) < 1e-9;
    const left = atXStart ? gap : zone.x * desk.width + inner;
    const right = atXEnd ? desk.width - gap : x1 * desk.width - inner;
    const top = atYStart ? gap : zone.y * desk.height + inner;
    const bottom = atYEnd ? desk.height - gap : y1 * desk.height - inner;
    return {
      left: Math.round(left),
      top: Math.round(top),
      width: Math.round(right) - Math.round(left),
      height: Math.round(bottom) - Math.round(top)
    };
  }

  function updateSnapPreview(target) {
    if (!els.snapPreview) return;
    if (!target) { els.snapPreview.hidden = true; return; }
    const desk = desktopRect();
    const rect = target.type === 'max'
      ? { left: 0, top: 0, width: desk.width, height: desk.height }
      : snapRect(desk, target.layout.zones[target.zoneIndex], SNAP_GAP);
    els.snapPreview.style.left = (desk.left + rect.left) + 'px';
    els.snapPreview.style.top = (desk.top + rect.top) + 'px';
    els.snapPreview.style.width = rect.width + 'px';
    els.snapPreview.style.height = rect.height + 'px';
    els.snapPreview.classList.toggle('max', target.type === 'max');
    els.snapPreview.hidden = false;
  }

  function hideSnapPreview() {
    if (els.snapPreview) els.snapPreview.hidden = true;
  }

  function clearSnap(record) {
    record.snap = null;
    record.el.classList.remove('snapped');
  }

  function snapWindowTo(record, rect, snap) {
    record.maximized = false;
    record.el.classList.remove('maximized');
    record.el.classList.add('snapped');
    record.snap = snap;
    record.el.style.left = rect.left + 'px';
    record.el.style.top = rect.top + 'px';
    record.el.style.width = rect.width + 'px';
    record.el.style.height = rect.height + 'px';
  }

  function applySnapLayout(record, layout, zoneIndex) {
    if (record.state === 'closed') return;
    const desk = desktopRect();
    const rects = layout.zones.map((zone) => snapRect(desk, zone, SNAP_GAP));
    snapWindowTo(record, rects[zoneIndex], { layout: layout.id, zone: zoneIndex });
    const others = [...windows.values()]
      .filter((rec) => rec !== record && rec.state === 'open')
      .sort((a, b) => Number(b.el.style.zIndex || 0) - Number(a.el.style.zIndex || 0));
    let next = 0;
    layout.zones.forEach((zone, index) => {
      if (index === zoneIndex || next >= others.length) return;
      snapWindowTo(others[next], rects[index], { layout: layout.id, zone: index });
      next += 1;
    });
    focusWindow(record);
  }

  function cancelSnapOpen() {
    if (snapOpenTimer) { clearTimeout(snapOpenTimer); snapOpenTimer = 0; }
  }

  function cancelSnapClose() {
    if (snapCloseTimer) { clearTimeout(snapCloseTimer); snapCloseTimer = 0; }
  }

  function scheduleSnapClose() {
    cancelSnapClose();
    snapCloseTimer = setTimeout(() => { snapCloseTimer = 0; closeSnapPicker(); }, 180);
  }

  function positionSnapPicker(anchor) {
    const picker = els.snapPicker;
    const rect = anchor.getBoundingClientRect();
    const width = picker.offsetWidth;
    const height = picker.offsetHeight;
    const margin = 8;
    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.min(Math.max(left, margin), window.innerWidth - width - margin);
    let top = rect.bottom + 8;
    if (top + height > window.innerHeight - margin) top = rect.top - height - 8;
    top = Math.max(margin, top);
    picker.style.left = Math.round(left) + 'px';
    picker.style.top = Math.round(top) + 'px';
  }

  function renderSnapPicker(record) {
    const picker = els.snapPicker;
    picker.innerHTML = '';
    SNAP_LAYOUTS.forEach((layout) => {
      const group = el('div', 'snap-layout');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', layout.label);
      layout.zones.forEach((zone, index) => {
        const btn = el('button', 'snap-zone');
        btn.type = 'button';
        btn.style.left = 'calc(' + (zone.x * 100).toFixed(3) + '% + 2px)';
        btn.style.top = 'calc(' + (zone.y * 100).toFixed(3) + '% + 2px)';
        btn.style.width = 'calc(' + (zone.w * 100).toFixed(3) + '% - 4px)';
        btn.style.height = 'calc(' + (zone.h * 100).toFixed(3) + '% - 4px)';
        btn.setAttribute('aria-label', layout.label + ': ' + zone.label);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          closeSnapPicker();
          applySnapLayout(record, layout, index);
        });
        group.appendChild(btn);
      });
      picker.appendChild(group);
    });
  }

  function openSnapPicker(record, anchor) {
    if (!record || record.state === 'closed' || !els.snapPicker) return;
    const desk = desktopRect();
    if (desk.width < 680 || desk.height < 380) return;
    cancelSnapOpen();
    cancelSnapClose();
    if (snapState.record && snapState.record !== record && snapState.record.btnMax) {
      snapState.record.btnMax.setAttribute('aria-expanded', 'false');
    }
    snapState.record = record;
    snapState.anchor = anchor;
    renderSnapPicker(record);
    els.snapPicker.hidden = false;
    if (record.btnMax) record.btnMax.setAttribute('aria-expanded', 'true');
    positionSnapPicker(anchor);
  }

  function queueOpenSnap(record, anchor) {
    cancelSnapClose();
    if (snapState.record === record && els.snapPicker && !els.snapPicker.hidden) return;
    cancelSnapOpen();
    snapOpenTimer = setTimeout(() => { snapOpenTimer = 0; openSnapPicker(record, anchor); }, 110);
  }

  function closeSnapPicker(restoreFocus) {
    cancelSnapOpen();
    cancelSnapClose();
    if (!els.snapPicker) return;
    const wasOpen = !els.snapPicker.hidden;
    const record = snapState.record;
    if (wasOpen) els.snapPicker.hidden = true;
    els.snapPicker.innerHTML = '';
    snapState.record = null;
    snapState.anchor = null;
    if (record && record.btnMax) record.btnMax.setAttribute('aria-expanded', 'false');
    if (wasOpen && restoreFocus && record && record.state !== 'closed' && record.btnMax) {
      record.btnMax.focus({ preventScroll: true });
    }
  }

  function onSnapPickerKeydown(e) {
    const zones = [...els.snapPicker.querySelectorAll('.snap-zone')];
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSnapPicker(true);
      return;
    }
    if (!zones.length) return;
    const current = zones.indexOf(document.activeElement);
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (current >= 0 && step) {
      e.preventDefault();
      zones[(current + step + zones.length) % zones.length].focus();
    }
  }

  function open(appId, payload) {
    const app = resolveApp(appId);
    if (!app) return null;

    const singleton = app.singleton !== false;
    if (singleton) {
      for (const rec of windows.values()) {
        if (rec.appId === appId && rec.state !== 'closed') {
          restoreWindow(rec);
          return rec.win;
        }
      }
    }

    idSeq += 1;
    const desk = desktopRect();
    const winEl = el('div', 'window opening');
    winEl.dataset.winId = String(idSeq);
    winEl.setAttribute('role', 'dialog');
    winEl.setAttribute('aria-label', app.name);

    const titlebar = el('div', 'titlebar');
    const traffic = el('div', 'traffic');
    const mkLight = (kind, label, glyph) => {
      const b = el('button', 'tl tl-' + kind);
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.innerHTML = glyph;
      return b;
    };
    const btnClose = mkLight('close', 'Close window', '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6" stroke="#4d0f0b" stroke-width="1.6" stroke-linecap="round"/></svg>');
    const btnMin = mkLight('min', 'Minimize window', '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 5h6" stroke="#5c3a05" stroke-width="1.6" stroke-linecap="round"/></svg>');
    const btnMax = mkLight('max', 'Maximize window', '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M3.2 6.8V3.2h3.6" fill="none" stroke="#0b3d13" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>');
    traffic.append(btnClose, btnMin, btnMax);

    const titleWrap = el('div', 'win-title');
    titleWrap.innerHTML = iconMarkup(app);
    const titleText = el('span', 'win-title-text', app.name);
    titleWrap.appendChild(titleText);

    const btnPin = el('button', 'win-pin');
    btnPin.type = 'button';
    btnPin.title = 'Pin to taskbar';
    btnPin.setAttribute('aria-label', 'Pin ' + app.name + ' to taskbar');
    btnPin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4h6l-1 5 3 3H7l3-3-1-5z"/><path d="M12 12v8"/></svg>';
    const pinnedNow = () => {
      const pins = readPrefs().pins;
      return Array.isArray(pins) && pins.indexOf(appId) !== -1;
    };
    btnPin.classList.toggle('on', pinnedNow());
    btnPin.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePin(appId);
      btnPin.classList.toggle('on', pinnedNow());
    });
    titlebar.append(traffic, titleWrap, el('div', 'win-spacer'), btnPin);
    const body = el('div', 'win-body');
    const loading = el('div', 'app-loading', 'Loading');
    body.appendChild(loading);

    winEl.append(titlebar, body);
    ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach((dir) => {
      const h = el('div', 'resize-handle rh-' + dir);
      h.dataset.dir = dir;
      winEl.appendChild(h);
    });

    const record = {
      id: idSeq,
      appId,
      app,
      el: winEl,
      body,
      payload: payload,
      state: 'open',
      maximized: false,
      snap: null,
      prevRect: null,
      btnMax: btnMax,
      titleEl: titleText,
      onCloseHandlers: [],
      context: null
    };

    record.win = {
      appId,
      el: winEl,
      body,
      payload,
      setTitle: (t) => setTitle(record, t),
      close: () => closeWindow(record),
      minimize: () => minimizeWindow(record),
      toggleMaximize: () => toggleMaximize(record),
      onClose: (fn) => {
        if (typeof fn === 'function') record.onCloseHandlers.push(fn);
      }
    };

    record.taskEl = createTaskItem(record);
    els.windowsLayer.appendChild(winEl);
    const savedGeo = (readPrefs().geometry || {})[appId];
    placeWindow(record, desk, savedGeo);
    windows.set(record.id, record);

    btnClose.addEventListener('click', (e) => {
      e.stopPropagation();
      closeWindow(record);
    });
    btnMin.addEventListener('click', (e) => {
      e.stopPropagation();
      minimizeWindow(record);
    });
    btnMax.setAttribute('aria-haspopup', 'dialog');
    btnMax.setAttribute('aria-controls', 'snap-picker');
    btnMax.setAttribute('aria-expanded', 'false');
    btnMax.addEventListener('pointerenter', () => queueOpenSnap(record, btnMax));
    btnMax.addEventListener('pointerleave', () => { cancelSnapOpen(); scheduleSnapClose(); });
    btnMax.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        openSnapPicker(record, btnMax);
        const first = els.snapPicker.querySelector('.snap-zone');
        if (first) first.focus();
      }
    });
    btnMax.addEventListener('click', (e) => {
      e.stopPropagation();
      closeSnapPicker();
      toggleMaximize(record);
    });
    winEl.addEventListener('pointerdown', () => focusWindow(record), true);
    attachDrag(record, titlebar);
    attachResize(record);

    focusWindow(record);
    setTimeout(() => winEl.classList.remove('opening'), 260);

    try {
      const result = app.mount ? app.mount(body, record.win) : null;
      if (result && typeof result.then === 'function') {
        result.catch((err) => {
          body.innerHTML = '';
          const box = el('div', 'app-error');
          box.textContent = 'This app failed to start: ' + (err && err.message ? err.message : 'unknown error');
          body.appendChild(box);
        });
      }
    } catch (err) {
      body.innerHTML = '';
      body.appendChild(el('div', 'app-error', 'This app failed to start: ' + err.message));
    }
    if (loading.parentNode === body) body.removeChild(loading);

    return record.win;
  }

  function closeWindow(record) {
    if (record.state === 'closed') return;
    if (snapState.record === record) closeSnapPicker();
    record.state = 'closed';
    record.onCloseHandlers.forEach((fn) => {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    });
    saveGeometry(record);
    record.el.classList.add('closing');
    record.taskEl.remove();
    windows.delete(record.id);
    setTimeout(() => record.el.remove(), 200);
    const remaining = [...windows.values()];
    if (remaining.length) focusWindow(remaining[remaining.length - 1]);
  }

  function minimizeWindow(record) {
    if (record.state === 'closed' || record.state === 'minimized') return;
    if (snapState.record === record) closeSnapPicker();
    record.state = 'minimized';
    record.el.classList.add('minimizing');
    record.taskEl.classList.remove('active');
    record.taskEl.classList.add('minimized');
    record.el.classList.remove('focused');
    setTimeout(() => {
      if (record.state === 'minimized') record.el.style.display = 'none';
    }, 210);
  }

  function restoreWindow(record) {
    if (record.state === 'closed') return;
    record.el.style.display = '';
    record.el.classList.remove('minimizing', 'opening');
    record.state = 'open';
    focusWindow(record);
  }

  function toggleMaximize(record) {
    if (record.state === 'closed') return;
    closeSnapPicker();
    const desk = desktopRect();
    if (!record.maximized) {
      record.prevRect = {
        left: record.el.style.left,
        top: record.el.style.top,
        width: record.el.style.width,
        height: record.el.style.height
      };
      record.maximized = true;
      clearSnap(record);
      record.el.classList.add('maximized');
      record.el.style.left = '0px';
      record.el.style.top = '0px';
      record.el.style.width = desk.width + 'px';
      record.el.style.height = desk.height + 'px';
      record.taskEl.classList.remove('minimized');
    } else {
      record.maximized = false;
      record.el.classList.remove('maximized');
      if (record.prevRect) {
        record.el.style.left = record.prevRect.left;
        record.el.style.top = record.prevRect.top;
        record.el.style.width = record.prevRect.width;
        record.el.style.height = record.prevRect.height;
      }
    }
  }

  function attachDrag(record, handle) {
    let drag = null;
    let lastTap = 0;

    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.tl, button, input, .br-tab')) return;
      const now = Date.now();
      if (now - lastTap < 320) {
        lastTap = 0;
        toggleMaximize(record);
        return;
      }
      lastTap = now;
      if (record.maximized) return;
      clearSnap(record);

      const desk = desktopRect();
      const rect = record.el.getBoundingClientRect();
      drag = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        originLeft: rect.left - desk.left,
        originTop: rect.top - desk.top,
        w: rect.width,
        h: rect.height,
        target: null
      };
      handle.setPointerCapture(e.pointerId);
      record.el.classList.add('dragging');
    });

    handle.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const desk = desktopRect();
      let left = drag.originLeft + (e.clientX - drag.startX);
      let top = drag.originTop + (e.clientY - drag.startY);
      left = Math.min(Math.max(left, -(drag.w - 130)), desk.width - 60);
      top = Math.min(Math.max(top, 0), desk.height - 40);
      record.el.style.left = left + 'px';
      record.el.style.top = top + 'px';
      const target = snapTargetAt(desk, e.clientX - desk.left, e.clientY - desk.top);
      drag.target = target;
      updateSnapPreview(target);
    });

    const end = (e, cancelled) => {
      if (!drag || e.pointerId !== drag.id) return;
      const target = drag.target;
      drag = null;
      record.el.classList.remove('dragging');
      hideSnapPreview();
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      if (cancelled || !target) { saveGeometry(record); return; }
      if (target.type === 'max') toggleMaximize(record);
      else applySnapLayout(record, target.layout, target.zoneIndex);
    };
    handle.addEventListener('pointerup', (e) => end(e, false));
    handle.addEventListener('pointercancel', (e) => end(e, true));
    handle.addEventListener('lostpointercapture', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      record.el.classList.remove('dragging');
      hideSnapPreview();
    });
  }

  function attachResize(record) {
    record.el.querySelectorAll('.resize-handle').forEach((handle) => {
      let drag = null;
      const dir = handle.dataset.dir;

      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || record.maximized) return;
        clearSnap(record);
        const desk = desktopRect();
        const rect = record.el.getBoundingClientRect();
        drag = {
          id: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          left: rect.left - desk.left,
          top: rect.top - desk.top,
          w: rect.width,
          h: rect.height
        };
        handle.setPointerCapture(e.pointerId);
      });

      handle.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        let { left, top, w, h } = drag;
        if (dir.includes('e')) w = Math.max(DESKTOP_MIN_W, drag.w + dx);
        if (dir.includes('s')) h = Math.max(DESKTOP_MIN_H, drag.h + dy);
        if (dir.includes('w')) {
          w = Math.max(DESKTOP_MIN_W, drag.w - dx);
          left = drag.left + (drag.w - w);
        }
        if (dir.includes('n')) {
          h = Math.max(DESKTOP_MIN_H, drag.h - dy);
          top = drag.top + (drag.h - h);
        }
        if (top < 0) {
          h += top;
          top = 0;
        }
        record.el.style.left = left + 'px';
        record.el.style.top = top + 'px';
        record.el.style.width = w + 'px';
        record.el.style.height = h + 'px';
      });

      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        drag = null;
        saveGeometry(record);
        if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      };
      handle.addEventListener('pointerup', end);
      handle.addEventListener('pointercancel', end);
    });
  }

  function renderLauncher() {
    const session = Auth.getSession();
    const guest = !session || session.provider === 'guest';
    const apps = Object.entries(APPS)
      .concat(Object.entries(CUSTOM_APPS))
      .filter(([, app]) => app && app.hidden !== true && !(app.requiresAuth && guest));

    renderPins();
    els.desktopIcons.innerHTML = '';
    els.startGrid.innerHTML = '';
    const emptyNotice = els.desktop.querySelector('.desktop-empty');

    const desktopApps = apps.filter(([, app]) => app.desktop !== false);
    if (!desktopApps.length) {
      if (emptyNotice) emptyNotice.hidden = false;
    } else {
      if (emptyNotice) emptyNotice.hidden = true;
      desktopApps.forEach(([id, app]) => {
        const btn = el('button', 'desk-icon');
        btn.type = 'button';
        btn.innerHTML = iconMarkup(app);
        btn.appendChild(el('span', '', app.shortName || app.name || id));
        btn.addEventListener('click', () => open(id));
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const pinned = (readPrefs().pins || []).indexOf(id) !== -1;
          const items = [
            { label: 'Open', action: () => open(id) },
            { label: pinned ? 'Unpin from taskbar' : 'Pin to taskbar', action: () => togglePin(id) }
          ];
          if (app.linuxShortcut && window.LinuxApps) {
            items.push('-', { label: 'Remove desktop shortcut', danger: true, action: () => LinuxApps.removeShortcut(id) });
          }
          contextMenu(e.clientX, e.clientY, items);
        });
        els.desktopIcons.appendChild(btn);
      });
    }

    if (!apps.length) {
      const empty = el('div', 'start-empty');
      empty.innerHTML = '<strong>No apps installed yet</strong>Apps from the App Store will appear here.';
      els.startGrid.appendChild(empty);
      return;
    }

    apps.forEach(([id, app]) => {
      const btn = el('button', 'start-app');
      btn.type = 'button';
      btn.dataset.search = ((app.name || '') + ' ' + id).toLowerCase();
      btn.innerHTML = iconMarkup(app);
      btn.appendChild(el('span', '', app.name || id));
      btn.addEventListener('click', () => {
        closeStartMenu();
        open(id);
      });
      els.startGrid.appendChild(btn);
    });
  }

  function openStartMenu() {
    els.startMenu.hidden = false;
    els.startBtn.setAttribute('aria-expanded', 'true');
    els.startSearch.value = '';
    filterStartMenu('');
    els.startSearch.focus();
  }

  function closeStartMenu() {
    if (els.startFiles) els.startFiles.hidden = true;
    els.startMenu.hidden = true;
    els.startBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleStartMenu() {
    if (els.startMenu.hidden) openStartMenu();
    else closeStartMenu();
  }

  let fileSearchTimer = null;

  function renderFileHits(hits, q, truncated) {
    const box = els.startFiles;
    if (!box) return;
    box.textContent = '';
    if (!q || q.length < 2) { box.hidden = true; return; }
    const head = el('div', 'start-files-head', 'Files' + (truncated ? ' (first matches)' : ''));
    box.appendChild(head);
    if (!hits.length) {
      box.appendChild(el('div', 'start-files-empty', 'No files match “' + q + '”'));
    }
    hits.forEach((h) => {
      const b = el('button', 'start-file');
      b.type = 'button';
      const name = el('span', 'start-file-name', h.name);
      const where = el('span', 'start-file-where', h.parent + (h.dir ? '/' : ''));
      b.append(name, where);
      b.addEventListener('click', () => {
        closeStartMenu();
        if (h.dir) WM.open('files', { path: h.path });
        else WM.open('viewer', { source: 'machine', path: h.path, name: h.name });
      });
      box.appendChild(b);
    });
    const web = el('button', 'start-file start-web');
    web.type = 'button';
    web.append(
      el('span', 'start-file-name', 'Search the web for “' + q + '”'),
      el('span', 'start-file-where', 'duckduckgo.com')
    );
    web.addEventListener('click', () => {
      closeStartMenu();
      nosPost('/api/launch', { app: 'browser', url: 'https://duckduckgo.com/?q=' + encodeURIComponent(q) });
    });
    box.appendChild(web);
    box.hidden = false;
  }

  function searchFiles(query) {
    const q = String(query || '').trim();
    if (!els.startFiles) return;
    clearTimeout(fileSearchTimer);
    if (q.length < 2) { els.startFiles.hidden = true; return; }
    fileSearchTimer = setTimeout(async () => {
      const j = await nosGet('/api/search?q=' + encodeURIComponent(q) + '&limit=12');
      renderFileHits((j && j.results) || [], q, j && j.truncated);
    }, 200);
  }

  function filterStartMenu(query) {
    const q = query.trim().toLowerCase();
    searchFiles(query);
    let visible = 0;
    els.startGrid.querySelectorAll('.start-app').forEach((node) => {
      const match = !q || node.dataset.search.includes(q);
      node.hidden = !match;
      if (match) visible += 1;
    });
    let noResults = els.startGrid.querySelector('.start-none');
    if (visible === 0 && els.startGrid.querySelector('.start-app')) {
      if (!noResults) {
        noResults = el('div', 'start-empty start-none');
        noResults.innerHTML = '<strong>Nothing matches</strong>Try a different search term.';
        els.startGrid.appendChild(noResults);
      }
      noResults.hidden = false;
    } else if (noResults) {
      noResults.hidden = true;
    }
  }

  function openTrayMenu() {
    els.trayMenu.hidden = false;
    els.powerBtn.setAttribute('aria-expanded', 'true');
  }

  function closeTrayMenu() {
    els.trayMenu.hidden = true;
    els.powerBtn.setAttribute('aria-expanded', 'false');
  }

  function updateClock() {
    const now = new Date();
    const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const date = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
    els.clockTime.textContent = time;
    els.clockDate.textContent = date;
    els.clock.title = now.toLocaleString();
    if (els.lockClock) els.lockClock.textContent = date + ' · ' + time;
    if (els.lockScreen && !els.lockScreen.hidden) els.lockTime.textContent = time;
  }

  function renderUser() {
    const session = Auth.getSession();
    if (!session) return;
    els.startUserName.textContent = session.username || session.name || 'User';
    const labels = {
      google: session.email || 'Google account',
      email: session.email || 'Email account',
      guest: 'This device'
    };
    els.startUserMeta.textContent = labels[session.provider] || 'Signed in';
  }

  function toast(message, ms) {
    const node = el('div', 'toast', message);
    els.toastHost.appendChild(node);
    setTimeout(() => {
      node.classList.add('leaving');
      setTimeout(() => node.remove(), 220);
    }, ms || 3200);
  }

  let ctxEl = null;

  function closeContextMenu() {
    if (!ctxEl) return;
    ctxEl.remove();
    ctxEl = null;
  }

  function contextMenu(x, y, items) {
    closeContextMenu();
    const list = (items || []).filter(Boolean);
    if (!list.length) return;
    const menu = el('div', 'ctx-menu');
    menu.setAttribute('role', 'menu');
    list.forEach((item) => {
      if (item === '-' || item.sep) {
        menu.appendChild(el('div', 'ctx-sep'));
        return;
      }
      const btn = el('button', 'ctx-item' + (item.danger ? ' danger' : ''), item.label);
      btn.type = 'button';
      btn.setAttribute('role', 'menuitem');
      btn.disabled = !!item.disabled;
      if (item.detail) btn.title = item.detail;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeContextMenu();
        if (typeof item.action === 'function') item.action();
      });
      menu.appendChild(btn);
    });
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - r.width - 8, x));
    const top = Math.max(8, Math.min(window.innerHeight - r.height - 8, y));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    ctxEl = menu;
    const off = (ev) => {
      if (ctxEl && !ctxEl.contains(ev.target)) {
        closeContextMenu();
        document.removeEventListener('pointerdown', off, true);
      }
    };
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
  }

  const PREFS_KEY = 'lemon.prefs';

  function config() {
    return typeof CONFIG !== 'undefined' ? CONFIG : {};
  }

  function prefsKey() {
    const session = Auth.getSession();
    return session && session.userId ? 'lemon:local:' + session.userId + ':prefs' : PREFS_KEY;
  }

  function readPrefs() {
    try {
      const raw = localStorage.getItem(prefsKey()) || localStorage.getItem(PREFS_KEY);
      return JSON.parse(raw) || {};
    } catch (e) {
      return {};
    }
  }

  function writePrefs(prefs) {
    let ok = true;
    try {
      localStorage.setItem(prefsKey(), JSON.stringify(prefs));
    } catch (e) {
      /* storage unavailable */
      ok = false;
    }
    const session = Auth.getSession();
    if (session && session.userId && typeof HostState !== 'undefined') HostState.savePrefs(session.userId, prefs);
    return ok;
  }

  function setPref(key, value) {
    const prefs = readPrefs();
    if (value === undefined || value === null) delete prefs[key];
    else prefs[key] = value;
    writePrefs(prefs);
    applyPrefs();
  }

  function wallpaperCss(prefs, cfg) {
    if (prefs.wallpaperId === 'photo' && prefs.wallpaperPhoto) {
      const safe = String(prefs.wallpaperPhoto).replace(/["\\\n\r]/g, '\\$&');
      return 'url("' + safe + '") center / cover no-repeat';
    }
    return prefs.wallpaperCss || cfg.wallpaper || '';
  }

  function applyPrefs() {
    const prefs = readPrefs();
    const root = document.documentElement;
    const cfg = config();
    const wall = wallpaperCss(prefs, cfg);
    if (wall) root.style.setProperty('--wallpaper', wall);
    const accents = cfg.accents || [];
    const accent = accents.find((a) => a.id === prefs.accentId);
    if (accent) {
      root.style.setProperty('--accent', accent.accent);
      root.style.setProperty('--accent-soft', accent.soft);
      root.style.setProperty('--accent-dim', accent.dim);
      root.style.setProperty('--accent-ink', accent.ink);
    } else {
      root.style.removeProperty('--accent');
      root.style.removeProperty('--accent-soft');
      root.style.removeProperty('--accent-dim');
      root.style.removeProperty('--accent-ink');
    }
  }

  function setWallpaper(css, id, photo) {
    const prefs = readPrefs();
    prefs.wallpaperCss = css || '';
    prefs.wallpaperId = id || '';
    if (photo !== undefined) {
      if (photo) prefs.wallpaperPhoto = photo;
      else delete prefs.wallpaperPhoto;
    }
    const ok = writePrefs(prefs);
    applyPrefs();
    return ok;
  }

  function setAccent(id) {
    const prefs = readPrefs();
    prefs.accentId = id || '';
    writePrefs(prefs);
    applyPrefs();
  }

  function togglePin(appId) {
    const app = resolveApp(appId);
    if (!app) return;
    const prefs = readPrefs();
    const pins = Array.isArray(prefs.pins) ? prefs.pins.slice() : [];
    const idx = pins.indexOf(appId);
    if (idx === -1) pins.push(appId);
    else pins.splice(idx, 1);
    prefs.pins = pins;
    writePrefs(prefs);
    renderPins();
    toast(idx === -1 ? 'Pinned ' + (app.shortName || app.name) : 'Unpinned ' + (app.shortName || app.name));
  }

  function renderPins() {
    if (!els.taskPins) return;
    els.taskPins.textContent = '';
    const pins = readPrefs().pins;
    if (!Array.isArray(pins) || !pins.length) { els.taskPins.hidden = true; return; }
    els.taskPins.hidden = false;
    pins.forEach((id) => {
      const app = resolveApp(id);
      if (!app) return;
      const btn = el('button', 'task-item task-pin');
      btn.type = 'button';
      btn.dataset.appId = id;
      btn.title = app.name;
      btn.setAttribute('aria-label', 'Open ' + app.name);
      const wrap = document.createElement('span');
      wrap.innerHTML = iconMarkup(app);
      if (wrap.firstElementChild) btn.appendChild(wrap.firstElementChild);
      btn.appendChild(el('span', 'ti-label', app.shortName || app.name || id));
      btn.addEventListener('click', () => open(id));
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        contextMenu(e.clientX, e.clientY, [
          { label: 'Open', action: () => open(id) },
          { label: 'Unpin from taskbar', action: () => togglePin(id) }
        ]);
      });
      els.taskPins.appendChild(btn);
    });
  }

  function showScreen(which) {
    if (els.landing) els.landing.hidden = which !== 'landing';
    if (els.lock) els.lock.hidden = which !== 'lock';
    els.os.hidden = which !== 'os';
    document.body.style.overflow = which === 'landing' ? '' : 'hidden';
  }

  async function enterOS() {
    if (!Auth.isSignedIn()) return;
    if (els.oobe) els.oobe.hidden = true;
    if (els.lockScreen) els.lockScreen.hidden = true;
    if (els.landing) els.landing.hidden = true;
    if (els.lock) els.lock.hidden = true;
    els.os.hidden = false;
    els.os.classList.remove('enter');
    els.boot.hidden = false;
    if (typeof HostState !== 'undefined' && Auth.userId()) {
      try { await HostState.hydratePrefs(Auth.userId()); } catch (e) { /* offline */ }
    }
    renderUser();
    applyPrefs();
    renderPins();
    if (window.LinuxApps) {
      try { LinuxApps.restore(); } catch (e) { /* ignore */ }
    }
    if (window.CommunityApps) {
      window.CommunityApps.restore().then(() => { if (Auth.isSignedIn()) renderLauncher(); });
    }
    document.body.style.overflow = 'hidden';
    setTimeout(() => {
      els.boot.hidden = true;
      els.os.classList.add('enter');
      renderLauncher();
      updateClock();
      if (windows.size === 0) {
        ['files'].forEach((id) => resolveApp(id) && open(id));
      }
    }, 620);
  }

  let lockUserId = null;

  function closeWindows() {
    windows.forEach((rec) => {
      rec.state = 'closed';
      rec.onCloseHandlers.forEach((fn) => {
        try { fn(); } catch (e) { console.error(e); }
      });
      rec.el.remove();
      rec.taskEl.remove();
    });
    windows.clear();
    els.os.classList.remove('enter');
    els.desktopIcons.innerHTML = '';
    els.taskItems.innerHTML = '';
  }

  function renderPicker() {
    els.lockPicker.textContent = '';
    Auth.users().forEach((u) => {
      const b = el('button', 'lock-pick' + (u.id === lockUserId ? ' sel' : ''), u.name);
      b.type = 'button';
      b.addEventListener('click', () => {
        if (u.id === lockUserId) { els.lockPicker.hidden = true; els.lockPass.focus(); return; }
        showLock(u.id, false);
      });
      els.lockPicker.appendChild(b);
    });
    const guest = el('button', 'lock-pick lock-guest', 'Guest');
    guest.type = 'button';
    guest.title = 'Temporary session; everything is erased when you sign out';
    guest.addEventListener('click', () => Auth.signInGuest());
    els.lockPicker.appendChild(guest);
    const add = el('button', 'lock-pick', 'New user');
    add.type = 'button';
    add.addEventListener('click', () => showOOBE(true));
    els.lockPicker.appendChild(add);
  }

  function showLock(userId, picker) {
    const users = Auth.users();
    if (!users.length) return showOOBE(false);
    const user = users.find((u) => u.id === userId) || Auth.lastUser();
    lockUserId = user.id;
    closeStartMenu();
    closeTrayMenu();
    if (els.oobe) els.oobe.hidden = true;
    els.os.hidden = true;
    els.lockScreen.hidden = false;
    els.lockTime.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    els.lockUser.value = user.name;
    els.lockForm.hidden = false;
    els.lockPass.value = '';
    els.lockError.textContent = '';
    els.lockSwitch.hidden = false;
    renderPicker();
    els.lockPicker.hidden = !picker;
    document.body.style.overflow = 'hidden';
    setTimeout(() => { if (!els.lockScreen.hidden && els.lockPicker.hidden) els.lockPass.focus(); }, 60);
  }

  function showOOBE(adding) {
    lockUserId = null;
    if (els.lockScreen) els.lockScreen.hidden = true;
    els.os.hidden = true;
    els.oobe.hidden = false;
    els.oobeTitle.textContent = adding ? 'New user' : 'Set up your account';
    els.oobeForm.reset();
    els.oobeError.textContent = '';
    els.oobeBack.hidden = !adding;
    document.body.style.overflow = 'hidden';
    setTimeout(() => els.oobeName.focus(), 60);
  }

  async function unlockWithPassword() {
    const user = Auth.users().find((u) => u.id === lockUserId);
    if (!user) return;
    els.lockError.textContent = '';
    const password = els.lockPass.value;
    const ok = await Auth.verifyUser(user.id, password);
    if (!ok) {
      els.lockError.textContent = 'Incorrect password. Try again.';
      els.lockPass.value = '';
      els.lockPass.focus();
      return;
    }
    els.lockPass.value = '';
    Auth.signInLocal(user.id);
    Auth.rememberCredential(user.name, password);
    Auth.syncLinuxUser(user.id, user.name, password);
  }

  async function finishOOBE() {
    const p1 = els.oobePass.value;
    const p2 = els.oobePass2.value;
    els.oobeError.textContent = '';
    if (p1 !== p2) { els.oobeError.textContent = 'Passwords do not match.'; return; }
    const res = await Auth.createUser(els.oobeName.value, p1);
    if (!res.ok) { els.oobeError.textContent = res.error; return; }
    els.oobeForm.reset();
    Auth.signInLocal(res.user.id);
    Auth.rememberCredential(res.user.name, p1);
    Auth.syncLinuxUser(res.user.id, res.user.name, p1);
  }

  function screenKey(e) {
    let inputs = null;
    let form = null;
    if (els.oobe && !els.oobe.hidden) { inputs = [els.oobeName, els.oobePass, els.oobePass2]; form = els.oobeForm; }
    else if (els.lockScreen && !els.lockScreen.hidden && els.lockPicker.hidden) { inputs = [els.lockPass]; form = els.lockForm; }
    if (!inputs) return;
    const a = document.activeElement;
    const inInput = inputs.includes(a);
    if (e.key === 'Tab' && !inInput) {
      e.preventDefault();
      (inputs.find((i) => !i.value) || inputs[0]).focus();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !inInput) {
      e.preventDefault();
      const target = inputs.find((i) => !i.value) || inputs[0];
      target.focus();
      target.value += e.key;
    }
  }

  function lock() {
    const session = Auth.getSession();
    if (session && session.ephemeral) Auth.wipeGuest();
    closeWindows();
    const current = Auth.userId();
    Auth.endSession();
    showLock(current || (Auth.lastUser() && Auth.lastUser().id), false);
  }

  function init() {
    els.landing = $('landing');
    els.lock = $('lock');
    els.os = $('os');
    els.boot = $('boot');
    els.desktop = $('desktop');
    els.desktopIcons = $('desktop-icons');
    els.windowsLayer = $('windows-layer');
    els.taskItems = $('task-items');
    els.taskPins = $('task-pins');
    els.startBtn = $('start-btn');
    els.startMenu = $('start-menu');
    els.startGrid = $('start-grid');
    els.startSearch = $('start-search');
    els.startFiles = $('start-files');
    els.startUserName = $('start-user-name');
    els.startUserMeta = $('start-user-meta');
    els.powerBtn = $('power-btn');
    els.trayMenu = $('tray-menu');
    els.lockScreen = $('lock-screen');
    els.lockTime = $('lock-time');
    els.lockUser = $('lock-user');
    els.lockForm = $('lock-form');
    els.lockPass = $('lock-pass');
    els.lockError = $('lock-error');
    els.lockSwitch = $('lock-switch');
    els.lockPicker = $('lock-picker');
    els.oobe = $('oobe');
    els.oobeTitle = $('oobe-title');
    els.oobeForm = $('oobe-form');
    els.oobeName = $('oobe-name');
    els.oobePass = $('oobe-pass');
    els.oobePass2 = $('oobe-pass2');
    els.oobeError = $('oobe-error');
    els.oobeBack = $('oobe-back');
    els.clock = $('clock');
    els.clockTime = $('clock-time');
    els.clockDate = $('clock-date');
    els.lockClock = $('lock-clock');
    els.toastHost = $('toast-host');
    els.snapPicker = el('div', 'snap-picker');
    els.snapPicker.id = 'snap-picker';
    els.snapPicker.hidden = true;
    els.snapPicker.setAttribute('role', 'dialog');
    els.snapPicker.setAttribute('aria-label', 'Snap layouts');
    els.snapPicker.addEventListener('pointerenter', () => { cancelSnapOpen(); cancelSnapClose(); });
    els.snapPicker.addEventListener('pointerleave', scheduleSnapClose);
    els.snapPicker.addEventListener('focusin', cancelSnapClose);
    els.snapPicker.addEventListener('keydown', onSnapPickerKeydown);
    document.body.appendChild(els.snapPicker);
    els.snapPreview = el('div', 'snap-preview');
    els.snapPreview.hidden = true;
    document.body.appendChild(els.snapPreview);

    applyPrefs();

    if (els.lockForm) els.lockForm.addEventListener('submit', (e) => { e.preventDefault(); unlockWithPassword(); });
    if (els.oobeForm) els.oobeForm.addEventListener('submit', (e) => { e.preventDefault(); finishOOBE(); });
    if (els.lockSwitch) els.lockSwitch.addEventListener('click', () => {
      els.lockPicker.hidden = !els.lockPicker.hidden;
      if (!els.lockPicker.hidden) renderPicker();
      else els.lockPass.focus();
    });
    if (els.oobeBack) els.oobeBack.addEventListener('click', () => showLock(lockUserId, false));
    els.startBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTrayMenu();
      toggleStartMenu();
    });
    els.startSearch.addEventListener('input', (e) => filterStartMenu(e.target.value));
    els.powerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeStartMenu();
      if (els.trayMenu.hidden) openTrayMenu();
      else closeTrayMenu();
    });
    els.trayMenu.querySelectorAll('[data-power]').forEach((b) => {
      b.addEventListener('click', async () => {
        const action = b.dataset.power;
        closeTrayMenu();
        if (action === 'lock') { lock(); return; }
        if (action === 'switch') {
          closeWindows();
          const cur = Auth.userId();
          Auth.endSession();
          showLock(cur || (Auth.lastUser() && Auth.lastUser().id), true);
          return;
        }
        const r = await nosPost('/api/power', { action: action });
        if (!r || !r.ok) toast('Power action failed');
      });
    });
    els.desktop.addEventListener('contextmenu', (e) => {
      if (e.defaultPrevented) return;
      if (e.target.closest('.window, .desk-icon, .taskbar, .start-menu, .tray-menu, .ctx-menu')) return;
      e.preventDefault();
      closeStartMenu();
      closeTrayMenu();
      const items = [
        { label: 'Open Files', action: () => open('files') },
        { label: 'Open Terminal', action: () => open('terminal'), disabled: !resolveApp('terminal') },
        { label: 'Linux apps', action: () => open('linux'), disabled: !resolveApp('linux') }
      ];
      if (window.LinuxApps && LinuxApps.shortcutList().length) {
        items.push('-');
        LinuxApps.shortcutList().forEach((sc) => {
          items.push({ label: 'Open ' + sc.name, action: () => LinuxApps.launchShortcut(sc.id) });
        });
      }
      items.push('-',
        { label: 'Change wallpaper', action: () => open('settings', { section: 'appearance' }) },
        { label: 'Display settings', action: () => open('settings', { section: 'display' }) },
        { label: 'Reload desktop', action: () => location.reload() });
      contextMenu(e.clientX, e.clientY, items);
    });
    document.addEventListener('click', (e) => {
      if (!els.startMenu.hidden && !els.startMenu.contains(e.target)) closeStartMenu();
      if (!els.trayMenu.hidden && !els.trayMenu.contains(e.target)) closeTrayMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeContextMenu();
        closeStartMenu();
        closeTrayMenu();
      }
      screenKey(e);
    });
    document.querySelectorAll('[data-signout]').forEach((btn) => {
      btn.addEventListener('click', () => Auth.signOut());
    });
    const versionTag = $('lock-version');
    if (versionTag) versionTag.textContent = 'nOS ' + CONFIG.version;

    document.addEventListener('nos:signin', () => enterOS());
    document.addEventListener('nos:signout', () => lock());

    updateClock();
    setInterval(updateClock, 15000);

    if (els.desktop) {
      const notice = el('div', 'desktop-empty');
      notice.hidden = true;
      notice.innerHTML = '<strong>No desktop apps</strong>Open the Start menu to launch an app.';
      els.desktop.appendChild(notice);
    }
  }

  return {
    init,
    open,
    toast,
    enterOS,
    lock,
    showLock,
    showOOBE,
    showScreen,
    refreshLauncher: renderLauncher,
    closeStartMenu,
    setWallpaper,
    setAccent,
    getPrefs: readPrefs,
    setPref,
    snapLayouts: SNAP_LAYOUTS,
    togglePin,
    renderPins,
    applyPrefs,
    contextMenu,
    closeContextMenu,
    windows
  };
})();
