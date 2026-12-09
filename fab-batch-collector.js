/**
 * Fab Batch Collector v2.6.0 — unofficial, experimental
 * https://github.com/disini/fab-batch-collector
 * Adapted from Bathur's Fab Batch Add Enhanced:
 * https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f
 *
 * No requests to add assets are made until you explicitly start a non-dry run.
 * The internal Fab endpoints and HTML structure are undocumented and may change.
 */
(() => {
  'use strict';
  const VERSION = '2.6.0';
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
  document.getElementById('fab-collector-v24-panel')?.remove();
  document.getElementById('fab-collector-v25-panel')?.remove();
  document.getElementById('fab-collector-v26-panel')?.remove();
  if (typeof window.fabCollector?.dispose === 'function') window.fabCollector.dispose();

  const state = {
    version: VERSION, running: false, paused: false, stop: false,
    inspected: 0, accepted: 0, already: 0, skipped: 0, failed: 0,
    dryRuns: 0, lastError: null, current: null, lastRun: null,
    batchLimit: 0, batchInspected: 0,
    connection: 'online', getRetries: 0, recoveryChecks: 0,
    connectionInterruptions: 0, recoveries: 0, uncertain: 0,
    nextCheckAt: null, lastNetworkIssue: null, pendingNetworkResource: null,
    licenseCounts: { professional: 0, personal: 0, 'cc-by': 0 },
    bundlesCarted: 0, bundlesVerified: 0, bundlesSkipped: 0, bundleNeedsReview: 0,
    cartStatus: 'not-checked', lastCartCheck: null
  };
  const processedThisSession = new Set();
  const seenOnPage = new Map();
  const seenBundles = new Map(); // Bundles have a different purchase/claim flow. Never use listing POST for them.
  const aborts = new Set();
  const history = {};
  const diagnostics = new Map();
  const NETWORK = { getRetries: 2, getDelayMs: [1500, 4000], probeMs: 30000, requestTimeoutMs: 30000 };
  const MIN_BATCH = 1;
  const MAX_BATCH = 99999;
  const MAX_BUNDLES_IN_CART = 40; // Keep the Fab cart small; check out before collecting more.
  const bundleCartedInSession = new Map();
  let forceCheck = false;
  let panel;
  const onlineListener = () => {
    forceCheck = true;
    if (state.connection === 'offline') log('Browser online signal received; verifying Fab with a GET.');
  };
  window.addEventListener('online', onlineListener);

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
  function record(item, result, note = '', tier = null, attribution = {}) {
    // Existing records are updated only when a new result has been received.
    // No credentials, cookies, or offer IDs are stored.
    const key = item.kind === 'bundle' ? `bundle:${item.id}` : item.id;
    history[key] = {
      kind: item.kind || 'listing', name: item.name, result, tier, note,
      url: item.kind === 'bundle' ? `https://www.fab.com/bundles/${item.id}` : `https://www.fab.com/listings/${item.id}`,
      author: attribution.author || history[key]?.author || '',
      licenseUrl: attribution.licenseUrl || history[key]?.licenseUrl || '',
      at: new Date().toISOString()
    };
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
  function collectBundles() {
    const bundles = new Map();
    for (const a of document.querySelectorAll('a[href*="/bundles/"]')) {
      let url;
      try { url = new URL(a.href, location.href); } catch { continue; }
      if (url.origin !== location.origin) continue;
      const id = url.pathname.match(/^\/bundles\/([a-f\d-]{36})(?:\/|$)/i)?.[1];
      if (!id || !UUID.test(id)) continue;
      const name = (a.textContent || a.getAttribute('aria-label') || id)
        .trim().replace(/\s+/g, ' ').slice(0, 120);
      const entry = { id, name, kind: 'bundle', url: `/bundles/${id}` };
      bundles.set(id, entry);
      if (!seenBundles.has(id)) seenBundles.set(id, entry);
    }
    return [...bundles.values()];
  }
  function bundleReport() {
    collectBundles();
    const result = [...seenBundles.values()];
    console.table(result.map(b => ({
      name: b.name, id: b.id, url: `https://www.fab.com/bundles/${b.id}`,
      status: history[`bundle:${b.id}`]?.result || 'new'
    })));
    log(`${result.length} Bundle(s) observed. Free bundles are queued for cart; checkout remains in Fab.`);
    return { observed: result.length, bundles: result };
  }
  function status() {
    collect();
    return { ...state, pageVisible: collect().length, discoveredThisSession: seenOnPage.size,
      processedThisSession: processedThisSession.size,
      bundlesVisible: collectBundles().length, bundlesObserved: seenBundles.size,
      savedHistory: Object.keys(history).length,
      bundleCartPending: Object.values(history).filter(h => h.kind === 'bundle' && h.result === 'carted').length };
  }
  function preview() {
    const items = collect();
    const bundles = collectBundles();
    console.table(items.slice(0, 30).map(x => ({ name: x.name, id: x.id,
      history: history[x.id]?.result || 'new' })));
    log('Listings visible:', items.length, '| listings observed:', seenOnPage.size,
      '| bundles visible:', bundles.length, '| CSRF:', csrf() ? 'present' : 'missing');
    if (bundles.length) log(`${bundles.length} Bundle(s) discovered; run a confirmed batch to add eligible free bundles to cart.`);
    refreshPanel();
    return { count: items.length + bundles.length, listings: items.length, observed: seenOnPage.size, bundles: bundles.length, csrfPresent: !!csrf() };
  }

  class HttpError extends Error {
    constructor(code) { super(`HTTP ${code}`); this.name = 'HttpError'; this.code = code; }
  }
  class StoppedError extends Error {
    constructor() { super('Task stopped'); this.name = 'StoppedError'; }
  }
  class UnknownPostResultError extends Error {
    constructor(message) { super(message); this.name = 'UnknownPostResultError'; }
  }
  // Chrome does not expose net::ERR_PROXY_CONNECTION_FAILED to page JavaScript.
  // Repeated same-origin GET failures are a network/proxy *suspect*, not proof.
  function temporaryGetError(e) {
    return e?.name === 'AbortError' || (e instanceof TypeError || e?.name === 'TypeError') ||
      (e instanceof HttpError && [500, 502, 503, 504].includes(e.code));
  }
  function describeError(e) {
    if (e?.name === 'AbortError') return 'GET timeout';
    if (e instanceof TypeError || e?.name === 'TypeError') return 'GET connection failed (network/proxy suspected)';
    return String(e?.message || e);
  }
  function triggerStop() {
    state.stop = true;
    state.paused = false;
    for (const controller of aborts) controller.abort(); // GET only; never abort an uncertain POST.
    refreshPanel();
  }
  async function responsiveWait(ms, allowImmediate = false) {
    const deadline = Date.now() + ms;
    while (!state.stop) {
      if (state.paused) { await sleep(200); continue; }
      if (allowImmediate && forceCheck) { forceCheck = false; return; }
      if (Date.now() >= deadline) return;
      await sleep(Math.min(250, Math.max(1, deadline - Date.now())));
      if (state.connection === 'offline') refreshPanel();
    }
    throw new StoppedError();
  }
  async function fetchOnce(url, opts = {}, method = 'GET') {
    const controller = new AbortController();
    if (method === 'GET') aborts.add(controller);
    const timeout = setTimeout(() => controller.abort(), NETWORK.requestTimeoutMs);
    try {
      const res = await fetch(url, { credentials: 'include', ...opts, signal: controller.signal });
      if ([401, 403, 429].includes(res.status)) {
        triggerStop(); // Access or rate-limit error: do not retry or wait for recovery.
        throw new HttpError(res.status);
      }
      if (!res.ok && res.status !== 409) throw new HttpError(res.status);
      return res;
    } finally {
      clearTimeout(timeout);
      aborts.delete(controller);
    }
  }
  function connectionRecovered() {
    if (state.connection !== 'online') {
      state.recoveries++;
      log('Fab GET succeeded; network connection restored. Resuming current resource.');
    }
    state.connection = 'online';
    state.nextCheckAt = null;
    state.pendingNetworkResource = null;
    forceCheck = false;
    refreshPanel();
  }
  async function request(url, opts = {}) {
    const method = String(opts.method || 'GET').toUpperCase();
    if (method !== 'GET') {
      // POST may have reached the server even if the response is lost.
      // NEVER automatically retry a failed POST.
      try {
        return await fetchOnce(url, opts, method);
      } catch (e) {
        if (e instanceof StoppedError) throw e;
        // 5xx after POST may hide a completed write, so mark it uncertain.
        if (e instanceof HttpError && ![500, 502, 503, 504].includes(e.code)) throw e;
        if (e instanceof TypeError || e?.name === 'TypeError' || e?.name === 'AbortError' ||
            (e instanceof HttpError && [500, 502, 503, 504].includes(e.code))) {
          triggerStop();
          throw new UnknownPostResultError(
            'POST result unknown after connection failure/timeout/server error. The asset may already be in My Library. ' +
            'Check it manually before attempting again; automatic POST retry is disabled.');
        }
        throw e;
      }
    }
    let lastError = null;
    for (let attempt = 0; attempt <= NETWORK.getRetries; attempt++) {
      await waitIfPaused();
      if (state.stop) throw new StoppedError();
      if (attempt > 0) {
        state.getRetries++;
        state.connection = 'retrying';
        state.pendingNetworkResource = url;
        log(`Retrying GET (${attempt}/${NETWORK.getRetries}):`, url);
        refreshPanel();
        await responsiveWait(NETWORK.getDelayMs[attempt - 1]);
      }
      try {
        const result = await fetchOnce(url, opts, 'GET');
        connectionRecovered();
        return result;
      } catch (e) {
        if (state.stop) throw e instanceof HttpError ? e : new StoppedError();
        if (!temporaryGetError(e)) throw e; // HTTP 404/400 etc: do not network-loop.
        lastError = e;
        state.lastNetworkIssue = describeError(e);
        refreshPanel();
      }
    }
    state.connectionInterruptions++;
    state.connection = 'offline';
    state.pendingNetworkResource = url;
    warn('GET repeatedly failed. Suspected network/proxy interruption; automatic checks every 30s.',
      state.lastNetworkIssue);
    // Probe the SAME failed GET, not an unrelated CDN asset or navigator.onLine alone.
    while (!state.stop) {
      state.connection = 'offline';
      state.nextCheckAt = Date.now() + NETWORK.probeMs;
      refreshPanel();
      await responsiveWait(NETWORK.probeMs, true);
      await waitIfPaused();
      if (state.stop) throw new StoppedError();
      state.connection = 'checking';
      state.nextCheckAt = null;
      state.recoveryChecks++;
      refreshPanel();
      try {
        const result = await fetchOnce(url, opts, 'GET');
        connectionRecovered();
        return result;
      } catch (e) {
        if (state.stop) throw e instanceof HttpError ? e : new StoppedError();
        if (!temporaryGetError(e)) {
          // If the restored server rejects this resource with a non-transient
          // HTTP status, resume normal error handling instead of polling forever.
          state.connection = 'online';
          state.nextCheckAt = null;
          refreshPanel();
          throw e;
        }
        lastError = e;
        state.lastNetworkIssue = describeError(e);
        warn('Fab GET still unavailable; leaving batch paused until next connectivity check.');
      }
    }
    throw lastError || new StoppedError();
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
  function attributionInfo(listing, doc) {
    // Attribution data is best-effort only: always verify the asset page.
    const candidates = [
      listing?.seller?.name, listing?.seller?.displayName,
      listing?.publisher?.name, listing?.publisher?.displayName,
      listing?.creator?.name, listing?.creator?.displayName,
      listing?.user?.displayName
    ];
    const author = candidates.find(x => typeof x === 'string' && x.trim()) || '';
    const link = [...doc.querySelectorAll('a[href]')].find(a => {
      try {
        const u = new URL(a.href, location.origin);
        return u.hostname === 'creativecommons.org' && /^\/licenses\/by\//i.test(u.pathname);
      } catch { return false; }
    });
    return { author, licenseUrl: link?.href || '' };
  }
  async function processItem(item, opt) {
    // Sequential GETs keep connection-recovery checks serialized.
    const pageRes = await request(item.url, { headers: { Accept: 'text/html' } });
    const html = await pageRes.text();
    const priceRes = await request(`/i/listings/${item.id}/prices-infos`,
      { headers: { Accept: 'application/json' } });
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const listing = listingData(html, item.id);
    const attribution = attributionInfo(listing, doc);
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
      record(item, 'already', 'Ownership endpoint confirms acquired', selected.tier, attribution);
      log('Already in My Library:', item.name);
      return 'already';
    }
    await waitIfPaused();
    if (state.stop) return 'stopped';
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
      record(item, 'already', 'Server reported already in library', selected.tier, attribution);
      log('Already in library:', item.name);
      return 'already';
    }
    state.accepted++;
    state.licenseCounts[selected.tier] = (state.licenseCounts[selected.tier] || 0) + 1;
    record(item, 'accepted', selected.tier === 'cc-by'
      ? 'HTTP success; CC-BY attribution required; confirm in My Library'
      : 'HTTP success; confirm in My Library', selected.tier, attribution);
    log('Server accepted:', item.name, `[${selected.tier}]`,
      selected.tier === 'cc-by' ? '(attribution required; verify in My Library)' : '(verify in My Library)');
    return 'accepted';
  }

  // Fab Bundles require checkout even when free. We only stage confirmed zero-cost
  // bundle licenses in the cart. The human must review and complete the Fab order.
  // No automatic checkout, no bypass of verification/EULA, no paid orders.
  class BundleReviewError extends Error {
    constructor(message) { super(message); this.name = 'BundleReviewError'; }
  }
  let cartInitialized = false;
  const ownedCartItemUids = new Set(); // only items staged by this current script instance

  function zeroAmount(value) {
    return (typeof value === 'number' && Number.isFinite(value) && value === 0) ||
      (typeof value === 'string' && /^0+(?:\.0+)?$/.test(value.trim()));
  }
  function tierIsFree(priceTier) {
    if (!priceTier || typeof priceTier !== 'object') return false;
    // A displayed discounted price is the final price; fall back to base price.
    const finalValue = priceTier.discountedPrice ?? priceTier.price;
    return zeroAmount(finalValue);
  }
  function bundleLicenseOptions(bundle, preference) {
    const licenses = Array.isArray(bundle?.licenses) ? bundle.licenses : [];
    const order = preference === 'personal' ? ['personal'] : ['professional', 'personal'];
    return order.flatMap(tier => {
      const matching = licenses.filter(l => String(l?.slug || '').toLowerCase() === tier &&
        typeof l?.listingLicenseId === 'string' && l.listingLicenseId &&
        tierIsFree(l.priceTier));
      return matching.length === 1 ? [{ tier, licenseId: matching[0].listingLicenseId }] : [];
    });
  }
  async function bundleData(id) {
    const response = await request(`/i/bundles/${id}`, { headers: {Accept:'application/json'} });
    const value = await response.json();
    return value?.bundle || value;
  }
  async function fetchCart() {
    const response = await request('/i/cart', { headers: {Accept:'application/json'} });
    const value = await response.json();
    const items = value?.items ?? value?.cart?.items;
    if (!Array.isArray(items)) throw new BundleReviewError('Unexpected cart response; cannot verify contents.');
    return items;
  }
  function cartUnitPrice(item) {
    const info = item?.priceInfo;
    if (!info || typeof info !== 'object') return null;
    const fields = ['unitPrice', 'totalPrice', 'total', 'subtotal'];
    const values = fields.filter(k => info[k] != null).map(k => info[k]);
    if (!values.length) return null;
    return values.every(zeroAmount) ? 0 : values.some(v => !zeroAmount(v)) ? 1 : null;
  }
  function cartUid(line) { return typeof line?.uid === 'string' ? line.uid : null; }
  function cartIdentity(line, bundleId, licenseId, responseUid) {
    return line?.listingUid === bundleId || line?.bundleUid === bundleId ||
      line?.listingLicense === licenseId || line?.listingLicenseId === licenseId ||
      (responseUid && line?.uid === responseUid);
  }
  async function ensureCartScope() {
    const items = await fetchCart();
    if (!cartInitialized) {
      if (items.length) throw new BundleReviewError('Your cart already contains items. Review or finish that cart before staging a new free Bundle batch. Nothing was changed.');
      cartInitialized = true;
      state.cartStatus = 'empty-verified';
    } else if (items.some(x => !cartUid(x) || !ownedCartItemUids.has(cartUid(x)))) {
      throw new BundleReviewError('Your cart changed outside this script. Review the cart before adding more Bundles.');
    }
    return items;
  }
  async function removeNewPaidLine(line) {
    const uid = cartUid(line);
    if (!uid) throw new BundleReviewError('Paid cart line detected, but its ID is missing. Remove it manually before continuing.');
    try {
      await request(`/i/cart/items/${encodeURIComponent(uid)}`, { method: 'DELETE',
        headers: {'Accept':'application/json', 'X-CSRFToken':csrf() || '', 'X-Requested-With':'XMLHttpRequest'} });
    } catch (e) {
      triggerStop();
      throw new BundleReviewError(`A charged cart line could not be safely removed (${e.message}). Review the cart now.`);
    }
    ownedCartItemUids.delete(uid);
    state.cartStatus = 'paid-line-removed';
  }
  async function addBundleLicenseToCart(item, choice) {
    const token = csrf();
    if (!token) { triggerStop(); throw new Error('Fab CSRF cookie missing'); }
    const response = await request('/i/cart/items', {
      method: 'POST', body: JSON.stringify({ listingLicense: choice.licenseId }),
      headers: { 'Accept':'application/json', 'Content-Type':'application/json',
        'X-CSRFToken': token, 'X-Requested-With':'XMLHttpRequest' }
    });
    // The POST response alone is NOT enough to assert free pricing or cart entry.
    let responseUid = null;
    try {
      const json = await response.clone().json();
      responseUid = typeof json?.uid === 'string' ? json.uid : null;
    } catch { /* Some successful responses have no JSON body. */ }
    try {
      const cart = await fetchCart();
      const matches = cart.filter(line => cartIdentity(line, item.id, choice.licenseId, responseUid));
      if (matches.length !== 1 || !cartUid(matches[0])) {
        throw new BundleReviewError('Cannot identify the just-added bundle cart line.');
      }
      const line = matches[0];
      const price = cartUnitPrice(line);
      if (price !== 0) {
        if (price === 1) {
          await removeNewPaidLine(line);
          warn('The selected bundle tier is CHARGED in the cart:', item.name, choice.tier,
            '; safely removed that new line. Trying the next free tier if offered.');
          return 'paid';
        }
        throw new BundleReviewError('Cannot confirm the newly added cart line is free.');
      }
      if (cart.some(row => cartUnitPrice(row) !== 0)) {
        throw new BundleReviewError('A cart item has unknown or non-zero price.');
      }
      ownedCartItemUids.add(cartUid(line));
      bundleCartedInSession.set(item.id, {uid:cartUid(line), tier:choice.tier});
      state.cartStatus = 'all-items-zero';
      state.lastCartCheck = new Date().toISOString();
      return 'carted';
    } catch (e) {
      // The cart POST might have succeeded. Never issue another POST blindly.
      triggerStop();
      throw new UnknownPostResultError('Bundle cart POST was sent, but the final cart state is uncertain. ' +
        'Review the Fab cart manually before another attempt: ' + (e.message || e));
    }
  }
  async function processBundle(item, opt) {
    const bundle = await bundleData(item.id);
    const choices = bundleLicenseOptions(bundle, opt.tier);
    if (!choices.length) {
      state.bundlesSkipped++;
      if (!opt.dryRun) record(item, 'skipped', 'Bundle: no uniquely identified zero-price Personal/Professional license');
      warn('Bundle skipped (license/price needs review):', item.name);
      return 'skipped';
    }
    if (opt.dryRun) {
      state.dryRuns++;
      log('BUNDLE DRY RUN:', item.name, `=> ${choices[0].tier} (API displays free; cart not changed)`);
      return 'dryRun';
    }
    if (bundleCartedInSession.size >= MAX_BUNDLES_IN_CART) {
      state.bundleNeedsReview++;
      warn(`Bundle cart cap (${MAX_BUNDLES_IN_CART}) reached. Finish checkout before staging more.`);
      return 'bundleReview';
    }
    await ensureCartScope(); // Only stage into an empty cart or one built by this session.
    for (const choice of choices) {
      await waitIfPaused();
      if (state.stop) throw new StoppedError();
      const result = await addBundleLicenseToCart(item, choice);
      if (result === 'carted') {
        state.bundlesCarted++;
        record(item, 'carted', 'Confirmed zero in Fab cart; checkout not completed', choice.tier);
        log('BUNDLE ADDED TO CART (not yet acquired):', item.name, `[${choice.tier}]`,
          'Open Fab cart and finish the order manually.');
        return 'carted';
      }
    }
    state.bundlesSkipped++;
    record(item, 'skipped', 'All candidate tiers were charged at cart level');
    warn('Bundle skipped: cart price was not free:', item.name);
    return 'skipped';
  }
  async function cartStatus() {
    const items = await fetchCart();
    const unknown = items.filter(x => cartUnitPrice(x) !== 0);
    state.cartStatus = unknown.length ? 'nonzero-or-unknown' : 'all-items-zero';
    state.lastCartCheck = new Date().toISOString();
    refreshPanel();
    console.table(items.map(x => ({
      listingUid:x.listingUid || x.bundleUid || '(unavailable)',
      itemUidPresent:!!cartUid(x), price:cartUnitPrice(x) === 0 ? 'zero' : 'not confirmed zero'
    })));
    return { lines:items.length, allZero:unknown.length === 0, checkoutRequired:items.length > 0 };
  }
  async function openCart() {
    if (state.running) { warn('Stop or finish the current batch before reviewing the cart.'); return; }
    const summary = await cartStatus();
    if (!summary.lines) { warn('Fab cart is empty. Nothing to check out.'); return; }
    if (!summary.allZero) { warn('Cart contains unknown/charged items. Review it manually; no checkout will be submitted.'); return; }
    // The human must review Fab's displayed final total and complete checkout.
    if (confirm('Cart prices currently read as zero. Open Fab cart to review the final total and complete the official checkout yourself?')) {
      location.assign('/cart');
    }
  }
  async function verifyBundleCheckout() {
    if (state.running) { warn('Finish the batch before verifying checkout.'); return; }
    const pending = Object.entries(history).filter(([key,h]) => key.startsWith('bundle:') && h.result === 'carted');
    let confirmed = 0, incomplete = 0;
    for (const [key, recordInfo] of pending) {
      const id = key.slice('bundle:'.length);
      const bundle = await bundleData(id);
      const childIds = (bundle?.bundledListings || []).map(x =>
        typeof x === 'string' ? x : (x?.uid || x?.listingUid || null)).filter(x => UUID.test(x));
      if (!childIds.length) { incomplete++; warn('Cannot verify Bundle membership:', recordInfo.name); continue; }
      let owned = 0, certain = true;
      for (let i=0; i<childIds.length; i+=20) {
        const ids = childIds.slice(i,i+20);
        const qs = ids.map(x => 'listing_ids=' + encodeURIComponent(x)).join('&');
        const r = await request(`/i/users/me/listings-states?${qs}`,
          {headers:{Accept:'application/json'}});
        const j = await r.json();
        const rows = Array.isArray(j) ? j : Array.isArray(j?.results) ? j.results : null;
        if (!rows) { certain=false; break; }
        for (const child of ids) {
          const found = rows.find(x => [x?.uid,x?.listingId,x?.listingUid].includes(child));
          if (!found) { certain=false; break; }
          if (found.acquired || found.entitlementId) owned++;
        }
        if (!certain) break;
      }
      if (certain && owned === childIds.length) {
        const item = {id, name:recordInfo.name, kind:'bundle'};
        record(item, 'verified', `All ${childIds.length} member listings owned after checkout`, recordInfo.tier);
        state.bundlesVerified++;
        confirmed++;
        log('BUNDLE VERIFIED IN LIBRARY:', recordInfo.name, `(${owned} members)`);
      } else { incomplete++; warn('Bundle not fully verified; checkout may still be pending:', recordInfo.name, `${owned}/${childIds.length}`); }
    }
    refreshPanel();
    return {confirmed, incomplete, pendingBefore:pending.length};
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
    // Scroll in steps: jumping straight to the bottom can miss virtualized/lazy items.
    const before = seenOnPage.size + seenBundles.size;
    let moved = false;
    for (const el of scrollers().slice(0, 3)) {
      if (state.stop) break;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      const target = Math.min(max, el.scrollTop + Math.max(250, Math.floor(el.clientHeight * 0.85)));
      if (target > el.scrollTop + 1) {
        el.scrollTop = target;
        moved = true;
      }
    }
    await responsiveWait(1200);
    collect();
    collectBundles();
    return { grew: seenOnPage.size + seenBundles.size > before, moved };
  }
  async function waitIfPaused() {
    while (state.paused && !state.stop) await sleep(200);
  }
  async function start({ limit = 1, delayMs = 3000, autoScroll = false,
    tier = 'professional', fallbackToPersonal = true,
    dryRun = false, retrySkipped = true, retryFailed = true, retryOnlyFailed = false, includeBundles = true } = {}) {
    if (state.running) return warn('A task is already running.');
    if (!Number.isInteger(limit) || limit < MIN_BATCH || limit > MAX_BATCH)
      throw Error(`limit must be an integer between ${MIN_BATCH} and ${MAX_BATCH}`);
    if (!Number.isInteger(delayMs) || delayMs < 1500)
      throw Error('delayMs must be an integer >= 1500');
    if (!['professional','personal'].includes(tier)) throw Error('Unknown tier');
    if (typeof fallbackToPersonal !== 'boolean') throw Error('Invalid fallbackToPersonal');
    if (!dryRun && !csrf()) throw Error('Fab CSRF cookie unavailable; sign in.');
    const policy = tier === 'professional' && fallbackToPersonal
      ? 'free Professional; fallback to free Personal' : `free ${tier} only`;
    if (typeof includeBundles !== 'boolean') throw Error('includeBundles must be boolean');
    if (!confirm(`Fab Collector v${VERSION}\nUp to ${limit} items.\nPolicy: ${policy}.\n` +
      (dryRun ? 'DRY RUN — no account changes.' : 'Ordinary assets: add to library. Free Bundles: stage in CART ONLY, with a separate human checkout.') +
      (includeBundles ? '\nBundles enabled. Verify the final cart total is ZERO before checkout.' : '\nBundle handling disabled.') +
      '\nContinue?')) return;
    Object.assign(state, { running: true, paused: false, stop: false, lastError: null,
      connection: 'online', nextCheckAt: null, pendingNetworkResource: null,
      batchLimit: limit, batchInspected: 0 });
    refreshPanel();
    const stats = { inspected: 0, accepted: 0, already: 0, skipped: 0, failed: 0, uncertain: 0, dryRuns: 0, carted: 0, bundleReview: 0 };
    const runSeen = new Set();
    let stalls = 0;
    let blockBundles = false;
    try {
      while (!state.stop && stats.inspected < limit) {
        await waitIfPaused();
        if (state.stop) break;
        collect();
        collectBundles();
        const todo = [
          ...seenOnPage.values(),
          ...(includeBundles && !blockBundles ? seenBundles.values() : [])
        ].filter(item => {
          const key = item.kind === 'bundle' ? `bundle:${item.id}` : item.id;
          if (runSeen.has(key)) return false;
          const previous = history[key]?.result;
          if (retryOnlyFailed) return previous === 'failed';
          if (processedThisSession.has(key)) return false;
          if (['accepted','already','verified','carted','uncertain','cart_uncertain'].includes(previous)) return false;
          if (previous === 'skipped' && !retrySkipped) return false;
          if (previous === 'failed' && !retryFailed) return false;
          if (previous === 'needs_review' && !retrySkipped) return false;
          return true;
        });
        if (!todo.length) {
          if (!autoScroll || stalls >= 5) break;
          const { grew, moved } = await scrollMore();
          stalls = (grew || moved) ? 0 : stalls + 1;
          refreshPanel();
          continue;
        }
        for (const item of todo) {
          if (state.stop || stats.inspected >= limit) break;
          await waitIfPaused();
          if (state.stop) break;
          const itemKey = item.kind === 'bundle' ? `bundle:${item.id}` : item.id;
          runSeen.add(itemKey);
          if (!dryRun) processedThisSession.add(itemKey);
          stats.inspected++; state.inspected++;
          state.batchInspected = stats.inspected;
          state.current = item.name;
          refreshPanel();
          try {
            const result = item.kind === 'bundle'
              ? await processBundle(item, {tier, fallbackToPersonal, dryRun})
              : await processItem(item, { tier, fallbackToPersonal, dryRun });
            if (result === 'accepted') stats.accepted++;
            else if (result === 'already') stats.already++;
            else if (result === 'skipped') stats.skipped++;
            else if (result === 'dryRun') stats.dryRuns++;
            else if (result === 'carted') stats.carted++;
            else if (result === 'bundleReview') stats.bundleReview++;
          } catch (e) {
            if (e instanceof StoppedError || (state.stop && e?.name === 'AbortError')) break;
            state.lastError = String(e?.message || e);
            if (e instanceof UnknownPostResultError) {
              stats.uncertain++; state.uncertain++;
              if (!dryRun) record(item, item.kind === 'bundle' ? 'cart_uncertain' : 'uncertain', state.lastError);
              console.error(PREFIX, 'POST outcome UNCERTAIN; check your Fab cart/library before retrying:', item.name);
            } else if (item.kind === 'bundle' && e instanceof BundleReviewError) {
              blockBundles = true;
              stats.bundleReview++; state.bundleNeedsReview++;
              if (!dryRun) record(item, 'needs_review', e.message);
              warn('Bundle needs manual review; skipping further bundles this run:', item.name, e.message);
            } else {
              stats.failed++; state.failed++;
              if (!dryRun) record(item, 'failed', state.lastError);
              console.error(PREFIX, item.name, state.lastError);
            }
          }
          refreshPanel();
          if (!state.stop) await responsiveWait(delayMs);
        }
      }
    } catch (e) {
      if (!(e instanceof StoppedError)) throw e;
    } finally {
      state.running = false;
      state.current = null;
      if (state.stop || state.connection !== 'online') {
        state.connection = state.stop ? 'stopped' : state.connection;
        state.nextCheckAt = null;
      }
      state.lastRun = { ...stats, limit, stopped: state.stop, at: new Date().toISOString() };
      refreshPanel();
      log('Finished:', state.lastRun, 'Total status:', status());
      if (stats.carted) warn(`${stats.carted} Bundle(s) staged in cart, NOT in My Library yet. Click Review cart, then complete Fab checkout manually.`);
      else if (seenBundles.size && !includeBundles) warn(`${seenBundles.size} Bundle(s) observed but disabled for this batch.`);
    }
    return state.lastRun;
  }
  function historySummary() {
    const counts = {}, byLicense = {};
    for (const v of Object.values(history)) {
      const result = v.result || 'unknown';
      counts[result] = (counts[result] || 0) + 1;
      if (['accepted','already','verified'].includes(result) && v.tier) {
        byLicense[v.tier] = (byLicense[v.tier] || 0) + 1;
      }
    }
    return { counts, byLicense };
  }
  function report() {
    const summary = historySummary();
    console.log(PREFIX, 'History status counts');
    console.table(summary.counts);
    console.log(PREFIX, 'Accepted/already by license (HTTP status, not library verification)');
    console.table(summary.byLicense);
    return { ...summary, history: { ...history } };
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
    a.href = url; a.download = 'fab-collector-v2.6-history.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function exportCsv() {
    const escapeCsv = value => '"' + String(value ?? '').replace(/"/g, '""') + '"';
    const rows = [['id','name','result','license','author','licenseUrl','sourceUrl','note','date']];
    for (const [id, entry] of Object.entries(history)) {
      rows.push([id,entry.name,entry.result,entry.tier,entry.author || '',
        entry.licenseUrl || '', entry.url || `https://www.fab.com/${entry.kind === 'bundle' ? 'bundles' : 'listings'}/${id}`,
        entry.note || '', entry.at || '']);
    }
    // A UTF-8 BOM helps Windows Excel display Unicode asset names correctly.
    const csv = '\uFEFF' + rows.map(row => row.map(escapeCsv).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type:'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fab-collector-v2.6-history.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function resetSession() {
    if (state.running) throw Error('Stop the current task first.');
    processedThisSession.clear();
    log('Session processed set cleared; persistent history kept.');
  }
  function retryFailedFromPage() {
    const ids = new Set([...seenOnPage.keys(), ...collect().map(x => x.id),
      ...[...seenBundles.keys(), ...collectBundles().map(x => x.id)].map(id => `bundle:${id}`)]);
    const failedOnPage = [...ids].filter(id => history[id]?.result === 'failed').length;
    if (!failedOnPage) {
      warn('No failed listings/bundles are currently discovered on this Fab results page. Scroll to their results or use a matching filter first.');
      return;
    }
    log(`${failedOnPage} failed resources are discovered. Only failed GET/HTTP resources are eligible; uncertain POST outcomes excluded.`);
    return start({ limit: Math.min(MAX_BATCH, failedOnPage), autoScroll: false,
      tier: 'professional', fallbackToPersonal: true, retryOnlyFailed: true, delayMs: 3000 });
  }
  function retryNow() {
    if (!state.running || !['offline','retrying','checking'].includes(state.connection)) {
      log('No active network recovery check.');
      return;
    }
    if (state.paused) { warn('Task is paused. Press Resume before checking the network.'); return; }
    forceCheck = true;
    log('Network check requested; same failed GET will be checked.');
    refreshPanel();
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

  function refreshPanel() {
    if (!panel?.isConnected) return;
    const current = panel.querySelector('[data-fab-current]');
    const counters = panel.querySelector('[data-fab-counters]');
    const totals = panel.querySelector('[data-fab-tiers]');
    const progress = panel.querySelector('[data-fab-progress]');
    const network = panel.querySelector('[data-fab-network]');
    const retryDetails = panel.querySelector('[data-fab-retries]');
    const bundleNotice = panel.querySelector('[data-fab-bundles]');
    const retryNowButton = panel.querySelector('[data-fab-check-now]');
    const cartNotice = panel.querySelector('[data-fab-cart-status]');
    const includeBundlesBox = panel.querySelector('[data-fab-include-bundles]');
    const startButton = panel.querySelector('[data-fab-start]');
    const batchCount = panel.querySelector('[data-fab-limit]');
    const { counts: historyCounts, byLicense } = historySummary();
    if (counters) counters.textContent = `Checked ${state.inspected} · Accepted ${state.accepted} · Already ${state.already} · Skipped ${state.skipped} · Failed ${state.failed} (saved ${historyCounts.failed || 0}) · Uncertain ${state.uncertain} (saved ${historyCounts.uncertain || 0})`;
    if (totals) totals.textContent = `Recorded: Professional ${byLicense.professional || 0} · Personal ${byLicense.personal || 0} · CC-BY ${byLicense['cc-by'] || 0}`;
    if (bundleNotice) {
      const n = collectBundles().length;
      bundleNotice.textContent = n ? `📦 ${n} Bundle(s) visible · staged ${state.bundlesCarted} · verified ${state.bundlesVerified}` : '';
    }
    if (cartNotice) cartNotice.textContent = `Cart: ${state.cartStatus} · staged this session ${bundleCartedInSession.size}; final checkout MUST be completed on Fab.`;
    if (current) current.textContent = state.running
      ? `${state.paused ? 'PAUSED' : state.connection === 'offline' ? 'WAITING FOR NETWORK' : 'RUNNING'}: ${state.current || 'loading'}`
      : `Idle · v${VERSION} · ${seenOnPage.size} listings + ${seenBundles.size} bundles seen`;
    if (progress) {
      const last = state.lastRun;
      progress.textContent = state.running
        ? `This batch: ${state.batchInspected} / ${state.batchLimit} inspected · ${Math.round(100 * state.batchInspected / (state.batchLimit || 1))}%`
        : last
          ? `Last batch: ${last.inspected}/${last.limit || '?'} checked · ${last.accepted} library requests · ${last.carted} carted bundles · ${last.failed} failed${last.stopped ? ' (stopped)' : ''}`
          : `Ready · ${Object.keys(history).length} saved history entries`;
    }
    if (network) {
      const hint = state.connection === 'offline'
        ? 'Connection/proxy suspected unavailable; waiting for Fab GET recovery'
        : state.connection === 'retrying' ? 'Transient GET failure: retrying'
        : state.connection === 'checking' ? 'Checking Fab connection'
        : state.connection === 'stopped' ? 'Stopped' : 'Online / no active network error';
      network.textContent = `Network: ${hint}`;
      network.style.color = ['offline','retrying','checking'].includes(state.connection) ? '#ffd27f' : '#a8e2b5';
    }
    if (retryDetails) {
      const secs = state.nextCheckAt ? Math.max(0, Math.ceil((state.nextCheckAt - Date.now()) / 1000)) : null;
      retryDetails.textContent = `GET retries ${state.getRetries} · Recovery checks ${state.recoveryChecks} · Recoveries ${state.recoveries}` +
        (secs !== null ? ` · Next check ~${secs}s (or Check now)` : '') +
        (state.lastNetworkIssue ? ` · Last: ${state.lastNetworkIssue}` : '');
    }
    if (retryNowButton) retryNowButton.disabled = !state.running || state.connection !== 'offline' || state.paused;
    const countValue = batchCount ? Number(batchCount.value) : NaN;
    const validCount = batchCount && batchCount.value.trim() !== '' &&
      Number.isInteger(countValue) && countValue >= MIN_BATCH && countValue <= MAX_BATCH;
    if (startButton) {
      startButton.disabled = state.running || !validCount;
      startButton.style.opacity = startButton.disabled ? '0.5' : '1';
      startButton.title = !validCount ? `Enter an integer from ${MIN_BATCH} to ${MAX_BATCH}` : '';
    }
    if (batchCount) {
      batchCount.disabled = state.running;
      batchCount.setAttribute('aria-invalid', String(!validCount));
    }
    const errorText = panel.querySelector('[data-fab-limit-error]');
    if (errorText) errorText.textContent = validCount
      ? 'Processes up to this many assets; successful claims may be fewer.'
      : `Please enter a whole number between ${MIN_BATCH} and ${MAX_BATCH}.`;
  }
  function showPanel() {
    if (panel?.isConnected) { panel.hidden = false; refreshPanel(); return; }
    panel = document.createElement('div');
    panel.id = 'fab-collector-v26-panel';
    panel.style.cssText = [
      'position:fixed','right:16px','bottom:16px','width:325px','max-width:calc(100vw - 32px)',
      'padding:13px','border-radius:12px','z-index:2147483646','background:#19202b',
      'max-height:calc(100vh - 32px)','overflow-y:auto',
      'color:#fff','box-shadow:0 4px 18px #0009','font:12px/1.5 system-ui,sans-serif'
    ].join(';');
    const title = document.createElement('div');
    title.textContent = `Fab Batch Collector v${VERSION}`;
    title.style.cssText = 'font-weight:700;font-size:15px;margin-bottom:6px';
    const current = document.createElement('div');
    current.dataset.fabCurrent = '';
    current.style.cssText = 'color:#b9d5fb;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    const count = document.createElement('div'); count.dataset.fabCounters = '';
    count.style.cssText = 'margin:5px 0';
    const totals = document.createElement('div'); totals.dataset.fabTiers = '';
    totals.style.cssText = 'margin-bottom:7px;color:#99e1b2';
    const progress = document.createElement('div'); progress.dataset.fabProgress = '';
    progress.style.cssText = 'font-size:11px;color:#ccc;margin-bottom:8px';
    const network = document.createElement('div'); network.dataset.fabNetwork = '';
    network.style.cssText = 'font-size:11px;margin-bottom:4px';
    const retryDetails = document.createElement('div'); retryDetails.dataset.fabRetries = '';
    retryDetails.style.cssText = 'font-size:10px;color:#cbd5e1;margin-bottom:9px;overflow-wrap:anywhere';
    const bundleNotice = document.createElement('div'); bundleNotice.dataset.fabBundles = '';
    bundleNotice.style.cssText = 'font-size:11px;color:#ffd27f;margin-bottom:7px;overflow-wrap:anywhere';
    const cartNotice = document.createElement('div'); cartNotice.dataset.fabCartStatus = '';
    cartNotice.style.cssText = 'font-size:11px;color:#93c5fd;margin-bottom:7px;overflow-wrap:anywhere';
    const settings = document.createElement('div');
    settings.style.cssText = 'display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:9px';
    const countLabel = document.createElement('label');
    countLabel.textContent = `Batch quantity (${MIN_BATCH}–${MAX_BATCH}) `;
    countLabel.style.cssText = 'display:flex;align-items:center;gap:6px';
    const batch = document.createElement('input');
    batch.dataset.fabLimit = '';
    batch.type = 'number';
    batch.min = String(MIN_BATCH); batch.max = String(MAX_BATCH); batch.step = '1';
    batch.value = '100';
    batch.setAttribute('inputmode', 'numeric');
    batch.setAttribute('aria-label', `Number of assets to process, ${MIN_BATCH} through ${MAX_BATCH}`);
    batch.style.cssText = 'width:82px;box-sizing:border-box;background:#29384b;color:#fff;border:1px solid #77849a;border-radius:5px;padding:5px';
    batch.addEventListener('input', refreshPanel);
    batch.addEventListener('change', refreshPanel);
    countLabel.appendChild(batch);
    const scrollLabel = document.createElement('label');
    scrollLabel.style.cssText = 'display:flex;gap:4px;align-items:center';
    const auto = document.createElement('input'); auto.type = 'checkbox'; auto.checked = true;
    scrollLabel.append(auto, document.createTextNode('Auto-scroll'));
    const bundleLabel = document.createElement('label');
    bundleLabel.style.cssText = 'display:flex;gap:4px;align-items:center';
    const includeBundles = document.createElement('input');
    includeBundles.type = 'checkbox'; includeBundles.checked = true; includeBundles.dataset.fabIncludeBundles = '';
    bundleLabel.append(includeBundles, document.createTextNode('Include free Bundles (cart only)'));
    settings.append(countLabel,scrollLabel,bundleLabel);
    const limitError = document.createElement('div');
    limitError.dataset.fabLimitError = '';
    limitError.style.cssText = 'font-size:11px;color:#c5d0df;margin:-4px 0 9px';
    const buttons = document.createElement('div');
    buttons.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px';
    function add(text, fn, main=false) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = text;
      b.style.cssText = `background:${main ? '#167f56' : '#37485c'};color:white;border:1px solid #758498;border-radius:5px;padding:6px 9px;cursor:pointer`;
      b.onclick = () => { try { Promise.resolve(fn()).catch(e => console.error(PREFIX,e)); }
        catch(e) { console.error(PREFIX,e); } };
      buttons.appendChild(b);
      return b;
    }
    const batchButton = add('▶ Claim batch', () => {
      const limit = Number(batch.value);
      if (batch.value.trim() === '' || !Number.isInteger(limit) || limit < MIN_BATCH || limit > MAX_BATCH) {
        refreshPanel();
        warn(`Batch quantity must be an integer from ${MIN_BATCH} to ${MAX_BATCH}.`);
        return;
      }
      return start({
        limit, autoScroll: auto.checked, includeBundles: includeBundles.checked,
        tier: 'professional', fallbackToPersonal: true, retrySkipped: true,
        retryFailed: true, delayMs: 3000
      });
    }, true);
    batchButton.dataset.fabStart = '';
    add('Preview',preview);
    add('Bundles',bundleReport);
    add('Check cart',cartStatus);
    add('Review cart / checkout',openCart);
    add('Verify Bundles',verifyBundleCheckout);
    add('Claim current FREE Bundle',() => claimCurrentFreeBundle());
    add('Dry run ×1',() => start({limit:1,dryRun:true}));
    add('Claim ×1',() => start({limit:1}));
    add('Pause',() => {state.paused = true;refreshPanel();});
    add('Resume',() => {state.paused = false;forceCheck = true;refreshPanel();});
    add('Stop',triggerStop);
    const checkNowButton = add('Check now',retryNow);
    checkNowButton.dataset.fabCheckNow = '';
    add('Retry failed',retryFailedFromPage);
    add('Export JSON',exportHistory);
    add('Export CSV',exportCsv);
    add('Hide',() => {panel.hidden=true;});
    panel.append(title,current,count,totals,progress,network,retryDetails,bundleNotice,cartNotice,settings,limitError,buttons);
    document.body.appendChild(panel);
    refreshPanel();
  }
  // Experimental one-bundle free-checkout UI automation.
  // Runs only on the currently open bundle detail page; does NOT affect
  // Claim batch's separate cart workflow. No API checkout bypasses.
  let checkoutUiBusy = false;
  const checkoutUiClicked = new Set();
  function checkoutUiVisible(el) {
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function checkoutUiButtons(doc, pattern) {
    return [...doc.querySelectorAll('button, [role="button"], input[type="submit"]')]
      .filter(checkoutUiVisible).filter(el => {
        const label = (el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '')
          .trim().replace(/\s+/g,' ');
        return pattern.test(label);
      });
  }
  function accessibleCheckoutDocuments(root = document) {
    const results = [{name:'main', doc:root}];
    for (const [i, frame] of [...root.querySelectorAll('iframe')].entries()) {
      try {
        const doc = frame.contentDocument;
        if (!doc?.body || !checkoutUiVisible(frame)) continue;
        results.push({name:`iframe ${i}`,doc});
      } catch { /* Never access cross-origin frames. */ }
    }
    return results;
  }
  function freeCheckoutMatch() {
    const candidates = [];
    for (const entry of accessibleCheckoutDocuments()) {
      const bodyText = (entry.doc.body?.innerText || '').replace(/\u00a0/g,' ');
      const buttons = checkoutUiButtons(entry.doc, /^add to library$/i);
      if (!buttons.length) continue;
      // An explicitly free message and an explicit zero currency total are both required.
      const saysFree = /this\s+is\s+free\b/i.test(bodyText);
      const amounts = [...bodyText.matchAll(/(?:[¥￥$€£]|USD|JPY|EUR|GBP)\s*(\d[\d,.]*)/gi)]
        .map(m => Number(m[1].replace(/,/g,'')));
      const hasZeroAmount = amounts.some(n => n === 0);
      const hasNonzeroAmount = amounts.some(n => !Number.isFinite(n) || n > 0);
      candidates.push({ ...entry, button:buttons[0], buttonCount:buttons.length,
        saysFree, hasZeroAmount, hasNonzeroAmount });
    }
    return candidates;
  }
  async function waitForFreeCheckout(maxMs=30000) {
    const deadline=Date.now()+maxMs;
    while(true) {
      const checkout=freeCheckoutMatch();
      if (checkout.length) return checkout;
      if (Date.now() >= deadline) break;
      await sleep(250);
    }
    return [];
  }
  async function claimCurrentFreeBundle({dryRun=false}={}) {
    const match=location.pathname.match(/^\/bundles\/([a-f\d-]{36})(?:\/|$)/i);
    if(!match || !UUID.test(match[1])) throw Error('Open a Fab Bundle details page first.');
    const bundleId=match[1];
    if(checkoutUiBusy) return warn('Free checkout UI check is already running.');
    if(checkoutUiClicked.has(bundleId)) return warn('The checkout button was already clicked in this page session. Verify ownership before retrying.');
    if(state.running) return warn('Wait until the current batch finishes.');
    if (!dryRun && !confirm('This will click Buy now (if needed) and Add to library ONLY when Checkout explicitly confirms that the order is FREE (zero currency amount). Proceed?')) return;
    checkoutUiBusy=true;
    try {
      let checkout=freeCheckoutMatch();
      if(!checkout.length) {
        const buy=checkoutUiButtons(document,/^buy now$/i);
        if(buy.length!==1) throw Error(`Expected exactly one visible Buy now button, found ${buy.length}.`);
        if(dryRun) {log('DRY RUN: Buy now button found. Checkout amount cannot be verified until popup opens; no click sent.');return {phase:'buy-now-found'};}
        buy[0].click(); // Fab's own UI initiates the official checkout.
        checkout=await waitForFreeCheckout();
      }
      if(checkout.length!==1 || checkout[0].buttonCount!==1) throw Error('Checkout Add to library button is absent or ambiguous; no order submitted.');
      const c=checkout[0];
      if(!c.saysFree || !c.hasZeroAmount || c.hasNonzeroAmount) {
        throw Error('Cannot conclusively verify a FREE zero-price Checkout. No order submitted.');
      }
      if(dryRun) {log('DRY RUN: Verified zero-price checkout in',c.name,'; no order submitted.');return {phase:'free-checkout-confirmed'};}
      await waitIfPaused();
      if(state.stop) throw new StoppedError();
      checkoutUiClicked.add(bundleId); // Prevent double-click even if checkout result is unclear.
      c.button.click(); // Exactly once. Never retry a potentially completed order.
      log('Clicked official FREE Checkout Add to library once; verifying final ownership is still necessary.');
      return {phase:'checkout-clicked',verifiedInLibrary:false,bundleId};
    } finally { checkoutUiBusy=false; }
  }
  function hidePanel() { if (panel) panel.hidden = true; }
  window.fabCollector = {
    version: VERSION, preview, start, status, report, specialReport, bundleReport,
    cartStatus, openCart, verifyBundleCheckout, claimCurrentFreeBundle,
    exportHistory, exportCsv, history: () => ({...history}), diagnostics: () => [...diagnostics.values()],
    resetSession, clearSkipped, retryNow, retryFailedFromPage, showPanel, hidePanel,
    pause() { state.paused = true; log('Paused; current request may finish'); refreshPanel(); },
    resume() { state.paused = false; forceCheck = true; log('Resumed'); refreshPanel(); },
    stop() { triggerStop(); log('Stop requested'); },
    dispose() { window.removeEventListener('online', onlineListener); panel?.remove(); }
  };
  log(`v${VERSION} loaded. Use the panel's Claim batch button or call start() from the Console.`);
  showPanel();
})();
