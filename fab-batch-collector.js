/**
 * Fab Batch Collector v2.3.1 — unofficial, experimental
 * https://github.com/disini/fab-batch-collector
 * Adapted from Bathur's Fab Batch Add Enhanced:
 * https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f
 *
 * No requests to add assets are made until you explicitly start a non-dry run.
 * The internal Fab endpoints and HTML structure are undocumented and may change.
 */
(() => {
  'use strict';
  const VERSION = '2.3.1';
  const PREFIX = '[FabCollector]';
  const HISTORY_KEY = 'fab-batch-collector-v2.1-history';
  const V2_KEY = 'fab-batch-collector-v2';
  const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = (...args) => console.log(PREFIX, ...args);
  const warn = (...args) => console.warn(PREFIX, ...args);

  if (location.hostname !== 'www.fab.com') {
    console.error(PREFIX, 'Open https://www.fab.com first.');
    return;
  }
  if (window.fabCollector?.status?.().running) {
    warn('An earlier run is still active. Stop it before updating.');
    return;
  }
  // Remove our own old panel, if a prior version had one.
  document.getElementById('fab-collector-v23-panel')?.remove();
  document.getElementById('fab-collector-v231-panel')?.remove();

  const state = {
    version: VERSION, running: false, paused: false, stop: false,
    inspected: 0, accepted: 0, already: 0, skipped: 0, failed: 0,
    dryRuns: 0, lastError: null, current: null, lastRun: null
  };
  const processedThisSession = new Set();
  const seenOnPage = new Map();
  const aborts = new Set();
  const history = {};
  const diagnostics = new Map();

  function readJSON(key) {
    try {
      const v = JSON.parse(localStorage.getItem(key) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch { return {}; }
  }
  Object.assign(history, readJSON(HISTORY_KEY));
  for (const [id, old] of Object.entries(readJSON(V2_KEY))) {
    if (!history[id] && old && typeof old === 'object') {
      history[id] = { name: old.name || id, result: old.result || old.status,
        note: old.note || old.reason || '', at: old.at || old.updatedAt || '' };
    }
  }
  function persist() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); }
    catch (e) { warn('History storage failed:', e.message); }
  }
  function record(item, result, note = '', tier = null) {
    history[item.id] = { name: item.name, result, tier, note, at: new Date().toISOString() };
    persist();
  }
  function csrf() {
    const match = document.cookie.split(';').map(s => s.trim())
      .find(s => s.startsWith('fab_csrftoken='));
    return match ? decodeURIComponent(match.slice('fab_csrftoken='.length)) : null;
  }
  function collect() {
    const current = new Map();
    for (const a of document.querySelectorAll('a[href*="/listings/"]')) {
      if (!a.closest('.nTa5u2sc')) continue;
      let url;
      try { url = new URL(a.href, location.href); } catch { continue; }
      const id = url.pathname.match(/\/listings\/([a-f\d-]{36})(?:\/|$)/i)?.[1];
      if (!id || !UUID.test(id)) continue;
      const name = (a.textContent || a.getAttribute('aria-label') || id)
        .trim().replace(/\s+/g, ' ').slice(0, 120);
      current.set(id, { id, name, url: `/listings/${id}` });
      if (!seenOnPage.has(id)) seenOnPage.set(id, { id, name, url: `/listings/${id}` });
    }
    return [...current.values()];
  }
  function status() {
    collect();
    return { ...state, pageVisible: collect().length, discoveredThisSession: seenOnPage.size,
      processedThisSession: processedThisSession.size,
      savedHistory: Object.keys(history).length };
  }
  function preview() {
    const items = collect();
    console.table(items.slice(0, 30).map(x => ({ name: x.name, id: x.id,
      history: history[x.id]?.result || 'new' })));
    log('Visible:', items.length, '| observed:', seenOnPage.size,
      '| CSRF:', csrf() ? 'present' : 'missing');
    refreshPanel();
    return { count: items.length, observed: seenOnPage.size, csrfPresent: !!csrf() };
  }

  class HttpError extends Error {
    constructor(code) { super(`HTTP ${code}`); this.code = code; }
  }
  async function request(url, opts = {}) {
    const controller = new AbortController();
    aborts.add(controller);
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(url, { credentials: 'include', ...opts, signal: controller.signal });
      if ([401, 403, 429].includes(res.status)) {
        state.stop = true;
        throw new HttpError(res.status);
      }
      if (!res.ok && res.status !== 409) throw new HttpError(res.status);
      return res;
    } finally {
      clearTimeout(timeout);
      aborts.delete(controller);
    }
  }
  function listingData(html, id) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const script = doc.getElementById('js-json-data-prefetched-data');
    if (!script) throw Error('Listing prefetched JSON missing');
    const data = JSON.parse(script.textContent);
    const listings = data?.initialState?.entities?.listings;
    const listing = listings?.[id] || Object.values(listings || {})
      .find(v => v?.uid === id || v?.id === id);
    if (!listing) throw Error('Listing not found in prefetched JSON');
    return listing;
  }
  const isZero = v => typeof v === 'number' && v === 0;
  function selectStandardOffer(info, licenses, preferredTier, fallbackToPersonal) {
    const offers = Array.isArray(info?.offers) ? info.offers : [];
    const tiers = preferredTier === 'professional' && fallbackToPersonal
      ? ['professional', 'personal'] : [preferredTier];
    const reasons = [];
    for (const tier of tiers) {
      const matches = licenses.filter(l => String(l?.slug || '').toLowerCase() === tier
        && typeof l.offerId === 'string' && l.offerId.length > 0);
      if (matches.length !== 1) {
        reasons.push(`${tier}: license count ${matches.length}`);
        continue;
      }
      const found = offers.filter(o => o?.offerId === matches[0].offerId);
      if (found.length !== 1) {
        reasons.push(`${tier}: matching offer count ${found.length}`);
        continue;
      }
      const offer = found[0];
      if (!isZero(offer.price) ||
          (offer.discountedPrice != null && !isZero(offer.discountedPrice))) {
        reasons.push(`${tier}: price not confirmed free`);
        continue;
      }
      return { offer, license: matches[0], tier };
    }
    return { offer: null, reason: reasons.join(' | ') };
  }
  // Fab Standard has two paid/free tier choices (personal/professional).
  // CC-BY is a separate license with no Standard tier.
  const CC_BY = /(?:^|[^a-z])cc[-_ ]?by(?:[-_ ]?4(?:\.0)?)?(?:$|[^a-z0-9])|creative\s+commons\s*(?:attribution|\(cc[-_ ]?by\))/i;
  function ccByEvidence(listing, doc) {
    const direct = [
      listing?.licenseType, listing?.licenseTerms, listing?.licenseName,
      listing?.licenseSlug, listing?.license?.name, listing?.license?.slug,
      ...(Array.isArray(listing?.licenses) ? listing.licenses.flatMap(l => [l?.name, l?.slug]) : [])
    ].filter(v => typeof v === 'string');
    if (direct.some(x => CC_BY.test(x))) return 'listing license metadata';
    // Check a real license hyperlink, never an arbitrary description string.
    if (doc && [...doc.querySelectorAll('a[href]')].some(a => {
      let u;
      try { u = new URL(a.href, location.origin); } catch { return false; }
      return /^creativecommons\.org$/i.test(u.hostname) && /^\/licenses\/by\//i.test(u.pathname);
    })) return 'Creative Commons attribution license link';
    return null;
  }
  function classifySpecial(listing, doc) {
    return ccByEvidence(listing, doc) ? 'CC-BY' : 'unknown or non-Standard';
  }

  function isFreePrice(o) {
    return o && o.price === 0 &&
      (o.discountedPrice == null || o.discountedPrice === 0);
  }
  function selectCcByOffer(info, listing, doc, apiListing) {
    const evidence = ccByEvidence(listing, doc) || ccByEvidence(apiListing);
    if (!evidence) return { offer: null, reason: 'CC-BY not confirmed by license metadata/link' };
    const offers = Array.isArray(info?.offers) ? info.offers : [];
    const free = [...new Map(offers.filter(o =>
      isFreePrice(o) && typeof o?.offerId === 'string' && o.offerId
    ).map(o => [o.offerId, o])).values()];
    // The API license object, if present, has the strongest evidence of identity.
    const licenses = [...(Array.isArray(listing?.licenses) ? listing.licenses : []),
      ...(Array.isArray(apiListing?.licenses) ? apiListing.licenses : [])];
    const ccIds = [...new Set(licenses.filter(l =>
      CC_BY.test(`${l?.slug || ''} ${l?.name || ''}`) && typeof l.offerId === 'string'
    ).map(l => l.offerId))];
    if (ccIds.length === 1) {
      const matching = free.filter(o => o.offerId === ccIds[0]);
      if (matching.length === 1) return { offer: matching[0], tier: 'cc-by', evidence };
      return { offer: null, reason: 'CC-BY license offer not confirmed free' };
    }
    if (ccIds.length > 1) return { offer: null, reason: 'Several CC-BY license offer IDs' };
    // When Fab does not expose a license->offer mapping, only use an
    // unambiguous SINGLE free offer on an explicitly CC-BY listing.
    if (free.length === 1 && offers.length === 1)
      return { offer: free[0], tier: 'cc-by', evidence: `${evidence}; sole offer` };
    return { offer: null, reason: `CC-BY confirmed, but ${free.length}/${offers.length} offers are not unambiguous` };
  }
  async function readListingApi(id) {
    // Used only when the HTML does not provide enough CC-BY license information.
    const r = await request(`/i/listings/${id}`, {
      headers: { Accept: 'application/json' }
    });
    const j = await r.json();
    return j?.listing || j;
  }
  async function ownershipState(id) {
    // Optional pre-check to avoid resubmitting an item manually saved to My Library.
    try {
      const r = await request(`/i/users/me/listings-states?listing_ids=${encodeURIComponent(id)}`,
        { headers: { Accept: 'application/json' } });
      const json = await r.json();
      const a = Array.isArray(json) ? json : Array.isArray(json?.results) ? json.results : [];
      const entry = a.find(x => x?.uid === id || x?.listingId === id || x?.listingUid === id);
      return !!(entry?.acquired || entry?.entitlementId);
    } catch (e) {
      if (state.stop) throw e;
      // This endpoint is undocumented; failure does not authorize assuming owned.
      return false;
    }
  }
  function safeDiagnostic(item, listing, licenses, note) {
    const result = { id: item.id, name: item.name, reason: note,
      kind: classifySpecial(listing),
      listingKeys: Object.keys(listing).filter(k => /licen|offer|price|type|download/i.test(k)),
      licenseSummaries: licenses.map(l => ({
        name: typeof l?.name === 'string' ? l.name : null,
        slug: typeof l?.slug === 'string' ? l.slug : null,
        hasOfferId: typeof l?.offerId === 'string' && !!l.offerId
      })) };
    diagnostics.set(item.id, result);
    return result;
  }
  async function processItem(item, opt) {
    const [pageRes, priceRes] = await Promise.all([
      request(item.url, { headers: { Accept: 'text/html' } }),
      request(`/i/listings/${item.id}/prices-infos`, { headers: { Accept: 'application/json' } })
    ]);
    const html = await pageRes.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const listing = listingData(html, item.id);
    const licenses = Array.isArray(listing.licenses) ? listing.licenses : [];
    const priceInfo = await priceRes.json();
    let selected = selectStandardOffer(priceInfo, licenses, opt.tier, opt.fallbackToPersonal);
    let ccListing = null;
    if (!selected.offer) {
      // CC-BY is a separate Fab license, not a Personal/Professional tier.
      // Query listing metadata once if the embedded data is insufficient.
      let cc = selectCcByOffer(priceInfo, listing, doc, null);
      if (!cc.offer) {
        try { ccListing = await readListingApi(item.id); }
        catch (e) { if (state.stop) throw e; }
        cc = selectCcByOffer(priceInfo, listing, doc, ccListing);
      }
      if (cc.offer) selected = cc;
      else selected = { offer: null, reason: `${selected.reason}; ${cc.reason}` };
    }
    if (!selected.offer) {
      const diag = safeDiagnostic(item, listing, licenses,
        selected.reason || 'No safely matching free offer');
      diag.kind = classifySpecial(listing, doc) === 'CC-BY' ||
        classifySpecial(ccListing) === 'CC-BY' ? 'CC-BY' : diag.kind;
      state.skipped++;
      if (!opt.dryRun) record(item, 'skipped', `${diag.reason}; ${diag.kind}`);
      warn('Skipped (manual review):', item.name, diag.reason, `(${diag.kind})`);
      return 'skipped';
    }
    if (opt.dryRun) {
      state.dryRuns++;
      log('DRY RUN:', item.name, `=> ${selected.tier} (free; no request sent)`);
      return 'dryRun';
    }
    if (state.stop) return 'stopped';
    if (await ownershipState(item.id)) {
      state.already++;
      record(item, 'already', 'Ownership endpoint confirms acquired', selected.tier);
      log('Already in My Library:', item.name);
      return 'already';
    }
    const token = csrf();
    if (!token) { state.stop = true; throw Error('fab_csrftoken missing'); }
    const form = new FormData();
    form.append('offer_id', selected.offer.offerId);
    const res = await request(`/i/listings/${item.id}/add-to-library`, {
      method: 'POST', body: form,
      headers: { Accept: 'application/json, text/plain, */*',
        'X-CSRFToken': token, 'X-Requested-With': 'XMLHttpRequest' }
    });
    if (res.status === 409) {
      state.already++;
      record(item, 'already', 'Server reported already in library', selected.tier);
      log('Already in library:', item.name);
      return 'already';
    }
    state.accepted++;
    record(item, 'accepted', selected.tier === 'cc-by'
      ? 'HTTP success; CC-BY attribution required; confirm in My Library'
      : 'HTTP success; confirm in My Library', selected.tier);
    log('Server accepted:', item.name, `[${selected.tier}]`,
      selected.tier === 'cc-by' ? '(attribution required; verify in My Library)' : '(verify in My Library)');
    return 'accepted';
  }

  function scrollers() {
    const list = [document.scrollingElement];
    for (const e of document.querySelectorAll('main, section, div')) {
      const css = getComputedStyle(e);
      if (/(auto|scroll)/.test(css.overflowY) &&
          e.scrollHeight > e.clientHeight + 150 && e.clientHeight > 200) list.push(e);
    }
    return [...new Set(list.filter(Boolean))].sort((a,b) =>
      (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
  }
  async function scrollMore() {
    const before = seenOnPage.size;
    for (const el of scrollers().slice(0, 3)) {
      if (state.stop) break;
      el.scrollTop = el.scrollHeight;
      if (el === document.scrollingElement)
        window.scrollTo(0, document.documentElement.scrollHeight);
    }
    await sleep(2200);
    collect();
    return seenOnPage.size > before;
  }
  async function waitIfPaused() {
    while (state.paused && !state.stop) await sleep(200);
  }
  async function start({ limit = 1, delayMs = 3000, autoScroll = false,
    tier = 'professional', fallbackToPersonal = true,
    dryRun = false, retrySkipped = true, retryFailed = true } = {}) {
    if (state.running) return warn('A task is already running.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 500)
      throw Error('limit must be an integer between 1 and 500');
    if (!Number.isInteger(delayMs) || delayMs < 1500)
      throw Error('delayMs must be an integer >= 1500');
    if (!['professional','personal'].includes(tier)) throw Error('Unknown tier');
    if (typeof fallbackToPersonal !== 'boolean') throw Error('Invalid fallbackToPersonal');
    if (!dryRun && !csrf()) throw Error('Fab CSRF cookie unavailable; sign in.');
    const policy = tier === 'professional' && fallbackToPersonal
      ? 'free Professional; fallback to free Personal' : `free ${tier} only`;
    if (!confirm(`Fab Collector v${VERSION}\nUp to ${limit} assets.\nPolicy: ${policy}.\n` +
      (dryRun ? 'DRY RUN — nothing added.' : 'Real add-to-library requests WILL be sent.') +
      '\nContinue?')) return;
    Object.assign(state, { running: true, paused: false, stop: false, lastError: null });
    const stats = { inspected: 0, accepted: 0, already: 0, skipped: 0, failed: 0, dryRuns: 0 };
    const runSeen = new Set();
    let stalls = 0;
    try {
      while (!state.stop && stats.inspected < limit) {
        await waitIfPaused();
        if (state.stop) break;
        collect();
        const todo = [...seenOnPage.values()].filter(item => {
          if (runSeen.has(item.id) || processedThisSession.has(item.id)) return false;
          const previous = history[item.id]?.result;
          if (previous === 'accepted' || previous === 'already') return false;
          if (previous === 'skipped' && !retrySkipped) return false;
          if (previous === 'failed' && !retryFailed) return false;
          return true;
        });
        if (!todo.length) {
          if (!autoScroll || stalls >= 5) break;
          const grew = await scrollMore();
          stalls = grew ? 0 : stalls + 1;
          refreshPanel();
          continue;
        }
        for (const item of todo) {
          if (state.stop || stats.inspected >= limit) break;
          await waitIfPaused();
          if (state.stop) break;
          runSeen.add(item.id);
          if (!dryRun) processedThisSession.add(item.id);
          stats.inspected++; state.inspected++;
          state.current = item.name;
          try {
            const result = await processItem(item, { tier, fallbackToPersonal, dryRun });
            if (result === 'accepted') stats.accepted++;
            else if (result === 'already') stats.already++;
            else if (result === 'skipped') stats.skipped++;
            else if (result === 'dryRun') stats.dryRuns++;
          } catch (e) {
            if (state.stop && e?.name === 'AbortError') break;
            stats.failed++; state.failed++;
            state.lastError = String(e?.message || e);
            if (!dryRun) record(item, 'failed', state.lastError);
            console.error(PREFIX, item.name, state.lastError);
          }
          refreshPanel();
          if (!state.stop) await sleep(delayMs);
        }
      }
    } finally {
      state.running = false;
      state.current = null;
      state.lastRun = { ...stats, stopped: state.stop, at: new Date().toISOString() };
      refreshPanel();
      log('Finished:', state.lastRun, 'Total status:', status());
    }
    return state.lastRun;
  }
  function report() {
    const counts = {};
    for (const v of Object.values(history)) counts[v.result || 'unknown'] = (counts[v.result || 'unknown'] || 0) + 1;
    console.table(counts);
    return { counts, history: { ...history } };
  }
  function specialReport() {
    const rows = [...diagnostics.values()];
    console.table(rows.map(x => ({ name:x.name, kind:x.kind, reason:x.reason,
      licenseCount:x.licenseSummaries.length, listingKeys:x.listingKeys.join(', ') })));
    return rows;
  }
  function exportHistory() {
    const payload = { version: VERSION, exportedAt: new Date().toISOString(), history,
      diagnostics: [...diagnostics.values()] };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)],
      { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'fab-collector-v2.3.1-history.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function resetSession() {
    if (state.running) throw Error('Stop the current task first.');
    processedThisSession.clear();
    log('Session processed set cleared; persistent history kept.');
  }
  function clearSkipped() {
    if (state.running) throw Error('Stop current task first.');
    if (!confirm('Remove only skipped/failed history entries? Accepted entries are retained.')) return;
    let removed = 0;
    for (const [id, v] of Object.entries(history)) {
      if (['skipped','failed'].includes(v.result)) { delete history[id]; removed++; }
    }
    persist();
    processedThisSession.clear();
    log('Cleared skipped/failed history:', removed);
    refreshPanel();
  }

  let panel;
  function refreshPanel() {
    if (!panel?.isConnected) return;
    const counters = panel.querySelector('[data-fab-counters]');
    const current = panel.querySelector('[data-fab-current]');
    if (counters) counters.textContent = `Checked ${state.inspected} · Accepted ${state.accepted} · Skipped ${state.skipped} · Failed ${state.failed}`;
    if (current) current.textContent = state.running
      ? `${state.paused ? 'PAUSED' : 'RUNNING'}: ${state.current || 'loading'}`
      : `Idle · v${VERSION} · ${seenOnPage.size} seen`;
  }
  function showPanel() {
    if (panel?.isConnected) { panel.hidden = false; refreshPanel(); return; }
    panel = document.createElement('div');
    panel.id = 'fab-collector-v231-panel';
    panel.style.cssText = [
      'position:fixed','right:16px','bottom:16px','width:290px','max-width:calc(100vw - 32px)',
      'padding:12px','border-radius:10px','z-index:2147483646','background:#19202b',
      'color:#fff','box-shadow:0 4px 18px #0009','font:12px/1.5 system-ui,sans-serif'
    ].join(';');
    const title = document.createElement('div');
    title.textContent = `Fab Batch Collector v${VERSION}`;
    title.style.cssText = 'font-weight:700;font-size:14px;margin-bottom:6px';
    const current = document.createElement('div');
    current.dataset.fabCurrent = '';
    current.style.cssText = 'color:#b9d5fb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const count = document.createElement('div'); count.dataset.fabCounters = '';
    count.style.cssText = 'margin:5px 0 10px';
    const buttons = document.createElement('div');
    buttons.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px';
    function add(text, fn) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = text;
      b.style.cssText = 'background:#37485c;color:white;border:1px solid #758498;border-radius:5px;padding:5px 7px;cursor:pointer';
      b.onclick = () => { try { Promise.resolve(fn()).catch(e => console.error(PREFIX,e)); }
        catch(e) { console.error(PREFIX,e); } };
      buttons.appendChild(b);
    }
    add('Preview', preview);
    add('Dry run ×1', () => start({ limit:1, dryRun:true }));
    add('Claim ×1', () => start({ limit:1 }));
    add('Pause', () => { state.paused = true; refreshPanel(); });
    add('Resume', () => { state.paused = false; refreshPanel(); });
    add('Stop', () => { state.stop = true; state.paused = false; refreshPanel(); });
    add('Export', exportHistory);
    add('Hide', () => { panel.hidden = true; });
    panel.append(title, current, count, buttons);
    document.body.appendChild(panel);
    refreshPanel();
  }
  function hidePanel() { if (panel) panel.hidden = true; }
  window.fabCollector = {
    version: VERSION, preview, start, status, report, specialReport,
    exportHistory, history: () => ({...history}), diagnostics: () => [...diagnostics.values()],
    resetSession, clearSkipped, showPanel, hidePanel,
    pause() { state.paused = true; log('Paused; current request may finish'); refreshPanel(); },
    resume() { state.paused = false; log('Resumed'); refreshPanel(); },
    stop() { state.stop = true; state.paused = false; log('Stop requested'); refreshPanel(); }
  };
  log(`v${VERSION} loaded. Preview first; dry run before claiming. showPanel() for controls.`);
  // Make panel opt-in: no automatic UI modifications beyond exposing API.
})();
