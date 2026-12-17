/* Online reader for the PDF books of the library.
   Renders pages with pdf.js (assets/vendor/pdfjs, Apache-2.0) only when they come
   near the screen, keeps a selectable text layer, follows the contents, searches
   the text (library/<book>/search.json) and remembers the last page. */
import * as pdfjs from '../vendor/pdfjs/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;

const D = document;
const W = window;
const root = D.getElementById('bk');
if (root) start(root);

function start(root) {
  const $ = (s, r = root) => r.querySelector(s);
  const $$ = (s, r = root) => Array.from(r.querySelectorAll(s));
  const el = (name) => $(`[data-bk="${name}"]`);
  const slug = root.dataset.slug;
  const total = parseInt(root.dataset.pages, 10) || 1;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } }
  };
  const lang = () => (store.get('lang') || 'en');
  const t = (key, vars = {}) => {
    const i18n = W.__I18N__ || {};
    let s = (i18n[lang()] || {})[key] ?? (i18n.en || {})[key] ?? key;
    if (typeof s === 'object') s = s.other || '';
    return String(s).replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`));
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => s.toLowerCase().replace(/ё/g, 'е');

  const view = el('view');
  const pagesBox = el('pages');
  const status = el('status');
  const pageInput = el('page');
  const zoomLabel = $('[data-bk-zoom]');
  const side = $('.bk-side');
  const sideToggle = $('.bk-side-toggle');
  const scrim = el('scrim');
  const mqNarrow = W.matchMedia('(max-width: 899px)');

  const GAP = 16;
  const state = {
    pdf: null,
    base: { w: 595, h: 842 },   // page size in PDF points, from page 1
    zoom: 'fit',                // 'fit' or a number (1 = 100 % = 1 pt -> 1.333 CSS px)
    scale: 1,                   // CSS px per PDF point
    current: 1,
    term: '',
    dark: false,
    pages: []                   // { el, canvasWrap, rendered, task, textLayer }
  };

  /* ---------------------------------------------------------------- layout */
  function fitScale() {
    const pad = mqNarrow.matches ? 16 : 48;
    const avail = Math.max(240, view.clientWidth - pad);
    return Math.min(avail, 980) / state.base.w;
  }
  function computeScale() {
    state.scale = state.zoom === 'fit' ? fitScale() : state.zoom * (96 / 72);
    const pct = Math.round(state.scale / (96 / 72) * 100);
    if (zoomLabel) zoomLabel.textContent = `${pct}%`;
  }
  function buildPages() {
    const frag = D.createDocumentFragment();
    for (let i = 1; i <= total; i += 1) {
      const p = D.createElement('div');
      p.className = 'bk-page';
      p.dataset.page = String(i);
      p.setAttribute('role', 'region');
      p.setAttribute('aria-label', `${t('book.page')} ${i}`);
      p.innerHTML = `<div class="bk-page__canvas"></div><div class="bk-page__links"></div><span class="bk-page__no num">${i}</span>`;
      frag.appendChild(p);
      state.pages[i] = { el: p, rendered: 0, task: null, textLayer: null, links: false };
    }
    pagesBox.appendChild(frag);
  }
  function applySize() {
    const w = Math.floor(state.base.w * state.scale);
    const h = Math.floor(state.base.h * state.scale);
    pagesBox.style.setProperty('--pw', `${w}px`);
    pagesBox.style.setProperty('--ph', `${h}px`);
    pagesBox.style.setProperty('--total-scale-factor', String(state.scale));
    pagesBox.style.setProperty('--gap', `${GAP}px`);
  }
  function pageTop(n) { return state.pages[n].el.offsetTop - GAP; }

  /* ---------------------------------------------------------------- render */
  const queue = new Set();
  let running = 0;
  function want(n) {
    const pg = state.pages[n];
    if (!pg || pg.rendered === state.scale || pg.task) return;
    queue.add(n);
    pump();
  }
  function pump() {
    while (running < 2 && queue.size) {
      // nearest to the current page first
      const n = [...queue].sort((a, b) => Math.abs(a - state.current) - Math.abs(b - state.current))[0];
      queue.delete(n);
      running += 1;
      render(n).catch(() => {}).finally(() => { running -= 1; pump(); });
    }
  }
  async function render(n) {
    const pg = state.pages[n];
    if (!visible.has(n) && Math.abs(n - state.current) > 2) return;
    const scale = state.scale;
    const page = await state.pdf.getPage(n);
    const vp = page.getViewport({ scale });
    const ratio = Math.min(W.devicePixelRatio || 1, 2.5);
    const maxPixels = 16e6;
    let out = ratio;
    if (vp.width * vp.height * out * out > maxPixels) out = Math.sqrt(maxPixels / (vp.width * vp.height));
    const canvas = D.createElement('canvas');
    canvas.width = Math.floor(vp.width * out);
    canvas.height = Math.floor(vp.height * out);
    canvas.setAttribute('aria-hidden', 'true');
    pg.task = page.render({ canvas, viewport: vp, transform: out !== 1 ? [out, 0, 0, out, 0, 0] : null });
    try {
      await pg.task.promise;
    } catch (err) {
      pg.task = null;
      return;
    }
    pg.task = null;
    if (scale !== state.scale) { want(n); return; }
    const wrap = pg.el.querySelector('.bk-page__canvas');
    wrap.replaceChildren(canvas);
    pg.rendered = scale;
    pg.el.classList.add('is-rendered');
    // selectable text
    const tl = D.createElement('div');
    tl.className = 'textLayer';
    wrap.appendChild(tl);
    try {
      const layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport: vp });
      await layer.render();
      pg.textLayer = tl;
      mark(n);
    } catch (e) { /* text layer is optional */ }
    if (!pg.links) addLinks(n, page);
  }
  function release(n) {
    const pg = state.pages[n];
    if (!pg || !pg.rendered) return;
    if (pg.task) { try { pg.task.cancel(); } catch (e) { /* ignore */ } pg.task = null; }
    const c = pg.el.querySelector('canvas');
    if (c) { c.width = 0; c.height = 0; }
    pg.el.querySelector('.bk-page__canvas').replaceChildren();
    pg.el.classList.remove('is-rendered');
    pg.rendered = 0;
    pg.textLayer = null;
  }

  /* links inside the book (contents pages, cross references) */
  async function addLinks(n, page) {
    const pg = state.pages[n];
    pg.links = true;
    let annots = [];
    try { annots = await page.getAnnotations({ intent: 'display' }); } catch (e) { return; }
    const vp = page.getViewport({ scale: 1 });
    const box = pg.el.querySelector('.bk-page__links');
    for (const a of annots) {
      if (a.subtype !== 'Link' || !a.rect) continue;
      const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]);
      const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]);
      const left = Math.min(x1, x2) / vp.width * 100;
      const top = Math.min(y1, y2) / vp.height * 100;
      const width = Math.abs(x2 - x1) / vp.width * 100;
      const height = Math.abs(y2 - y1) / vp.height * 100;
      const link = D.createElement('a');
      link.className = 'bk-link';
      link.style.cssText = `left:${left}%;top:${top}%;width:${width}%;height:${height}%`;
      if (a.url && /^https?:/i.test(a.url)) {
        link.href = a.url; link.target = '_blank'; link.rel = 'noopener';
      } else if (a.dest) {
        const target = await destPage(a.dest);
        if (!target) continue;
        link.href = `#page=${target}`;
        link.dataset.p = String(target);
      } else continue;
      box.appendChild(link);
    }
  }
  async function destPage(dest) {
    try {
      const d = typeof dest === 'string' ? await state.pdf.getDestination(dest) : dest;
      if (!d || !d[0]) return null;
      const ref = d[0];
      return (typeof ref === 'object' ? await state.pdf.getPageIndex(ref) : ref) + 1;
    } catch (e) { return null; }
  }

  /* ---------------------------------------------------------------- visibility */
  const visible = new Set();
  let io = null;
  function observe() {
    if (io) io.disconnect();
    io = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        const n = parseInt(en.target.dataset.page, 10);
        if (en.isIntersecting) { visible.add(n); want(n); } else { visible.delete(n); queue.delete(n); release(n); }
      });
    }, { root: view, rootMargin: '120% 0px' });
    for (let i = 1; i <= total; i += 1) io.observe(state.pages[i].el);
  }

  /* ---------------------------------------------------------------- current page */
  function pageAt(y) {
    let lo = 1; let hi = total;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (state.pages[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  let scrollTick = false;
  let saveTimer = 0;
  function onScroll() {
    if (scrollTick) return;
    scrollTick = true;
    W.requestAnimationFrame(() => {
      scrollTick = false;
      const n = pageAt(view.scrollTop + view.clientHeight * 0.35);
      if (n !== state.current) setCurrent(n);
    });
  }
  function setCurrent(n) {
    state.current = n;
    if (D.activeElement !== pageInput) pageInput.value = String(n);
    highlightToc(n);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      store.set(`book:${slug}`, String(n));
      try { history.replaceState(null, '', `#page=${n}`); } catch (e) { /* file:// */ }
    }, 400);
  }
  function goTo(n, smooth = false) {
    n = Math.max(1, Math.min(total, n | 0));
    view.scrollTo({ top: pageTop(n) + 1, behavior: smooth && !W.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto' });
    setCurrent(n);
    want(n);
  }

  /* ---------------------------------------------------------------- zoom */
  function setZoom(z) {
    const keep = state.current;
    const off = (view.scrollTop - pageTop(keep)) / Math.max(1, state.pages[keep].el.offsetHeight);
    state.zoom = z;
    store.set('book:zoom', typeof z === 'number' ? String(z) : 'fit');
    computeScale();
    applySize();
    queue.clear();
    for (let i = 1; i <= total; i += 1) if (state.pages[i].rendered) state.pages[i].rendered = -1;
    view.scrollTop = pageTop(keep) + off * state.pages[keep].el.offsetHeight;
    visible.forEach(want);
  }
  const STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
  function zoomStep(dir) {
    const now = state.scale / (96 / 72);
    const next = dir > 0 ? STEPS.find((s) => s > now + 0.01) : [...STEPS].reverse().find((s) => s < now - 0.01);
    if (next) setZoom(next);
  }

  /* ---------------------------------------------------------------- contents */
  const tocLinks = $$('.bk-toc__link');
  const tocMarks = tocLinks.map((a) => parseInt(a.dataset.p, 10));
  function expand(li, on) {
    const sub = li.querySelector(':scope > .bk-toc__sub');
    const btn = li.querySelector(':scope > .bk-toc__row > .bk-toc__exp');
    if (!sub || !btn) return;
    sub.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
  }
  function highlightToc(n) {
    // deepest entry that starts on or before page n (entries are in reading order)
    let idx = tocMarks.indexOf(n);
    if (idx < 0) for (let i = 0; i < tocMarks.length; i += 1) if (tocMarks[i] < n) idx = i;
    tocLinks.forEach((a) => a.removeAttribute('aria-current'));
    $$('.bk-toc__item.is-open-path').forEach((li) => li.classList.remove('is-open-path'));
    if (idx < 0) return;
    const a = tocLinks[idx];
    a.setAttribute('aria-current', 'true');
    let li = a.closest('.bk-toc__item');
    while (li) {
      li.classList.add('is-open-path');
      if (!filtering) expand(li, true);
      li = li.parentElement.closest('.bk-toc__item');
    }
    if (!filtering && side && !side.hidden) {
      const list = $('.bk-panel[data-panel="toc"]');
      const r = a.getBoundingClientRect();
      const lr = list.getBoundingClientRect();
      if (r.top < lr.top + 60 || r.bottom > lr.bottom - 20) list.scrollTop += r.top - lr.top - lr.height / 3;
    }
  }
  $$('.bk-toc__exp').forEach((b) => b.addEventListener('click', () => {
    const li = b.closest('.bk-toc__item');
    expand(li, b.getAttribute('aria-expanded') !== 'true');
  }));
  let filtering = false;
  const filter = el('filter');
  if (filter) filter.addEventListener('input', () => {
    const q = norm(filter.value.trim());
    filtering = !!q;
    const items = $$('.bk-toc__item');
    if (!q) {
      items.forEach((li) => { li.hidden = false; expand(li, li.classList.contains('is-open-path')); });
      el('toc-empty').hidden = true;
      return;
    }
    let any = false;
    // leaves first, so parents know whether a child matched
    items.reverse().forEach((li) => {
      const own = norm(li.querySelector(':scope > .bk-toc__row .bk-toc__t').textContent).includes(q);
      const kid = $$(':scope > .bk-toc__sub > .bk-toc__item', li).some((c) => !c.hidden);
      li.hidden = !(own || kid);
      expand(li, kid);
      if (!li.hidden) any = true;
    });
    if (any) {
      // a matching parent shows all its children
      $$('.bk-toc__item').forEach((li) => {
        const own = norm(li.querySelector(':scope > .bk-toc__row .bk-toc__t').textContent).includes(q);
        if (own) $$('.bk-toc__item', li).forEach((c) => { c.hidden = false; });
      });
    }
    el('toc-empty').hidden = any;
  });

  /* ---------------------------------------------------------------- search */
  let texts = null;
  async function loadTexts() {
    if (texts) return texts;
    const res = await fetch(root.dataset.search);
    texts = (await res.json()).map((x) => ({ raw: x, low: norm(x) }));
    return texts;
  }
  let searchSeq = 0;
  async function runSearch(q) {
    const seq = ++searchSeq;
    const out = el('results');
    const st = el('search-status');
    q = q.trim();
    state.term = q.length >= 2 ? norm(q) : '';
    markAll();
    if (q.length < 2) { out.replaceChildren(); st.textContent = ''; return; }
    st.textContent = '…';
    const list = await loadTexts();
    if (seq !== searchSeq) return;
    const nq = norm(q);
    const hits = [];
    let count = 0;
    list.forEach((p, i) => {
      let from = 0; let k; let onPage = 0;
      while ((k = p.low.indexOf(nq, from)) !== -1) {
        count += 1;
        if (onPage < 3 && hits.length < 300) {
          const a = Math.max(0, k - 50); const z = Math.min(p.raw.length, k + nq.length + 70);
          hits.push({ page: i + 1, pre: (a > 0 ? '…' : '') + p.raw.slice(a, k), hit: p.raw.slice(k, k + nq.length), post: p.raw.slice(k + nq.length, z) + (z < p.raw.length ? '…' : '') });
        }
        onPage += 1;
        from = k + nq.length;
      }
    });
    st.textContent = count ? t('book.results', { n: count }) : t('book.noResults');
    out.innerHTML = hits.map((h) => `<li><a href="#page=${h.page}" data-p="${h.page}"><span class="bk-results__p num">${esc(t('book.p'))} ${h.page}</span><span class="bk-results__s">${esc(h.pre)}<mark>${esc(h.hit)}</mark>${esc(h.post)}</span></a></li>`).join('');
  }
  function mark(n) {
    const pg = state.pages[n];
    if (!pg || !pg.textLayer) return;
    pg.textLayer.querySelectorAll('.bk-hit').forEach((s) => s.classList.remove('bk-hit'));
    if (!state.term) return;
    pg.textLayer.querySelectorAll('span').forEach((s) => {
      if (s.childElementCount === 0 && norm(s.textContent).includes(state.term)) s.classList.add('bk-hit');
    });
  }
  function markAll() { for (let i = 1; i <= total; i += 1) mark(i); }
  const searchInput = el('search');
  let searchTimer = 0;
  if (searchInput) {
    searchInput.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => runSearch(searchInput.value), 220); });
    el('search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch(searchInput.value); });
  }

  /* ---------------------------------------------------------------- side panel */
  function setTab(name) {
    $$('.bk-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
    $$('.bk-panel').forEach((p) => { p.hidden = p.dataset.panel !== name; });
    if (name === 'search' && searchInput) { searchInput.focus(); loadTexts().catch(() => {}); }
  }
  $$('.bk-tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  function setSide(open, remember = true) {
    root.classList.toggle('bk--side-closed', !open);
    sideToggle.setAttribute('aria-expanded', String(open));
    if (scrim) scrim.hidden = !(open && mqNarrow.matches);
    if (remember && !mqNarrow.matches) store.set('book:side', open ? '1' : '0');
    if (!mqNarrow.matches && state.pdf && state.zoom === 'fit') W.requestAnimationFrame(() => setZoom('fit'));
  }
  sideToggle.addEventListener('click', () => setSide(root.classList.contains('bk--side-closed')));
  if (scrim) scrim.addEventListener('click', () => setSide(false, false));
  mqNarrow.addEventListener('change', () => setSide(!mqNarrow.matches && store.get('book:side') !== '0', false));

  /* ---------------------------------------------------------------- navigation */
  root.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#page="]');
    if (!a) return;
    e.preventDefault();
    const n = parseInt(a.getAttribute('href').slice(6), 10);
    if (a.closest('.bk-results')) {
      $$('.bk-results a').forEach((x) => x.removeAttribute('aria-current'));
      a.setAttribute('aria-current', 'true');
    }
    goTo(n, Math.abs(n - state.current) < 4);
    if (mqNarrow.matches && a.closest('.bk-side')) setSide(false, false);
  });
  el('prev').addEventListener('click', () => goTo(state.current - 1, true));
  el('next').addEventListener('click', () => goTo(state.current + 1, true));
  pageInput.addEventListener('change', () => { const n = parseInt(pageInput.value, 10); if (n) goTo(n); else pageInput.value = String(state.current); });
  pageInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { pageInput.blur(); } });
  pageInput.addEventListener('focus', () => pageInput.select());
  el('zoom-in').addEventListener('click', () => zoomStep(1));
  el('zoom-out').addEventListener('click', () => zoomStep(-1));
  el('fit').addEventListener('click', () => setZoom('fit'));
  const darkBtn = el('dark');
  function setDark(on) {
    state.dark = on;
    root.classList.toggle('bk--dark-pages', on);
    darkBtn.setAttribute('aria-pressed', String(on));
  }
  darkBtn.addEventListener('click', () => { setDark(!state.dark); store.set('book:dark', state.dark ? '1' : '0'); });
  W.addEventListener('hashchange', () => {
    const m = /^#page=(\d+)/.exec(location.hash);
    if (m && parseInt(m[1], 10) !== state.current) goTo(parseInt(m[1], 10));
  });
  D.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable]') || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'ArrowRight' || (e.key === 'PageDown' && D.activeElement !== view)) { e.preventDefault(); goTo(state.current + 1); }
    else if (e.key === 'ArrowLeft' || (e.key === 'PageUp' && D.activeElement !== view)) { e.preventDefault(); goTo(state.current - 1); }
    else if (e.key === '+' || e.key === '=') zoomStep(1);
    else if (e.key === '-') zoomStep(-1);
    else if (e.key === '/') { e.preventDefault(); setSide(true, false); setTab('search'); }
  });
  let resizeTimer = 0;
  new ResizeObserver(() => {
    if (!state.pdf || state.zoom !== 'fit') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => setZoom('fit'), 120);
  }).observe(view);
  view.addEventListener('scroll', onScroll, { passive: true });
  D.addEventListener('langchange', () => {
    $$('.bk-page').forEach((p) => p.setAttribute('aria-label', `${t('book.page')} ${p.dataset.page}`));
    if (searchInput && searchInput.value.trim().length >= 2) runSearch(searchInput.value);
  });

  /* ---------------------------------------------------------------- boot */
  (async () => {
    const savedZoom = store.get('book:zoom');
    if (savedZoom && savedZoom !== 'fit' && Number(savedZoom) > 0) state.zoom = Number(savedZoom);
    const savedDark = store.get('book:dark');
    setDark(savedDark === null ? D.documentElement.dataset.theme === 'dark' : savedDark === '1');
    setSide(!mqNarrow.matches && store.get('book:side') !== '0', false);
    try {
      state.pdf = await pdfjs.getDocument({
        url: root.dataset.pdf,
        disableAutoFetch: true,
        rangeChunkSize: 262144,
        isEvalSupported: false
      }).promise;
      const first = await state.pdf.getPage(1);
      const vp = first.getViewport({ scale: 1 });
      state.base = { w: vp.width, h: vp.height };
    } catch (err) {
      status.innerHTML = `${esc(t('book.error'))} <a href="${esc(root.dataset.pdf)}" download>${esc(t('book.download'))}</a>`;
      status.classList.add('is-error');
      return;
    }
    computeScale();
    applySize();
    buildPages();
    status.hidden = true;
    root.classList.add('is-ready');
    const m = /^#page=(\d+)/.exec(location.hash);
    const startPage = m ? parseInt(m[1], 10) : 1;
    observe();
    goTo(startPage);
    if (startPage === 1) highlightToc(1);
  })();
}
