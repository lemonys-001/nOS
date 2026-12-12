/* nOS system shortcuts: Chromebook-style screenshots + launcher keys. */
(function () {
  function shot(mode, label) {
    nosPost('/api/screenshot', { mode: mode }).then((j) => {
      if (j && j.ok) WM.toast(label + ' saved to Pictures/Screenshots');
      else WM.toast('Screenshot failed' + (j && j.error ? ': ' + j.error : ''));
    });
  }

  document.addEventListener('keydown', (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.shiftKey) {
      // Shift makes e.key '#'/'$'/'%' on a US layout, so match the physical key
      if (e.code === 'Digit3') { e.preventDefault(); shot('full', 'Screenshot'); }
      else if (e.code === 'Digit4') { e.preventDefault(); shot('region', 'Region screenshot'); }
      else if (e.code === 'Digit5') { e.preventDefault(); shot('window', 'Window screenshot'); }
      return;
    }
    // Search / Everything launcher: Search key or Alt+Space
    if ((e.key === 'Alt' && e.code === 'Space') || e.key === 'Meta' || e.key === 'OS') {
      const start = document.getElementById('start-menu');
      const search = document.getElementById('start-search');
      if (start && search && !e.repeat) {
        e.preventDefault();
        start.hidden = false;
        search.focus();
        search.select();
      }
    }
  }, true);
})();
