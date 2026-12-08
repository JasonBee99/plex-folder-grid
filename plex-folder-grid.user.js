// ==UserScript==
// @name         Plex Folder Grid
// @namespace    plex-folder-grid
// @version      0.3.0
// @description  Adds a poster grid to the Folders view of a library in Plex Web.
// @match        https://app.plex.tv/*
// @match        *://*/web/index.html*
// @run-at       document-idle
// @downloadURL  https://raw.githubusercontent.com/JasonBee99/plex-folder-grid/main/plex-folder-grid.user.js
// @updateURL    https://raw.githubusercontent.com/JasonBee99/plex-folder-grid/main/plex-folder-grid.user.js
// @homepageURL  https://github.com/JasonBee99/plex-folder-grid
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Plex Web class names end in a build hash (ListRow-row-oh5MTV), so match on the stable prefix.
  const SEL_LIST = '[class*="DirectoryListPageContent-listContainer"]';
  const SEL_TOOLBAR = '[class*="DirectoryListToolbar-pageHeader"]';

  // Lets a newer copy of the script take over from a running one without a page reload.
  if (typeof window.__pfgStop === 'function') window.__pfgStop();

  const PREF_ON = 'pfg.enabled'; // from 0.1/0.2, where the only choice was grid or list
  const PREF_VIEW = 'pfg.view';
  const VIEWS = [['grid', 'Grid'], ['details', 'Details'], ['list', 'List']];
  const PREF_SIZE = 'pfg.size';
  const WIDE_TYPES = new Set(['episode', 'clip', 'photo']);
  const SQUARE_TYPES = new Set(['artist', 'album', 'track']);

  const state = {
    // grid: posters only. details: poster plus description. list: Plex's own list.
    view: localStorage.getItem(PREF_VIEW) || (localStorage.getItem(PREF_ON) === '0' ? 'list' : 'grid'),
    size: Number(localStorage.getItem(PREF_SIZE)) || 150,
    mountedFor: null, // "machineId/sectionId" the grid is currently showing
    trail: [], // [{title, key}] from the library root to the open folder
    loadId: 0,
  };
  const servers = new Map(); // machineId -> Promise<{base, token}>

  // ---------- where are we ----------

  function currentLibrary() {
    const m = location.hash.match(/^#!\/media\/([^/]+)\/com\.plexapp\.plugins\.library\?(.*)$/);
    if (!m) return null;
    const source = new URLSearchParams(m[2]).get('source');
    return source && /^\d+$/.test(source) ? { machineId: m[1], sectionId: source } : null;
  }

  // ---------- talking to the Plex server ----------

  async function reachable(base, token) {
    try {
      const r = await fetch(`${base}/identity?X-Plex-Token=${encodeURIComponent(token)}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(4000),
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  // Plex Web already loads posters straight from the server; reuse that address and token.
  function serverFromPage() {
    for (const img of document.querySelectorAll('img[src*="X-Plex-Token="]')) {
      try {
        const u = new URL(img.src);
        const token = u.searchParams.get('X-Plex-Token');
        if (token && u.pathname.startsWith('/photo/')) return { base: u.origin, token };
      } catch { /* not a usable URL */ }
    }
    return null;
  }

  async function serverFromAccount(machineId) {
    const accountToken = localStorage.getItem('myPlexAccessToken');
    if (!accountToken) return null;
    const r = await fetch('https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1', {
      headers: {
        Accept: 'application/json',
        'X-Plex-Token': accountToken,
        'X-Plex-Client-Identifier': localStorage.getItem('clientID') || 'plex-folder-grid',
      },
    });
    if (!r.ok) return null;
    const device = (await r.json()).find((d) => d.clientIdentifier === machineId);
    if (!device) return null;
    const secure = location.protocol === 'https:';
    const connections = (device.connections || [])
      .filter((c) => !secure || c.protocol === 'https')
      .sort((a, b) => Number(a.relay) - Number(b.relay) || Number(b.local) - Number(a.local));
    for (const c of connections) {
      if (await reachable(c.uri, device.accessToken)) return { base: c.uri, token: device.accessToken };
    }
    return null;
  }

  function getServer(machineId) {
    if (!servers.has(machineId)) {
      const p = (async () => {
        const fromPage = serverFromPage();
        if (fromPage && (await reachable(fromPage.base, fromPage.token))) return fromPage;
        const fromAccount = await serverFromAccount(machineId);
        if (fromAccount) return fromAccount;
        throw new Error('Could not reach the Plex server.');
      })();
      p.catch(() => servers.delete(machineId));
      servers.set(machineId, p);
    }
    return servers.get(machineId);
  }

  async function fetchFolder(server, key) {
    const sep = key.includes('?') ? '&' : '?';
    const r = await fetch(`${server.base}${key}${sep}X-Plex-Token=${encodeURIComponent(server.token)}`, {
      headers: { Accept: 'application/json' },
    });
    if (!r.ok) throw new Error(`Plex server answered ${r.status}.`);
    return (await r.json()).MediaContainer.Metadata || [];
  }

  // First few entries of a folder: enough to find posters for its tile.
  async function peekFolder(server, key, size) {
    const sep = key.includes('?') ? '&' : '?';
    const r = await fetch(
      `${server.base}${key}${sep}X-Plex-Container-Start=0&X-Plex-Container-Size=${size}&X-Plex-Token=${encodeURIComponent(server.token)}`,
      { headers: { Accept: 'application/json' } },
    );
    if (!r.ok) return { items: [], total: null };
    const mc = (await r.json()).MediaContainer;
    return { items: (mc.Metadata || []).slice(0, size), total: mc.totalSize ?? null };
  }

  function posterOf(item) {
    return item.grandparentThumb || item.parentThumb || item.thumb || null;
  }

  const firstPosters = new Map(); // folder key -> Promise<thumb path or null>

  // One poster standing for a subfolder: the first thing inside it, looking a couple of levels down.
  function firstPoster(server, key, depth = 0) {
    if (!firstPosters.has(key)) {
      firstPosters.set(key, (async () => {
        const { items } = await peekFolder(server, key, 6);
        const media = items.find((i) => !isFolder(i) && posterOf(i));
        if (media) return posterOf(media);
        const sub = items.find(isFolder);
        return sub && depth < 2 ? firstPoster(server, sub.key, depth + 1) : null;
      })().catch(() => null));
    }
    return firstPosters.get(key);
  }

  const folderPreviews = new Map(); // folder key -> Promise<{thumbs, total}>

  // A folder has no artwork of its own, so its tile shows up to nine different posters from inside it.
  function folderPreview(server, key) {
    if (!folderPreviews.has(key)) {
      folderPreviews.set(key, (async () => {
        const { items, total } = await peekFolder(server, key, 14);
        const found = await Promise.all(items.map((i) => (isFolder(i) ? firstPoster(server, i.key) : posterOf(i))));
        return { thumbs: [...new Set(found.filter(Boolean))].slice(0, 9), total };
      })().catch(() => ({ thumbs: [], total: null })));
    }
    return folderPreviews.get(key);
  }

  function thumbUrl(server, thumb, wide, small) {
    const size = wide ? 'width=480&height=270' : small ? 'width=150&height=225' : 'width=300&height=450';
    return `${server.base}/photo/:/transcode?${size}&minSize=1&upscale=1&url=${encodeURIComponent(thumb)}&X-Plex-Token=${encodeURIComponent(server.token)}`;
  }

  // Only look inside folders whose tiles are actually scrolled into view.
  const artObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      artObserver.unobserve(entry.target);
      const tile = entry.target;
      const { server, key, label } = tile.pfg;
      folderPreview(server, key).then(({ thumbs, total }) => {
        if (!tile.isConnected) return;
        if (total != null) label.textContent = `Folder · ${total} ${total === 1 ? 'item' : 'items'}`;
        if (!thumbs.length) return;
        // 9 or more posters fill a 3x3 block, 2 to 8 a 2x2 block, a single one the whole tile.
        const side = thumbs.length >= 9 ? 3 : thumbs.length >= 2 ? 2 : 1;
        const collage = el('div', { className: 'pfg-collage' });
        collage.style.setProperty('--pfg-side', side);
        for (const thumb of thumbs.slice(0, side * side)) {
          collage.append(el('img', { loading: 'lazy', alt: '', src: thumbUrl(server, thumb, false, side > 1) }));
        }
        tile.classList.add('pfg-has-art');
        tile.prepend(collage);
      });
    }
  }, { rootMargin: '300px' });

  // ---------- drawing ----------

  const CSS = `
    #pfg-root { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 0 40px 40px; }
    body.pfg-on ${SEL_LIST} { display: none !important; }
    #pfg-crumbs { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 4px 0 16px; font-size: 14px; color: hsla(0,0%,100%,.6); }
    #pfg-crumbs a { color: inherit; cursor: pointer; text-decoration: none; }
    #pfg-crumbs a:hover, #pfg-crumbs .pfg-here { color: #fff; }
    #pfg-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(var(--pfg-size, 150px), 1fr)); gap: 24px 20px; }
    .pfg-card { color: #fff; text-decoration: none; min-width: 0; cursor: pointer; }
    .pfg-art { position: relative; border-radius: 4px; overflow: hidden; background: hsla(0,0%,100%,.08); aspect-ratio: var(--pfg-aspect, 2 / 3); box-shadow: 0 0 0 2px transparent; transition: box-shadow .1s; }
    .pfg-card:hover .pfg-art, .pfg-card:focus-visible .pfg-art { box-shadow: 0 0 0 2px #e5a00d; }
    .pfg-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .pfg-art svg { position: absolute; inset: 0; margin: auto; width: 45%; height: 45%; color: #e5a00d; opacity: .85; }
    .pfg-art.pfg-has-art svg { inset: auto 6px 6px auto; margin: 0; width: 34px; height: 34px; padding: 6px; box-sizing: border-box; border-radius: 50%; background: rgba(0,0,0,.8); opacity: 1; }
    /* Dim folder collages by 30%, darkening a further 10% towards the edges, so they read as folders. */
    .pfg-collage::after { content: ''; position: absolute; inset: 0; pointer-events: none; background: radial-gradient(ellipse at center, rgba(0,0,0,.3) 50%, rgba(0,0,0,.4) 100%); }
    .pfg-collage { position: absolute; inset: 0; display: grid; gap: 2px; grid-template: repeat(var(--pfg-side), minmax(0, 1fr)) / repeat(var(--pfg-side), minmax(0, 1fr)); }
    .pfg-watched { position: absolute; top: 0; right: 0; padding: 2px 6px; background: rgba(0,0,0,.65); color: #e5a00d; font-size: 12px; border-bottom-left-radius: 4px; }
    .pfg-title, .pfg-sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; }
    .pfg-title { margin-top: 8px; font-weight: 600; }
    .pfg-sub { color: hsla(0,0%,100%,.6); }
    .pfg-text { min-width: 0; }
    .pfg-summary, .pfg-extra { display: none; }
    #pfg-grid.pfg-details { grid-template-columns: repeat(auto-fill, minmax(calc(var(--pfg-size, 150px) * 2.6), 1fr)); }
    .pfg-details .pfg-card { display: flex; gap: 14px; align-items: flex-start; }
    .pfg-details .pfg-art { flex: none; width: calc(var(--pfg-size, 150px) * .8); }
    .pfg-details .pfg-text { flex: 1; }
    .pfg-details .pfg-title { margin-top: 0; font-size: 15px; white-space: normal; }
    .pfg-details .pfg-extra { display: inline; }
    .pfg-details .pfg-summary { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden; margin-top: 8px; font-size: 13px; line-height: 1.45; color: hsla(0,0%,100%,.75); }
    .pfg-note { padding: 40px 0; color: hsla(0,0%,100%,.6); font-size: 14px; }
    #pfg-controls { display: flex; flex: none; align-items: center; gap: 12px; margin-left: auto; padding-right: 40px; white-space: nowrap; }
    #pfg-controls button { background: none; border: 1px solid hsla(0,0%,100%,.3); border-radius: 4px; color: #fff; font: inherit; font-size: 13px; padding: 4px 10px; cursor: pointer; }
    #pfg-controls button:hover { border-color: #e5a00d; color: #e5a00d; }
    .pfg-views { display: flex; }
    .pfg-views button { border-radius: 0; margin-left: -1px; }
    .pfg-views button:first-child { border-radius: 4px 0 0 4px; margin-left: 0; }
    .pfg-views button:last-child { border-radius: 0 4px 4px 0; }
    #pfg-controls button.pfg-active { background: #e5a00d; border-color: #e5a00d; color: #1f1f1f; }
    #pfg-controls input { width: 110px; accent-color: #e5a00d; }
    body:not(.pfg-on) #pfg-controls input { display: none; }
    /* Plex's own folder menu and item count describe the hidden list, not the grid. */
    body.pfg-on ${SEL_TOOLBAR} > :not(#pfg-controls) { visibility: hidden; }
    #pfg-count { margin-left: auto; }
  `;

  const FOLDER_ICON =
    '<svg viewBox="0 0 48 48" fill="currentColor" aria-hidden="true"><path d="M6 10a3 3 0 0 1 3-3h10.2a3 3 0 0 1 2.1.9L24.5 11H39a3 3 0 0 1 3 3v22a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3V10Z"/></svg>';

  function el(tag, props, children) {
    const node = Object.assign(document.createElement(tag), props || {});
    for (const child of children || []) node.append(child);
    return node;
  }

  function isFolder(item) {
    return !item.ratingKey && typeof item.key === 'string' && item.key.includes('/folder');
  }

  function subtitle(item) {
    if (item.type === 'episode') {
      const code = item.parentIndex != null && item.index != null ? `S${item.parentIndex} · E${item.index}` : '';
      return [item.grandparentTitle, code].filter(Boolean).join(' · ');
    }
    if (item.type === 'track' || item.type === 'album') return item.parentTitle || item.grandparentTitle || '';
    return item.year ? String(item.year) : '';
  }

  function runtime(item) {
    const minutes = Math.round((item.duration || 0) / 60000);
    if (!minutes) return '';
    return minutes >= 60 ? `${Math.floor(minutes / 60)}hr ${minutes % 60}min` : `${minutes}min`;
  }

  // Title, a subtitle line and (shown in Details view only) the running time and description.
  function textBlock(item, subLine) {
    return el('div', { className: 'pfg-text' }, [
      el('div', { className: 'pfg-title', textContent: item.title }),
      subLine,
      el('div', { className: 'pfg-summary', textContent: item.summary || '' }),
    ]);
  }

  function card(item, lib, server) {
    if (isFolder(item)) {
      const folderTile = el('div', { className: 'pfg-art', innerHTML: FOLDER_ICON });
      const label = el('div', { className: 'pfg-sub', textContent: 'Folder' });
      folderTile.pfg = { server, key: item.key, label };
      artObserver.observe(folderTile);
      const a = el('a', { className: 'pfg-card', title: item.title, tabIndex: 0 }, [folderTile, textBlock(item, label)]);
      const open = () => openFolder([...state.trail, { title: item.title, key: item.key }]);
      a.addEventListener('click', open);
      a.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      return a;
    }
    const art = el('div', { className: 'pfg-art' });
    const thumb = item.thumb || item.parentThumb || item.grandparentThumb;
    if (thumb) {
      art.append(el('img', { loading: 'lazy', alt: '', src: thumbUrl(server, thumb, WIDE_TYPES.has(item.type)) }));
    }
    const sub = subtitle(item);
    const time = runtime(item);
    const subLine = el('div', { className: 'pfg-sub' }, [
      sub,
      el('span', { className: 'pfg-extra', textContent: time ? `${sub ? ' · ' : ''}${time}` : '' }),
    ]);
    if (item.viewCount > 0) art.append(el('span', { className: 'pfg-watched', textContent: '✓', title: 'Watched' }));
    return el('a', {
      className: 'pfg-card',
      title: item.title,
      href: `#!/server/${lib.machineId}/details?key=${encodeURIComponent(`/library/metadata/${item.ratingKey}`)}`,
    }, [art, textBlock(item, subLine)]);
  }

  function drawCrumbs(lib) {
    const crumbs = document.getElementById('pfg-crumbs');
    if (!crumbs) return;
    crumbs.replaceChildren();
    const steps = [{ title: 'All folders', key: null }, ...state.trail];
    steps.forEach((step, i) => {
      if (i) crumbs.append('›');
      const last = i === steps.length - 1;
      const a = el('a', { textContent: step.title, className: last ? 'pfg-here' : '' });
      if (!last) a.addEventListener('click', () => openFolder(state.trail.slice(0, i)));
      crumbs.append(a);
    });
    crumbs.append(el('span', { id: 'pfg-count' }));
    localStorage.setItem(`pfg.trail.${lib.machineId}.${lib.sectionId}`, JSON.stringify(state.trail));
  }

  async function openFolder(trail, scrollTo = 0) {
    const lib = currentLibrary();
    const grid = document.getElementById('pfg-grid');
    if (!lib || !grid) return;
    state.trail = trail;
    drawCrumbs(lib);
    const loadId = ++state.loadId;
    grid.replaceChildren(el('div', { className: 'pfg-note', textContent: 'Loading…' }));
    try {
      const server = await getServer(lib.machineId);
      const key = trail.length ? trail[trail.length - 1].key : `/library/sections/${lib.sectionId}/folder`;
      const items = await fetchFolder(server, key);
      if (loadId !== state.loadId) return; // a newer folder was opened meanwhile
      const firstMedia = items.find((i) => !isFolder(i));
      const type = firstMedia && firstMedia.type;
      grid.style.setProperty('--pfg-aspect', WIDE_TYPES.has(type) ? '16 / 9' : SQUARE_TYPES.has(type) ? '1 / 1' : '2 / 3');
      grid.replaceChildren(...(items.length
        ? items.map((item) => card(item, lib, server))
        : [el('div', { className: 'pfg-note', textContent: 'This folder is empty.' })]));
      const count = document.getElementById('pfg-count');
      if (count) count.textContent = `${items.length} ${items.length === 1 ? 'item' : 'items'}`;
      document.getElementById('pfg-root').scrollTop = scrollTo;
    } catch (err) {
      if (loadId !== state.loadId) return;
      grid.replaceChildren(el('div', { className: 'pfg-note', textContent: `Folder grid could not load: ${err.message} Choose List to use the normal Plex view.` }));
    }
  }

  // ---------- mounting into the page ----------

  function applySize() {
    const root = document.getElementById('pfg-root');
    if (root) root.style.setProperty('--pfg-size', `${state.size}px`);
  }

  function ensureControls() {
    const toolbar = document.querySelector(SEL_TOOLBAR);
    if (!toolbar || document.getElementById('pfg-controls')) return;
    const buttons = VIEWS.map(([view, label]) => {
      const button = el('button', { type: 'button', textContent: label });
      button.dataset.view = view;
      button.addEventListener('click', () => {
        state.view = view;
        localStorage.setItem(PREF_VIEW, view);
        sync();
      });
      return button;
    });
    const slider = el('input', { type: 'range', min: 100, max: 260, step: 10, value: state.size, title: 'Poster size' });
    slider.addEventListener('input', () => {
      state.size = Number(slider.value);
      localStorage.setItem(PREF_SIZE, String(state.size));
      applySize();
    });
    toolbar.append(el('div', { id: 'pfg-controls' }, [slider, el('div', { className: 'pfg-views' }, buttons)]));
  }

  function markView() {
    for (const button of document.querySelectorAll('#pfg-controls button')) {
      button.classList.toggle('pfg-active', button.dataset.view === state.view);
    }
    const grid = document.getElementById('pfg-grid');
    if (grid) grid.classList.toggle('pfg-details', state.view === 'details');
  }

  function unmount() {
    document.body.classList.remove('pfg-on');
    const root = document.getElementById('pfg-root');
    if (root) root.remove();
    state.mountedFor = null;
  }

  function sync() {
    if (stopped) return;
    const lib = currentLibrary();
    const list = document.querySelector(SEL_LIST);
    if (!lib || !list) {
      unmount();
      return;
    }
    ensureControls();
    markView();
    if (state.view === 'list') {
      unmount();
      return;
    }
    const id = `${lib.machineId}/${lib.sectionId}`;
    if (state.mountedFor === id && document.getElementById('pfg-root')) return;
    unmount();
    document.body.classList.add('pfg-on');
    const root = el('div', { id: 'pfg-root' }, [el('div', { id: 'pfg-crumbs' }), el('div', { id: 'pfg-grid' })]);
    // Remember how far down the grid was, so coming back from a details page lands in the same spot.
    const scrollKey = `pfg.scroll.${lib.machineId}.${lib.sectionId}`;
    root.addEventListener('scroll', () => {
      sessionStorage.setItem(scrollKey, JSON.stringify({ depth: state.trail.length, top: root.scrollTop }));
    }, { passive: true });
    list.after(root);
    applySize();
    markView();
    state.mountedFor = id;
    let trail = [];
    try {
      trail = JSON.parse(localStorage.getItem(`pfg.trail.${lib.machineId}.${lib.sectionId}`)) || [];
    } catch { /* start at the root */ }
    let scroll = null;
    try {
      scroll = JSON.parse(sessionStorage.getItem(scrollKey));
    } catch { /* start at the top */ }
    openFolder(trail, scroll && scroll.depth === trail.length ? scroll.top : 0);
  }

  const style = el('style', { textContent: CSS });
  document.head.append(style);
  let stopped = false;
  let queued = false;
  const queueSync = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; sync(); });
  };
  const pageObserver = new MutationObserver(queueSync);
  pageObserver.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('hashchange', queueSync);
  window.__pfgStop = () => {
    stopped = true;
    pageObserver.disconnect();
    window.removeEventListener('hashchange', queueSync);
    unmount();
    const controls = document.getElementById('pfg-controls');
    if (controls) controls.remove();
    style.remove();
  };
  sync();
})();
