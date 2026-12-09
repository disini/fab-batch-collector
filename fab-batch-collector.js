/**
 * Fab Batch Collector v2.2.0 (experimental, unofficial)
 * Based on Bathur's Fab Batch Add Enhanced:
 * https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f
 *
 * Default: prefer free Professional; fall back to free Personal.
 * No automatic claims when this file is loaded.
 */
(() => {
  'use strict';
  if (location.hostname !== 'www.fab.com') throw Error('Open www.fab.com first');
  if (window.fabCollector?.status?.().running) throw Error('Stop the existing task first');

  const VERSION = '2.2.0';
  const KEY = 'fab-batch-collector-v2.1-history'; // keep v2.1 history
  const OLD_KEY = 'fab-batch-collector-v2';
  const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const log = (...args) => console.log('[FabCollector]', ...args);
  const warn = (...args) => console.warn('[FabCollector]', ...args);
  const state = { version: VERSION, running: false, paused: false, stop: false,
    inspected: 0, added: 0, already: 0, skipped: 0, failed: 0, dryRuns: 0, lastError: null };
  const processed = new Set();
  let history = {};

  function readJSON(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }
  history = readJSON(KEY);
  // Import earlier v2 entries only when there is no newer entry for that listing.
  for (const [id, old] of Object.entries(readJSON(OLD_KEY))) {
    if (!history[id] && old && typeof old === 'object') {
      history[id] = { result: old.status, name: old.name || id,
        note: old.reason || '', at: old.updatedAt || '' };
    }
  }
  function save(id, result, name, note = '') {
    history[id] = { result, name, note, at: new Date().toISOString() };
    try { localStorage.setItem(KEY, JSON.stringify(history)); }
    catch (e) { warn('Could not save local history:', e.message); }
  }
  function csrf() {
    const prefix = 'fab_csrftoken=';
    const entry = document.cookie.split(';').map(x => x.trim()).find(x => x.startsWith(prefix));
    return entry ? decodeURIComponent(entry.slice(prefix.length)) : null;
  }
  function collect() {
    const unique = new Map();
    for (const anchor of document.querySelectorAll('a[href*="/listings/"]')) {
      if (!anchor.closest('.nTa5u2sc')) continue;
      let url;
      try { url = new URL(anchor.href, location.href); } catch { continue; }
      const id = url.pathname.match(/\/listings\/([a-f\d-]{36})(?:\/|$)/i)?.[1];
      if (!id || !UUID.test(id)) continue;
      const name = (anchor.textContent || anchor.getAttribute('aria-label') || id)
        .trim().replace(/\s+/g, ' ').slice(0, 100);
      unique.set(id, { id, name });
    }
    return [...unique.values()];
  }
  function status() {
    return { ...state, discovered: collect().length, sessionProcessed: processed.size,
      savedHistory: Object.keys(history).length };
  }
  function preview() {
    const assets = collect();
    console.table(assets.slice(0, 30).map(x => ({
      name: x.name, id: x.id, history: history[x.id]?.result || 'new'
    })));
    log('Discovered:', assets.length, '| CSRF cookie:', csrf() ? 'present' : 'missing');
    return { count: assets.length, csrfPresent: !!csrf() };
  }
  class HttpError extends Error {
    constructor(status) { super(`HTTP ${status}`); this.status = status; }
  }
  async function request(url, opts = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(url, { credentials: 'include', ...opts, signal: controller.signal });
      if ([401, 403, 429].includes(response.status)) {
        state.stop = true;
        throw new HttpError(response.status);
      }
      if (!response.ok && response.status !== 409) throw new HttpError(response.status);
      return response;
    } finally { clearTimeout(timer); }
  }
  function extractLicenses(html, id) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const el = doc.getElementById('js-json-data-prefetched-data');
    if (!el) throw Error('Listing prefetched JSON missing');
    const data = JSON.parse(el.textContent);
    const listings = data?.initialState?.entities?.listings;
    const listing = listings?.[id] || Object.values(listings || {})
      .find(x => x?.uid === id || x?.id === id);
    if (!Array.isArray(listing?.licenses)) throw Error('Listing licenses missing');
    return listing.licenses;
  }
  function isZero(value) { return typeof value === 'number' && value === 0; }
  function findFreeOffer(info, licenses, tier) {
    const licensesForTier = licenses.filter(l =>
      String(l?.slug || '').toLowerCase() === tier &&
      typeof l?.offerId === 'string' && l.offerId.length > 0
    );
    if (licensesForTier.length !== 1) {
      return { reason: `${tier}: license count ${licensesForTier.length}` };
    }
    const offers = Array.isArray(info?.offers) ? info.offers : [];
    const matched = offers.filter(o => o?.offerId === licensesForTier[0].offerId);
    if (matched.length !== 1) {
      return { reason: `${tier}: matching offer count ${matched.length}` };
    }
    const offer = matched[0];
    // Conservative: both original and discounted prices, when present, must be zero.
    // Never treat a missing, unknown, or paid price as free.
    const priceFree = isZero(offer.price);
    const discountedFree = offer.discountedPrice == null || isZero(offer.discountedPrice);
    if (!priceFree || !discountedFree) return { reason: `${tier}: not confirmed free` };
    return { offer, license: licensesForTier[0], tier };
  }
  function selectOffer(info, licenses, preferredTier, fallbackToPersonal) {
    const priority = preferredTier === 'professional' && fallbackToPersonal
      ? ['professional', 'personal'] : [preferredTier];
    const reasons = [];
    for (const tier of priority) {
      const result = findFreeOffer(info, licenses, tier);
      if (result.offer) return { ...result, reason: `Free ${tier} license` };
      reasons.push(result.reason);
    }
    return { reason: reasons.join(' | ') };
  }
  async function processItem(item, options) {
    const [page, price] = await Promise.all([
      request(`/listings/${item.id}`, { headers: { Accept: 'text/html' } }),
      request(`/i/listings/${item.id}/prices-infos`, { headers: { Accept: 'application/json' } })
    ]);
    const licenses = extractLicenses(await page.text(), item.id);
    const selection = selectOffer(await price.json(), licenses,
      options.tier, options.fallbackToPersonal);
    if (!selection.offer) {
      state.skipped++;
      if (!options.dryRun) save(item.id, 'skipped', item.name, selection.reason);
      warn('Skipped:', item.name, selection.reason);
      return;
    }
    if (options.dryRun) {
      state.dryRuns++;
      log('DRY RUN:', item.name, '=>', selection.tier, '(free; no claim sent)');
      return;
    }
    const token = csrf();
    if (!token) { state.stop = true; throw Error('CSRF cookie missing'); }
    const form = new FormData();
    form.append('offer_id', selection.offer.offerId);
    const response = await request(`/i/listings/${item.id}/add-to-library`, {
      method: 'POST',
      headers: { Accept: 'application/json, text/plain, */*',
        'X-CSRFToken': token, 'X-Requested-With': 'XMLHttpRequest' },
      body: form
    });
    if (response.status === 409) {
      state.already++;
      save(item.id, 'already', item.name, selection.tier);
      log('Already in library:', item.name);
      return;
    }
    state.added++;
    save(item.id, 'accepted', item.name, selection.tier);
    log('Server accepted:', item.name, `[${selection.tier}]`, '(verify in My Library)');
  }
  function scrollContainer() {
    const candidates = [document.scrollingElement];
    for (const el of document.querySelectorAll('main, section, div')) {
      const css = getComputedStyle(el);
      if (/(auto|scroll)/.test(css.overflowY) &&
          el.scrollHeight > el.clientHeight + 150 && el.clientHeight > 200) {
        candidates.push(el);
      }
    }
    return candidates.filter(Boolean).sort((a, b) =>
      (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0]
      || document.scrollingElement;
  }
  async function scrollMore() {
    const element = scrollContainer();
    const before = collect().length;
    element.scrollTop = element.scrollHeight;
    if (element === document.scrollingElement)
      window.scrollTo(0, document.documentElement.scrollHeight);
    await sleep(2500);
    return collect().length > before;
  }
  async function start({ limit = 1, delayMs = 2500, autoScroll = false,
    tier = 'professional', fallbackToPersonal = true, dryRun = false,
    retrySkipped = true } = {}) {
    if (state.running) return warn('Task already running');
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw Error('limit must be an integer from 1 to 500');
    if (!Number.isInteger(delayMs) || delayMs < 1500)
      throw Error('delayMs must be >= 1500');
    if (!['professional', 'personal'].includes(tier))
      throw Error('tier must be professional or personal');
    if (typeof fallbackToPersonal !== 'boolean')
      throw Error('fallbackToPersonal must be true or false');
    if (!dryRun && !csrf()) throw Error('Sign in to Fab; CSRF cookie missing');
    const policy = tier === 'professional' && fallbackToPersonal
      ? 'free Professional first, then free Personal'
      : `free ${tier} only`;
    if (!confirm(`Fab Collector ${VERSION}: process up to ${limit} listings.\n` +
      `License policy: ${policy}.\n` +
      (dryRun ? 'DRY RUN: no library additions.' : 'This WILL submit add-to-library requests.') +
      '\nContinue?')) return;
    Object.assign(state, { running: true, paused: false, stop: false, lastError: null });
    const runProcessed = new Set();
    let inspectedInRun = 0, noNewScrolls = 0;
    try {
      while (!state.stop && inspectedInRun < limit) {
        const candidates = collect().filter(item => {
          if (processed.has(item.id) || runProcessed.has(item.id)) return false;
          const previous = history[item.id]?.result;
          if (previous === 'accepted' || previous === 'already') return false;
          if (previous === 'skipped' && !retrySkipped) return false;
          return true;
        });
        if (!candidates.length) {
          if (!autoScroll || noNewScrolls >= 3) break;
          const didGrow = await scrollMore();
          noNewScrolls = didGrow ? 0 : noNewScrolls + 1;
          continue;
        }
        for (const item of candidates) {
          if (state.stop || inspectedInRun >= limit) break;
          while (state.paused && !state.stop) await sleep(250);
          if (state.stop) break;
          runProcessed.add(item.id);
          if (!dryRun) processed.add(item.id);
          inspectedInRun++;
          state.inspected++;
          try { await processItem(item, { tier, fallbackToPersonal, dryRun }); }
          catch (e) {
            state.failed++;
            state.lastError = String(e.message || e);
            if (!dryRun) save(item.id, 'failed', item.name, state.lastError);
            console.error('[FabCollector]', item.name, state.lastError);
          }
          if (!state.stop) await sleep(delayMs);
        }
      }
    } finally {
      state.running = false;
      log('Finished:', { inspectedInRun, ...status() });
    }
  }
  function report() {
    const counts = {};
    for (const value of Object.values(history)) {
      counts[value.result] = (counts[value.result] || 0) + 1;
    }
    console.table(counts);
    return { counts, history: { ...history } };
  }
  function resetSession() {
    if (state.running) throw Error('Stop current task first');
    processed.clear();
    log('Session queue reset; persistent library history retained');
  }
  function exportHistory() {
    const data = JSON.stringify({ version: VERSION, exportedAt: new Date().toISOString(), history }, null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fab-collector-history.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  window.fabCollector = {
    version: VERSION, preview, start, status, report, exportHistory,
    history: () => ({ ...history }), resetSession,
    pause() { state.paused = true; log('Paused (current request can finish)'); },
    resume() { state.paused = false; log('Resumed'); },
    stop() { state.stop = true; state.paused = false; log('Stop requested'); }
  };
  log(`v${VERSION} loaded. Use preview(); then start({limit:1,dryRun:true}).`);
})();
