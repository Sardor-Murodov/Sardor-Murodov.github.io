/* Lazy crystal-structure viewer. Loaded only when a visitor opens a structure.
   Uses 3Dmol.js (BSD-3-Clause), self-hosted in assets/vendor/3dmol/. */
(() => {
  'use strict';
  const D = document;
  const W = window;
  let dlg = null;
  let viewer = null;
  let model = null;
  let current = null;
  let cellShown = true;
  let style = 'ball';

  const STYLES = {
    stick: { stick: { radius: 0.14, colorscheme: 'Jmol' } },
    ball: { stick: { radius: 0.12, colorscheme: 'Jmol' }, sphere: { scale: 0.24, colorscheme: 'Jmol' } },
    sphere: { sphere: { scale: 0.85, colorscheme: 'Jmol' } }
  };

  function load(src) {
    return new Promise((resolve, reject) => {
      if (W.$3Dmol) { resolve(); return; }
      const s = D.createElement('script');
      s.src = src; s.async = true;
      s.onload = resolve; s.onerror = () => reject(new Error('3Dmol failed to load'));
      D.head.appendChild(s);
    });
  }

  function build(labels) {
    dlg = D.createElement('dialog');
    dlg.className = 'viewer';
    dlg.setAttribute('aria-labelledby', 'viewer-title');
    dlg.innerHTML = `
      <div class="viewer__bar">
        <h2 class="viewer__title" id="viewer-title"></h2>
        <button type="button" class="btn-icon" data-v="fullscreen" aria-label="${labels.fullscreen}" title="${labels.fullscreen}"><svg class="icon" aria-hidden="true"><use href="#i-expand"></use></svg></button>
        <button type="button" class="btn-icon" data-v="close" aria-label="${labels.close}" title="${labels.close}"><svg class="icon" aria-hidden="true"><use href="#i-close"></use></svg></button>
      </div>
      <div class="viewer__tools" role="toolbar">
        <button type="button" class="chip" data-style="ball" aria-pressed="true">${labels.ball}</button>
        <button type="button" class="chip" data-style="stick" aria-pressed="false">${labels.stick}</button>
        <button type="button" class="chip" data-style="sphere" aria-pressed="false">${labels.sphere}</button>
        <button type="button" class="chip" data-v="cell" aria-pressed="true">${labels.cell}</button>
        <button type="button" class="chip" data-v="reset">${labels.reset}</button>
        <a class="chip" data-v="download" href="#" download>${labels.download}</a>
      </div>
      <div class="viewer__stage"><div class="viewer__canvas" style="position:absolute;inset:0"></div><div class="viewer__status" role="status"></div></div>
      <p class="viewer__hint">${labels.hint}</p>`;
    D.body.appendChild(dlg);

    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) { dlg.close(); return; }
      const b = e.target.closest('[data-v],[data-style]');
      if (!b) return;
      if (b.dataset.style) setStyle(b.dataset.style);
      else if (b.dataset.v === 'close') dlg.close();
      else if (b.dataset.v === 'cell') { cellShown = !cellShown; b.setAttribute('aria-pressed', String(cellShown)); drawCell(); }
      else if (b.dataset.v === 'reset' && viewer) { viewer.zoomTo(); viewer.render(); }
      else if (b.dataset.v === 'fullscreen') {
        const stage = dlg.querySelector('.viewer__stage');
        if (D.fullscreenElement) D.exitFullscreen(); else if (stage.requestFullscreen) stage.requestFullscreen();
      }
    });
    D.addEventListener('fullscreenchange', () => { if (viewer) setTimeout(() => { viewer.resize(); viewer.render(); }, 60); });
    W.addEventListener('resize', () => { if (viewer && dlg.open) { viewer.resize(); viewer.render(); } }, { passive: true });
    dlg.addEventListener('close', () => { if (current && current.returnFocus) current.returnFocus.focus(); });
  }

  function status(msg, isError, url, labels) {
    const el = dlg.querySelector('.viewer__status');
    el.hidden = !msg;
    el.innerHTML = '';
    if (!msg) return;
    const p = D.createElement('p');
    p.textContent = msg;
    el.appendChild(p);
    if (isError && url) {
      const a = D.createElement('a');
      a.href = url; a.textContent = labels.download; a.className = 'btn btn--secondary btn--sm'; a.style.marginTop = '1rem'; a.target = '_blank'; a.rel = 'noopener';
      const wrap = D.createElement('div'); wrap.appendChild(p); wrap.appendChild(a);
      el.innerHTML = ''; el.appendChild(wrap);
    }
  }

  function setStyle(name) {
    style = name;
    dlg.querySelectorAll('[data-style]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.style === name)));
    if (!viewer) return;
    viewer.setStyle({}, STYLES[name]);
    viewer.render();
  }

  function drawCell() {
    if (!viewer || !model) return;
    viewer.removeAllUnitCells && viewer.removeAllUnitCells();
    if (cellShown && viewer.addUnitCell) {
      try { viewer.addUnitCell(model, { box: { color: 'purple' }, astyle: { hidden: true }, bstyle: { hidden: true }, cstyle: { hidden: true } }); } catch (e) { /* model without cell */ }
    }
    viewer.render();
  }

  async function open(opts) {
    const labels = opts.labels;
    current = { returnFocus: D.activeElement };
    if (!dlg) build(labels);
    dlg.querySelector('#viewer-title').textContent = opts.title;
    const dl = dlg.querySelector('[data-v="download"]');
    dl.href = opts.url;
    if (!dlg.open) dlg.showModal();
    const hostEl = dlg.querySelector('.viewer__canvas');
    hostEl.innerHTML = '';
    viewer = null;
    model = null;
    status(labels.loading);
    try {
      await load(`${opts.base}assets/vendor/3dmol/3Dmol-min.js`);
      const res = await fetch(opts.url, { mode: 'cors' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const host = dlg.querySelector('.viewer__canvas');
      host.innerHTML = '';
      const dark = D.documentElement.dataset.theme === 'dark';
      viewer = W.$3Dmol.createViewer(host, { backgroundColor: dark ? '#0F0D13' : '#FFFFFF', antialias: true });
      const fmt = opts.format === 'cif' ? 'cif' : opts.format;
      const options = fmt === 'cif' ? { doAssembly: true, normalizeAssembly: true, duplicateAssemblyAtoms: true } : {};
      model = viewer.addModel(text, fmt, options);
      viewer.setStyle({}, STYLES[style]);
      drawCell();
      viewer.zoomTo();
      viewer.render();
      status('');
    } catch (err) {
      status(labels.error, true, opts.url, labels);
    }
  }

  W.StructureViewer = { open };
})();
