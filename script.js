/* Sardor Murodov — academic website
   One script for every page. On index.html (body[data-page="app"]) it renders the
   hash-routed views from data/bundle.js; on generated pages (manuals, books,
   publications) it only adds language, theme, navigation and reading tools. */
(() => {
  'use strict';

  const D = document;
  const W = window;
  const ROOT = D.documentElement;
  const BODY = D.body;
  const BASE = BODY.dataset.base || '';
  const PAGE = BODY.dataset.page || 'app';
  const LANGS = ['en', 'ru', 'uz'];
  const LOCALES = { en: 'en-GB', ru: 'ru-RU', uz: 'uz-Latn-UZ' };
  const MOTION_OK = () => !W.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage unavailable */ } }
  };

  const state = {
    lang: 'en',
    data: null,
    i18n: {},
    route: null,
    filters: { q: '', year: '', scope: '', element: '', sort: 'newest' },
    scroll: new Map(),
    navByClick: false,
    cleanup: []
  };

  /* ------------------------------------------------------------------ utils */
  const $ = (s, r = D) => r.querySelector(s);
  const $$ = (s, r = D) => Array.from(r.querySelectorAll(s));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const has = (v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);

  function safeUrl(u) {
    if (!has(u) || typeof u !== 'string') return '';
    try {
      const url = new URL(u, location.href);
      return ['http:', 'https:', 'mailto:'].includes(url.protocol) || (location.protocol === 'file:' && url.protocol === 'file:') ? u : '';
    } catch (e) { return ''; }
  }

  function pick(v) {
    if (v == null) return '';
    if (typeof v === 'object' && !Array.isArray(v)) return v[state.lang] ?? v.en ?? Object.values(v)[0] ?? '';
    return v;
  }

  function t(key, vars) {
    const dict = state.i18n[state.lang] || {};
    let s = dict[key];
    if (s == null) s = (state.i18n.en || {})[key];
    if (s == null) return key;
    if (Array.isArray(s)) return s;
    if (typeof s === 'object') s = s.other || '';
    return vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m)) : s;
  }

  function tn(key, n, vars) {
    const dict = state.i18n[state.lang] || {};
    const entry = dict[key] || (state.i18n.en || {})[key];
    if (!entry) return String(n);
    let s = entry;
    if (typeof entry === 'object') {
      let rule = 'other';
      try { rule = new Intl.PluralRules(LOCALES[state.lang]).select(n); } catch (e) { /* old browser */ }
      s = entry[rule] ?? entry.other;
    }
    return String(s).replace(/\{(\w+)\}/g, (m, k) => (k === 'n' ? fmtNum(n) : (vars && vars[k] != null ? vars[k] : m)));
  }

  const fmtNum = (n) => { try { return new Intl.NumberFormat(LOCALES[state.lang]).format(n); } catch (e) { return String(n); } };

  /* Dates in data are "YYYY", "YYYY-MM" or "YYYY-MM-DD". */
  function fmtDate(s, withDay) {
    if (!has(s)) return '';
    const [y, m, d] = String(s).split('-').map(Number);
    if (!m) return String(y);
    const months = t('date.months');
    const mi = Array.isArray(months) ? months : String(months).split(',');
    const mon = mi[m - 1] || String(m);
    if (withDay && d) return state.lang === 'en' ? `${d} ${mon} ${y}` : `${d} ${mon} ${y}`;
    return `${mon} ${y}`;
  }
  function fmtPeriod(p) {
    if (!p) return '';
    const a = fmtDate(p.start);
    const b = p.end ? fmtDate(p.end) : t('time.present');
    if (p.end && p.start === p.end) return a;
    return a ? `${a} – ${b}` : b;
  }

  const icon = (id, cls = '') => `<svg class="icon ${cls}" aria-hidden="true" focusable="false"><use href="#i-${id}"></use></svg>`;
  
  let toastTimer = 0;
  function toast(msg) {
    let el = $('.toast');
    if (!el) { el = D.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); BODY.appendChild(el); }
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2400);
  }

  async function copyText(text, okMsg) {
    try {
      if (navigator.clipboard && W.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const ta = D.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
        BODY.appendChild(ta); ta.select(); D.execCommand('copy'); ta.remove();
      }
      toast(okMsg);
    } catch (e) { toast(t('toast.copyFailed')); }
  }

  function download(filename, text, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = D.createElement('a');
    a.href = url; a.download = filename; BODY.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(t('toast.downloaded', { file: filename }));
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const existing = $$('script').find((s) => s.dataset.src === src);
      if (existing) { existing.dataset.loaded ? resolve() : existing.addEventListener('load', resolve); return; }
      const s = D.createElement('script');
      s.src = src; s.async = true; s.dataset.src = src;
      s.onload = () => { s.dataset.loaded = '1'; resolve(); };
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      D.head.appendChild(s);
    });
  }
  function loadStyle(href) {
    if ($$('link[rel="stylesheet"]').some((l) => l.getAttribute('href') === href)) return;
    const l = D.createElement('link'); l.rel = 'stylesheet'; l.href = href; D.head.appendChild(l);
  }

  /* ------------------------------------------------------------------ language & theme */
  function initialLang() {
    const saved = store.get('lang');
    if (LANGS.includes(saved)) return saved;
    return 'en';
  }

  /* Opening index.html straight from disk (file://) has no server to resolve
     folder addresses, so point such links at the folder's index.html. */
  function fixFileLinks(root = D) {
    if (location.protocol !== 'file:') return;
    $$('a[href]', root).forEach((a) => {
      const h = a.getAttribute('href');
      if (!h || /^[a-z]+:/i.test(h) || h.startsWith('#') || h.startsWith('//')) return;
      const [path, hash] = h.split('#');
      if (path.endsWith('/') || path === '' || path === '.' || path === '..') {
        a.setAttribute('href', `${path.replace(/\/?$/, '/')}index.html${hash !== undefined ? `#${hash}` : ''}`);
      }
    });
  }

  function applyChromeI18n(root = D) {
    fixFileLinks(root);
    $$('[data-i18n]', root).forEach((el) => { el.textContent = t(el.dataset.i18n); });
    $$('[data-l10n]', root).forEach((el) => {
      try { const v = JSON.parse(el.dataset.l10n); el.textContent = v[state.lang] ?? v.en ?? ''; } catch (e) { /* ignore */ }
    });
    $$('[data-i18n-attr]', root).forEach((el) => {
      el.dataset.i18nAttr.split(';').forEach((pair) => {
        const [attr, key] = pair.split(':');
        if (attr && key) el.setAttribute(attr.trim(), t(key.trim()));
      });
    });
    $$('.lang-switch__btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === state.lang)));
    $$('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });
    $$('[data-lang-only]', root).forEach((el) => { el.hidden = el.dataset.langOnly !== state.lang; });
  }

  function setLang(lang, rerender = true) {
    if (!LANGS.includes(lang)) return;
    state.lang = lang;
    store.set('lang', lang);
    ROOT.lang = lang === 'uz' ? 'uz-Latn' : lang;
    applyChromeI18n();
    if (rerender && PAGE === 'app' && state.data) renderRoute(state.route, { keepScroll: true });
    else if (PAGE !== 'app') updateStaticTitle();
    D.dispatchEvent(new CustomEvent('langchange', { detail: lang }));
  }

  function setTheme(theme) {
    ROOT.dataset.theme = theme;
    store.set('theme', theme);
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b141e' : '#FBFAF7');
  }

  /* ------------------------------------------------------------------ header navigation */
  function initNav() {
    const items = $$('.nav__item--dropdown');
    let closeTimer = 0;

    const open = (item, focusFirst) => {
      items.forEach((o) => { if (o !== item) close(o); });
      const btn = $('[data-dropdown]', item);
      const dd = $('.dropdown', item);
      btn.setAttribute('aria-expanded', 'true');
      dd.classList.add('is-open');
      if (focusFirst) { const first = $('a', dd); if (first) first.focus(); }
    };
    const close = (item) => {
      const btn = $('[data-dropdown]', item);
      const dd = $('.dropdown', item);
      if (!btn || !dd) return;
      btn.setAttribute('aria-expanded', 'false');
      dd.classList.remove('is-open');
    };
    const closeAll = () => items.forEach(close);

    items.forEach((item) => {
      const btn = $('[data-dropdown]', item);
      const dd = $('.dropdown', item);
      const hoverCapable = () => W.matchMedia('(hover: hover) and (pointer: fine)').matches;

      item.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'mouse' || !hoverCapable()) return;
        clearTimeout(closeTimer); open(item, false);
      });
      item.addEventListener('pointerleave', (e) => {
        if (e.pointerType !== 'mouse' || !hoverCapable()) return;
        clearTimeout(closeTimer);
        closeTimer = setTimeout(() => close(item), 220);
      });
      btn.addEventListener('click', () => {
        const isOpen = btn.getAttribute('aria-expanded') === 'true';
        isOpen ? close(item) : open(item, false);
      });
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
          if (e.key !== 'ArrowDown' && btn.getAttribute('aria-expanded') === 'true') return;
          e.preventDefault(); open(item, true);
        } else if (e.key === 'Escape') { close(item); }
      });
      dd.addEventListener('keydown', (e) => {
        const links = $$('a', dd);
        const i = links.indexOf(D.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); links[(i + 1) % links.length].focus(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); links[(i - 1 + links.length) % links.length].focus(); }
        else if (e.key === 'Home') { e.preventDefault(); links[0].focus(); }
        else if (e.key === 'End') { e.preventDefault(); links[links.length - 1].focus(); }
        else if (e.key === 'Escape') { e.preventDefault(); close(item); btn.focus(); }
      });
      item.addEventListener('focusout', (e) => { if (!item.contains(e.relatedTarget)) close(item); });
      dd.addEventListener('click', (e) => { if (e.target.closest('a')) close(item); });
    });

    D.addEventListener('pointerdown', (e) => { if (!e.target.closest('.nav__item--dropdown')) closeAll(); });

    /* mobile */
    const toggle = $('.menu-toggle');
    const panel = $('#mobile-nav');
    if (toggle && panel) {
      const setOpen = (on) => {
        toggle.setAttribute('aria-expanded', String(on));
        toggle.setAttribute('aria-label', on ? t('nav.closeMenu') : t('nav.openMenu'));
        $('use', toggle).setAttribute('href', on ? '#i-close' : '#i-menu');
        panel.hidden = !on;
        BODY.classList.toggle('nav-open', on);
        if (on) { const f = $('a,button', panel); if (f) f.focus(); }
      };
      toggle.addEventListener('click', () => setOpen(toggle.getAttribute('aria-expanded') !== 'true'));
      panel.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
      panel.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { setOpen(false); toggle.focus(); }
        if (e.key === 'Tab') {
          const f = $$('a[href],button:not([disabled])', panel).filter((x) => x.offsetParent !== null);
          if (!f.length) return;
          if (e.shiftKey && D.activeElement === f[0]) { e.preventDefault(); toggle.focus(); }
          else if (!e.shiftKey && D.activeElement === f[f.length - 1]) { e.preventDefault(); toggle.focus(); }
        }
      });
      $$('[data-disclosure]', panel).forEach((b) => {
        b.addEventListener('click', () => {
          const sub = D.getElementById(b.getAttribute('aria-controls'));
          const on = b.getAttribute('aria-expanded') !== 'true';
          b.setAttribute('aria-expanded', String(on));
          sub.hidden = !on;
        });
      });
      W.matchMedia('(min-width: 1191px)').addEventListener('change', (m) => { if (m.matches) setOpen(false); });
      state.closeMobileNav = () => setOpen(false);
    }
  }

  function setActiveNav(routeId) {
    const def = ROUTES[routeId] || {};
    const section = def.section || routeId;
    $$('[data-nav-item]').forEach((li) => li.classList.toggle('is-active', li.dataset.navItem === section && section !== 'home'));
    $$('.nav__link[href], .dropdown__link, .mobile-nav__link[href], .mobile-nav__sub a').forEach((a) => {
      const h = a.getAttribute('href') || '';
      const target = h.includes('#') ? h.split('#')[1] : '';
      if (target && target === routeId) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    $$('.mobile-nav [data-disclosure]').forEach((b) => b.classList.toggle('is-active', b.dataset.disclosure === section));
  }

  /* ------------------------------------------------------------------ data */
  async function loadData() {
    if (W.__SITE__) return W.__SITE__;
    const files = ['profile', 'publications', 'projects', 'conferences', 'grants', 'education', 'research', 'documents', 'library', 'translations'];
    const out = {};
    await Promise.all(files.map(async (f) => {
      try { const r = await fetch(`${BASE}data/${f}.json`, { cache: 'no-cache' }); out[f] = r.ok ? await r.json() : null; } catch (e) { out[f] = null; }
    }));
    out.i18n = out.translations || {};
    return out;
  }

  const pubs = () => ((state.data.publications || {}).items || []);
  const projects = () => ((state.data.projects || {}).items || []);
  const theses = () => ((state.data.documents || {}).theses || []);
  const certificates = () => ((state.data.documents || {}).certificates || []);
  const conferences = () => ((state.data.conferences || {}).items || []);
  const awards = () => ((state.data.grants || {}).awards || []);
  const grants = () => ((state.data.grants || {}).grants || []);
  const timeline = () => ((state.data.education || {}).timeline || []);
  const profile = () => state.data.profile || {};
  const cvFile = () => { const cv = profile().cv; return cv && has(cv.file) ? cv : null; };

  const yearOf = (s) => (has(s) ? Number(String(s).slice(0, 4)) : 0);
  const maxYear = (arr) => arr.reduce((m, x) => Math.max(m, x), 0) || null;

  /* Document categories shown only when they hold content. */
  function docCategories() {
    const cv = cvFile();
    const cats = [
      { id: 'publications', icon: 'article', count: pubs().length, latest: maxYear(pubs().map((p) => p.year)) },
      { id: 'theses', icon: 'cap', count: theses().length, latest: maxYear(theses().map((x) => yearOf((x.period || {}).end || (x.period || {}).start))) },
      { id: 'projects', icon: 'flask', count: projects().length, latest: maxYear(projects().map((x) => yearOf((x.period || {}).end) || yearOf((x.period || {}).start))) },
      { id: 'grants', icon: 'award', count: awards().length + grants().length, latest: maxYear([...awards(), ...grants()].map((x) => yearOf((x.period || {}).end || (x.period || {}).start))) },
      { id: 'conferences', icon: 'podium', count: conferences().length, latest: maxYear(conferences().map((x) => yearOf(x.date))) },
      { id: 'certificates', icon: 'certificate', count: certificates().length, latest: maxYear(certificates().map((x) => yearOf(x.date))) },
      { id: 'cv', icon: 'cv', count: cv ? 1 : 0, latest: null, updated: cv ? cv.updated : null }
    ];
    return cats.filter((c) => c.count > 0);
  }

  /* ------------------------------------------------------------------ routes */
  const ROUTES = {
    home: { section: 'home', render: viewHome },
    about: { section: 'about', render: viewAbout },
    publications: { section: 'documents', render: viewPublications },
    theses: { section: 'documents', render: viewTheses },
    projects: { section: 'documents', render: viewProjects },
    grants: { section: 'documents', render: viewGrants },
    conferences: { section: 'documents', render: viewConferences },
    certificates: { section: 'documents', render: viewCertificates },
    cv: { section: 'documents', render: viewCv },
    research: { section: 'research', render: viewResearch },
    library: { section: 'library', render: viewLibrary },
    contact: { section: 'contact', render: viewContact }
  };
  const ALIASES = { documents: 'publications', overview: 'home', 'grants-awards': 'grants', 'curriculum-vitae': 'cv' };

  function currentRouteId() {
    let h = '';
    try { h = decodeURIComponent(location.hash.slice(1)); } catch (e) { h = location.hash.slice(1); }
    h = h.replace(/^\/+/, '').toLowerCase();
    if (!h) return 'home';
    if (ALIASES[h]) return ALIASES[h];
    return h;
  }

  function onHashChange() {
    const id = currentRouteId();
    if (id === 'main') { const m = $('#main'); if (m) m.focus(); return; }
    const restore = !state.navByClick;
    state.navByClick = false;
    renderRoute(id, { restore });
  }

  function renderRoute(id, opts = {}) {
    const app = $('#app');
    if (!app || !state.data) return;
    state.cleanup.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
    state.cleanup = [];
    const prev = state.route;
    const known = Object.prototype.hasOwnProperty.call(ROUTES, id);
    state.route = known ? id : 'notfound';
    const html = known ? ROUTES[id].render() : viewNotFound();
    app.innerHTML = html;
    applyChromeI18n(app);
    setActiveNav(state.route);
    updateTitle();
    bindView(state.route); if(id==='home') initGeometry();
    if (opts.keepScroll) return;
    const y = opts.restore ? (state.scroll.get(state.route) || 0) : 0;
    W.scrollTo(0, y);
    if (prev && prev !== state.route && !opts.restore) {
      const h1 = $('h1', app);
      if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
    }
    if (prev !== state.route || opts.first) trackPage();
  }

  function pageTitle(id) {
    const name = profile().name || 'Sardor Murodov';
    if (id === 'home') return `${name} — ${pick(profile().title)}`;
    if (id === 'notfound') return `${t('notFound.title')} — ${name}`;
    return `${t(`page.${id}.title`)} — ${name}`;
  }
  function updateTitle() {
    D.title = pageTitle(state.route);
    const meta = $('meta[name="description"]');
    if (meta && state.route !== 'notfound') {
      const desc = state.route === 'home' ? pick(profile().headline) : t(`page.${state.route}.lead`);
      if (desc && !desc.startsWith('page.')) meta.setAttribute('content', desc);
    }
  }
  function updateStaticTitle() {
    const el = $('[data-title-l10n]');
    if (!el) return;
    try { const v = JSON.parse(el.dataset.titleL10n); D.title = v[state.lang] || v.en || D.title; } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------------------------ shared blocks */
  function pageHead(id, extra = '') {
    const sectionKey = (ROUTES[id] || {}).section;
    const crumbs = [`<li><a href="#home">${esc(t('nav.overview'))}</a></li>`];
    if (sectionKey === 'documents') crumbs.push(`<li>${esc(t('nav.documents'))}</li>`);
    crumbs.push(`<li aria-current="page">${esc(t(`page.${id}.title`))}</li>`);
    return `
      <header class="page-head">
        <div class="container">
          <nav aria-label="${esc(t('nav.breadcrumb'))}"><ol class="breadcrumb">${crumbs.join('')}</ol></nav>
          <h1 class="page-head__title">${esc(t(`page.${id}.title`))}</h1>
          <p class="page-head__lead">${esc(t(`page.${id}.lead`))}</p>
          ${extra}
        </div>
      </header>`;
  }
  const viewFoot = () => `<div class="container view-foot"><a class="back-link" href="#home">${icon('arrow-left')}<span>${esc(t('nav.backToOverview'))}</span></a></div>`;

  function section({ title, lead = '', more = '', body, cls = '', id = '' }) {
    return `
      <section class="section ${cls}" ${id ? `aria-labelledby="${id}"` : ''}>
        <div class="container section__grid">
          <header class="section__head">
            <h2 class="section__title" ${id ? `id="${id}"` : ''}>${esc(title)}</h2>
            ${lead ? `<p class="section__lead">${esc(lead)}</p>` : ''}
            ${more}
          </header>
          <div class="section__body">${body}</div>
        </div>
      </section>`;
  }
  const moreLink = (href, label) => `<a class="section__more" href="${href}">${esc(label)}${icon('arrow-right')}</a>`;

  function emptyState(titleKey, textKey, actionHref, actionKey) {
    return `<div class="empty"><p class="empty__title">${esc(t(titleKey))}</p><p>${esc(t(textKey))}</p>${actionHref ? `<a class="btn btn--secondary" href="${actionHref}">${esc(t(actionKey))}</a>` : ''}</div>`;
  }

  function statusBadge(status) {
    const map = { ongoing: 'ongoing', completed: 'completed', 'in-preparation': 'planned', 'in-progress': 'ongoing', planned: 'planned' };
    if (!status) return '';
    return `<span class="badge badge--${map[status] || 'completed'}">${esc(t(`status.${status}`))}</span>`;
  }

  /* ------------------------------------------------------------------ profile links */
  const LINK_LABELS = { orcid: 'ORCID', googleScholar: 'Google Scholar', scopus: 'Scopus', researchGate: 'ResearchGate', webOfScience: 'Web of Science', lens: 'Lens', linkedin: 'LinkedIn', github: 'GitHub' };
  function profileLinks() {
    const links = profile().links || {};
    return Object.keys(LINK_LABELS).filter((k) => safeUrl(links[k])).map((k) => ({ key: k, label: LINK_LABELS[k], url: links[k] }));
  }

  /* ------------------------------------------------------------------ views: home */
  function viewHome() {
    const p = profile();
    const photo = p.photo && safeUrl(p.photo.src) ? p.photo : null;
    const affils = (p.affiliations || []).filter((a) => a.current);
    const cv = cvFile();
    const links = profileLinks();
    const cats = docCategories();
    const ongoing = projects().filter((x) => x.status === 'ongoing');
    const selected = pubs().filter((x) => x.selected).sort(byDateDesc).slice(0, 4);
    const lib = state.data.library || { manuals: [], books: [] };

    const portrait = p.portrait && safeUrl(p.portrait.src) ? p.portrait : null;
    const facts = [
      ...affils.map((a, i) => `<li class="fact glass">${icon(i === 0 ? 'flask' : 'cap', 'fact__icon')}<span class="fact__label">${esc(t('hero.position'))}</span><strong class="fact__value">${esc(pick(a.role))}</strong><span class="fact__sub">${esc(a.organization)}</span></li>`),
      has(pick(p.location)) ? `<li class="fact glass">${icon('pin', 'fact__icon')}<span class="fact__label">${esc(t('hero.location'))}</span><strong class="fact__value">${esc(pick(p.location))}</strong>${has(p.orcidId) ? `<span class="fact__sub num">ORCID ${esc(p.orcidId)}</span>` : ''}</li>` : '',
      has(p.email) ? `<li class="fact glass">${icon('mail', 'fact__icon')}<span class="fact__label">${esc(t('hero.contact'))}</span><a class="fact__value fact__mail" href="mailto:${esc(p.email)}">${esc(p.email)}</a><span class="fact__sub">${esc(t('hero.write'))}</span></li>` : ''
    ].filter(Boolean);

    const profileHtml = `
      <section class="hero" id="profile" aria-labelledby="profile-name">
        <div class="hero__art" aria-hidden="true"></div>
        <div class="container hero__inner">
          <div class="hero__text">
            <p class="eyebrow hero__eyebrow"><span class="eyebrow__dot" aria-hidden="true"></span>${esc(pick(p.title))}</p>
            <h1 class="hero__name" id="profile-name">${esc(p.name)}</h1>
            <p class="hero__headline">${esc(pick(p.headline))}</p>
            <div class="hero__actions">
              <a class="btn btn--primary btn--lg" href="#publications">${icon('article')}<span>${esc(t('page.publications.title')+' · '+pubs().length)}</span></a>
              <a class="btn btn--glass btn--lg" href="#research">${icon('flask')}<span>${esc(t('nav.research'))}</span></a>
              ${cv ? `<a class="btn btn--glass btn--lg" href="#cv">${icon('cv')}<span>${esc(t('cv.view'))}</span></a>` : ''}
            </div>
            ${links.length ? `<ul class="hero__links">${links.map((l) => `<li><a href="${esc(l.url)}" rel="me noopener" target="_blank">${esc(l.label)}</a></li>`).join('')}</ul>` : ''}
          </div>
          ${portrait ? `<figure class="hero__portrait"><img src="${esc(portrait.src)}" width="${Number(portrait.width) || 820}" height="${Number(portrait.height) || 1088}" alt="${esc(t('profile.photoAlt', { name: p.name }))}" fetchpriority="high" decoding="async"></figure>` : '<div class="hero__slot" aria-hidden="true"></div>'}
        </div>
        ${facts.length ? `<div class="container hero__facts-wrap"><ul class="hero__facts">${facts.join('')}</ul></div>` : ''}
      </section>`;

    const overview = section({
      id: 'h-overview', title: t('home.overview'), lead: t('home.overviewLead'),
      more: moreLink('#about', t('home.moreAbout')),
      body: `<div class="prose-intro">${(pick(p.bio) || []).map((x) => `<p>${esc(x)}</p>`).join('')}</div>${metricsBlock()}`
    });

    const documents = cats.length ? section({
      id: 'h-docs', title: t('home.documents'), lead: t('home.documentsLead'),
      body: `<div class="cards">${cats.map(catCard).join('')}</div>`
    }) : '';

    const areas = (state.data.research || {}).areas || [];
    const interests = areas.length ? section({
      id: 'h-interests', title: t('home.interests'), lead: t('home.interestsLead'),
      more: moreLink('#research', t('home.moreResearch')),
      body: `${interestList(areas, true)}${periodicTable()}`
    }) : '';

    const selectedHtml = selected.length ? section({
      id: 'h-pubs', title: t('home.selectedPubs'), lead: t('home.selectedPubsLead'),
      more: moreLink('#publications', t('home.allPublications')),
      body: `<ol class="pub-list">${selected.map((x) => pubItem(x, { compact: true })).join('')}</ol>`
    }) : '';

    const current = ongoing.length ? section({
      id: 'h-current', title: t('home.current'), lead: t('home.currentLead'),
      more: moreLink('#projects', t('home.allProjects')),
      body: `<ul class="entries">${ongoing.map((x) => projectItem(x, true)).join('')}</ul>`
    }) : '';

    const tl = timeline();
    const timelineHtml = tl.length ? section({
      id: 'h-timeline', title: t('home.timeline'), lead: t('home.timelineLead'),
      body: timelineList(tl)
    }) : '';

    const aff = (p.affiliations || []);
    const affHtml = aff.length ? section({
      id: 'h-affil', title: t('home.affiliations'), lead: t('home.affiliationsLead'),
      body: affiliationList(aff)
    }) : '';

    const libCount = (lib.manuals || []).length + (lib.books || []).length;
    const libHtml = libCount ? section({
      id: 'h-library', title: t('home.library'), lead: t('home.libraryLead'),
      more: moreLink('#library', t('home.openLibrary')),
      body: `<ul class="lib-list">${[...(lib.manuals || []).map((m) => libCard(m, 'manual')), ...(lib.books || []).map((b) => libCard(b, 'book'))].slice(0, 6).join('')}</ul>`
    }) : '';

    const contactHtml = section({ id: 'h-contact', title: t('home.contact'), lead: t('home.contactLead'), body: contactBlock() });

    return `${profileHtml}<div class="home-sections">${selectedHtml}${interests}${current}${libHtml}${documents}${overview}${timelineHtml}${affHtml}${contactHtml}</div>`;
  }

  function metricsBlock() {
    const list = pubs();
    const p = profile();
    const m = p.metrics || {};
    const items = [];
    items.push({ v: list.length, l: t('metric.publications') });
    const intl = list.filter((x) => x.scope === 'international').length;
    if (intl) items.push({ v: intl, l: t('metric.international') });
    const corr = list.filter((x) => x.corresponding).length;
    if (corr) items.push({ v: corr, l: t('metric.corresponding') });
    const metals = new Set(list.flatMap((x) => x.elements || []));
    if (metals.size) items.push({ v: metals.size, l: t('metric.elements') });
    const extra = [];
    if (Number.isFinite(m.citations)) extra.push({ v: m.citations, l: t('metric.citations') });
    if (Number.isFinite(m.hIndex)) extra.push({ v: m.hIndex, l: t('metric.hIndex') });
    if (Number.isFinite(m.i10Index)) extra.push({ v: m.i10Index, l: t('metric.i10') });
    const all = [...items, ...extra].slice(0, 8);
    const note = extra.length && has(m.source)
      ? t('metric.source', { source: m.source, date: fmtDate(m.updated, true) })
      : t('metric.derived', { date: fmtDate((state.data.publications || {}).updated, true) });
    return `<div class="metrics" role="list">${all.map((x) => `<div class="metric" role="listitem"><span class="metric__value">${fmtNum(x.v)}</span><span class="metric__label">${esc(x.l)}</span></div>`).join('')}</div><p class="metrics-note">${esc(note)}</p>`;
  }

  function catCard(c) {
    const meta = c.id === 'cv'
      ? `<span>${c.updated ? esc(t('card.updated', { date: fmtDate(c.updated, true) })) : ''}</span>`
      : `<span><strong>${esc(tn('count.items', c.count))}</strong>${c.latest ? ` <span aria-hidden="true">/</span> ${esc(t('card.latest', { year: c.latest }))}` : ''}</span>`;
    return `
      <a class="card" href="#${c.id}">
        ${icon(c.icon, 'card__icon')}
        <h3 class="card__title">${esc(t(`docs.${c.id}`))}</h3>
        <p class="card__desc">${esc(t(`docs.${c.id}.desc`))}</p>
        <div class="card__meta">${meta}${icon('arrow-right', 'card__arrow')}</div>
      </a>`;
  }

  function interestList(areas, withLinks) {
    const counts = {};
    pubs().forEach((p) => (p.tags || []).forEach((tg) => { counts[tg] = (counts[tg] || 0) + 1; }));
    return `<ul class="interests">${areas.map((a) => {
      const n = counts[a.tag] || 0;
      return `<li class="interest"><h3 class="interest__title">${esc(pick(a.title))}</h3><p class="interest__text">${esc(pick(a.description))}</p>${withLinks && n ? `<a class="interest__link" href="#publications" data-action="filter-tag" data-tag="${esc(a.tag)}">${esc(tn('count.publications', n))}</a>` : ''}</li>`;
    }).join('')}</ul>`;
  }

  /* Periodic table: elements from published complexes and from ongoing research. */
  const SYMBOLS = 'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'.split(' ');
  function cellPos(z) {
    if (z === 1) return [1, 1]; if (z === 2) return [1, 18];
    if (z <= 4) return [2, z - 2]; if (z <= 10) return [2, z + 8];
    if (z <= 12) return [3, z - 10]; if (z <= 18) return [3, z];
    if (z <= 36) return [4, z - 18]; if (z <= 54) return [5, z - 36];
    if (z <= 56) return [6, z - 54]; if (z <= 71) return [9, z - 54];
    if (z <= 86) return [6, z - 68]; if (z <= 88) return [7, z - 86];
    if (z <= 103) return [10, z - 86]; return [7, z - 100];
  }
  function elementStats() {
    const pubCount = {};
    pubs().forEach((p) => (p.elements || []).forEach((e) => { pubCount[e] = (pubCount[e] || 0) + 1; }));
    const research = new Set(projects().filter((p) => p.status === 'ongoing').flatMap((p) => p.elements || []));
    return { pubCount, research };
  }
  function periodicTable() {
    const { pubCount, research } = elementStats();
    if (!Object.keys(pubCount).length && !research.size) return '';
    const cell = (sym, z, forList) => {
      const n = pubCount[sym];
      const [r, c] = cellPos(z);
      const style = forList ? '' : ` style="grid-row:${r};grid-column:${c}"`;
      if (n) {
        return `<button type="button" class="ptable__cell" data-state="published" data-action="filter-element" data-element="${sym}"${style} aria-label="${esc(t('elements.cellLabel', { el: sym, n: tn('count.publications', n) }))}">${sym}<sup>${n}</sup></button>`;
      }
      if (research.has(sym)) return `<span class="ptable__cell" data-state="research"${style} title="${esc(t('elements.inResearch'))}"><span aria-hidden="true">${sym}</span><span class="sr-only">${esc(sym)}: ${esc(t('elements.inResearch'))}</span></span>`;
      return forList ? '' : `<span class="ptable__cell" data-s="${sym}"${style} aria-hidden="true"></span>`;
    };
    const grid = SYMBOLS.map((s, i) => cell(s, i + 1, false)).join('');
    const list = SYMBOLS.map((s, i) => (pubCount[s] || research.has(s) ? cell(s, i + 1, true) : '')).join('');
    return `
      <figure class="ptable" aria-labelledby="ptable-cap">
        <figcaption id="ptable-cap" class="sr-only">${esc(t('elements.caption'))}</figcaption>
        <div class="ptable__grid">${grid}</div>
        <div class="ptable__list">${list}</div>
        <div class="ptable__legend"><span><i class="k-pub"></i>${esc(t('elements.legendPublished'))}</span>${research.size ? `<span><i class="k-res"></i>${esc(t('elements.legendResearch'))}</span>` : ''}</div>
      </figure>`;
  }

  /* ------------------------------------------------------------------ publications */
  const byDateDesc = (a, b) => String(b.published || b.year).localeCompare(String(a.published || a.year)) || (b.year - a.year);
  const byDateAsc = (a, b) => -byDateDesc(a, b);

  function initials(given) {
    if (!has(given)) return '';
    if (/\./.test(given)) return given.replace(/\s+/g, ' ').trim();
    return given.split(/[\s-]+/).filter(Boolean).map((g) => `${g[0].toUpperCase()}.`).join(' ');
  }
  const authorShort = (a) => `${a.family}, ${initials(a.given)}`;

  function authorsHtml(p) {
    return (p.authors || []).map((a) => {
      const name = esc(authorShort(a)) + (a.corresponding ? '<sup aria-hidden="true">*</sup>' : '');
      return a.self ? `<span class="author--self">${name}</span>` : name;
    }).join(', ');
  }
  function venueHtml(p) {
    const bits = [`<i>${esc(p.journal)}</i>`];
    let vol = '';
    if (has(p.volume)) vol += esc(p.volume);
    if (has(p.issue)) vol += has(p.volume) ? `(${esc(p.issue)})` : `${esc(t('pub.issue'))} ${esc(p.issue)}`;
    if (vol) bits.push(vol);
    if (has(p.pages)) bits.push(esc(p.pages));
    if (has(p.articleNumber)) bits.push(esc(p.articleNumber));
    return bits.join(', ');
  }
  const doiUrl = (p) => (has(p.doi) ? `https://doi.org/${p.doi}` : (safeUrl(p.url) || ''));
  const pubPage = (p) => `${BASE}publications/${encodeURIComponent(p.id)}/`;

  function apa(p) {
    const list = (p.authors || []).map(authorShort);
    let names = list[0] || '';
    if (list.length === 2) names = `${list[0]}, & ${list[1]}`;
    else if (list.length > 2 && list.length <= 20) names = `${list.slice(0, -1).join(', ')}, & ${list[list.length - 1]}`;
    else if (list.length > 20) names = `${list.slice(0, 19).join(', ')}, … ${list[list.length - 1]}`;
    let src = p.journal;
    if (has(p.volume)) src += `, ${p.volume}`;
    if (has(p.issue)) src += has(p.volume) ? `(${p.issue})` : `, ${p.issue}`;
    if (has(p.pages)) src += `, ${p.pages}`;
    if (has(p.articleNumber)) src += `, ${p.articleNumber}`;
    const title = /[.?!]$/.test(p.title) ? p.title : `${p.title}.`;
    const link = doiUrl(p);
    return `${names} (${p.year}). ${title} ${src}.${link ? ` ${link}` : ''}`;
  }

  function citeKey(p) {
    const first = (p.authors && p.authors[0] && p.authors[0].family) || 'anon';
    const word = (p.title.match(/[A-Za-z]{4,}/) || ['work'])[0];
    return `${first}${p.year}${word}`.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  }
  function bibtex(p) {
    const f = [];
    const add = (k, v) => { if (has(v)) f.push(`  ${k} = {${v}}`); };
    add('author', (p.authors || []).map((a) => `${a.family}, ${a.given}`).join(' and '));
    add('title', `{${p.title}}`);
    add('journal', p.journal);
    add('year', p.year);
    add('volume', p.volume);
    add('number', p.issue);
    add('pages', has(p.pages) ? String(p.pages).replace(/[–—]/g, '--') : '');
    add('doi', p.doi);
    add('url', doiUrl(p));
    add('issn', p.issn);
    add('publisher', p.publisher);
    add('keywords', (p.keywords || []).join(', '));
    return `@article{${citeKey(p)},\n${f.join(',\n')}\n}\n`;
  }
  function ris(p) {
    const L = [];
    const add = (k, v) => { if (has(v)) L.push(`${k}  - ${v}`); };
    add('TY', 'JOUR');
    (p.authors || []).forEach((a) => add('AU', `${a.family}, ${a.given}`));
    add('TI', p.title);
    add('T2', p.journal);
    add('JO', p.journalShort);
    add('PY', p.year);
    if (has(p.published)) add('DA', String(p.published).replace(/-/g, '/'));
    add('VL', p.volume);
    add('IS', p.issue);
    if (has(p.pages)) { const [sp, ep] = String(p.pages).split(/[–—-]/); add('SP', sp); add('EP', ep); }
    add('SN', p.issn);
    add('PB', p.publisher);
    add('DO', p.doi);
    add('UR', doiUrl(p));
    (p.keywords || []).forEach((k) => add('KW', k));
    add('ER', '');
    return `${L.join('\r\n')}\r\n`;
  }

  function structureLinks(p) {
    const s = p.structure || {};
    const out = [];
    const local = has(s.file) ? `${BASE}${s.file}` : '';
    const cod = has(s.cod) ? s.cod : '';
    if (local || cod) out.push(`<button type="button" class="btn-text" data-action="view-structure" data-id="${esc(p.id)}">${icon('cube')}${esc(t('pub.view3d'))}</button>`);
    if (local) out.push(`<a class="btn-text" href="${esc(local)}" download>${icon('download')}${esc(t('pub.downloadCif'))}</a>`);
    else if (cod) out.push(`<a class="btn-text" href="https://www.crystallography.net/cod/${encodeURIComponent(cod)}.cif" rel="noopener" target="_blank">${icon('download')}${esc(t('pub.downloadCif'))}</a>`);
    if (cod) out.push(`<a class="btn-text" href="https://www.crystallography.net/cod/${encodeURIComponent(cod)}.html" rel="noopener" target="_blank">${esc(t('pub.cod', { id: cod }))}</a>`);
    if (has(s.ccdc)) out.push(`<a class="btn-text" href="https://www.ccdc.cam.ac.uk/structures/Search?Ccdcid=${encodeURIComponent(s.ccdc)}&DatabaseToSearch=Published" rel="noopener" target="_blank">${esc(t('pub.ccdc', { id: s.ccdc }))}</a>`);
    return out.join('');
  }

  function pubItem(p, opts = {}) {
    const link = doiUrl(p);
    const titleHtml = esc(p.title);
    const titleLink = `<a href="${esc(pubPage(p))}">${titleHtml}</a>`;
    const badges = [];
    if (p.openAccess && p.openAccess.status) badges.push(`<span class="badge badge--accent" title="${esc(t('pub.oaVerified', { by: p.openAccess.verifiedBy || '' }))}">${esc(t('pub.openAccess'))}${has(p.openAccess.license) ? ` · ${esc(p.openAccess.license)}` : ''}</span>`);
    if (p.corresponding) badges.push(`<span class="badge">${esc(t('pub.corresponding'))}</span>`);
    badges.push(`<span class="badge">${esc(t(`pub.scope.${p.scope || 'international'}`))}</span>`);
    if (has(p.status) && p.status !== 'published') badges.push(statusBadge(p.status));

    const actions = [];
    if (link) actions.push(`<a class="btn-text" href="${esc(link)}" rel="noopener" target="_blank">${icon('external')}${esc(has(p.doi) ? `DOI ${p.doi}` : t('pub.publisher'))}</a>`);
    if (!opts.compact) {
      if (has(p.doi)) actions.push(`<button type="button" class="btn-text" data-action="copy-doi" data-id="${esc(p.id)}">${icon('copy')}${esc(t('pub.copyDoi'))}</button>`);
      actions.push(`<button type="button" class="btn-text" data-action="copy-cite" data-id="${esc(p.id)}">${icon('quote')}${esc(t('pub.copyCitation'))}</button>`);
      actions.push(`<button type="button" class="btn-text" data-action="bibtex" data-id="${esc(p.id)}">${icon('download')}BibTeX</button>`);
      actions.push(`<button type="button" class="btn-text" data-action="ris" data-id="${esc(p.id)}">${icon('download')}RIS</button>`);
      if (safeUrl(p.pdf)) actions.push(`<a class="btn-text" href="${esc(p.pdf)}" rel="noopener" target="_blank">${icon('file')}PDF</a>`);
      if (safeUrl(p.supplementary)) actions.push(`<a class="btn-text" href="${esc(p.supplementary)}" rel="noopener" target="_blank">${icon('file')}${esc(t('pub.supplementary'))}</a>`);
      actions.push(structureLinks(p));
    }

    const details = !opts.compact && (has(p.summary) || has(p.abstract) || has(p.keywords) || has(p.graphicalAbstract)) ? `
      <details class="pub__details">
        <summary>${icon('caret', 'nav__caret')}${esc(has(p.abstract) ? t('pub.abstract') : t('pub.summary'))}</summary>
        <div class="pub__summary">
          ${has(p.abstract) ? `<p>${esc(p.abstract)}</p>` : has(p.summary) ? `<p>${esc(p.summary)}</p>` : ''}
          ${has(p.keywords) ? `<p class="pub__kw"><strong>${esc(t('pub.keywords'))}:</strong> ${esc(p.keywords.join(', '))}</p>` : ''}
          ${p.graphicalAbstract && safeUrl(p.graphicalAbstract.src) ? `<img class="pub__ga" src="${esc(p.graphicalAbstract.src)}" alt="${esc(t('pub.gaAlt', { title: p.title }))}" loading="lazy" decoding="async" width="${Number(p.graphicalAbstract.width) || 520}" height="${Number(p.graphicalAbstract.height) || 260}">` : ''}
        </div>
      </details>` : '';

    return `
      <li class="pub" data-pub="${esc(p.id)}">
        <div class="pub__year">${esc(p.year)}</div>
        <div class="pub__main">
          <h3 class="pub__title">${titleLink}</h3>
          <p class="pub__authors">${authorsHtml(p)}</p>
          <p class="pub__venue">${venueHtml(p)}</p>
          <div class="pub__badges">${badges.join('')}</div>
          <div class="pub__actions">${actions.join('')}</div>
          ${details}
        </div>
      </li>`;
  }

  function filteredPubs() {
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    let list = pubs().filter((p) => {
      if (f.year && String(p.year) !== f.year) return false;
      if (f.scope && p.scope !== f.scope) return false;
      if (f.element && !(p.elements || []).includes(f.element)) return false;
      if (f.tag && !(p.tags || []).includes(f.tag)) return false;
      if (q) {
        const hay = [p.title, p.journal, p.journalShort, (p.authors || []).map((a) => `${a.given} ${a.family}`).join(' '), (p.keywords || []).join(' '), p.doi, (p.elements || []).join(' ')].join(' ').toLowerCase();
        if (!q.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      return true;
    });
    list = list.sort(f.sort === 'oldest' ? byDateAsc : byDateDesc);
    return list;
  }

  function viewPublications() {
    const all = pubs();
    const f = state.filters;
    const years = [...new Set(all.map((p) => p.year))].sort((a, b) => b - a);
    const scopes = [...new Set(all.map((p) => p.scope || 'international'))];
    const elements = [...new Set(all.flatMap((p) => p.elements || []))].sort((a, b) => SYMBOLS.indexOf(a) - SYMBOLS.indexOf(b));
    const tagArea = f.tag ? ((state.data.research || {}).areas || []).find((a) => a.tag === f.tag) : null;
    const controls = all.length ? `
      <div class="filters" role="search" aria-label="${esc(t('pub.filtersLabel'))}">
        <div class="filters__row">
          <label class="field field--search"><span class="field__label">${esc(t('pub.search'))}</span><input class="input input--search" type="search" id="pub-q" value="${esc(f.q)}" placeholder="${esc(t('pub.searchPlaceholder'))}" autocomplete="off" spellcheck="false"></label>
          <label class="field"><span class="field__label">${esc(t('pub.year'))}</span><select class="select" data-filter="year"><option value="">${esc(t('pub.allYears'))}</option>${years.map((y) => `<option value="${y}" ${String(y) === f.year ? 'selected' : ''}>${y}</option>`).join('')}</select></label>
          <label class="field"><span class="field__label">${esc(t('pub.type'))}</span><select class="select" data-filter="scope"><option value="">${esc(t('pub.allTypes'))}</option>${scopes.map((s) => `<option value="${s}" ${s === f.scope ? 'selected' : ''}>${esc(t(`pub.scope.${s}`))}</option>`).join('')}</select></label>
          <label class="field"><span class="field__label">${esc(t('pub.element'))}</span><select class="select" data-filter="element"><option value="">${esc(t('pub.allElements'))}</option>${elements.map((e) => `<option value="${e}" ${e === f.element ? 'selected' : ''}>${e}</option>`).join('')}</select></label>
          <label class="field"><span class="field__label">${esc(t('pub.sort'))}</span><select class="select" data-filter="sort"><option value="newest" ${f.sort === 'newest' ? 'selected' : ''}>${esc(t('pub.newest'))}</option><option value="oldest" ${f.sort === 'oldest' ? 'selected' : ''}>${esc(t('pub.oldest'))}</option></select></label>
        </div>
        <div class="filters__status">
          <span id="pub-count" aria-live="polite"></span>
          <span class="chips">
            ${tagArea ? `<button type="button" class="chip" aria-pressed="true" data-action="clear-tag">${esc(pick(tagArea.title))} ${icon('close')}</button>` : ''}
            <button type="button" class="btn-text" data-action="reset-filters">${esc(t('pub.reset'))}</button>
            <button type="button" class="btn-text" data-action="bibtex-all">${icon('download')}${esc(t('pub.exportAll'))}</button>
          </span>
        </div>
      </div>
      <h2 class="sr-only">${esc(t('page.publications.title'))}</h2>
      <ol class="pub-list" id="pub-list"></ol>` : emptyState('empty.title', 'empty.publications');
    const note = has((state.data.publications || {}).sources) ? `<p class="metrics-note" style="margin-top:2rem">${esc(t('pub.sourcesNote'))}</p>` : '';
    return `${pageHead('publications')}<section class="section"><div class="container">${controls}${note}</div></section>${viewFoot()}`;
  }

  function renderPubList() {
    const listEl = $('#pub-list');
    if (!listEl) return;
    const list = filteredPubs();
    listEl.innerHTML = list.length ? list.map((p) => pubItem(p)).join('') : `<li>${emptyState('pub.noResultsTitle', 'pub.noResults')}</li>`;
    const c = $('#pub-count');
    if (c) c.textContent = t('pub.results', { n: fmtNum(list.length), total: fmtNum(pubs().length) });
  }

  /* ------------------------------------------------------------------ other views */
  function projectItem(x, compact) {
    const facts = [];
    if (has(x.institution)) facts.push([t('proj.institution'), esc(x.institution)]);
    if (has(x.programme)) facts.push([t('proj.programme'), esc(x.programme)]);
    if (has(pick(x.funding))) facts.push([t('proj.funding'), esc(pick(x.funding))]);
    if (has(pick(x.role))) facts.push([t('proj.role'), esc(pick(x.role))]);
    if (has(x.elements)) facts.push([t('proj.elements'), esc(x.elements.join(', '))]);
    const methods = pick(x.methods);
    const objectives = pick(x.objectives);
    const related = (x.relatedPublications || []).map((id) => pubs().find((p) => p.id === id)).filter(Boolean);
    return `
      <li class="entry">
        <div class="entry__when">${esc(fmtPeriod(x.period))}<div>${statusBadge(x.status)}</div></div>
        <div>
          <h3 class="entry__title">${esc(pick(x.title))}</h3>
          ${has(pick(x.description)) ? `<p class="entry__text">${esc(pick(x.description))}</p>` : ''}
          ${!compact && has(objectives) ? `<p class="entry__sub"><strong>${esc(t('proj.objectives'))}</strong></p><ul class="entry__list">${[].concat(objectives).map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}
          ${!compact && has(methods) ? `<p class="entry__sub"><strong>${esc(t('proj.methods'))}</strong></p><ul class="entry__list">${[].concat(methods).map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}
          ${!compact && facts.length ? `<dl class="entry__facts">${facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>` : ''}
          ${!compact && related.length ? `<p class="entry__sub"><strong>${esc(t('proj.related'))}</strong></p><ul class="entry__list">${related.map((p) => `<li><a href="${esc(pubPage(p))}">${esc(p.title)}</a></li>`).join('')}</ul>` : ''}
          ${!compact && has(x.documents) ? `<div class="entry__links">${x.documents.filter((d) => safeUrl(d.url)).map((d) => `<a class="btn btn--secondary btn--sm" href="${esc(d.url)}">${icon('file')}${esc(pick(d.label))}</a>`).join('')}</div>` : ''}
        </div>
      </li>`;
  }

  function timelineList(items) {
    const sorted = [...items].sort((a, b) => String(b.start).localeCompare(String(a.start)));
    return `<ol class="timeline">${sorted.map((x) => `
      <li class="tl ${x.end ? '' : 'tl--current'}">
        <div class="tl__when">${esc(fmtPeriod({ start: x.start, end: x.end }))}</div>
        <div class="tl__body">
          ${x.logo && safeUrl(x.logo.src) ? `<img class="tl__logo" src="${esc(x.logo.src)}" alt="" loading="lazy" width="${Number(x.logo.width) || 120}" height="${Number(x.logo.height) || 28}">` : ''}
          <p class="tl__kind">${esc(t(`timeline.${x.kind}`))}</p>
          <h3 class="tl__title">${esc(pick(x.title))}</h3>
          <p class="tl__org">${esc(x.institution)}</p>
          ${x.place ? `<p class="tl__place">${esc(pick(x.place))}</p>` : ''}
          ${has(pick(x.description)) ? `<p class="tl__text">${esc(pick(x.description))}</p>` : ''}
        </div>
      </li>`).join('')}</ol>`;
  }

  function affiliationList(aff) {
    return `<ul class="affils">${aff.map((a) => `
      <li class="affil">
        <div><p class="affil__org">${safeUrl(a.url) ? `<a href="${esc(a.url)}" rel="noopener" target="_blank">${esc(a.organization)}</a>` : esc(a.organization)}</p><p class="affil__role">${esc(pick(a.role))}${a.place ? ` <span class="muted">— ${esc(pick(a.place))}</span>` : ''}</p></div>
        <p class="affil__when">${esc(t('time.since', { date: fmtDate(a.start) }))}</p>
      </li>`).join('')}</ul>`;
  }

  function contactBlock() {
    const p = profile();
    const links = profileLinks();
    const cur = (p.affiliations || []).filter((a) => a.current);
    return `
      <div class="contact">
        ${has(p.email) ? `<div class="contact__email"><p class="contact__label">${esc(t('contact.email'))}</p><p class="contact__value contact__value--email"><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></p><div class="contact__actions"><button type="button" class="btn btn--secondary btn--sm" data-action="copy-email">${icon('copy')}${esc(t('contact.copyEmail'))}</button></div></div>` : ''}
        ${cur.length ? `<div><p class="contact__label">${esc(t('contact.affiliation'))}</p><ul class="link-list">${cur.map((a) => `<li><span class="contact__value" style="font-size:1rem">${esc(a.organization)}</span><br><span class="muted" style="font-size:.875rem">${esc(pick(a.role))}</span></li>`).join('')}</ul></div>` : ''}
        <div>
          ${has(pick(p.location)) ? `<p class="contact__label">${esc(t('contact.location'))}</p><p class="contact__value">${esc(pick(p.location))}</p>` : ''}
          ${links.length ? `<p class="contact__label" style="margin-top:1.25rem">${esc(t('contact.profiles'))}</p><ul class="link-list">${links.map((l) => `<li><a href="${esc(l.url)}" rel="me noopener" target="_blank">${esc(l.label)}</a></li>`).join('')}</ul>` : ''}
        </div>
      </div>`;
  }

  function libCard(item, kind) {
    const href = `${BASE}${kind === 'manual' ? 'manuals' : 'library'}/${item.slug}/`;
    if (kind === 'book') {
      const facts = [item.pages ? tn('count.pages', item.pages) : '', item.parts ? `${item.parts} ${t('lib.parts')}` : '', item.topics ? `${item.topics} ${t('lib.topics')}` : ''].filter(Boolean);
      return `
      <li><a class="lib-card lib-card--book" href="${esc(href)}">
        <span class="lib-card__cover"><img src="${esc(`${BASE}library/${item.slug}/cover.webp`)}" width="840" height="1188" alt="" loading="lazy" decoding="async"></span>
        <span class="lib-card__body">
          <span class="lib-card__top"><span class="lib-card__kind">${esc(t('lib.book'))} · PDF</span><span class="badge">${esc(t(`lang.${item.lang}`))}</span></span>
          <span class="lib-card__title">${esc(pick(item.title))}</span>
          ${has(item.subtitle) ? `<span class="lib-card__sw">${esc(pick(item.subtitle))}</span>` : ''}
          <span class="lib-card__meta"><span class="num">${esc(facts.join(' · '))}</span>${icon('arrow-right', 'card__arrow')}</span>
        </span>
      </a></li>`;
    }
    return `
      <li><a class="lib-card" href="${esc(href)}">
        <div class="lib-card__top"><span class="lib-card__kind">${esc(t('lib.manual'))}</span><span class="badge">${esc(t(`lang.${item.lang}`))}</span></div>
        <h3 class="lib-card__title">${esc(pick(item.title))}</h3>
        ${has(item.software) ? `<p class="lib-card__sw">${esc(item.software)}</p>` : ''}
        <p class="lib-card__desc">${esc(pick(item.description))}</p>
        <div class="lib-card__meta"><span>${esc(t('card.updated', { date: fmtDate(item.updated, true) }))}</span>${icon('arrow-right', 'card__arrow')}</div>
      </a></li>`;
  }

  function viewAbout() {
    const p = profile();
    const tl = timeline();
    return `${pageHead('about')}
      ${section({ id: 'a-bio', title: t('about.bio'), body: `<div class="prose-intro">${(pick(p.bio) || []).map((x) => `<p>${esc(x)}</p>`).join('')}</div>` })}
      ${(p.affiliations || []).length ? section({ id: 'a-aff', title: t('home.affiliations'), body: affiliationList(p.affiliations) }) : ''}
      ${tl.length ? section({ id: 'a-tl', title: t('home.timeline'), lead: t('home.timelineLead'), body: timelineList(tl) }) : ''}
      ${(p.skills || []).length ? section({ id: 'a-skills', title: t('about.skills'), lead: t('about.skillsLead'), body: `<div class="skills">${p.skills.map((s) => `<div><h3 class="skill__title">${esc(pick(s.label))}</h3><p class="skill__text">${esc(pick(s.text))}</p>${has(s.tools) ? `<ul class="tools">${s.tools.map((x) => `<li class="badge">${esc(x)}</li>`).join('')}</ul>` : ''}</div>`).join('')}</div>` }) : ''}
      ${(p.languages || []).length ? section({ id: 'a-lang', title: t('about.languages'), body: `<ul class="langs">${p.languages.map((l) => `<li class="lang"><p class="lang__name">${esc(pick(l.name))}</p><p class="lang__level">${esc(pick(l.level))}</p></li>`).join('')}</ul>` }) : ''}
      ${viewFoot()}`;
  }

  function viewTheses() {
    const list = theses();
    const body = list.length ? `<ul class="entries">${list.map((x) => `
      <li class="entry">
        <div class="entry__when">${esc(fmtPeriod(x.period))}<div>${statusBadge(x.status)}</div></div>
        <div><h3 class="entry__title">${esc(pick(x.topic))}</h3><p class="entry__sub">${esc(pick(x.degree))} — ${esc(x.institution)}</p>
        ${safeUrl(x.file) ? `<div class="entry__links"><a class="btn btn--secondary btn--sm" href="${esc(x.file)}">${icon('file')}${esc(t('doc.open'))}</a></div>` : ''}</div>
      </li>`).join('')}</ul>` : emptyState('empty.title', 'empty.generic');
    return `${pageHead('theses')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewProjects() {
    const list = [...projects()].sort((a, b) => (a.status === 'ongoing' ? -1 : 0) - (b.status === 'ongoing' ? -1 : 0) || String((b.period || {}).start).localeCompare(String((a.period || {}).start)));
    const body = list.length ? `<ul class="entries">${list.map((x) => projectItem(x, false)).join('')}</ul>` : emptyState('empty.title', 'empty.generic');
    return `${pageHead('projects')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewGrants() {
    const a = awards(); const g = grants();
    const item = (x, kind) => `
      <li class="entry">
        <div class="entry__when">${esc(fmtPeriod(x.period))}</div>
        <div><p class="tl__kind">${esc(t(kind))}</p><h3 class="entry__title">${esc(pick(x.title) || pick(x.projectTitle))}</h3>
        <p class="entry__sub">${esc(pick(x.organization) || pick(x.funder))}${has(pick(x.role)) ? ` — ${esc(pick(x.role))}` : ''}</p>
        ${has(pick(x.description)) ? `<p class="entry__text">${esc(pick(x.description))}</p>` : ''}
        ${safeUrl(x.document) ? `<div class="entry__links"><a class="btn btn--secondary btn--sm" href="${esc(x.document)}">${icon('file')}${esc(t('doc.open'))}</a></div>` : ''}</div>
      </li>`;
    const body = a.length || g.length ? `<ul class="entries">${g.map((x) => item(x, 'grants.grant')).join('')}${a.map((x) => item(x, 'grants.award')).join('')}</ul>` : emptyState('empty.title', 'empty.generic');
    return `${pageHead('grants')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewConferences() {
    const list = [...conferences()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const body = list.length ? `<ul class="entries">${list.map((x) => `
      <li class="entry">
        <div class="entry__when">${esc(fmtDate(x.date, true))}${has(x.presentationType) ? `<div><span class="badge">${esc(t(`conf.type.${x.presentationType}`))}</span></div>` : ''}</div>
        <div><h3 class="entry__title">${esc(x.presentationTitle)}</h3><p class="entry__sub">${safeUrl(x.url) ? `<a href="${esc(x.url)}" rel="noopener" target="_blank">${esc(x.conference)}</a>` : esc(x.conference)}</p>
        ${has(x.authors) ? `<p class="entry__text">${esc(x.authors)}</p>` : ''}<p class="entry__sub">${[pick(x.location), x.organizer, x.pages].filter(has).map(esc).join(' — ')}</p>
        <div class="entry__links">${safeUrl(x.certificate) ? `<a class="btn btn--secondary btn--sm" href="${esc(x.certificate)}">${icon('certificate')}${esc(t('conf.certificate'))}</a>` : ''}${safeUrl(x.presentation) ? `<a class="btn btn--secondary btn--sm" href="${esc(x.presentation)}">${icon('file')}${esc(t('conf.presentation'))}</a>` : ''}</div></div>
      </li>`).join('')}</ul>` : emptyState('empty.title', 'empty.conferences', '#publications', 'home.allPublications');
    return `${pageHead('conferences')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewCertificates() {
    const list = certificates();
    const body = list.length ? `<ul class="entries">${list.map((x) => `
      <li class="entry"><div class="entry__when">${esc(fmtDate(x.date, true))}</div>
      <div><h3 class="entry__title">${esc(pick(x.title))}</h3><p class="entry__sub">${esc(pick(x.issuer))}</p>
      ${safeUrl(x.file) ? `<div class="entry__links"><a class="btn btn--secondary btn--sm" href="${esc(x.file)}">${icon('file')}${esc(t('doc.open'))}</a></div>` : ''}</div></li>`).join('')}</ul>` : emptyState('empty.title', 'empty.certificates');
    return `${pageHead('certificates')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewCv() {
    const cv = cvFile();
    const body = cv ? `
      <div class="cv-panel">
        <div><p class="cv-panel__title">${esc(t('cv.docTitle', { name: profile().name }))}</p><p class="cv-panel__meta">PDF${cv.pages ? `, ${esc(tn('count.pages', cv.pages))}` : ''}${cv.updated ? ` — ${esc(t('card.updated', { date: fmtDate(cv.updated, true) }))}` : ''}</p></div>
        <div class="cv-panel__actions"><a class="btn btn--primary" href="${esc(cv.file)}" target="_blank" rel="noopener">${icon('external')}${esc(t('cv.open'))}</a><a class="btn btn--secondary" href="${esc(cv.file)}" download>${icon('download')}${esc(t('cv.download'))}</a></div>
      </div>
      <iframe class="cv-frame" src="${esc(cv.file)}#view=FitH" title="${esc(t('cv.docTitle', { name: profile().name }))}" loading="lazy"></iframe>`
      : emptyState('cv.noneTitle', 'cv.none');
    return `${pageHead('cv')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewResearch() {
    const areas = (state.data.research || {}).areas || [];
    const gallery = (state.data.research || {}).gallery || [];
    const withStructure = pubs().filter((p) => p.structure && (has(p.structure.cod) || has(p.structure.file) || has(p.structure.ccdc))).sort(byDateDesc);
    const ongoing = projects().filter((x) => x.status === 'ongoing');
    return `${pageHead('research')}
      ${areas.length ? section({ id: 'r-areas', title: t('research.areas'), lead: t('home.interestsLead'), body: `${interestList(areas, true)}${periodicTable()}` }) : ''}
      ${ongoing.length ? section({ id: 'r-proj', title: t('home.current'), lead: t('home.currentLead'), more: moreLink('#projects', t('home.allProjects')), body: `<ul class="entries">${ongoing.map((x) => projectItem(x, false)).join('')}</ul>` }) : ''}
      ${withStructure.length ? section({ id: 'r-struct', title: t('research.structures'), lead: t('research.structuresLead'), body: `<ul class="structures">${withStructure.map((p) => `
        <li class="structure">
          <p class="structure__id">${[p.structure.cod ? t('pub.cod', { id: p.structure.cod }) : '', p.structure.ccdc ? t('pub.ccdc', { id: p.structure.ccdc }) : ''].filter(Boolean).map(esc).join(', ')} — ${esc(p.year)}</p>
          <p class="structure__title"><a href="${esc(pubPage(p))}">${esc(p.title)}</a></p>
          <div class="structure__actions">${structureLinks(p)}</div>
        </li>`).join('')}</ul>` }) : ''}
      ${gallery.length ? section({ id: 'r-gallery', title: t('research.gallery'), lead: t('research.galleryLead'), body: `<ul class="gallery">${gallery.filter((g) => safeUrl(g.src)).map((g) => `<li><figure class="figure"><img src="${esc(g.src)}" alt="${esc(pick(g.alt))}" loading="lazy" decoding="async" width="${Number(g.width) || 800}" height="${Number(g.height) || 600}"><figcaption>${esc(pick(g.caption))}</figcaption></figure></li>`).join('')}</ul>` }) : ''}
      ${viewFoot()}`;
  }

  function viewLibrary() {
    const lib = state.data.library || {};
    const manuals = lib.manuals || [];
    const books = lib.books || [];
    const body = manuals.length || books.length ? `
      ${manuals.length ? `<div class="lib-group"><h2 class="lib-group__title">${esc(t('lib.manuals'))}</h2><ul class="lib-list">${manuals.map((m) => libCard(m, 'manual')).join('')}</ul></div>` : ''}
      ${books.length ? `<div class="lib-group"><h2 class="lib-group__title">${esc(t('lib.books'))}</h2><ul class="lib-list">${books.map((b) => libCard(b, 'book')).join('')}</ul></div>` : ''}`
      : emptyState('empty.title', 'empty.generic');
    return `${pageHead('library')}<section class="section"><div class="container">${body}</div></section>${viewFoot()}`;
  }

  function viewContact() {
    return `${pageHead('contact')}<section class="section"><div class="container">${contactBlock()}</div></section>${viewFoot()}`;
  }

  function viewNotFound() {
    return `<div class="container notfound"><h1>${esc(t('notFound.title'))}</h1><p>${esc(t('notFound.text'))}</p><a class="btn btn--primary" href="#home">${esc(t('nav.backToOverview'))}</a></div>`;
  }

  /* ------------------------------------------------------------------ view behaviour */
  function bindView(id) {
    if (id === 'publications') {
      renderPubList();
      const q = $('#pub-q');
      if (q) {
        let timer = 0;
        q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.filters.q = q.value; renderPubList(); }, 120); });
      }
      $$('[data-filter]').forEach((sel) => sel.addEventListener('change', () => { state.filters[sel.dataset.filter] = sel.value; renderPubList(); }));
    }
  }

  /* Sheet-over-profile: the profile stays sticky while the content surface scrolls over it. */
  function setupStage() {
    const stage = $('#stage');
    const prof = $('#profile');
    if (!stage || !prof) return;
    let ticking = false;
    let enabled = false;
    let h = 1;
    const mqSmall = W.matchMedia('(max-width: 719px)');
    const mqMotion = W.matchMedia('(prefers-reduced-motion: reduce)');
    const headerH = () => ($('.site-header') || {}).offsetHeight || 72;

    const measure = () => {
      h = prof.offsetHeight;
      const fits = h < W.innerHeight - headerH() - 40;
      enabled = fits && !mqSmall.matches && !mqMotion.matches;
      stage.classList.toggle('is-static', !enabled);
      update();
    };
    const update = () => {
      ticking = false;
      if (!enabled) { prof.style.removeProperty('--p'); stage.classList.remove('is-covered'); return; }
      const rSheet = parseFloat(getComputedStyle(ROOT).getPropertyValue('--r-sheet')) || 28;
      const travelled = Math.max(0, headerH() - stage.getBoundingClientRect().top);
      const p = Math.min(1, travelled / Math.max(1, h - rSheet));
      prof.style.setProperty('--p', p.toFixed(4));
      stage.classList.toggle('is-covered', p > 0.6);
    };
    const onScroll = () => { if (!ticking) { ticking = true; W.requestAnimationFrame(update); } };
    const ro = 'ResizeObserver' in W ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(prof);
    W.addEventListener('scroll', onScroll, { passive: true });
    W.addEventListener('resize', measure, { passive: true });
    mqSmall.addEventListener('change', measure);
    mqMotion.addEventListener('change', measure);
    measure();
    state.cleanup.push(() => {
      W.removeEventListener('scroll', onScroll);
      W.removeEventListener('resize', measure);
      mqSmall.removeEventListener('change', measure);
      mqMotion.removeEventListener('change', measure);
      if (ro) ro.disconnect();
    });
  }

  /* ------------------------------------------------------------------ global actions */
  function findPub(id) {
    if (state.data) return pubs().find((p) => p.id === id);
    return W.__PUB__ && W.__PUB__.id === id ? W.__PUB__ : null;
  }

  function onClick(e) {
    const a = e.target.closest('a[href]');
    if (a && PAGE === 'app') {
      const href = a.getAttribute('href');
      if (href && href.startsWith('#') && href.length > 1 && href !== '#main') state.navByClick = true;
      if (href === location.hash || (href === '#home' && !location.hash && state.route === 'home')) {
        if (href === '#home' || href === location.hash) { e.preventDefault(); W.scrollTo({ top: 0, behavior: MOTION_OK() ? 'smooth' : 'auto' }); state.navByClick = false; }
      }
    }
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const act = btn.dataset.action;
    const p = btn.dataset.id ? findPub(btn.dataset.id) : null;
    switch (act) {
      case 'lang': setLang(btn.dataset.lang); break;
      case 'theme': setTheme(ROOT.dataset.theme === 'dark' ? 'light' : 'dark'); break;
      case 'top': W.scrollTo({ top: 0, behavior: MOTION_OK() ? 'smooth' : 'auto' }); break;
      case 'copy-doi': if (p) copyText(p.doi, t('toast.copiedDoi')); break;
      case 'copy-cite': if (p) copyText(apa(p), t('toast.copiedCitation')); break;
      case 'bibtex': if (p) download(`${citeKey(p)}.bib`, bibtex(p), 'application/x-bibtex;charset=utf-8'); break;
      case 'ris': if (p) download(`${citeKey(p)}.ris`, ris(p), 'application/x-research-info-systems;charset=utf-8'); break;
      case 'bibtex-all': {
        const used = {};
        const entries = filteredPubs().map((x) => {
          const key = citeKey(x);
          used[key] = (used[key] || 0) + 1;
          const out = bibtex(x);
          return used[key] > 1 ? out.replace(`@article{${key},`, `@article{${key}${String.fromCharCode(96 + used[key])},`) : out;
        });
        download('murodov-publications.bib', entries.join('\n'), 'application/x-bibtex;charset=utf-8');
        break;
      }
      case 'copy-email': copyText(profile().email, t('toast.copiedEmail')); break;
      case 'reset-filters': state.filters = { q: '', year: '', scope: '', element: '', sort: 'newest' }; renderRoute('publications', { keepScroll: true }); break;
      case 'clear-tag': state.filters.tag = ''; renderRoute('publications', { keepScroll: true }); break;
      case 'filter-element':
        e.preventDefault();
        state.filters = { q: '', year: '', scope: '', element: btn.dataset.element, sort: 'newest' };
        state.navByClick = true;
        if (location.hash === '#publications') renderRoute('publications'); else location.hash = 'publications';
        break;
      case 'filter-tag':
        state.filters = { q: '', year: '', scope: '', element: '', sort: 'newest', tag: btn.dataset.tag };
        break;
      case 'view-structure': if (p) openStructure(p); break;
      default: break;
    }
  }

  async function openStructure(p) {
    const s = p.structure || {};
    const url = has(s.file) ? `${BASE}${s.file}` : (has(s.cod) ? `https://www.crystallography.net/cod/${encodeURIComponent(s.cod)}.cif` : '');
    if (!url) return;
    try {
      await loadScript(`${BASE}assets/js/viewer.js`);
      W.StructureViewer.open({
        title: p.title,
        url,
        format: (s.format || 'cif').toLowerCase(),
        base: BASE,
        labels: {
          loading: t('viewer.loading'), error: t('viewer.error'), close: t('viewer.close'), fullscreen: t('viewer.fullscreen'),
          stick: t('viewer.stick'), ball: t('viewer.ball'), sphere: t('viewer.sphere'), cell: t('viewer.cell'), reset: t('viewer.reset'),
          hint: t('viewer.hint'), download: t('pub.downloadCif')
        }
      });
    } catch (err) { toast(t('viewer.error')); }
  }

  /* ------------------------------------------------------------------ reading pages */
  function initReader() {
    const main = $('.reader__main') || $('main');
    /* copy buttons on code blocks */
    $$('.prose pre').forEach((pre) => {
      const b = D.createElement('button');
      b.type = 'button'; b.className = 'copy-btn'; b.textContent = t('reader.copy');
      b.addEventListener('click', () => {
        const code = pre.querySelector('code') || pre;
        const text = Array.from(code.childNodes).filter((n) => !(n.classList && n.classList.contains('copy-btn'))).map((n) => n.textContent).join('');
        copyText(text.replace(/\n$/, ''), t('reader.copied'));
      });
      pre.appendChild(b);
    });
    /* table of contents: highlight the section being read */
    const links = $$('.reader__aside .toc a[href^="#"], .reader__side [data-toc] a[href^="#"]');
    const targets = links.map((l) => D.getElementById(decodeURIComponent((l.getAttribute('href') || '').slice(1)))).filter(Boolean);
    if (targets.length) {
      let spyTick = false;
      const spy = () => {
        spyTick = false;
        const line = W.innerHeight * 0.3;
        let current = targets[0].id;
        targets.forEach((el) => { if (el.getBoundingClientRect().top <= line) current = el.id; });
        links.forEach((l) => l.setAttribute('aria-current', String(l.getAttribute('href') === `#${current}`)));
      };
      W.addEventListener('scroll', () => { if (!spyTick) { spyTick = true; W.requestAnimationFrame(spy); } }, { passive: true });
      spy();
    }
    /* mobile contents toggle */
    const side = $('.reader__side');
    const tog = $('.reader__toggle');
    if (side && tog) {
      tog.addEventListener('click', () => {
        const on = !side.classList.contains('is-open');
        side.classList.toggle('is-open', on);
        tog.setAttribute('aria-expanded', String(on));
      });
      side.addEventListener('click', (e) => { if (e.target.closest('a') && W.matchMedia('(max-width: 899px)').matches) { side.classList.remove('is-open'); tog.setAttribute('aria-expanded', 'false'); } });
    }
    /* reading progress */
    const bar = $('.reading-progress');
    if (bar && main) {
      bar.hidden = false;
      let tick = false;
      const upd = () => {
        tick = false;
        const r = main.getBoundingClientRect();
        const total = r.height - W.innerHeight + 120;
        const p = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 1;
        bar.style.setProperty('--progress', p.toFixed(4));
      };
      W.addEventListener('scroll', () => { if (!tick) { tick = true; W.requestAnimationFrame(upd); } }, { passive: true });
      upd();
    }
    /* maths */
    if (BODY.dataset.math === 'true') {
      loadStyle(`${BASE}assets/vendor/katex/katex.min.css`);
      loadScript(`${BASE}assets/vendor/katex/katex.min.js`)
        .then(() => loadScript(`${BASE}assets/vendor/katex/auto-render.min.js`))
        .then(() => {
          W.renderMathInElement($('.prose') || BODY, {
            delimiters: [{ left: '\\[', right: '\\]', display: true }, { left: '\\(', right: '\\)', display: false }],
            throwOnError: false,
            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code']
          });
          $$('.katex-display').forEach((el) => { if (el.scrollWidth > el.clientWidth + 1) { el.tabIndex = 0; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'formula'); } });
        })
        .catch(() => { /* formulas stay as readable TeX source */ });
    }
  }

  /* Book landing page: "continue reading" and the topic filter. */
  function initBook() {
    $$('[data-book-continue]').forEach((a) => {
      const n = parseInt(store.get(`book:${a.dataset.bookContinue}`), 10);
      if (n > 1) {
        a.href = `read/#page=${n}`;
        const label = $('[data-i18n-n]', a);
        const paint = () => { if (label) label.textContent = t('book.continue', { n }); };
        paint();
        a.hidden = false;
        D.addEventListener('langchange', paint);
      }
    });
    const input = $('[data-book-filter]');
    if (!input) return;
    const norm = (x) => x.toLowerCase().replace(/ё/g, 'е');
    const parts = $$('[data-part]');
    const loose = $$('.book-start [data-topic]');
    const chips = $('.book-chips');
    const empty = $('[data-book-empty]');
    input.addEventListener('input', () => {
      const q = norm(input.value.trim());
      let any = false;
      loose.forEach((el) => { const ok = !q || norm(el.textContent).includes(q); el.parentElement.hidden = !ok; any = any || ok; });
      parts.forEach((part) => {
        const partHit = !q || norm($('.book-part__title', part).textContent).includes(q);
        let partAny = false;
        $$('.book-ch', part).forEach((ch) => {
          const chHit = partHit || norm($('.book-ch__t', ch).textContent).includes(q);
          let secAny = false;
          $$('.book-secs li', ch).forEach((li) => { const ok = chHit || norm(li.textContent).includes(q); li.hidden = !ok; secAny = secAny || ok; });
          const ok = chHit || secAny;
          ch.hidden = !ok;
          partAny = partAny || ok;
        });
        part.hidden = !(partHit || partAny);
        any = any || !part.hidden;
      });
      if (chips) chips.hidden = !!q;
      if (empty) empty.hidden = any;
    });
  }

  /* ------------------------------------------------------------------ analytics (GA4) */
  let gaReady = false;
  function analyticsAllowed(cfg) {
    if (!cfg || !/^G-[A-Z0-9]+$/.test(cfg.gaMeasurementId || '')) return false;
    if (location.protocol !== 'https:' && location.protocol !== 'http:') return false;
    const host = location.hostname;
    const hosts = (cfg.productionHosts || []).filter(Boolean);
    if (hosts.length) return hosts.includes(host);
    return !(host === 'localhost' || host === '' || host === '[::1]' || /^127\./.test(host) || /^0\.0\.0\.0$/.test(host) || /\.local$/.test(host) || /^192\.168\./.test(host) || /^10\./.test(host));
  }
  function initAnalytics() {
    const cfg = W.__SITE_CONFIG__ || ((state.data && state.data.profile) || {}).site;
    if (W.__gaInitialised || !analyticsAllowed(cfg)) return;
    W.__gaInitialised = true;
    W.dataLayer = W.dataLayer || [];
    W.gtag = function gtag() { W.dataLayer.push(arguments); };
    W.gtag('js', new Date());
    W.gtag('config', cfg.gaMeasurementId, { send_page_view: false });
    gaReady = true;
    const load = () => loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(cfg.gaMeasurementId)}`).catch(() => { /* blocked by the visitor */ });
    if (D.readyState === 'complete') setTimeout(load, 1); else W.addEventListener('load', () => setTimeout(load, 1), { once: true });
    trackPage();
  }
  let lastTracked = '';
  function trackPage() {
    if (!gaReady) return;
    const loc = location.href;
    if (loc === lastTracked) return;
    lastTracked = loc;
    W.gtag('event', 'page_view', { page_title: D.title, page_location: loc, page_path: location.pathname + location.hash, language: state.lang });
  }

  /* ------------------------------------------------------------------ boot */
function initGeometry(){
 const host=$('.hero__slot')
 if(!host)return
 const labels=pick({en:['Octahedral','Tetrahedral','Square planar','Ideal geometry','Drag or use arrow keys to rotate','Next geometry','Previous geometry'],ru:['Октаэдр','Тетраэдр','Квадратная плоскость','Идеальная геометрия','Вращайте мышью или стрелками','Следующая геометрия','Предыдущая геометрия'],uz:['Oktaedr','Tetraedr','Kvadrat tekislik','Ideal geometriya','Aylantirish uchun suring yoki strelkalarni bosing','Keyingi shakl','Oldingi shakl']})
 host.removeAttribute('aria-hidden')
 host.innerHTML=`<svg tabindex="0" role="img" aria-label="${labels[4]}" viewBox="-244 -198 488 396">
 <defs>${[['lig','white','#cbbdff','#584096'],['metal','#fff8dd','#ffbf77','#a24929']].map(([id,a,b,c])=>`<radialGradient id="${id}" cx=".32" cy=".24" r=".78"><stop stop-color="${a}"/><stop offset=".42" stop-color="${b}"/><stop offset="1" stop-color="${c}"/></radialGradient>`).join('')}</defs>
 <defs><radialGradient id="lens" cx=".42" cy=".34" r=".68"><stop stop-color="var(--lens)"/><stop offset=".85" stop-color="var(--lens)" stop-opacity=".84"/><stop offset="1" stop-color="var(--lens)" stop-opacity=".52"/></radialGradient><linearGradient id="edge" x2="1" y2="1"><stop stop-color="#fff"/><stop offset=".38" stop-color="#ffffff18"/><stop offset=".79" stop-color="#b0f3ffb0"/><stop offset="1" stop-color="#ffffff35"/></linearGradient></defs><circle r="190" fill="url(#lens)" stroke="url(#edge)" stroke-width="2"/><g fill="none" stroke="var(--grid)" opacity=".48"><circle r="178" stroke-dasharray="1 5"/><circle r="158" stroke-opacity=".48"/><circle r="185" stroke-width="5" stroke-dasharray="1 31.29"/><path d="M-223 0H223M0-196V196" stroke-dasharray="2 6"/></g>
 <g class="model"></g></svg>
 <div class="model-controls"><button aria-label="${labels[6]}">←</button><div aria-live="polite"></div><button aria-label="${labels[5]}">→</button></div>`
 const svg=$('svg',host),layer=$('.model',host)
 const oct=[[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]
 const shapes=[oct,[[1,1,1],[-1,-1,1],[1,-1,-1],[-1,1,-1]].map(p=>p.map(x=>x/Math.sqrt(3))),oct.slice(0,4)]
 let i=0,a=.68,b=.49,drag
 function draw(){
 const points=shapes[i].map(([x,y,z])=>{
 const u=x*Math.cos(a)-z*Math.sin(a),v=z*Math.cos(a)+x*Math.sin(a)
 return [u*142,(y*Math.cos(b)-v*Math.sin(b))*142,y*Math.sin(b)+v*Math.cos(b)]
 })
 const line=([x,y],[u,v],style)=>`<line x1="${x}" y1="${y}" x2="${u}" y2="${v}" ${style}/>`
 let edges='',faces=''
 points.forEach((p,j)=>points.slice(j+1).forEach(q=>{
 if(Math.hypot(q[0]-p[0],q[1]-p[1],142*(q[2]-p[2]))<270 || i===2)
 edges+=line(p,q,`stroke="#d4c1ff" stroke-opacity="${.52+.23*(q[2]+p[2])}" stroke-width="1.25"`)
 }))
 const triangles=i===0?[[0,2,4],[0,3,4],[1,2,4],[1,3,4],[0,2,5],[0,3,5],[1,2,5],[1,3,5]]:i===1?[[0,1,2],[0,1,3],[0,2,3],[1,2,3]]:[[0,2,1],[0,3,1]]
 for(const tri of triangles)faces+=`<polygon fill="#b097ff" opacity="${.11+.055*tri.reduce((s,k)=>s+points[k][2],0)}" points="${tri.map(k=>points[k].slice(0,2).join(',')).join(' ')}"/>`
 const atom=([x,y,z],m=false)=>`<circle cx="${x}" cy="${y}" r="${m?29:17+5*z}" fill="url(#${m?'metal':'lig'})" stroke="#fff9" stroke-width=".8"/>`
 const half=front=>points.filter(p=>(p[2]>0)===front).sort((p,q)=>p[2]-q[2]).map(p=>line(p,p.map(x=>x* Math.min(1,28/Math.max(1,Math.hypot(p[0],p[1])))),`stroke="#f7edff" stroke-width="4" opacity="${front?.8:.44}"`)+atom(p)).join('')
 layer.innerHTML=faces+edges+half(false)+atom([0,0,0],true)+half(true)
 }
 function select(n){
 i=(n+3)%3;a=i===1?.32:.68;b=i===2?.81:.49
 $('.model-controls div',host).innerHTML=`<small>${labels[3]} · ML${i?'₄':'₆'}</small>${labels[i]}`
 draw()
 }
 $$('button',host).forEach((el,k)=>el.onclick=()=>select(i+(k?1:-1)))
 svg.onpointerdown=e=>{svg.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY,a,b]}
 svg.onlostpointercapture=()=>drag=null
 svg.onpointermove=e=>{if(drag){a=drag[2]-(e.clientX-drag[0])/100;b=drag[3]-(e.clientY-drag[1])/100;draw()}}
 svg.onkeydown=e=>{if(!e.key.startsWith('Arrow'))return;e.preventDefault();a+=({ArrowRight:-.14,ArrowLeft:.14}[e.key]||0);b+=({ArrowUp:.14,ArrowDown:-.14}[e.key]||0);draw()}
 select(0)
}
function initFinder(){
 const button=D.createElement('button'),box=D.createElement('dialog')
 button.className='btn-icon finder-open'
 button.innerHTML='<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>'
 $('.menu-toggle').before(button)
 box.className='finder'
 BODY.append(box)
 const words=()=>pick({en:['Search site','Title, author, DOI or topic','No matches. Try another keyword.','Close'],ru:['Поиск по сайту','Название, автор, DOI или тема','Ничего не найдено. Измените запрос.','Закрыть'],uz:['Saytdan qidirish','Sarlavha, muallif, DOI yoki mavzu','Natija topilmadi. Boshqa so‘z kiriting.','Yopish']})
 const label=()=>button.setAttribute('aria-label',button.title=words()[0]+' (Ctrl+K)')
 label()
 new MutationObserver(label).observe(ROOT,{attributes:true,attributeFilter:['lang']})
 function open(){
 const menu=$('.menu-toggle'); if(menu.getAttribute('aria-expanded')==='true')menu.click()
 const [title,hint,empty,close]=words()
 box.setAttribute('aria-label',title)
 box.innerHTML=`<div><input type="search" aria-label="${title}" placeholder="${hint}"><button class="btn-icon" aria-label="${close}">×</button></div><section></section>`
 const input=$('input',box),list=$('section',box)
 $('button',box).onclick=()=>box.close()
 const lib=state.data.library||{}
 const rows=Object.keys(ROUTES).filter(id=>id!=='home'&&(id!=='certificates'||certificates().length)).map(id=>['#'+id,t('page.'+id+'.title'),'§',id])
 for(const kind of ['manuals','books'])for(const x of lib[kind]||[])rows.push([(kind==='books'?'library':'manuals')+'/'+x.slug+'/'+(location.protocol==='file:'?'index.html':''),pick(x.title),t('nav.library'),JSON.stringify(x.title)])
 for(const x of pubs())rows.push(['publications/'+x.id+'/'+(location.protocol==='file:'?'index.html':''),pick(x.title),x.year+' · '+(x.journalShort||x.journal),JSON.stringify([x.authors,x.doi,x.elements,x.keywords,x.tags,x.journal])])
 input.oninput=()=>{
 const tokens=input.value.toLowerCase().trim().split(/\s+/)
 list.innerHTML=rows.filter(r=>tokens.every(w=>r.slice(1).join(' ').toLowerCase().includes(w))).map(([href,name,tag])=>`<a href="${esc(href)}"><small>${esc(String(tag))}</small>${esc(name)}</a>`).join('')||`<p role="status">${empty}</p>`
 list.scrollTop=0
 }
 input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();$('a',list)?.click()}}
 list.onclick=e=>{if(e.target.closest('a'))box.close()}
 input.oninput();box.showModal();input.focus()
 }
 button.onclick=open
 D.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.code==='KeyK'&&!$('dialog[open]')){e.preventDefault();open()}})
}

  async function boot() {
    try { history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }
    const themeMeta = $('meta[name=theme-color]');
    if(themeMeta) themeMeta.content = ROOT.dataset.theme==='light'?'#FBFAF7':'#0b141e';
    state.lang = initialLang();
    ROOT.lang = state.lang === 'uz' ? 'uz-Latn' : state.lang;
    if (W.__I18N__) state.i18n = W.__I18N__;

    D.addEventListener('click', onClick);
    $$('.lang-switch__btn').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));

    if (PAGE === 'app') {
      state.data = await loadData(); initFinder();
      state.i18n = state.data.i18n || state.data.translations || state.i18n;
      applyChromeI18n();
      initNav();
      W.addEventListener('hashchange', onHashChange);
      W.addEventListener('scroll', () => { if (state.route) state.scroll.set(state.route, W.scrollY); }, { passive: true });
      renderRoute(currentRouteId(), { first: true });
      initAnalytics();
    } else {
      applyChromeI18n();
      updateStaticTitle();
      initNav();
      if (BODY.dataset.section) $$(`[data-nav-item="${BODY.dataset.section}"]`).forEach((li) => li.classList.add('is-active'));
      if (PAGE === 'book') initBook();
      else if (PAGE !== 'book-read') initReader();
      initAnalytics();
      trackPage();
    }
  }

  if (D.readyState === 'loading') D.addEventListener('DOMContentLoaded', boot); else boot();
})();
