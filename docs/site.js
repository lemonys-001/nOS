(function () {
  const header = document.querySelector('.site-header');
  if (!header) return;
  const inner = header.querySelector('.header-inner');
  const menu = header.querySelector('.site-menu');
  if (!inner || !menu) return;

  let lastWidth = 0;

  function fit() {
    const width = inner.clientWidth;
    const inline = header.classList.contains('is-wide');
    if (!inline && width <= lastWidth) return;
    lastWidth = width;

    const wasOpen = menu.matches(':popover-open');
    header.classList.add('is-measuring');
    header.classList.add('is-wide');
    menu.removeAttribute('popover');
    const wide = inner.scrollWidth <= inner.clientWidth + 1;

    if (wide) {
      menu.removeAttribute('popover');
    } else {
      header.classList.remove('is-wide');
      menu.setAttribute('popover', 'auto');
    }

    requestAnimationFrame(() => {
      header.classList.remove('is-measuring');
      if (!wide && wasOpen && typeof menu.showPopover === 'function') {
        try { menu.showPopover(); } catch (e) { /* already open */ }
      }
    });
  }

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(fit);
    ro.observe(inner);
    ro.observe(menu);
  }
  window.addEventListener('resize', fit);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  fit();
})();
