// ==UserScript==
// @name         Fab Batch Collector — Desktop + Android
// @namespace    https://github.com/disini/fab-batch-collector
// @version      2.9.2
// @description  Adaptive rate-limited free Listing collection with guarded Bundle checkout and recovery.
// @author       Fab Batch Collector Contributors
// @match        https://www.fab.com/*
// @run-at       document-idle
// @noframes
// @grant        none
// ==/UserScript==

/**
 * Fab Batch Collector v2.9.2 — Desktop + Android (unofficial, experimental)
 * https://github.com/disini/fab-batch-collector
 * Adapted from Bathur's Fab Batch Add Enhanced:
 * https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f
 *
 * No requests to add assets are made until you explicitly start a non-dry run.
 * The internal Fab endpoints and HTML structure are undocumented and may change.
 */
(() => {
  'use strict';
  const VERSION = '2.9.2';
  const PREFIX = '[FabCollector]';
  const HISTORY_KEY = 'fab-batch-collector-v2.1-history';
  const V2_KEY = 'fab-batch-collector-v2';
  const CHECKPOINT_KEY = 'fab-batch-collector-v2.7.4-checkpoint'; // Retained for v2.7.4 upgrade compatibility.
  const EVENTS_KEY = 'fab-batch-collector-v2.7.4-events'; // Retain existing diagnostics.
  const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  // The Android userscript cannot rely on desktop-style popup windows. On a
  // tablet, each Bundle uses a persisted same-tab handoff instead.
  const MOBILE = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent || '');
  const HISTORY_IMPORT_MAX_BYTES = 20 * 1024 * 1024;
  const MOBILE_WORKER_PATTERN = /^\/bundles\/([a-f\d-]{36})(?:\/|$)/i;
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
  document.getElementById('fab-collector-v27-panel')?.remove();
  document.getElementById('fab-collector-bundle-frame')?.remove();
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
    cartStatus: 'not-checked', lastCartCheck: null,
    claimMode: 'direct', cartBatchSize: 25, cartStaged: 0, directConcurrency: 4, adaptiveConcurrency: 4, rateLimitCount: 0, cooldownUntil: null, rateLimitedStopped: false,
    metrics: {listingMs:0, listingCount:0, cartMs:0, cartCount:0, checkoutUiMs:0},
    bundleRunner: 'idle', bundlesCheckoutPending: 0,
    captchaWaiting: false, captchaPhase: null, captchaStartedAt: null, captchaResolutions: 0,
    catalogPages: 0, catalogMode: 'dom', catalogLastPage: 0, catalogError: null,
  };
  const processedThisSession = new Set();
  const seenOnPage = new Map();
  const seenBundles = new Map(); // Bundles have a different purchase/claim flow. Never use listing POST for them.
  const aborts = new Set();
  const history = {};
  const diagnostics = new Map();
  const NETWORK = { getRetries: 2, getDelayMs: [1500, 4000], probeMs: 30000, requestTimeoutMs: 30000 };
  // Respect server rate limits. A received HTTP 429 is a definite rejection, not
  // evidence that an ambiguous POST succeeded. Never automatically replay a POST.
  const RATE_LIMIT_DEFAULT_MS = 60000;
  const RATE_LIMIT_MAX_WAIT_MS = 30*60000;
  let adaptiveConcurrency = 4;
  let successfulPostStreak = 0;
  let rateLimitRetryTail = Promise.resolve();
  function queueRateLimitedRetry(fn) {
    const job = rateLimitRetryTail.then(fn);
    rateLimitRetryTail = job.then(()=>undefined,()=>undefined);
    return job;
  }
  function parseRetryAfter(value, now=Date.now()) {
    if (!value) return RATE_LIMIT_DEFAULT_MS;
    const v=String(value).trim();
    const sec=/^\d+$/.test(v) ? Number(v) : NaN;
    if(Number.isFinite(sec)) return Math.max(1000,sec*1000);
    const date=Date.parse(v);
    return Number.isFinite(date) ? Math.max(1000,date-now) : RATE_LIMIT_DEFAULT_MS;
  }
  function noteRateLimit(res) {
    state.rateLimitCount++;
    successfulPostStreak=0;
    const retryMs=parseRetryAfter(res.headers?.get?.('Retry-After'));
    const waitMs=Math.max(RATE_LIMIT_DEFAULT_MS,retryMs);
    const until=Date.now()+waitMs;
    state.cooldownUntil=new Date(until).toISOString();
    state.connection='rate-limited';
    adaptiveConcurrency=Math.max(1,Math.floor(adaptiveConcurrency/2));
    state.adaptiveConcurrency=adaptiveConcurrency;
    state.lastNetworkIssue=`HTTP 429; server cooldown ${Math.ceil(waitMs/1000)}s`;
    if(checkpoint) {checkpoint.rateLimit={until:state.cooldownUntil, concurrency:adaptiveConcurrency};saveCheckpoint();}
    trace('warning','rate-limit',null,`${state.lastNetworkIssue}; parallel reduced to ${adaptiveConcurrency}`);
    warn('HTTP 429: pausing submissions, reducing concurrency to',adaptiveConcurrency,
      'and preserving the current checkpoint. Retry-After respected where supplied.');
    refreshPanel();
    return waitMs;
  }
  class RateLimitError extends Error {
    constructor(waitMs){super('HTTP 429');this.name='RateLimitError';this.code=429;this.waitMs=waitMs;}
  }
  async function waitRateLimit() {
    const until=Date.parse(state.cooldownUntil||'');
    if(!Number.isFinite(until)||until<=Date.now()) {
      if(state.connection==='rate-limited')state.connection='online';
      state.cooldownUntil=null;
      return;
    }
    if(until-Date.now()>RATE_LIMIT_MAX_WAIT_MS)
      throw new RateLimitError(until-Date.now());
    while(Date.now()<until) {
      if(state.stop) throw new StoppedError();
      await sleep(Math.min(1000,Math.max(1,until-Date.now())));
    }
    if(state.connection==='rate-limited')state.connection='online';
    state.cooldownUntil=null;
    refreshPanel();
  }
  function noteSuccessfulPost() {
    successfulPostStreak++;
    // Grow cautiously: only after 40 confirmed writes, never beyond the chosen cap.
    if(successfulPostStreak>=40 && adaptiveConcurrency<state.directConcurrency) {
      adaptiveConcurrency++;
      state.adaptiveConcurrency=adaptiveConcurrency;
      successfulPostStreak=0;
      trace('info','parallel-increase',null,`Adaptive concurrency increased to ${adaptiveConcurrency}`);
    }
  }
  const MIN_BATCH = 1;
  const MAX_BATCH = 99999;
  const MAX_BUNDLES_IN_CART = 400; // Keep the Fab cart small; check out before collecting more.
  const MAX_DISCOVERY_STALLS = 9;
  const API_DISCOVERY_AFTER_STALLS = 2;
  const API_DISCOVERY_PAGE_SIZE = 24; // Fab's currently observed upper bound per search page.
  const API_DISCOVERY_PAGES_PER_BURST = 8;
  const API_DISCOVERY_MAX_PAGES = 3000; // Read-only pagination guard. // Repeated lazy-load checks; do not mistake a slow server for completion.
  const bundleCartedInSession = new Map();
  let checkpoint = null;
  let catalogDiscovery = null; // Read-only search pagination, checkpointed per filter scope.
  const journal = [];
  let runner = null; // one reusable popup (or visible same-origin iframe fallback)
  let runnerWatchTimer = null;
  let forceCheck = false;
  let panel;
  let mobileHandoff = false;
  let mobileQuickToggle = null;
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
    catch (e) {
      state.stop=true;state.lastError='Claim history could not be saved: '+String(e.message||e);
      console.error(PREFIX,state.lastError,'Stopping automatic operations to prevent loss of claim records.');
    }
  }
  // Checkpoints contain public listing IDs, progress and selected settings, never
  // credentials, CSRF values, CAPTCHA responses, session cookies or tokens.
  function validCheckpoint(raw) {
    return raw && ['2.7.4','2.7.5','2.7.6','2.7.7','2.7.8','2.7.9','2.8.0','2.8.1','2.9.0','2.9.1',VERSION].includes(raw.version) && raw.options &&
      Number.isInteger(raw.options.limit) && raw.options.limit >= MIN_BATCH &&
      raw.options.limit <= MAX_BATCH && Array.isArray(raw.queue) &&
      Array.isArray(raw.completed) && raw.stats &&
      raw.queue.every(x => x && UUID.test(x.id) && ['listing','bundle'].includes(x.kind));
  }
  function loadCheckpoint() {
    const raw = readJSON(CHECKPOINT_KEY);
    return validCheckpoint(raw) ? raw : null;
  }
  checkpoint = loadCheckpoint();
  if (checkpoint && checkpoint.version !== VERSION) {
    checkpoint.version = VERSION; // Keep the old queue, completed IDs and write-ahead state.
    saveCheckpoint();
  }
  try { const saved = JSON.parse(localStorage.getItem(EVENTS_KEY) || '[]');
    if (Array.isArray(saved)) journal.push(...saved.slice(-150)); } catch {}
  function trace(level, phase, item, details) {
    const entry = {at:new Date().toISOString(),level,phase,
      resource:item ? `${item.kind === 'bundle' ? 'bundle:' : ''}${item.id}` : '',
      message:String(details || '').slice(0,450)};
    journal.push(entry);
    if (journal.length > 150) journal.splice(0,journal.length-150);
    try { localStorage.setItem(EVENTS_KEY,JSON.stringify(journal)); }
    catch(e) {warn('Event log storage failed:',e.message);}
  }
  function saveCheckpoint() {
    if (!checkpoint) return;
    checkpoint.updatedAt = new Date().toISOString();
    try {localStorage.setItem(CHECKPOINT_KEY,JSON.stringify(checkpoint));}
    catch(e) {
      state.stop=true;state.lastError='Checkpoint could not be saved: '+String(e.message||e);
      console.error(PREFIX,state.lastError,'Stopping automatic operations before further submissions.');
    }
  }
  function checkpointStep(item, phase, extras={}) {
    if (!checkpoint || !item) return;
    const old=checkpoint.current && checkpoint.current.id===item.id &&
      checkpoint.current.kind===item.kind ? checkpoint.current : null;
    checkpoint.current={id:item.id,kind:item.kind,name:item.name,
      phase, ...old, ...extras};
    checkpoint.current.phase=phase;
    saveCheckpoint();
  }
  function checkpointQueue() {
    if (!checkpoint) return;
    const entries=[...seenOnPage.values()].map(x=>({...x,kind:'listing'}))
      .concat([...seenBundles.values()]);
    const existing=new Set(checkpoint.queue.map(x=>`${x.kind}:${x.id}`));
    for (const item of entries) {
      const key=`${item.kind}:${item.id}`;
      if (!existing.has(key)) {checkpoint.queue.push(item);existing.add(key);}
    }
    saveCheckpoint();
  }
  function clearCheckpoint() {
    checkpoint=null;
    try {localStorage.removeItem(CHECKPOINT_KEY);} catch {}
  }
  function savedBatch() {
    return checkpoint ? {updatedAt:checkpoint.updatedAt, mobile:checkpoint.mobile || null, current:checkpoint.current || null,
      completed:checkpoint.completed.length, queued:checkpoint.queue.length,
      options:{...checkpoint.options}, stats:{...checkpoint.stats},
      discovery:checkpoint.discovery ? {pages:checkpoint.discovery.pages||0,
        cursorAvailable:!!checkpoint.discovery.cursor, exhausted:!!checkpoint.discovery.exhausted,
        scope:checkpoint.discovery.scope||''} : null} : null;
  }
  function eventLog() {return journal.map(x=>({...x}));}
  function downloadDiagnostics() {
    const data={version:VERSION,at:new Date().toISOString(),checkpoint:savedBatch(),
      events:eventLog(),errors:Object.entries(history).filter(([,h])=>
        ['failed','rate_limited','needs_review','checkout_uncertain','uncertain','captcha_waiting'].includes(h.result))
        .map(([id,h])=>({id,...h}))};
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;
    link.download='fab-collector-v2.9.2-diagnostics.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1500);
  }

  // Older versions treated a partial member notice or owning ALL child assets
  // as evidence of buying a Bundle. Neither proves the Bundle order itself.
  // Downgrade only member-based historical evidence; never release a pending
  // or uncertain checkout merely because it looks unclaimed.
  let invalidBundleVerifications = 0;
  for (const [key, h] of Object.entries(history)) {
    if (!key.startsWith('bundle:') || h?.result !== 'verified') continue;
    if (/^Fab detail page (?:already shows|shows) Saved in My Library$/i.test(h.note || '') ||
        /(?:confirms ownership of all|ownership of all \d+|all \d+ (?:Bundle )?members|Recovered pending checkout: Fab confirms ownership)/i.test(h.note || '')) {
      h.result = 'needs_review';
      h.note = 'v2.7.6 migrated member-only evidence: owning child assets does not prove a Bundle checkout. ' +
        String(h.note || '').slice(0,180);
      invalidBundleVerifications++;
    }
  }
  if (invalidBundleVerifications) {
    persist();
    warn(`Reclassified ${invalidBundleVerifications} legacy Bundle records as needs_review: child ownership cannot prove Bundle checkout.`);
  }

  function record(item, result, note = '', tier = null, attribution = {}) {
    // Existing records are updated only when a new result has been received.
    // No credentials, cookies, or offer IDs are stored.
    const key = item.kind === 'bundle' ? `bundle:${item.id}` : item.id;
    history[key] = {
      kind: item.kind || 'listing', name: item.name, result,
      tier: tier ?? history[key]?.tier ?? null, note,
      url: item.kind === 'bundle' ? `https://www.fab.com/bundles/${item.id}` : `https://www.fab.com/listings/${item.id}`,
      author: attribution.author || history[key]?.author || '',
      licenseUrl: attribution.licenseUrl || history[key]?.licenseUrl || '',
      at: new Date().toISOString()
    };
    persist();
    if (['failed','rate_limited','needs_review','checkout_uncertain','uncertain','captcha_waiting'].includes(result))
      trace(result==='captcha_waiting'?'info':'error','record',item,`${result}: ${note}`);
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
    // A late checkout can succeed after v2.7.7 timed out. Reconcile a prior
    // uncertain result ONLY from this exact Bundle's official saved card.
    for(const item of bundles.values()) {
      const key=`bundle:${item.id}`;
      const old=history[key];
      if (['checkout_pending','checkout_uncertain'].includes(old?.result) &&
          searchBundleCardSaved(item)) {
        record(item,'verified','Official Bundle search card now shows Saved in My Library after earlier uncertain checkout',old.tier);
        trace('info','bundle-late-saved-reconciled',item,'Official exact Bundle search card confirms saved; no repeat checkout');
        log('Reconciled prior uncertain Bundle from official saved card:',item.name);
      }
    }
    return [...bundles.values()];
  }
  // A visible, single search card that explicitly says it is saved is stronger
  // evidence than ownership of individual bundle children. Do not search the
  // whole page: that would match a different card's Saved in My Library label.
  function searchBundleCardSaved(item) {
    for (const a of document.querySelectorAll('a[href*="/bundles/"]')) {
      let id;
      try {id=new URL(a.href,location.href).pathname.match(/^\/bundles\/([a-f\d-]{36})(?:\/|$)/i)?.[1];}
      catch {continue;}
      if (id?.toLowerCase()!==item.id.toLowerCase()) continue;
      let el=a;
      for(let level=0;el && level<6;level++,el=el.parentElement){
        const text=String(el.innerText || el.textContent || '');
        if (/\bsaved\s+in\s+my\s+library\b/i.test(text) &&
            !/\bsome\s+items\s+are\s+already\s+saved\b/i.test(text)) {
          const links=el.querySelectorAll?.('a[href*="/bundles/"]');
          if(!links || links.length <= 1) return true;
        }
        if(el.querySelectorAll?.('a[href*="/bundles/"]')?.length>1)break;
      }
    }
    return false;
  }
  function detailHasBundleSavedState(doc) {
    // A Bundle's own purchase panel may show a static text badge instead of a
    // BUTTON after checkout. Never mistake child-card badges or the partial
    // 'Some items are already saved' warning for the Bundle's badge.
    if (checkoutUiButtons(doc,/^buy now$/i).length) return false;
    const markerControls=checkoutUiButtons(doc,
      /^(?:saved in my library|view in (?:my )?library|go to (?:my )?library)$/i);
    if (markerControls.length===1) return true;
    const normalize=el=>String(el?.innerText||el?.textContent||'')
      .replace(/\u00a0/g,' ').trim().replace(/\s+/g,' ').toLowerCase();
    const candidates=[...doc.querySelectorAll('div,span,p,strong,b,a')];
    const formatHeading=candidates.find(el=>normalize(el)==='included formats' &&
      ![...el.children||[]].some(child=>normalize(child)==='included formats'));
    for(const el of candidates) {
      if(normalize(el)!=='saved in my library') continue;
      if([...(el.children||[])].some(child=>normalize(child)==='saved in my library')) continue;
      if(el.closest?.('a[href*="/listings/"],a[href*="/bundles/"]')) continue;
      // Both the badge and Included formats are in the primary purchase sidebar;
      // badges within 'Items included in this bundle' are farther below.
      const r=el.getBoundingClientRect?.();
      if(!r || r.width<=0 || r.height<=0) continue;
      if(formatHeading) {
        const h=formatHeading.getBoundingClientRect?.();
        if(!h || h.width<=0 || h.height<=0 || r.top>=h.top || r.right<h.left-60) continue;
      } else {
        const width=doc.defaultView?.innerWidth||doc.documentElement?.clientWidth||0;
        if(width>720 && r.left<width*0.45) continue;
      }
      return true;
    }
    // Safe minimal-page fallback; never match a partial-ownership sentence.
    return /^saved in my library$/i.test(String(doc.body?.innerText||'').trim());
  }
  function bundleDirectOwned(item,doc=null) {
    return searchBundleCardSaved(item) || (doc && detailHasBundleSavedState(doc));
  }
  // A prior checkout with unknown outcome MUST NOT be auto-replayed just
  // because a search card looks unclaimed. The user can explicitly release
  // one named record after checking their Fab/Epic order history.
  function approveBundleRetry(id, {confirmedNotPurchased=false}={}) {
    if(state.running) throw Error('Stop the running batch before reviewing Bundle history.');
    if(typeof id!=='string' || !UUID.test(id)) throw Error('Expected the exact Bundle UUID.');
    const key='bundle:'+id.toLowerCase();
    const h=history[key];
    if(!h || !BUNDLE_NEVER_REPOST.has(h.result))
      throw Error('This Bundle has no checkout_uncertain/pending status requiring explicit release.');
    if(confirmedNotPurchased!==true)
      throw Error('First confirm in Fab/Epic order history that no checkout succeeded; then pass {confirmedNotPurchased:true}.');
    const old=h.result;
    history[key]={...h,result:'needs_review',note:`Explicit user review: no completed order found; released previous ${old} (${new Date().toISOString()}). Previous: ${String(h.note||'').slice(0,170)}`};
    persist();
    trace('warning','checkout-manual-release',{id,kind:'bundle',name:h.name},`User released ${old} for one fresh zero-price checkout`);
    log('Bundle released for one guarded zero-price retry:',h.name,'Previous state:',old);
    refreshPanel();
    return {id,previous:old,result:'needs_review',restarted:false};
  }
  // v2.7.5: A stored Bundle 'verified' or 'already' result is NOT a reason
  // to skip a live, read-only entitlement recheck. In particular, older
  // versions could confuse a partially acquired Bundle with full ownership.
  // A previously submitted/uncertain checkout is entirely different: NEVER
  // auto-submit one of those again merely because its card looks unclaimed.
  const BUNDLE_NEVER_REPOST = new Set([
    'checkout_pending', 'checkout_uncertain', 'uncertain', 'cart_uncertain',
    'listing_pending', 'carted', 'cart_pending'
  ]);
  function eligibility(item, options={}, completed=new Set()) {
    const key=item.kind==='bundle' ? `bundle:${item.id}` : item.id;
    const previous=history[key]?.result || 'new';
    if(completed.has(key)) return {eligible:false,previous,reason:'completed in saved/current batch'};
    if(options.retryOnlyFailed && previous!=='failed')
      return {eligible:false,previous,reason:'retry-only-failed filter'};
    if(processedThisSession.has(key))
      return {eligible:false,previous,reason:'processed in this batch session'};
    if(item.kind==='bundle') {
      if(BUNDLE_NEVER_REPOST.has(previous))
        return {eligible:false,previous,reason:'checkout/submission status requires ownership-only review; NEVER resubmit automatically'};
      if(['verified','already','accepted'].includes(previous))
        return {eligible:true,previous,reason:'recheck recorded Bundle ownership before any checkout'};
    } else if(['accepted','already','verified','carted','uncertain','cart_uncertain',
                'listing_pending','checkout_pending','checkout_uncertain','cart_pending'].includes(previous)) {
      return {eligible:false,previous,reason:'existing Listing claim/pending submission'};
    }
    if(previous==='skipped' && !options.retrySkipped)
      return {eligible:false,previous,reason:'skipped; retrySkipped is off'};
    if(previous==='needs_review' && !options.retrySkipped)
      return {eligible:false,previous,reason:'needs_review; retrySkipped is off'};
    if(previous==='failed' && !options.retryFailed)
      return {eligible:false,previous,reason:'failed; retryFailed is off'};
    return {eligible:true,previous,reason:previous==='new'?'not previously attempted':'retryable pre-submit status'};
  }
  function bundleAudit(options={}) {
    collectBundles();
    const results=[...seenBundles.values()].map(item=>{
      const e=eligibility(item,{retrySkipped:true,retryFailed:true,...options});
      return {name:item.name,id:item.id,history:e.previous,cardSaved:searchBundleCardSaved(item),
        eligible:e.eligible,reason:e.reason,
        nextAction:BUNDLE_NEVER_REPOST.has(e.previous)
          ? `Review Fab/Epic order history; only if no purchase: fabCollector.approveBundleRetry('${item.id}', {confirmedNotPurchased:true})`
          : (e.eligible ? 'Eligible for guarded free Checkout inspection' : 'Excluded by current queue/history')};
    });
    console.table(results);
    const blocked=results.filter(r=>!r.eligible);
    log(`Bundle audit: ${results.length} found; ${results.length-blocked.length} can be inspected; ${blocked.length} blocked.`,
      blocked.length?'Blocked submissions will NOT be automatically replayed. See nextAction for explicit audit steps.':'');
    return results;
  }
  function bundlePriority(item) {
    // The search card's 'Saved in My Library' marker is a scheduling hint,
    // NOT evidence of actual ownership. Prefer unmarked cards for Test ×1.
    const prior=history[`bundle:${item.id}`]?.result || 'new';
    const searchCardSaysSaved=/saved\s+in\s+my\s+library/i.test(item.name||'');
    return (searchCardSaysSaved ? 100 : 0) +
      (['verified','already'].includes(prior) ? 10 : 0);
  }
  function bundleReport() {
    collectBundles();
    const result = [...seenBundles.values()];
    console.table(result.map(b => ({
      name: b.name, id: b.id, url: `https://www.fab.com/bundles/${b.id}`,
      status: history[`bundle:${b.id}`]?.result || 'new',
      eligibility: eligibility(b,{retrySkipped:true,retryFailed:true}).reason
    })));
    log(`${result.length} Bundle(s) observed. Claim batch will open and verify free Bundle checkouts.`);
    return { observed: result.length, bundles: result };
  }
  function status() {
    collect();
    return { ...state, mode:MOBILE?'android-same-tab':'desktop-popup', pageVisible: collect().length, discoveredThisSession: seenOnPage.size,
      processedThisSession: processedThisSession.size,
      bundlesVisible: collectBundles().length, bundlesObserved: seenBundles.size,
      savedHistory: Object.keys(history).length, savedBatch:savedBatch(),
      eventLogEntries:journal.length,
      bundleCartPending: Object.values(history).filter(h => h.kind === 'bundle' && h.result === 'carted').length,
      bundleCheckoutPending: Object.values(history).filter(h => h.kind === 'bundle' &&
        ['checkout_pending','checkout_uncertain'].includes(h.result)).length };
  }
  function preview() {
    const items = collect();
    const bundles = collectBundles();
    console.table(items.slice(0, 30).map(x => ({ name: x.name, id: x.id,
      history: history[x.id]?.result || 'new' })));
    log('Listings visible:', items.length, '| listings observed:', seenOnPage.size,
      '| bundles visible:', bundles.length, '| CSRF:', csrf() ? 'present' : 'missing');
    if (bundles.length) log(`${bundles.length} Bundle(s) discovered; Claim batch now processes listings AND free Bundle checkouts.`);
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
      if (res.status===429) throw new RateLimitError(noteRateLimit(res));
      if ([401,403].includes(res.status)) {
        triggerStop(); // Authorization errors must not be automatically retried.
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
      trace('info','network-recovered',null,'Fab GET request succeeded after network interruption');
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
      await waitRateLimit();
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
          trace('error','post-uncertain',null,`POST ${url} resulted in ${String(e.message||e)}`);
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
        await waitRateLimit();
        const result = await fetchOnce(url, opts, 'GET');
        connectionRecovered();
        return result;
      } catch (e) {
        if (state.stop) throw e instanceof HttpError ? e : new StoppedError();
        if(e instanceof RateLimitError) {
          if(attempt===NETWORK.getRetries)throw e;
          lastError=e;
          continue;
        }
        if (!temporaryGetError(e)) throw e; // HTTP 404/400 etc: do not network-loop.
        lastError = e;
        state.lastNetworkIssue = describeError(e);
        refreshPanel();
      }
    }
    state.connectionInterruptions++;
    trace('warning','network-unavailable',null,`GET ${url} exhausted retries: ${state.lastNetworkIssue}`);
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
        await waitRateLimit();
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
    // Persist a write-ahead marker BEFORE sending the Listing POST, so a
    // reload cannot unknowingly submit it twice.
    record(item,'listing_pending','Listing POST about to be sent; verify ownership before retrying',selected.tier,attribution);
    checkpointStep(item,'listing_pending',{tier:selected.tier});
    if(state.stop) throw new StoppedError();
    trace('info','listing-post-pending',item,'Write-ahead marker persisted');
    const claimUrl=`/i/listings/${item.id}/add-to-library`;
    const claimOpts={method:'POST',body:form,
      headers:{Accept:'application/json, text/plain, */*',
        'X-CSRFToken':token,'X-Requested-With':'XMLHttpRequest'}};
    let res;
    try {
      res=await request(claimUrl,claimOpts);
    } catch(e) {
      if(!(e instanceof RateLimitError))throw e;
      // A definite HTTP 429 rejected this attempt. Respect the server cooldown,
      // verify ownership READ-ONLY, then at most ONE re-attempt. Never auto-retry
      // an ambiguous POST (timeout, lost connection, 5xx).
      record(item,'rate_limited',`HTTP 429; cooling down until ${state.cooldownUntil}`,selected.tier,attribution);
      checkpointStep(item,'rate_limited');
      const retried=await queueRateLimitedRetry(async()=>{
        await waitRateLimit();
        if(state.stop)throw new StoppedError();
        if(await ownershipState(item.id)) {
          record(item,'already','Already owned after rate limit; no second POST',selected.tier,attribution);
          return 'already';
        }
        record(item,'listing_pending','One guarded retry after explicit HTTP 429; write-ahead marker',selected.tier,attribution);
        checkpointStep(item,'listing_pending',{tier:selected.tier});
        trace('info','rate-limit-retry',item,'Explicit 429: one serialized retry after cooldown and ownership check');
        const answer=await request(claimUrl,claimOpts); // A second 429 pauses the batch.
        await sleep(750); // Avoid a simultaneous retry burst from the previous group.
        return answer;
      });
      if(retried==='already')return 'already';
      res=retried;
    }
    if (res.status === 409) {
      state.already++;
      record(item, 'already', 'Server reported already in library', selected.tier, attribution);
      log('Already in library:', item.name);
      return 'already';
    }
    noteSuccessfulPost();
    state.accepted++;
    state.licenseCounts[selected.tier] = (state.licenseCounts[selected.tier] || 0) + 1;
    record(item, 'accepted', selected.tier === 'cc-by'
      ? 'HTTP success; CC-BY attribution required; confirm in My Library'
      : 'HTTP success; confirm in My Library', selected.tier, attribution);
    log('Server accepted:', item.name, `[${selected.tier}]`,
      selected.tier === 'cc-by' ? '(attribution required; verify in My Library)' : '(verify in My Library)');
    return 'accepted';
  }

  // v2.9: verified zero-value cart staging; checkout is a SEPARATE official step.
  // Stage only items whose exact cart line and zero price are confirmed.
  // No CAPTCHA bypass, no paid orders and no automatic retry of a submitted checkout.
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
    // Write-ahead record: an interrupted cart POST cannot be blindly repeated.
    record(item, 'cart_pending', 'Cart POST about to be sent; inspect official cart before retrying', choice.tier);
    checkpointStep(item, 'cart_pending', {tier:choice.tier});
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
      throw new UnknownPostResultError('Cart POST was sent, but the final cart state is uncertain. ' +
        'Review the Fab cart manually before another attempt: ' + (e.message || e));
    }
  }
  async function processBundle(item, opt) {
    if (searchBundleCardSaved(item)) {
      state.already++;record(item,'verified','Official Bundle search card already shows saved');
      return 'already';
    }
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
        state.cartStaged++;
        record(item, 'carted', 'Confirmed zero in Fab cart; checkout not completed', choice.tier);
        log('BUNDLE STAGED IN ZERO-PRICE CART (not acquired):', item.name, `[${choice.tier}]`,
          'Finish the official cart checkout separately; this is not a successful claim.');
        return 'carted';
      }
    }
    state.bundlesSkipped++;
    record(item, 'skipped', 'All candidate tiers were charged at cart level');
    warn('Bundle skipped: cart price was not free:', item.name);
    return 'skipped';
  }
  async function processListingCart(item, opt) {
    // Do not infer listing-license IDs from offer IDs. Both must be explicitly
    // supplied by Fab and refer to the same free tier.
    const page=await request(item.url, {headers:{Accept:'text/html'}});
    const html=await page.text();
    const listing=listingData(html,item.id);
    const offersResponse=await request(`/i/listings/${item.id}/prices-infos`,
      {headers:{Accept:'application/json'}});
    const prices=await offersResponse.json();
    const chosen=selectStandardOffer(prices, Array.isArray(listing.licenses)?listing.licenses:[],
      opt.tier,opt.fallbackToPersonal);
    if(!chosen.offer) {
      // CC-BY and listings with unknown metadata remain on the proven direct path.
      trace('info','cart-listing-direct-fallback',item,'No unambiguous free standard cart license');
      return processItem(item,opt);
    }
    if(opt.dryRun) {state.dryRuns++;return 'dryRun';}
    const matches=(listing.licenses||[]).filter(l=>l.offerId===chosen.offer.offerId &&
      typeof l.listingLicenseId==='string' && l.listingLicenseId.length>0);
    if(matches.length!==1) {
      trace('info','cart-listing-direct-fallback',item,'Listing cart-license ID missing or ambiguous');
      return processItem(item,opt);
    }
    if(await ownershipState(item.id)) {
      state.already++;record(item,'already','Ownership endpoint confirms acquired',chosen.tier);
      return 'already';
    }
    await ensureCartScope();
    const result=await addBundleLicenseToCart(item,{tier:chosen.tier,licenseId:matches[0].listingLicenseId});
    if(result==='carted') {
      record(item,'carted','Zero-price cart line verified; checkout NOT submitted',chosen.tier);
      state.cartStaged++;
      log('LISTING STAGED IN FREE CART:',item.name,'(not acquired)');
      return 'carted';
    }
    // A charged line was removed. Fall back to the existing direct-free flow.
    return processItem(item,opt);
  }

  // v2.7: Unified search-page batch runner. A single reusable Fab window is opened
  // synchronously by the panel's Claim batch click. If popups are blocked, use a
  // visible same-origin iframe. No hand-written checkout API or CAPTCHA bypass.
  function prepareBundleRunner() {
    if (MOBILE) {
      if (!runner) runner={kind:'same-tab'};
      state.bundleRunner='same-tab';
      return runner;
    }
    if (runner?.kind === 'window' && runner.win.closed) {runner=null;state.bundleRunner='idle';}
    if (runner) return runner;
    let popup = null;
    try {
      if (typeof window.open === 'function')
        popup = window.open('about:blank', 'FabCollectorBundleRunner', 'width=1040,height=820');
    } catch { /* Popup may be disabled by the browser. */ }
    if (popup && !popup.closed) {
      runner = {kind:'window', win:popup};
      state.bundleRunner = 'window';
      log('Bundle runner opened. The same window will be reused for every Bundle.');
    } else {
      const frame = document.createElement('iframe');
      frame.id = 'fab-collector-bundle-frame';
      frame.title = 'Fab Collector automatic free Bundle checkout runner';
      frame.style.cssText = [
        'position:fixed','left:12px','top:50px','width:min(760px,calc(100vw - 360px))',
        'min-width:360px','height:min(670px,calc(100vh - 90px))',
        'z-index:2147483643','background:#fff','border:3px solid #2563eb',
        'box-shadow:0 6px 22px #0008'
      ].join(';');
      document.body.appendChild(frame);
      runner = {kind:'iframe', frame};
      state.bundleRunner = 'iframe';
      warn('Popup was blocked; using a visible same-origin iframe. If Fab blocks framing, Bundle processing will stop safely.');
    }
    refreshPanel();
    return runner;
  }
  function runnerDocument() {
    if (!runner) return null;
    if (runner.kind === 'same-tab') return document;
    try {
      if (runner.kind === 'window') {
        if (runner.win.closed) return null;
        return runner.win.document;
      }
      return runner.frame.contentDocument;
    } catch { return null; }
  }
  function runnerPathname() {
    try {
      if (runner?.kind === 'same-tab') return location.pathname;
      if (runner?.kind === 'window') return runner.win.location.pathname;
      return runner?.frame.contentWindow?.location.pathname || '';
    } catch { return ''; }
  }
  function cancelRunnerWatch() {
    if(runnerWatchTimer!==null) clearTimeout(runnerWatchTimer);
    runnerWatchTimer=null;
  }
  function reconcileLateRunnerSuccess(item) {
    const doc=runnerDocument();
    if(!doc?.body || captchaVisibleIn(doc)) return false;
    const currentId=runnerPathname().match(/^\/bundles\/([a-f\d-]{36})(?:\/|$)/i)?.[1];
    if(currentId?.toLowerCase()!==item.id.toLowerCase()) return false;
    if(!bundleDirectOwned(item,doc)) return false;
    const old=history[`bundle:${item.id}`];
    if(!['checkout_pending','checkout_uncertain'].includes(old?.result)) return false;
    record(item,'verified','Official Bundle saved state appeared after delayed checkout verification',old.tier);
    state.bundlesVerified++;
    state.uncertain=Math.max(0,state.uncertain-1);
    if(state.lastRun) state.lastRun={...state.lastRun,
      uncertain:Math.max(0,(state.lastRun.uncertain||0)-1),
      verified:(state.lastRun.verified||0)+1};
    if(checkpoint) {
      checkpoint.stats={...checkpoint.stats,
        uncertain:Math.max(0,(checkpoint.stats?.uncertain||0)-1),
        verified:(checkpoint.stats?.verified||0)+1};
      saveCheckpoint(); // Leave remaining queued work intact; no duplicate submissions.
    }
    trace('info','bundle-late-verified',item,'Official saved state confirmed after checkout; closing runner');
    log('BUNDLE VERIFIED AFTER DELAY:',item.name,'— closing finished Bundle window.');
    finishRunner(true);
    return true;
  }
  function watchLateRunnerSuccess(item) {
    cancelRunnerWatch();
    if(!runner || !item) return;
    const watchedRunner=runner, since=Date.now();
    const tick=()=>{
      runnerWatchTimer=null;
      if(runner!==watchedRunner || state.running) return;
      if(watchedRunner.kind==='window' && watchedRunner.win.closed) {
        runner=null; state.bundleRunner='idle';refreshPanel();return;
      }
      if(reconcileLateRunnerSuccess(item)) return;
      if(Date.now()-since<120000) runnerWatchTimer=setTimeout(tick,1800);
      else warn('Bundle still unconfirmed after late-saved observation; keeping its window open for review:',item.name);
    };
    runnerWatchTimer=setTimeout(tick,1800);
  }
  function finishRunner(force=false) {
    if (!runner) return;
    cancelRunnerWatch();
    if (runner.kind === 'same-tab') {runner=null;state.bundleRunner='idle';return true;}
    if (!force && (state.lastRun?.uncertain > 0 || state.lastRun?.bundleReview > 0 || state.stop)) {
      warn('Keeping the Bundle runner open for manual review of this batch.');
      return;
    }
    let closed=false;
    try {
      if (runner.kind === 'window') {
        runner.win.close();
        closed=!!runner.win.closed;
      } else {
        runner.frame.remove();
        closed=true;
      }
    } catch { /* The browser may refuse to close a user-owned window. */ }
    if(!closed) {
      warn('Browser prevented automatic closing. The existing Bundle runner will be reused; close it manually if desired.');
      return false;
    }
    runner=null;
    state.bundleRunner='idle';
    log('Bundle runner window closed automatically.');
    refreshPanel();
    return true;
  }
  async function navigateBundleRunner(item) {
    if (!runner) prepareBundleRunner();
    if (runner.kind === 'same-tab') {
      const shown=MOBILE_WORKER_PATTERN.exec(location.pathname)?.[1];
      if (shown?.toLowerCase()!==item.id.toLowerCase())
        throw new BundleReviewError('Same-tab Bundle worker must be on its own Bundle detail page.');
      // React may hydrate after userscript document-idle; the normal license
      // and Buy-now waits below handle the remaining page readiness.
      return document;
    }
    const url = new URL(`/bundles/${item.id}`, location.origin).href;
    if (runner.kind === 'window' && runner.win.closed)
      throw new BundleReviewError('Bundle runner window was closed; restart via Claim batch.');
    try {
      if (runner.kind === 'window') runner.win.location.assign(url);
      else runner.frame.src=url;
    } catch (e) { throw new BundleReviewError('Cannot navigate Bundle runner: '+e.message); }
    const deadline=Date.now()+40000;
    while (Date.now()<deadline) {
      if (state.stop) throw new StoppedError();
      await waitIfPaused();
      const doc=runnerDocument();
      const match=runnerPathname().match(/^\/bundles\/([a-f\d-]{36})(?:\/|$)/i);
      if (doc?.body && match?.[1]?.toLowerCase()===item.id.toLowerCase() &&
          doc.readyState!=='loading') return doc;
      await sleep(300);
    }
    throw new BundleReviewError('Fab Bundle page could not load in the runner (iframe blocked, popup closed, or timeout).');
  }
  function bundleFromPage(doc, id) {
    try {
      const script=doc.getElementById('js-json-data-prefetched-data');
      const data=JSON.parse(script?.textContent || '{}');
      const listings=data?.initialState?.entities?.listings || {};
      return listings[id] || Object.values(listings).find(x=>x?.uid===id || x?.id===id) || null;
    } catch { return null; }
  }
  async function bundleMetadata(item, doc) {
    const embedded=bundleFromPage(doc,item.id);
    if (embedded?.licenses?.length) return embedded;
    let lastError;
    for (const endpoint of [`/i/listings/${item.id}`, `/i/bundles/${item.id}`]) {
      try {
        const response=await request(endpoint,{headers:{Accept:'application/json'}});
        const json=await response.json();
        const bundle=json?.listing || json?.bundle || json;
        if (Array.isArray(bundle?.licenses) && bundle.licenses.length) return bundle;
      } catch (e) {
        if (state.stop) throw e;
        lastError=e;
      }
    }
    throw new BundleReviewError('Could not identify Bundle license tiers and prices from Fab metadata'+
      (lastError ? ` (${lastError.message})` : '')+'.');
  }
  function freeBundleTierChoices(bundle, tier='professional', fallback=true) {
    const order=tier==='professional' && fallback ? ['professional','personal'] : [tier];
    const licenses=Array.isArray(bundle?.licenses)?bundle.licenses:[];
    return order.flatMap(name=> {
      const matches=licenses.filter(l => String(l?.slug||'').toLowerCase()===name &&
        tierIsFree(l?.priceTier) && typeof l?.offerId==='string' && l.offerId.trim());
      return matches.length===1 ? [{tier:name,offerId:matches[0].offerId, license:matches[0]}] : [];
    });
  }
  function visibleCheckoutIn(doc) {
    // Only use the official checkout iframe (not any "Add to My Library" button
    // on a resource card). The iframe and its content must be same-origin.
    const frames=[...doc.querySelectorAll('iframe')].filter(f=>{
      try {return new URL(f.getAttribute('src')||'',doc.location?.href||location.href)
        .pathname==='/payment/web/purchase';}catch{return false;}
    });
    if (frames.length!==1) return {status:'not-found'};
    const frame=frames[0];
    let checkoutDoc;
    try {checkoutDoc=frame.contentDocument;}catch{}
    if (!checkoutDoc?.body) return {status:'inaccessible'};
    const buttons=checkoutUiButtons(checkoutDoc,/^add to library$/i);
    if (buttons.length!==1) return {status:'waiting'};
    const txt=(checkoutDoc.body.innerText || '').replace(/\u00a0/g,' ');
    // Strict zero condition: the free message AND at least one explicit zero
    // currency amount; reject if ANY displayed currency amount is non-zero.
    const amounts=[...txt.matchAll(/(?:[$€£¥￥]|USD|JPY|EUR|GBP|CNY)\s*(\d[\d,.]*)/gi)]
      .map(m=>Number(m[1].replace(/,/g,'')));
    const saysFree=/this\s+is\s+free\b/i.test(txt);
    const allZero=amounts.length>0 && amounts.every(x=>Number.isFinite(x)&&x===0);
    const challenge=[...checkoutDoc.querySelectorAll('iframe')].some(f=>{
      try {const r=f.getBoundingClientRect();
        return /hcaptcha|recaptcha/i.test(f.getAttribute('src')||f.src||'') &&
          checkoutUiVisible(f) && r.width>=250 && r.height>=240;
      } catch {return false;}
    }) || /verify you are human|complete the captcha|security challenge/i.test(txt);
    return {status:'ready',doc:checkoutDoc,frame,button:buttons[0],saysFree,allZero,challenge,amounts};
  }
  function checkoutOfferVerified(frame, choices) {
    // Fab's checkout URL encodes its selected offer. Never assume that the
    // first free offer is Professional, nor rewrite the checkout URL.
    let search='';
    try {search=new URL(frame.getAttribute('src')||'',location.origin).searchParams.get('offers')||'';}
    catch{return null;}
    if (!search) return null;
    const normalized=search.toLowerCase().replace(/-/g,'');
    const matched=choices.filter(c=> normalized.includes(String(c.offerId).toLowerCase().replace(/-/g,'')));
    return matched.length===1 ? matched[0] : null;
  }
  function captchaVisibleIn(root) {
    // Passive detection only: do not inspect challenge images, click its controls,
    // inject tokens or interact with cross-origin hCaptcha frames.
    const visited=new Set();
    function walk(doc,depth) {
      if (!doc || visited.has(doc) || depth > 3) return false;
      visited.add(doc);
      const text=String(doc.body?.innerText||'');
      if (/verify you are human|complete the captcha|security challenge|please complete (?:the )?verification/i.test(text)) return true;
      for (const f of doc.querySelectorAll?.('iframe') || []) {
        try {
          const rect=f.getBoundingClientRect();
          if (!checkoutUiVisible(f)) continue;
          const src=f.getAttribute?.('src') || f.src || '';
          // Hidden/invisible CAPTCHA widgets do not mean a challenge is active.
          if (/hcaptcha|recaptcha/i.test(src) && rect.width>=240 && rect.height>=200)
            return true;
          // Only look into same-origin documents; cross-origin challenge is opaque.
          if (depth < 3 && f.contentDocument?.body && walk(f.contentDocument,depth+1)) return true;
        } catch { /* Cross-origin frames are intentionally not inspected. */ }
      }
      return false;
    }
    return walk(root,0);
  }
  async function waitForCaptchaClear(doc, phase, item=null) {
    if (!captchaVisibleIn(doc)) return false;
    state.captchaWaiting=true;
    state.captchaPhase=phase;
    state.captchaStartedAt=new Date().toISOString();
    if (item && history[`bundle:${item.id}`]?.result !== 'checkout_pending') {
      record(item,'captcha_waiting',`Human verification required at ${phase}; no checkout submitted.`);
    }
    if (item) checkpointStep(item, phase==='post-submit' ? 'checkout_pending' : 'captcha_waiting',
      {captchaPhase:phase});
    trace('warning','captcha-detected',item,`Waiting for human verification: ${phase}`);
    warn('CAPTCHA detected. Waiting for you to complete Fab verification in the runner window; no automatic CAPTCHA interaction.');
    refreshPanel();
    // Give the page time to finish removing challenge frames. A closed modal
    // is only a signal to RECHECK checkout; not evidence an order succeeded.
    let clearedSince=null;
    try {
      while (!state.stop) {
        await waitIfPaused();
        if (state.stop) break;
        if (captchaVisibleIn(doc)) clearedSince=null;
        else if (clearedSince===null) clearedSince=Date.now();
        else if (Date.now()-clearedSince>=1500) {
          state.captchaResolutions++;
          trace('info','captcha-cleared',item,
            `Challenge no longer visible after ${phase}; rechecking official UI and amounts`);
          log('Visible challenge cleared; rechecking Fab state before continuing.');
          return true;
        }
        await sleep(650);
      }
      throw new StoppedError();
    } finally {
      state.captchaWaiting=false;
      state.captchaPhase=null;
      state.captchaStartedAt=null;
      refreshPanel();
    }
  }
  // v2.7.2: A Bundle can be free at the Personal tier but paid at the
  // Professional tier. Selecting an eligible offer in metadata alone does
  // not select Fab's on-page license control! Select the verified free tier
  // in the official UI BEFORE clicking Buy now. Never choose by option order.
  function licenseUiText(el) {
    return String(el?.innerText || el?.textContent || el?.getAttribute?.('aria-label') || '')
      .replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
  }
  function visibleLicenseControl(doc) {
    const controls = [...doc.querySelectorAll(
      'select,button,[role="combobox"],[role="button"],[aria-haspopup="listbox"],[aria-haspopup="menu"]'
    )].filter(checkoutUiVisible).filter(el => {
      const label=licenseUiText(el);
      return /select\s+a\s+licen[sc]e/i.test(label) ||
        (/(personal|professional)/i.test(label) &&
          (el.matches?.('select,[role="combobox"],[aria-haspopup="listbox"]') ||
           el.getAttribute?.('aria-expanded') !== null && el.getAttribute?.('aria-expanded') !== undefined));
    });
    if (controls.length === 1) return controls[0];
    if (controls.length > 1) throw new BundleReviewError('Multiple license selectors found; stop for manual review.');
    // Some Fab builds use a clickable div with a small inner text span.
    const textNode=[...doc.querySelectorAll('span,div')]
      .find(el=>checkoutUiVisible(el) && el.children.length===0 &&
        /^select\s+a\s+licen[sc]e$/i.test(licenseUiText(el)));
    if (!textNode) return null;
    const parent=textNode.closest('button,[role="combobox"],[role="button"],[aria-haspopup]')
      || textNode.parentElement;
    return parent && checkoutUiVisible(parent) ? parent : null;
  }
  // v2.7.3: Fab's license descriptions may contain an eligibility threshold
  // such as "$100k of revenue". That is NOT a purchase price. Furthermore the
  // dropdown may render both Personal and paid Professional inside one parent.
  // Always scope price checks to exactly one license row before clicking.
  function licenseTierMention(text, tier) {
    return new RegExp('\\b'+tier+'\\b', 'i').test(text);
  }
  function isolatedLicenseText(el, tier) {
    const text = licenseUiText(el);
    const other = tier === 'personal' ? 'professional' : 'personal';
    return licenseTierMention(text, tier) && !licenseTierMention(text, other) &&
      !/select\s+a\s+licen[sc]e/i.test(text);
  }
  function displayedPaidPrices(text) {
    // Only use positive explicit currency *amounts*; do not interpret $100k,
    // $100K or $1m in the Personal/Professional eligibility description as a
    // price. Final checkout remains an independent, mandatory zero check.
    const amounts=[];
    const re=/(?:[$€£¥￥]|USD|JPY|EUR|GBP|CNY)\s*(\d[\d,.]*)([kKmM])?(?![\p{L}\d])/giu;
    for (const match of text.matchAll(re)) {
      if (match[2]) continue; // revenue threshold like "$100k"
      const amount=Number(match[1].replace(/,/g,''));
      if (!Number.isFinite(amount) || amount > 0) amounts.push(amount);
    }
    return amounts;
  }
  function optionExplicitlyFree(text) {
    return /\bfree\b|免费|無料/i.test(text) ||
      /(?:[$€£¥￥]|USD|JPY|EUR|GBP|CNY)\s*0(?:[.,]00)?(?!\d)/i.test(text);
  }
  function safeFreeLicenseRow(el, tier) {
    const text=licenseUiText(el);
    return isolatedLicenseText(el,tier) && optionExplicitlyFree(text) &&
      displayedPaidPrices(text).length===0;
  }
  function licenseRowCandidates(doc, tier) {
    const candidates = [];
    const seen = new Set();
    const push = (el) => {
      if (!el || seen.has(el) || !checkoutUiVisible(el)) return;
      if (safeFreeLicenseRow(el,tier)) { seen.add(el); candidates.push(el); }
    };
    // Semantic options, when Fab exposes ARIA roles, are the first choice.
    for (const el of doc.querySelectorAll(
      '[role="option"],[role="menuitemradio"],[role="radio"],label,li,[data-radix-collection-item]'
    )) {
      if (isolatedLicenseText(el,tier)) {
        let cur=el;
        for(let depth=0;cur&&depth<6;cur=cur.parentElement,depth++) {
          if (!isolatedLicenseText(cur,tier)) break; // do not climb into the paid sibling
          if (safeFreeLicenseRow(cur,tier)) { push(cur); break; }
        }
      }
    }
    // Fab may instead use plain div-based custom cards with a decorative
    // radio circle. Find the exact heading "Personal" / "Professional" and
    // climb only far enough to include its own Free price, never the sibling.
    const nodes=[...doc.querySelectorAll('span,div,p,strong,b,h3,h4,label')];
    const headings=nodes.filter(el=>checkoutUiVisible(el) &&
      licenseUiText(el).toLowerCase()===tier &&
      ![...el.children||[]].some(child=>licenseUiText(child).toLowerCase()===tier));
    for(const leaf of headings) {
      let current=leaf;
      for(let depth=0;current&&depth<8;current=current.parentElement,depth++) {
        if (!isolatedLicenseText(current,tier)) break;
        if (safeFreeLicenseRow(current,tier)) { push(current); break; }
      }
    }
    // If the semantic and heading paths resolve to nested elements in the
    // SAME row, keep the deepest candidate. Distinct rows are ambiguous.
    return candidates.filter(el=> !candidates.some(other =>
      el!==other && typeof el.contains==='function' && el.contains(other)));
  }
  function licenseRowClickTarget(row, tier) {
    // Text and the clickable radio can be siblings inside one license card.
    // Walk outward inside ONLY this tier's FREE card; never reach the parent
    // that includes the paid sibling or the entire open dropdown.
    let current=row;
    for(let depth=0;current && depth<5;current=current.parentElement,depth++) {
      if(!safeFreeLicenseRow(current,tier)) break;
      const controls=[...current.querySelectorAll?.(
        'input[type="radio"],[role="radio"],label[for]'
      ) || []].filter(checkoutUiVisible).filter(el=>!el.disabled);
      if(controls.length===1) return controls[0];
      if(controls.length>1) break;
    }
    // Click on the specific FREE card. The click event bubbles to its parent
    // label/card handler, but no click is sent to the surrounding dropdown.
    return row;
  }
  function selectedTierConfirmed(doc,tier) {
    // A click alone is insufficient; the closed selector's summary must show
    // the requested tier AND an explicit free amount/label.
    const control=visibleLicenseControl(doc);
    if (!control) return false;
    const label=licenseUiText(control);
    if(!safeFreeLicenseRow(control,tier)) return false;
    if(control.getAttribute?.('aria-expanded')==='true') return false;
    return true;
  }
  async function selectFreeBundleLicenseUi(doc,choice,maxMs=12000) {
    if (!choice || !['personal','professional'].includes(choice.tier))
      throw new BundleReviewError('Free tier missing or unsupported; no Buy now click.');
    await waitForCaptchaClear(doc,'license selection',state.activeBundleItem);
    const control=visibleLicenseControl(doc);
    if (!control) {
      if (/select\s+a\s+licen[sc]e/i.test(doc.body?.innerText||''))
        throw new BundleReviewError('Page requires a license, but the selector could not be located.');
      return 'no-selector'; // Checkout offer-ID + zero-total still required.
    }
    const tier=choice.tier;
    if (selectedTierConfirmed(doc,tier)) {
      log('Bundle license already selected in Fab UI:',tier);
      return 'already-selected';
    }
    // Native <select> support. Check ONLY the chosen option's text, not all
    // price tiers together. The final offer-ID check protects correctness.
    if (control.tagName?.toLowerCase() === 'select') {
      const opts=[...control.options].filter(o=>isolatedLicenseText(o,tier));
      if(opts.length!==1 || opts[0].disabled || !safeFreeLicenseRow(opts[0],tier))
        throw new BundleReviewError('No uniquely FREE '+tier+' option in Fab native selector.');
      control.value=opts[0].value;
      const EventClass=doc.defaultView?.Event || Event;
      control.dispatchEvent(new EventClass('input',{bubbles:true}));
      control.dispatchEvent(new EventClass('change',{bubbles:true}));
      if(control.value!==opts[0].value)
        throw new BundleReviewError('Fab native license selector did not accept the chosen tier.');
      log('Selected free Bundle license in Fab UI:',tier);
      return 'selected';
    }
    // Custom dropdown. A previous attempt may have left it expanded.
    if(control.getAttribute?.('aria-expanded')!=='true') control.click();
    const deadline=Date.now()+maxMs;
    let clicked=false;
    while(Date.now()<deadline) {
      if(state.stop) throw new StoppedError();
      await waitIfPaused();
      await waitForCaptchaClear(doc,'license selection',state.activeBundleItem);
      if(clicked) {
        if(selectedTierConfirmed(doc,tier)) {
          log('Selected free Bundle license in Fab UI:',tier);
          return 'selected';
        }
        await sleep(200);
        continue; // Never click an order/option twice due to lag.
      }
      const rows=licenseRowCandidates(doc,tier);
      if(rows.length>1)
        throw new BundleReviewError('Multiple FREE '+tier+' license option rows found; no selection made.');
      if(rows.length===1) {
        const row=rows[0];
        if(!safeFreeLicenseRow(row,tier))
          throw new BundleReviewError('The '+tier+' license row is not explicitly free.');
        const button=licenseRowClickTarget(row,tier);
        clicked=true;
        button.click();
        continue;
      }
      await sleep(250);
    }
    throw new BundleReviewError(clicked
      ? 'Fab did not confirm selected '+tier+' license in the page; no Buy now click.'
      : 'Could not isolate one explicitly FREE '+tier+' option; no Buy now click.');
  }
  async function waitForBuyButton(doc,maxMs=26000) {
    const deadline=Date.now()+maxMs;
    while(Date.now()<deadline) {
      if (state.stop) throw new StoppedError();
      await waitIfPaused();
      await waitForCaptchaClear(doc,'before Buy now',state.activeBundleItem);
      const buttons=checkoutUiButtons(doc,/^buy now$/i);
      if(buttons.length===1) return buttons[0];
      if(buttons.length>1) throw new BundleReviewError('Multiple Buy now buttons; cannot choose safely.');
      await sleep(350);
    }
    throw new BundleReviewError('Official Buy now button did not appear on the Bundle page.');
  }
  async function waitForCheckout(doc,maxMs=34000) {
    const deadline=Date.now()+maxMs;
    while(Date.now()<deadline) {
      if (state.stop) throw new StoppedError();
      await waitIfPaused();
      await waitForCaptchaClear(doc,'checkout loading',state.activeBundleItem);
      const result=visibleCheckoutIn(doc);
      if(result.status==='inaccessible') throw new BundleReviewError('Checkout iframe is cross-origin or inaccessible.');
      if(result.status==='ready') {
        if (result.challenge) {await waitForCaptchaClear(doc,'checkout loading',state.activeBundleItem); continue;}
        return result;
      }
      await sleep(350);
    }
    throw new BundleReviewError('Checkout did not display one unambiguous Add to library button.');
  }
  function bundleMemberIds(bundle) {
    const raw=bundle?.bundledListings || bundle?.includedListings || [];
    if(!Array.isArray(raw)) return [];
    return [...new Set(raw.map(x=>typeof x==='string'?x:(x?.uid||x?.listingUid||x?.id||null))
      .filter(id=>typeof id==='string'&&UUID.test(id)))];
  }
  // Only an authoritative all-member ownership response can count a Bundle
  // as owned. Scanning whole-page text is unsafe: Fab displays "Some items
  // are already saved in My Library" for Bundles that remain unclaimed.
  async function inspectBundleMemberOwnership(bundle) {
    const children = bundleMemberIds(bundle);
    if (!children.length) return { owned:false, conclusive:false,
      reason:'Bundle member IDs are unavailable; ownership not proven' };
    let owned = 0;
    for (let i=0; i<children.length; i+=20) {
      const ids = children.slice(i,i+20);
      const qs = ids.map(id=>'listing_ids='+encodeURIComponent(id)).join('&');
      const res = await request(`/i/users/me/listings-states?${qs}`,
        {headers:{Accept:'application/json'}});
      const json = await res.json();
      const rows = Array.isArray(json) ? json : Array.isArray(json?.results) ? json.results : null;
      if (!rows) return {owned:false,conclusive:false,
        reason:'Fab membership endpoint returned an unsupported structure'};
      for (const id of ids) {
        const found = rows.find(x=>[x?.uid,x?.listingId,x?.listingUid].includes(id));
        if (!found) return {owned:false,conclusive:false,
          reason:'Fab membership endpoint omitted one or more Bundle members'};
        if (found.acquired || found.entitlementId) owned++;
      }
    }
    return {owned:owned===children.length,ownedCount:owned,total:children.length,conclusive:true,
      reason:owned===children.length
        ? `Fab confirms ownership of all ${children.length} CHILD assets (not proof of purchasing this Bundle)`
        : `Fab confirms only ${owned}/${children.length} Bundle child assets owned`};
  }
  function checkoutSuccessEvidence(doc) {
    // Success views may remove the Add to library button, so inspect the
    // official payment pane without requiring that button to still exist.
    // Mere dismissal/closure is NOT evidence of a completed order.
    const frames=[...doc.querySelectorAll('iframe')].filter(f=>{
      try{return new URL(f.getAttribute('src')||'',doc.location?.href||location.href)
        .pathname==='/payment/web/purchase';}catch{return false;}
    });
    if(frames.length!==1)return false;
    let checkoutDoc;try{checkoutDoc=frames[0].contentDocument;}catch{return false;}
    const txt=String(checkoutDoc?.body?.innerText||'');
    return /\b(?:order (?:confirmed|complete)|purchase (?:successful|complete)|successfully added to (?:my|your|the) library|thank you for your order)\b/i.test(txt);
  }
  async function verifyBundleOwned(item,bundle,doc,before=null,maxMs=60000) {
    let deadline=Date.now()+maxMs;
    let last='Bundle checkout not verified';
    while(Date.now()<deadline) {
      if(state.stop) throw new StoppedError();
      const captchaWaitStarted=Date.now();
      await waitForCaptchaClear(doc,'post-submit',item);
      deadline += Date.now()-captchaWaitStarted; // Do not count manual CAPTCHA time against verification.
      const liveDoc=runnerDocument() || doc;
      if(bundleDirectOwned(item,liveDoc))
        return {owned:true,reason:'Official Bundle card/detail directly indicates saved after checkout'};
      try {
        const v=await inspectBundleMemberOwnership(bundle);
        // Only newly granted child entitlements demonstrate that a checkout
        // changed ownership. 7/7 before -> 7/7 after proves nothing.
        if(v.owned && Number.isInteger(before?.ownedCount) &&
           before.ownedCount < v.total && v.ownedCount > before.ownedCount)
          return {owned:true,reason:`Bundle checkout granted ${v.ownedCount-before.ownedCount} new child entitlement(s); now ${v.ownedCount}/${v.total} owned`};
        if(v.owned && checkoutSuccessEvidence(liveDoc))
          return {owned:true,reason:'Official checkout reports success and all Bundle children are owned'};
        last=v.reason+(v.owned ? '; all child assets were already owned, but Bundle purchase not independently proven' : '');
      } catch(e) {
        if(state.stop) throw e;
        last='Entitlement check failed: '+String(e.message||e);
      }
      await sleep(1000);
    }
    return {owned:false,reason:last+'. Checkout outcome is uncertain; verify Fab/Epic order history before any retry'};
  }
  async function processBundleCheckout(item,opt) {
    // Fully qualified same-origin Bundle page is opened automatically by the runner.
    checkpointStep(item,'navigating');
    const doc=await navigateBundleRunner(item);
    checkpointStep(item,'metadata');
    const metadata=await bundleMetadata(item,doc);
    const choices=freeBundleTierChoices(metadata,opt.tier,opt.fallbackToPersonal);
    if(!choices.length) {
      state.bundlesSkipped++;
      warn('Bundle skipped: no uniquely confirmed FREE Personal/Professional license:',item.name);
      if(!opt.dryRun)record(item,'skipped','No unambiguous free Bundle license metadata');
      return 'skipped';
    }
    if(opt.dryRun){
      state.dryRuns++;
      log('BUNDLE DRY RUN:',item.name,'preferred free tier:',choices[0].tier,'; no checkout sent');
      return 'dryRun';
    }
    // A member card or partial-ownership banner is NOT Bundle ownership.
    // Check the actual member entitlements; never trust whole-page text.
    let ownership;
    try { ownership=await inspectBundleMemberOwnership(metadata); }
    catch(e) {
      if(state.stop) throw e;
      ownership={owned:false,conclusive:false,reason:'Ownership query unavailable: '+String(e.message||e)};
    }
    if (!ownership.conclusive) {
      throw new BundleReviewError('Cannot conclusively check Bundle ownership before checkout: '+ownership.reason);
    }
    if(bundleDirectOwned(item,doc)) {
      state.already++;
      record(item,'verified','Official Bundle-level saved state displayed on search/detail UI',choices[0].tier);
      log('Bundle saved by official UI:',item.name);
      return 'already';
    }
    // Never override a *previously direct, official Bundle-level saved signal*
    // just because a stale/partially loaded page now lacks its marker.
    const previous=history[`bundle:${item.id}`];
    if (['verified','already'].includes(previous?.result) &&
        /Official Bundle (?:card|card\/detail|level).*saved/i.test(previous.note||'')) {
      throw new BundleReviewError('A previously observed official Bundle saved state now conflicts with live UI; review before checkout.');
    }
    // Owning every child can happen without ever buying this Bundle (e.g.
    // individually acquired free assets). Do not skip its official checkout.
    log('Bundle ownership check:',item.name,ownership.reason,
      '; Bundle card is not marked saved; checking zero-price Checkout.');
    state.activeBundleItem=item;
    await waitForCaptchaClear(doc,'before license selection',item);
    checkpointStep(item,'selecting-license');
    const licenseSelection=await selectFreeBundleLicenseUi(doc, choices[0]);
    const buy=await waitForBuyButton(doc);
    checkpointStep(item,'buy-now');
    buy.click();
    const checkout=await waitForCheckout(doc);
    const selected=checkoutOfferVerified(checkout.frame,choices);
    if(!selected) throw new BundleReviewError('Checkout offer ID is not one of the uniquely confirmed free license offers. No order submitted.');
    // Some truly free Bundles have no license selector in the detail page:
    // Fab itself chooses Personal in the official checkout, even when metadata
    // also advertises a free Professional offer. Respect an EXPLICIT user
    // fallbackToPersonal:true only in this no-selector case. A selected tier
    // from a visible license control must never silently change at checkout.
    // Every acceptable offer must still be present among the uniquely FREE
    // metadata choices and independently pass the official zero-total check.
    const fallbackCheckoutSelected=selected.offerId!==choices[0].offerId;
    const safeNoSelectorPersonalFallback=fallbackCheckoutSelected &&
      licenseSelection==='no-selector' && opt.fallbackToPersonal===true &&
      choices[0].tier==='professional' && selected.tier==='personal' &&
      choices.some(c=>c.tier==='personal' && c.offerId===selected.offerId);
    if(fallbackCheckoutSelected && !safeNoSelectorPersonalFallback)
      throw new BundleReviewError(
        `Checkout selected ${selected.tier} while preferred free tier is ${choices[0].tier}; `+
        `license control=${licenseSelection}, Personal fallback=${opt.fallbackToPersonal}. No order submitted.`);
    if(safeNoSelectorPersonalFallback) {
      warn('Fab checkout has no visible license selector and selected the also-free Personal offer; '+
        'using explicitly permitted fallback rather than aborting:',item.name);
      trace('warning','bundle-free-personal-fallback',item,
        'No on-page tier selector; checkout Personal offer exactly matches known free metadata. Final zero-price check still required.');
    }
    if(!checkout.saysFree || !checkout.allZero || checkout.challenge)
      throw new BundleReviewError('Checkout does not conclusively show a zero-total, challenge-free order. No order submitted.');
    // Human verification may have appeared AFTER the initial amount check.
    await waitIfPaused();
    await waitForCaptchaClear(doc,'before submit',item);
    if (state.stop) throw new StoppedError();
    const finalCheckout=visibleCheckoutIn(doc);
    if(finalCheckout.status!=='ready' || finalCheckout.challenge ||
       !finalCheckout.saysFree || !finalCheckout.allZero ||
       checkoutOfferVerified(finalCheckout.frame,choices)?.offerId!==selected.offerId)
      throw new BundleReviewError('After verification, checkout offer or zero amount changed. No order submitted.');
    // A single click is the authorized action requested by the user. Never
    // retry this click if the network response or ownership is uncertain.
    if (checkoutUiClicked.has(item.id) || history[`bundle:${item.id}`]?.result==='checkout_pending')
      throw new UnknownPostResultError('Previous checkout submission may have occurred; verify ownership only.');
    checkoutUiClicked.add(item.id);
    record(item,'checkout_pending','Official zero-price checkout being submitted; awaiting library verification',selected.tier);
    checkpointStep(item,'checkout_pending',{tier:selected.tier,preOwned:ownership.ownedCount,preTotal:ownership.total});
    if(state.stop) throw new StoppedError();
    trace('info','checkout-submitting',item,'Zero-total checkout recorded before single click');
    finalCheckout.button.click();
    log('Official FREE Bundle checkout clicked once:',item.name,`[${selected.tier}]`);
    const verify=await verifyBundleOwned(item,metadata,doc,ownership);
    if(verify.owned) {
      state.bundlesVerified++;
      record(item,'verified',verify.reason,selected.tier);
      log('BUNDLE VERIFIED IN LIBRARY:',item.name,`[${selected.tier}]`);
      return 'verified';
    }
    throw new UnknownPostResultError(verify.reason+'. Do not click checkout again without checking My Library.');
  }

  async function recoverPendingListing(item) {
    // No automatic replay of Listing POST after a crash or ambiguous response.
    const saved=history[item.id];
    try {
      const owned=await ownershipState(item.id);
      if (owned) {
        record(item,'already','Recovered Listing POST: ownership endpoint confirms acquired',saved?.tier||null);
        return 'already';
      }
      throw new UnknownPostResultError('Listing ownership was not confirmed after restart');
    } catch(e) {
      if (e instanceof StoppedError) throw e;
      record(item,'uncertain','Pending Listing POST after restart: '+String(e.message||e),saved?.tier||null);
      throw new UnknownPostResultError('Pending Listing POST uncertain. No automatic retry.');
    }
  }
  async function recoverPendingBundle(item) {
    // A page reload can happen after a checkout click. NEVER replay that click.
    trace('warning','checkout-recovery',item,'Verifying pending submission without opening checkout');
    const saved=history[`bundle:${item.id}`];
    let details;
    try {
      details=await bundleMetadata(item,{getElementById:()=>null});
      const owned=await inspectBundleMemberOwnership(details);
      const pending=checkpoint?.current;
      const provenNew=Number.isInteger(pending?.preOwned) &&
        Number.isInteger(pending?.preTotal) && pending.preOwned < pending.preTotal &&
        owned.ownedCount > pending.preOwned && owned.owned;
      if (provenNew || bundleDirectOwned(item)) {
        record(item,'verified',provenNew ? `Recovered newly-granted child entitlements (${pending.preOwned} to ${owned.ownedCount})` :
          'Official Bundle card shows saved after pending checkout',saved?.tier || null);
        state.bundlesVerified++;
        return 'verified';
      }
      throw new UnknownPostResultError(owned.reason+'; a child-only match or unknown pre-state cannot prove the checkout succeeded');
    } catch(e) {
      if (e instanceof StoppedError) throw e;
      record(item,'checkout_uncertain','Pending checkout after restart: '+String(e.message||e),saved?.tier||null);
      throw new UnknownPostResultError('Pending checkout could not be verified. Check My Library; do not submit again.');
    }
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
    location.assign('/cart');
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
      // Owning 7/7 children before checkout is NOT evidence of Bundle purchase.
      // Report entitlement visibility but keep carted until Fab shows explicit
      // bundle-level acquisition/order confirmation.
      incomplete++;
      warn('Bundle cart checkout requires independent order confirmation; child ownership alone is insufficient:',
        recordInfo.name, `${owned}/${childIds.length}`, certain?'complete child visibility':'incomplete child visibility');
    }
    refreshPanel();
    return {confirmed, incomplete, pendingBefore:pending.length};
  }

  // The Fab search interface can stop appending cards to the DOM while the
  // search catalogue still has more cursor pages. Use the site's read-only
  // same-origin search endpoint as a DISCOVERY fallback; normal price/license
  // checks and guarded claim/checkout logic remain unchanged.
  function catalogSearchParams() {
    const path=location.pathname.replace(/\/+$/, '') || '/';
    const src=new URLSearchParams(location.search);
    const params=new URLSearchParams();
    const allowed=new Set(['q','is_free','sort_by','categories','listing_types',
      'channels','sellers','seller','tags','asset_formats','licenses',
      'is_ai_generated','is_ai_forbidden','is_discounted','max_avg_rating',
      'min_avg_rating','published_since','min_price','max_price']);
    for(const [k,v] of src) if(allowed.has(k) && v) params.append(k,v);
    // /category/3d-model is a product TYPE, not a specific taxonomy leaf.
    // Using categories=3d-model would silently give the wrong catalogue.
    const category=path.match(/^\/category\/([^/]+)(?:\/(.+))?$/i);
    const channel=path.match(/^\/channels\/([^/]+)$/i);
    const searchCategory=path.match(/^\/search\/categories\/(.+)$/i);
    const searchChannel=path.match(/^\/search\/channels\/([^/]+)$/i);
    if(category) {
      if(category[1]!=='3d-model') return null; // Do not broaden unknown categories.
      params.set('listing_types','3d-model');
      if(category[2]) params.set('categories',category[2].replace(/\//g,'--'));
    } else if(channel || searchChannel) {
      params.set('channels',decodeURIComponent((channel||searchChannel)[1]));
    } else if(searchCategory) {
      params.set('categories',decodeURIComponent(searchCategory[1].replace(/\//g,'--')));
    } else if(!['/search','/'].includes(path)) return null;
    // Even if the user opens an unfiltered search page, API discovery may only
    // pass FREE candidates to the existing offer verifier.
    params.set('is_free','1');
    params.set('count',String(API_DISCOVERY_PAGE_SIZE));
    return params;
  }
  function prepareCatalogDiscovery() {
    const params=catalogSearchParams();
    if(!params) return null;
    params.delete('cursor');
    const scope=params.toString();
    if(checkpoint?.discovery?.scope && checkpoint.discovery.scope!==scope)
      throw Error('The saved catalogue cursor belongs to a different search/category. Return to the original page or discard the checkpoint before starting a different scope.');
    const saved=checkpoint?.discovery;
    catalogDiscovery=saved && saved.scope===scope
      ? {...saved,active:!!saved.active,interrupted:false}
      : {scope,cursor:null,pages:0,active:false,exhausted:false};
    if(checkpoint) {checkpoint.discovery={...catalogDiscovery};saveCheckpoint();}
    state.catalogPages=catalogDiscovery.pages||0;
    state.catalogMode=catalogDiscovery.active?'api-cursor':'dom';
    state.catalogError=null;
    return catalogDiscovery;
  }
  function addSearchResult(entry) {
    if(!entry || typeof entry!=='object') return false;
    const id=entry.uid || entry.id || entry.productId || entry.listingId;
    if(typeof id!=='string' || !UUID.test(id)) return false;
    const kind=/bundle/i.test(String(entry.listingType||entry.type||''))?'bundle':'listing';
    const name=String(entry.title||entry.name||id).trim().slice(0,120);
    const target=kind==='bundle' ? seenBundles : seenOnPage;
    if(target.has(id)) return false;
    target.set(id,{id,name,kind,url:`/${kind==='bundle'?'bundles':'listings'}/${id}`});
    return true;
  }
  async function readCatalogCursorPages() {
    if(!catalogDiscovery || catalogDiscovery.exhausted) return {newCount:0,exhausted:true};
    if(catalogDiscovery.interrupted) return {newCount:0,exhausted:false,unavailable:true};
    catalogDiscovery.active=true;state.catalogMode='api-cursor';
    let newCount=0, pagesRead=0;
    while(!state.stop && !catalogDiscovery.exhausted && pagesRead<API_DISCOVERY_PAGES_PER_BURST) {
      await waitIfPaused();
      if(catalogDiscovery.pages>=API_DISCOVERY_MAX_PAGES) {
        catalogDiscovery.exhausted=true;
        state.catalogError='Read-only catalogue page limit reached';
        break;
      }
      const q=new URLSearchParams(catalogDiscovery.scope);
      if(catalogDiscovery.cursor) q.set('cursor',catalogDiscovery.cursor);
      let payload;
      try {
        const response=await request('/i/listings/search?'+q.toString());
        payload=await response.json();
      } catch(e) {
        if(state.stop || e instanceof StoppedError) throw e;
        // Unsupported filter/search API: keep existing history, stop trying this
        // discovery method, and report the limitation rather than broadening it.
        catalogDiscovery.interrupted=true;
        state.catalogError='Search pagination GET failed: '+String(e?.message||e);
        warn(state.catalogError);
        trace('warning','catalog-get-failed',null,state.catalogError);
        break;
      }
      if(!payload || !Array.isArray(payload.results)) {
        catalogDiscovery.interrupted=true;
        state.catalogError='Search API shape changed: results[] missing';
        warn(state.catalogError);
        break;
      }
      // Only explicitly typed entries count as found; check all free offers later.
      for(const entry of payload.results) if(addSearchResult(entry)) newCount++;
      // Save discovered IDs into checkpoint BEFORE advancing the saved cursor.
      // A crash between these writes re-reads (and deduplicates) the page.
      if(checkpoint) checkpointQueue();
      const next=payload.cursors?.next;
      if(payload.results.length===0 && !next && catalogDiscovery.pages>0 &&
         (catalogDiscovery.emptyRetries||0)<3) {
        catalogDiscovery.emptyRetries=(catalogDiscovery.emptyRetries||0)+1;
        warn(`Fab returned empty catalogue page while more pages may exist; rechecking ${catalogDiscovery.emptyRetries}/3.`);
        if(checkpoint) {checkpoint.discovery={...catalogDiscovery};saveCheckpoint();}
        await responsiveWait(1100 * catalogDiscovery.emptyRetries);
        continue; // Repeat the SAME cursor; never advance after an empty read.
      }
      if(payload.results.length===0 && !next && catalogDiscovery.pages>0 && catalogDiscovery.cursor) {
        // A temporarily empty page can be Fab throttling, not true EOF.
        // Keep the cursor unchanged so Resume saved batch can try it later.
        catalogDiscovery.interrupted=true;
        state.catalogError='Search returned an empty page without a cursor; paused before this page so it can be retried later';
        warn(state.catalogError);
        if(checkpoint) {checkpoint.discovery={...catalogDiscovery};saveCheckpoint();}
        break;
      }
      catalogDiscovery.emptyRetries=0;
      if(typeof next==='string' && next && next!==catalogDiscovery.cursor) {
        catalogDiscovery.cursor=next;
      } else {
        catalogDiscovery.cursor=null;
        catalogDiscovery.exhausted=true;
      }
      catalogDiscovery.pages++;
      pagesRead++;
      state.catalogPages=catalogDiscovery.pages;
      state.catalogLastPage=payload.results.length;
      if(checkpoint) {checkpoint.discovery={...catalogDiscovery};saveCheckpoint();}
      // Light pacing; do not hammer the catalogue endpoint in a tight loop.
      if(newCount>0 || catalogDiscovery.exhausted) break;
      await responsiveWait(350);
    }
    if(newCount) {
      log(`Fab cursor pagination: discovered ${newCount} further card(s), `+
        `page ${catalogDiscovery.pages}; ${seenOnPage.size} listings and ${seenBundles.size} Bundles known.`);
      trace('info','catalog-page',null,`new=${newCount}, pages=${catalogDiscovery.pages}`);
    } else if(catalogDiscovery.exhausted) {
      log('Fab cursor pagination exhausted or unavailable.',state.catalogError||'No further pages.');
    } else {
      log(`Fab cursor pagination: ${pagesRead} page(s) contained only known cards; continuing with the next cursor.`);
    }
    return {newCount,exhausted:catalogDiscovery.exhausted,
      unavailable:!!catalogDiscovery.interrupted,pagesRead};
  }

  function scrollers() {
    const list = [document.scrollingElement];
    for (const e of document.querySelectorAll('main, section, div')) {
      if (e.closest?.('#fab-collector-v27-panel') || e.closest?.('#fab-collector-finish-notice')) continue;
      // Never scroll dropdowns, the Collector panel, or unrelated sidebars.
      if (!e.querySelector?.('a[href*="/listings/"],a[href*="/bundles/"]')) continue;
      const css = getComputedStyle(e);
      if (/(auto|scroll)/.test(css.overflowY) &&
          e.scrollHeight > e.clientHeight + 150 && e.clientHeight > 200) list.push(e);
    }
    return [...new Set(list.filter(Boolean))].sort((a,b) =>
      (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
  }
  function findMoreResultsButton() {
    // Only interact with explicit results/pagination controls, never Buy now,
    // cart, unrelated filter controls or external navigation links.
    const matches = [...document.querySelectorAll('button, [role="button"]')].filter(el => {
      if (el.disabled || el.getAttribute?.('aria-disabled') === 'true' || el.closest?.('#fab-collector-v27-panel')) return false;
      const label=(el.innerText || el.textContent || el.getAttribute?.('aria-label') || '').trim().replace(/\s+/g,' ');
      if (!/^(?:load more|show more results|show more assets|view more results|load more results|next page|加载更多|查看更多结果|下一页)$/i.test(label)) return false;
      const r=el.getBoundingClientRect?.();
      return !!r && r.width>0 && r.height>0;
    });
    // Never click an ambiguous control automatically.
    return matches.length===1 ? matches[0] : null;
  }
  async function scrollMore(attempt = 0) {
    // Fab uses incremental/lazy loading. Discovering no NEW cards for a few
    // seconds does not mean the search catalog is exhausted.
    const before = seenOnPage.size + seenBundles.size;
    const roots = scrollers().slice(0, 3);
    let moved = false, atEnd = true, nudged = false, loadMoreClicked = false;
    for (const el of roots) {
      if (state.stop) break;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      const old=el.scrollTop;
      // First sweep steadily forward (don't skip lazy IntersectionObservers).
      const step = Math.max(300, Math.floor(el.clientHeight * 0.9));
      const target = Math.min(max, old + step);
      if (target > old + 1) {el.scrollTop = target; moved = true;}
      const endReached = max - el.scrollTop <= 3;
      if (!endReached) atEnd=false;
      if (endReached && attempt>0 && max>150) {
        // Re-enter the bottom sentinel. Some Fab result loaders only fire when
        // their IntersectionObserver toggles from off-screen to on-screen.
        const retreat=Math.max(180, Math.floor(el.clientHeight*0.7));
        el.scrollTop=Math.max(0,max-retreat);
        await responsiveWait(250);
        el.scrollTop=max;
        nudged=true;
      }
    }
    // Some catalog modes expose an explicit Load more / Next page button.
    // Click only a unique visible results control; do NOT synthesize unknown
    // API pagination URLs or navigate away from the running Console script.
    if (atEnd || (!moved && attempt>0)) {
      const more=findMoreResultsButton();
      if(more){more.click();loadMoreClicked=true;}
    }
    // Delayed responses can take several seconds. Back off gradually instead
    // of declaring the whole 20k+ result set finished after five 1.2s polls.
    const waitMs = Math.min(8500, 1400 + attempt * 850);
    await responsiveWait(waitMs);
    collect();
    collectBundles();
    const grew = seenOnPage.size + seenBundles.size > before;
    return {grew,moved,nudged,atEnd,loadMoreClicked,waitMs};
  }
  function finishReasonText(reason) {
    return ({
      'target-reached':'Reached the configured batch limit',
      'load-stalled':'More assets could not be loaded; batch INCOMPLETE, checkpoint saved',
      'page-exhausted':'No more eligible assets are visible; batch INCOMPLETE',
      'cart-ready':'Free cart batch staged; official checkout is still required',
      'stopped':'Task stopped (manual stop or safety check)',
      'ended':'Batch ended',
      'history-import':'History file imported (new records added; existing records preserved)'
    })[reason] || 'Batch ended';
  }
  function showFinishNotice(result) {
    // This is an END-OF-RUN notice, not a pre-checkout confirmation.
    // An in-page modal is visible even if Chrome suppresses background-tab alerts.
    try {
      document.getElementById('fab-collector-finish-notice')?.remove();
      const layer=document.createElement('div');
      layer.id='fab-collector-finish-notice';
      layer.setAttribute('role','alertdialog');
      layer.setAttribute('aria-label','Fab Batch Collector batch ended');
      layer.style.cssText='position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:#000a;padding:16px';
      const dialog=document.createElement('div');
      dialog.style.cssText='background:#182231;color:#fff;max-width:440px;width:100%;border:1px solid #5b7090;border-radius:12px;padding:22px;box-shadow:0 10px 35px #000c;font:14px/1.55 system-ui,sans-serif';
      const heading=document.createElement('div');
      heading.style.cssText='font-weight:700;font-size:19px;margin-bottom:12px';
      heading.textContent=result.finishReason==='history-import' ? '✔ Fab Collector — History imported' :
        result.completedTarget ? '✔ Fab Collector — Batch limit reached' : '⚠ Fab Collector — Batch stopped';
      const info=document.createElement('div');
      info.style.cssText='white-space:pre-line;overflow-wrap:anywhere';
      info.textContent=result.finishReason==='history-import' ?
        `Imported: ${result.inspected} new items. Retained: ${result.already} existing items. Invalid: ${result.skipped} ignored. No purchases submitted.` : [
        finishReasonText(result.finishReason),
        `Checked: ${result.inspected} / ${result.limit}`,
        `Listing accepted: ${result.accepted}; Bundle verified: ${result.verified}; Cart staged (NOT owned): ${result.carted||0}`,
        `Already: ${result.already}; Skipped: ${result.skipped}; Failed: ${result.failed}; Uncertain: ${result.uncertain}`,
        result.finishReason==='load-stalled' ? 'Fab returned no further cards after repeated scrolling. Resume saved batch later; previous accepted items will NOT be resubmitted.' :
          result.finishReason==='page-exhausted' ? 'Enable Auto-scroll, or open more results and resume the saved batch.' :
          result.stopped ? 'Review the Console and saved checkpoint before retrying.' : 'Batch run completed.'
      ].join('\n');
      const actions=document.createElement('div');
      actions.style.cssText='display:flex;justify-content:flex-end;margin-top:18px';
      if(result.carted>0) {
        const cartLink=document.createElement('button');cartLink.type='button';
        cartLink.textContent='Review FREE cart checkout';
        cartLink.style.cssText='background:#167f56;color:white;border:0;border-radius:6px;padding:9px 16px;margin-right:8px;cursor:pointer';
        cartLink.addEventListener('click',()=>{layer.remove();openCart().catch(e=>console.error(PREFIX,e));});
        actions.appendChild(cartLink);
      }
      const dismiss=document.createElement('button');
      dismiss.type='button';dismiss.textContent='OK — Close';
      dismiss.style.cssText='background:#2b9bcb;color:white;border:0;border-radius:6px;padding:9px 16px;cursor:pointer';
      dismiss.addEventListener('click',()=>layer.remove());
      actions.appendChild(dismiss);
      dialog.append(heading,info,actions);layer.appendChild(dialog);
      document.body.appendChild(layer);
      if (result.finishReason!=='history-import' && 'title' in document) document.title=`${result.completedTarget?'✔':'⚠'} Fab Collector — ${result.inspected}/${result.limit} — `+document.title.replace(/^[✔⚠] Fab Collector — \d+\/\d+ — /,'');
    } catch(e) {warn('Could not display finish popup:',e?.message||e);}
  }
  async function waitIfPaused() {
    while (state.paused && !state.stop) await sleep(200);
  }
  function mobileHandoffToBundle(item, stats) {
    if (!MOBILE || !checkpoint) throw Error('Mobile handoff requires an active checkpoint');
    const currentUrl=new URL(location.href);
    if (MOBILE_WORKER_PATTERN.test(currentUrl.pathname)) throw Error('Start the batch on a search/results page.');
    checkpoint.mobile={mode:'worker',item:{id:item.id,kind:'bundle',name:item.name},
      returnUrl:currentUrl.href,startedAt:new Date().toISOString()};
    checkpointStep(item,'mobile-navigation');
    checkpoint.stats={...stats};
    saveCheckpoint();
    if(state.stop) throw Error('Cannot save mobile handoff; automatic checkout stopped.');
    trace('info','mobile-handoff',item,'Navigating same tab to Bundle; checkpoint saved');
    log('Android same-tab runner: saving batch and opening Bundle:',item.name);
    location.assign(new URL(`/bundles/${item.id}`,location.origin).href);
  }
  function showMobileWorkerMessage(text,error=false) {
    let node=document.getElementById('fab-collector-mobile-worker-notice');
    if(!node) {
      node=document.createElement('div');node.id='fab-collector-mobile-worker-notice';
      node.style.cssText='position:fixed;left:8px;right:8px;bottom:10px;z-index:2147483645;background:#172536;color:#fff;padding:12px;border:1px solid #5997c0;border-radius:10px;font:14px/1.5 system-ui,sans-serif;box-shadow:0 6px 20px #0009';
      document.body.appendChild(node);
    }
    node.style.borderColor=error?'#ef7777':'#5997c0';
    node.textContent=text;
    if(error && checkpoint?.mobile?.returnUrl) {
      const button=document.createElement('button');
      button.type='button';button.textContent='Return to search (keep checkpoint)';
      button.style.cssText='display:block;margin-top:8px;padding:10px;border:1px solid #fff;border-radius:6px;background:#325273;color:white;font:inherit';
      button.onclick=()=>{
        try {
          const url=new URL(checkpoint.mobile.returnUrl);
          if(url.origin===location.origin) location.assign(url.href);
        } catch(e) {warn('Unable to return to search:',e.message);}
      };
      node.appendChild(button);
    }
  }
  async function mobileWorker() {
    if (!MOBILE || !checkpoint?.mobile || checkpoint.mobile.mode!=='worker') return;
    const job=checkpoint.mobile;
    const item=job.item;
    if(!item || item.kind!=='bundle' || !UUID.test(item.id) ||
       MOBILE_WORKER_PATTERN.exec(location.pathname)?.[1]?.toLowerCase()!==item.id.toLowerCase()) return;
    // Never automatically replay a checkout which MAY have been submitted before
    // a reload or a browser kill. Recovery is ownership-only.
    if(state.running) return;
    state.running=true;state.current=item.name;state.bundleRunner='same-tab';
    prepareBundleRunner();
    showMobileWorkerMessage('Fab Collector: checking FREE Bundle on this tab. Complete any human verification here. Keep Firefox in the foreground.');
    const stats={inspected:0,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
      dryRuns:0,verified:0,carted:0,bundleReview:0,...checkpoint.stats};
    let result=null,stopReason=null;
    try {
      const prior=history[`bundle:${item.id}`];
      if (checkpoint.current?.phase==='checkout_pending' ||
          ['checkout_pending','checkout_uncertain'].includes(prior?.result)) {
        showMobileWorkerMessage('Fab Collector: a checkout may already have been submitted. Verifying ownership ONLY; no repeat checkout.');
        result=await recoverPendingBundle(item);
      } else {
        result=await processBundleCheckout(item,{...checkpoint.options,dryRun:false});
      }
      if(result==='verified') stats.verified++;
      else if(result==='already') stats.already++;
      else if(result==='skipped') stats.skipped++;
      else if(result==='dryRun') stats.dryRuns++;
      else if(result==='bundleReview') stats.bundleReview++;
    } catch(e) {
      stopReason=String(e?.message||e);
      if(e instanceof UnknownPostResultError ||
         ['checkout_pending','checkout_uncertain'].includes(history[`bundle:${item.id}`]?.result)) {
        stats.uncertain++;
        record(item,'checkout_uncertain','Android worker: '+stopReason);
      } else if(e instanceof BundleReviewError) {
        stats.bundleReview++;
        record(item,'needs_review',stopReason);
      } else {
        stats.failed++;
        record(item,'failed',stopReason);
      }
      state.lastError=stopReason;state.stop=true;
      trace('error','mobile-worker-stopped',item,stopReason);
      console.error(PREFIX,'Android Bundle runner stopped:',item.name,stopReason);
    } finally {
      state.running=false;
      checkpoint.stats={...stats};
      checkpoint.completed=[...new Set([...checkpoint.completed,`bundle:${item.id}`])];
      checkpoint.current=null;
      // Never discard an uncertain submission; keep it locked in history.
      checkpoint.mobile={...job,mode:stopReason?'manual':'returning',
        result:result||'needs_review',error:stopReason};
      saveCheckpoint();
      refreshPanel();
    }
    if(stopReason) {
      showMobileWorkerMessage('Fab Collector paused: '+stopReason+
        ' Review this Bundle. Return to the search page when ready, then inspect Resume saved batch.',true);
      return;
    }
    if(job.returnUrl && new URL(job.returnUrl).origin===location.origin) {
      showMobileWorkerMessage('Fab Collector: Bundle processed; returning to search and resuming saved batch…');
      await sleep(600);
      location.replace(job.returnUrl);
    }
  }
  function maybeAutoResumeMobile() {
    if(!MOBILE || !checkpoint?.mobile || checkpoint.mobile.mode!=='returning') return;
    const url=new URL(checkpoint.mobile.returnUrl||location.origin);
    if(location.pathname!==url.pathname || location.search!==url.search) return;
    checkpoint.mobile=null;saveCheckpoint();
    trace('info','mobile-continue',null,'Returned from same-tab Bundle, resuming saved queue');
    // Dynamic cards can appear after document-idle; checkpoint.queue is also
    // restored in start(), so no re-claim or lost progress occurs.
    setTimeout(()=>{
      if(!state.running) resumeSavedBatch().catch(e=>console.error(PREFIX,e));
    },1100);
  }
  async function start({ limit = 1, delayMs = 3000, autoScroll = false,
    tier = 'professional', fallbackToPersonal = true,
    dryRun = false, retrySkipped = true, retryFailed = true, retryOnlyFailed = false, includeBundles = true, onlyBundles = false, resumeCheckpoint = false,
    mode = 'direct', cartBatchSize = 25, directConcurrency = 4 } = {}) {
    if (state.running) return warn('A task is already running.');
    if(!['direct','cart','hybrid'].includes(mode)) throw Error('mode must be direct, cart, or hybrid');
    if(!Number.isInteger(cartBatchSize)||cartBatchSize<1||cartBatchSize>400) throw Error('cartBatchSize must be 1–400');
    if (!Number.isInteger(directConcurrency) || directConcurrency < 1 || directConcurrency > 20) throw Error('directConcurrency must be 1–20');
    if (!Number.isInteger(limit) || limit < MIN_BATCH || limit > MAX_BATCH)
      throw Error(`limit must be an integer between ${MIN_BATCH} and ${MAX_BATCH}`);
    if (!Number.isInteger(delayMs) || delayMs < 1500)
      throw Error('delayMs must be an integer >= 1500');
    if (!['professional','personal'].includes(tier)) throw Error('Unknown tier');
    if (typeof fallbackToPersonal !== 'boolean') throw Error('Invalid fallbackToPersonal');
    if (MOBILE && MOBILE_WORKER_PATTERN.test(location.pathname))
      throw Error('Open a Fab search/category page to start a batch; this is a Bundle detail page.');
    if (!dryRun && !csrf()) throw Error('Fab CSRF cookie unavailable; sign in.');
    if (typeof includeBundles !== 'boolean' || typeof onlyBundles !== 'boolean') throw Error('Invalid Bundle options');
    if (onlyBundles && !includeBundles) throw Error('onlyBundles requires includeBundles=true');
    const restored = resumeCheckpoint ? loadCheckpoint() : null;
    if (resumeCheckpoint && !restored) throw Error('No resumable v2.7.4+ checkpoint found.');
    if (!dryRun && !resumeCheckpoint && loadCheckpoint())
      throw Error('An unfinished saved batch exists. Click Resume saved batch, or Discard saved checkpoint to start a new batch.');
    if(autoScroll && restored?.discovery?.scope &&
       restored.discovery.scope !== catalogSearchParams()?.toString())
      throw Error('This checkpoint was created in another search scope. Return to the original search URL to resume it.');
    cancelRunnerWatch();
    // Previous completed batches must not suppress a fresh ownership recheck.
    // The durable history + checkpoint still prevent duplicate checkout POSTs.
    if (!resumeCheckpoint) processedThisSession.clear();
    // The Claim batch click itself authorizes this batch. No browser confirm dialogs.
    // Open a reusable Bundle runner synchronously, while the click gesture is active.
    if (includeBundles && mode==='direct' && !dryRun && !MOBILE) prepareBundleRunner();
    Object.assign(state, { running: true, paused: false, stop: false, lastError: null,
      connection: 'online', nextCheckAt: null, pendingNetworkResource: null,
      batchLimit: limit, batchInspected: 0, claimMode:mode, cartBatchSize, cartStaged:0, directConcurrency, rateLimitedStopped:false });
    adaptiveConcurrency=Math.min(directConcurrency,restored?.rateLimit?.concurrency||directConcurrency);
    state.adaptiveConcurrency=adaptiveConcurrency;
    if(restored?.rateLimit?.until && Date.parse(restored.rateLimit.until)>Date.now())
      state.cooldownUntil=restored.rateLimit.until;
    refreshPanel();
    const defaults = { inspected:0, accepted:0, already:0, skipped:0, failed:0,
      uncertain:0, dryRuns:0, verified:0, carted:0, bundleReview:0 };
    if(autoScroll) prepareCatalogDiscovery();
    const stats = restored ? {...defaults,...restored.stats} : defaults;
    const runSeen = new Set(restored?.completed || []);
    // Previous builds wrote pre-submit review failures into checkpoint.completed
    // and then stopped. After fixing a UI/offer mismatch, "Resume saved batch"
    // must be able to RE-INSPECT these safe, never-submitted Bundle attempts.
    // Do not unlock checkout_pending / checkout_uncertain / any potentially
    // submitted order: those stay in the completed set and history lock.
    if (restored) {
      let reopened=0;
      for (const key of [...runSeen]) {
        if (!key.startsWith('bundle:')) continue;
        const result=history[key]?.result;
        if (result!=='needs_review' && result!=='captcha_waiting') continue;
        runSeen.delete(key);
        processedThisSession.delete(key);
        reopened++;
        if (result==='needs_review') stats.bundleReview=Math.max(0,stats.bundleReview-1);
      }
      if (reopened) {
        stats.inspected=Math.max(0,stats.inspected-reopened);
        log(`Resume: reopened ${reopened} pre-submit Bundle review(s) for another safe inspection; `+
          'uncertain/pending checkouts remain locked.');
        trace('info','checkpoint-reopen-pre-submit',null,`${reopened} pre-submit Bundle reviews requeued`);
      }
    }
    if (!dryRun) {
      checkpoint = restored || {version:VERSION,options:{limit,delayMs,autoScroll,tier,
        fallbackToPersonal,retrySkipped,retryFailed,retryOnlyFailed,includeBundles,onlyBundles,mode,cartBatchSize,directConcurrency},
        queue:[],completed:[],current:null,stats:{...stats},createdAt:new Date().toISOString()};
      if (restored) {
        for (const item of restored.queue) {
          if (item.kind==='bundle') seenBundles.set(item.id,item);
          else seenOnPage.set(item.id,item);
        }
        // An interrupted pre-submit attempt is safe to re-inspect. A POST is not.
        const pending=restored.current;
        if (pending && !['checkout_pending','listing_pending'].includes(pending.phase)) {
          stats.inspected=Math.max(0,stats.inspected-1);
          processedThisSession.delete(`${pending.kind==='bundle'?'bundle:':''}${pending.id}`);
        }
        log(`Resuming saved batch: ${runSeen.size} completed, current ${pending?.id||'none'}.`);
        trace('info','checkpoint-resumed',pending,`Recovered ${runSeen.size} completed items`);
      }
      checkpointQueue();
      checkpoint.completed=[...runSeen];
      checkpoint.stats={...stats};saveCheckpoint();
    }
    if (['checkout_pending','listing_pending'].includes(restored?.current?.phase)) {
      // A POST may have occurred before refresh; ownership-only recovery.
      const pending=restored.current;
      const item={id:pending.id,name:pending.name,kind:pending.kind};
      try {
        const result=pending.phase==='checkout_pending' && item.kind==='bundle'
          ? await recoverPendingBundle(item)
          : pending.phase==='listing_pending' && item.kind==='listing'
          ? await recoverPendingListing(item)
          : (()=>{throw new UnknownPostResultError('Checkpoint type/phase mismatch');})();
        if(result==='verified') stats.verified++;
        if(result==='already') stats.already++;
      } catch(e) {
        stats.uncertain++;state.uncertain++;state.lastError=e.message;
        state.stop=true;
        trace('error','checkout-recovery',item,e.message);
      }
      runSeen.add(`${item.kind==='bundle'?'bundle:':''}${item.id}`);
      if(checkpoint){checkpoint.completed=[...runSeen];checkpoint.current=null;
        checkpoint.stats={...stats};saveCheckpoint();}
    }
    state.batchInspected=stats.inspected;
    refreshPanel();
    let stalls = 0;
    let finishReason = null;
    let blockBundles = false;
    let lastUncertainBundle = null;
    let cartFull = false;
    try {
      while (!state.stop && !cartFull && stats.inspected < limit) {
        await waitIfPaused();
        if (state.stop) break;
        collect();
        collectBundles();
        if (!dryRun) checkpointQueue();
        const candidates = [
          ...(!onlyBundles ? seenOnPage.values() : []),
          ...(includeBundles && !blockBundles
            ? [...seenBundles.values()].sort((a,b)=>bundlePriority(a)-bundlePriority(b)) : [])
        ];
        const decisions=candidates.map(item=>({item,
          result:eligibility(item,{retryOnlyFailed,retrySkipped,retryFailed},runSeen)}));
        const todo=decisions.filter(x=>x.result.eligible).map(x=>x.item);
        if (!todo.length) {
          // DOM-only lazy loading stalls on Fab (e.g. at exactly 120 cards).
          // Once the scroll sentinel stops responding, continue discovery using
          // the read-only cursor API, not endless synthetic scrolling.
          if (autoScroll && catalogDiscovery &&
              (catalogDiscovery.active || stalls >= API_DISCOVERY_AFTER_STALLS) &&
              !catalogDiscovery.exhausted) {
            const page=await readCatalogCursorPages();
            if(page.newCount) {stalls=0;refreshPanel();continue;}
            if(page.unavailable) {finishReason='load-stalled';break;}
            if(!page.exhausted) {refreshPanel();continue;}
          }
          // Make a zero-work run diagnosable instead of silently claiming success.
          if (!autoScroll || stalls >= MAX_DISCOVERY_STALLS || catalogDiscovery?.exhausted) {
            finishReason = autoScroll ? 'load-stalled' : 'page-exhausted';
            const excluded=decisions.filter(x=>!x.result.eligible);
            if (excluded.length) {
              // Hundreds or thousands of already-processed items should not
              // flood DevTools with one table row per accepted claim.
              console.table(excluded.slice(0,20).map(x=>({name:x.item.name,kind:x.item.kind,
                history:x.result.previous,reason:x.result.reason})));
              warn(`No NEW eligible resources after scanning ${excluded.length} known items. `+
                `${autoScroll ? (catalogDiscovery?.exhausted ? `Fab search pagination exhausted/unavailable after ${catalogDiscovery.pages||0} page(s)` : `Fab did not load additional cards after ${stalls} attempts`) : 'Auto-scroll is disabled'}. `+
                `Stopped at ${stats.inspected}/${limit}; not a completed ${limit}-item batch. `+
                'The earlier accepted claims remain recorded; the incomplete queue is resumable.');
              trace('warning','batch-discovery-stalled',null,
                `${finishReason}; checked=${stats.inspected}/${limit}; seen=${seenOnPage.size+seenBundles.size}; excluded=${excluded.length}`);
            } else warn(`No unprocessed resources discovered; ${finishReason}, ${stats.inspected}/${limit}.`);
            break;
          }
          const {grew,moved,atEnd,loadMoreClicked} = await scrollMore(stalls);
          // Going forward through a long page is normal. Only count failed
          // attempts near the end (or when the page no longer scrolls).
          stalls = grew ? 0 : (atEnd || !moved ? stalls+1 : 0);
          if(grew) log(`More Fab cards discovered: ${seenOnPage.size} listings + ${seenBundles.size} bundles.`);
          else if(stalls && (stalls===1 || stalls%3===0))
            log(`Waiting for more Fab results (${stalls}/${MAX_DISCOVERY_STALLS}); `+
              `seen ${seenOnPage.size+seenBundles.size}, checked ${stats.inspected}/${limit}`+
              (loadMoreClicked?' · clicked Load more':'')+'.');
          refreshPanel();
          continue;
        }
        // A batch of independent Listing POSTs can run in parallel. Bundles remain
        // strictly sequential; never overlap official checkout windows/orders.
        // Every Listing still persists its own write-ahead history marker before POST.
        for (let next=0; next<todo.length;) {
          const first=todo[next];
          const width=mode==='direct' && first.kind!=='bundle' ? Math.min(directConcurrency,adaptiveConcurrency) : 1;
          const group=[];
          while (next<todo.length && group.length<width &&
                 (group.length===0 || (todo[next].kind!=='bundle' && first.kind!=='bundle'))) {
            group.push(todo[next++]);
          }
          await Promise.all(group.map(async (item) => {
          if (state.stop || stats.inspected >= limit) return;
          await waitIfPaused();
          if (state.stop) return;
          const itemKey = item.kind === 'bundle' ? `bundle:${item.id}` : item.id;
          runSeen.add(itemKey);
          if (!dryRun) processedThisSession.add(itemKey);
          stats.inspected++; state.inspected++;
          if(!dryRun) {checkpointStep(item,'inspecting');
            checkpoint.stats={...stats};saveCheckpoint();}
          state.batchInspected = stats.inspected;
          state.current = item.name;
          refreshPanel();
          if(MOBILE && mode==='direct' && item.kind==='bundle' && !dryRun) {
            try {
              mobileHandoffToBundle(item,stats);
              mobileHandoff=true;
              return;
            } catch(e) {
              state.lastError=String(e.message||e);state.stop=true;
              console.error(PREFIX,'Android same-tab handoff failed:',e);
              return;
            }
          }
          try {
            const beginItem=Date.now();
            const result = item.kind === 'bundle'
              ? mode==='direct'
                ? await processBundleCheckout(item, {tier, fallbackToPersonal, dryRun})
                : await processBundle(item, {tier, fallbackToPersonal, dryRun})
              : mode==='cart'
                ? await processListingCart(item, {tier, fallbackToPersonal, dryRun})
                : await processItem(item, { tier, fallbackToPersonal, dryRun });
            const elapsed=Date.now()-beginItem;
            if(result==='carted'){state.metrics.cartMs+=elapsed;state.metrics.cartCount++;}
            else if(item.kind==='listing'){state.metrics.listingMs+=elapsed;state.metrics.listingCount++;}
            if (result === 'accepted') stats.accepted++;
            else if (result === 'already') stats.already++;
            else if (result === 'skipped') stats.skipped++;
            else if (result === 'dryRun') stats.dryRuns++;
            else if (result === 'verified') stats.verified++;
            else if (result === 'carted') stats.carted++;
            else if (result === 'bundleReview') stats.bundleReview++;
          } catch (e) {
            if (e instanceof StoppedError || (state.stop && e?.name === 'AbortError')) {
              if(!dryRun && history[itemKey]?.result==='checkout_pending')
                trace('warning','stopped-with-pending-submit',item,'Never auto-resubmit after restart');
              return;
            }
            state.lastError = String(e?.message || e);
            if (e instanceof RateLimitError) {
              // HTTP 429 explicitly rejected the operation; do not confuse with an
              // ambiguous POST timeout. Do not auto-replay this write in this batch.
              if (!dryRun) {
                record(item,'rate_limited',
                  `Server returned HTTP 429; next attempt requires a fresh ownership check after ${state.cooldownUntil||'cooldown'}`);
                checkpointStep(item,'rate_limited');
              }
              // The final 429 did not complete this Listing. Do not consume
              // one of the requested batch slots, especially for limit=1.
              stats.inspected=Math.max(0,stats.inspected-1);
              state.inspected=Math.max(0,state.inspected-1);
              trace('warning','item-rate-limited',item,'Explicit 429, not submitted; resumable after cooldown');
              warn('Server rate-limited:',item.name,'Pause this batch and resume later.');
              state.rateLimitedStopped=true;state.stop=true;
              processedThisSession.delete(itemKey);runSeen.delete(itemKey);
              stats.failed++;state.failed++;
            } else if (e instanceof UnknownPostResultError) {
              stats.uncertain++; state.uncertain++;
              if (!dryRun) record(item, history[itemKey]?.result==='cart_pending' ? 'cart_uncertain' :
                item.kind === 'bundle' ? 'checkout_uncertain' : 'uncertain', state.lastError);
              if(item.kind==='bundle') {lastUncertainBundle=item;triggerStop();}
              console.error(PREFIX, 'POST outcome UNCERTAIN; check your Fab cart/library before retrying:', item.name);
            } else if (history[itemKey]?.result==='cart_pending') {
              stats.uncertain++;state.uncertain++;triggerStop();
              if(!dryRun)record(item,'cart_uncertain','Cart POST may have succeeded; check Fab cart before retrying: '+state.lastError);
              trace('error','cart-post-uncertain',item,state.lastError);
            } else if (item.kind==='listing' && history[itemKey]?.result==='listing_pending') {
              stats.uncertain++;state.uncertain++;triggerStop();
              if(!dryRun) record(item,'uncertain','Listing POST may have been sent; do not automatically retry: '+state.lastError);
              trace('error','listing-post-exception',item,state.lastError);
              console.error(PREFIX,'Listing POST result UNKNOWN; not retrying:',item.name,state.lastError);
            } else if (item.kind==='bundle' && history[itemKey]?.result==='checkout_pending') {
              stats.uncertain++;state.uncertain++;triggerStop();
              lastUncertainBundle=item;
              if(!dryRun) record(item,'checkout_uncertain','Checkout may have been submitted; unexpected verification failure: '+state.lastError);
              trace('error','post-submit-exception',item,state.lastError);
              console.error(PREFIX,'Checkout result UNKNOWN; not retrying:',item.name,state.lastError);
            } else if (item.kind === 'bundle' && e instanceof BundleReviewError) {
              blockBundles = true;
              triggerStop(); // Unknown amount, offer identity, or CAPTCHA: stop automatic actions.
              stats.bundleReview++; state.bundleNeedsReview++;
              if (!dryRun) record(item, 'needs_review', e.message);
              warn('Bundle needs manual review; skipping further bundles this run:', item.name, e.message);
            } else {
              stats.failed++; state.failed++;
              if (!dryRun) record(item, 'failed', state.lastError);
              console.error(PREFIX, item.name, state.lastError);
            }
          }
          if (!dryRun && checkpoint) {
            if(history[itemKey]?.result!=='rate_limited')
              checkpoint.completed=[...new Set([...checkpoint.completed,itemKey])];
            checkpoint.current=null;checkpoint.stats={...stats};saveCheckpoint();
          }
          state.activeBundleItem=null;
          refreshPanel();
          if(mode!=='direct' && stats.carted>=cartBatchSize) {
            cartFull=true;finishReason='cart-ready';
            warn(`Cart has ${stats.carted} confirmed FREE staged item(s). Official checkout required; batch paused before further items.`);
            return;
          }
          // Sequential Bundle/cart flows retain the original delay. Parallel
          // Listings use a short pause between *groups*, not one per Listing.
          if (!state.stop && group.length===1) await responsiveWait(delayMs);
          }));
          if (state.stop || mobileHandoff || cartFull) break;
          if (group.length>1) await responsiveWait(Math.min(1000,Math.max(300,delayMs/3)));
        }
        if(mobileHandoff) break;
      }
    } catch (e) {
      if (!(e instanceof StoppedError)) throw e;
    } finally {
      if(mobileHandoff) {
        // Navigation reloads this script in the Bundle detail tab. The saved
        // checkpoint belongs to that worker, NOT a finished batch.
        state.running=false;state.current=null;
      } else {
      state.running = false;
      state.current = null;
      state.activeBundleItem=null;
      if (state.stop || state.connection !== 'online') {
        state.connection = state.stop ? 'stopped' : state.connection;
        state.nextCheckAt = null;
      }
      finishReason = state.stop ? (state.rateLimitedStopped ? 'rate-limited' : 'stopped') : cartFull ? 'cart-ready' : stats.inspected>=limit ? 'target-reached' :
        (finishReason || 'ended');
      const completedTarget = finishReason === 'target-reached';
      state.lastRun = { ...stats, limit, stopped: state.stop, finishReason, completedTarget,
        at: new Date().toISOString() };
      if(!dryRun && checkpoint){
        checkpoint.stats={...stats};
        if(completedTarget && !state.stop && !stats.uncertain && !stats.bundleReview && !stats.carted) clearCheckpoint();
        else saveCheckpoint(); // Preserve remaining work after lazy-loader stall.
      }
      refreshPanel();
      log('Finished:', state.lastRun, 'Total status:', status());
      if(includeBundles && mode==='direct' && !dryRun) {
        // The official saved marker can appear just AFTER a slow / CAPTCHA-
        // delayed checkout. Keep observing this single, previously submitted
        // Bundle read-only; close its popup ONLY after verified, never on guess.
        if(lastUncertainBundle && runner) {
          if(!reconcileLateRunnerSuccess(lastUncertainBundle)) {
            watchLateRunnerSuccess(lastUncertainBundle);
            warn('Awaiting late official Bundle saved state (up to 2 min) before closing its window:',lastUncertainBundle.name);
          }
        } else if(!stats.bundleReview && !stats.uncertain && !state.stop) {
          finishRunner();
        }
      }
      if(stats.carted) warn(`Cart staged ${stats.carted} FREE item(s); NOT purchased. Open /cart and review official checkout. Resume only after verifying completion.`);
      if (stats.verified) log(`${stats.verified} Bundle(s) verified as acquired in My Library.`);
      else if (seenBundles.size && !includeBundles) warn(`${seenBundles.size} Bundle(s) observed but disabled for this batch.`);
      showFinishNotice(state.lastRun);
      }
    }
    return state.lastRun;
  }
  function discardSavedCheckpoint() {
    if (state.running) throw Error('Stop the current batch before discarding its checkpoint.');
    if(checkpoint) {
      trace('warning','checkpoint-discarded',null,'User discarded saved queue; claim history is preserved');
      clearCheckpoint();
      refreshPanel();
      log('Saved batch checkpoint discarded. Listing/Bundle history and uncertain submissions are retained.');
    }
  }
  function resumeSavedBatch() {
    if(state.running) return warn('A batch is still running.');
    const saved=loadCheckpoint();
    if(!saved) {warn('No saved batch checkpoint is available.');return null;}
    return start({...saved.options,resumeCheckpoint:true});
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
    a.href = url; a.download = 'fab-collector-v2.9.0-history.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function validateImportedHistory(payload) {
    // Export History JSON contains {history: {...}}. Reject diagnostics and
    // unrelated JSON; never import credentials or other localStorage entries.
    if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
        !payload.history || typeof payload.history !== 'object' || Array.isArray(payload.history))
      throw Error('This is not a Fab Collector history export JSON.');
    const entries = Object.entries(payload.history);
    if (entries.length > 200000) throw Error('Import has too many history entries.');
    const accepted=[]; let invalid=0;
    for (const [key,record] of entries) {
      const id=key.startsWith('bundle:') ? key.slice(7) : key;
      if (!UUID.test(id) || !record || typeof record!=='object' || Array.isArray(record) ||
          typeof record.result!=='string' || record.result.length>60) {invalid++;continue;}
      // Reject fields not needed for owned/claim history; do not allow imports
      // to inject arbitrary values into the DOM or URLs.
      const kind=key.startsWith('bundle:')?'bundle':'listing';
      const clean={kind,name:String(record.name||id).slice(0,250),
        result:record.result,tier:['personal','professional','cc-by'].includes(record.tier)?record.tier:null,
        note:String(record.note||'').slice(0,1500),
        url:`https://www.fab.com/${kind==='bundle'?'bundles':'listings'}/${id}`,
        author:String(record.author||'').slice(0,200),
        licenseUrl:/^https:\/\//.test(record.licenseUrl||'')?String(record.licenseUrl).slice(0,500):'',
        at:String(record.at||'').slice(0,60)};
      accepted.push([key,clean]);
    }
    return {accepted,invalid};
  }
  async function importHistoryJson(file) {
    if (state.running) throw Error('Stop the batch before importing history.');
    if (!file || file.size>HISTORY_IMPORT_MAX_BYTES) throw Error('History file is missing or larger than 20 MB.');
    const payload=JSON.parse(await file.text());
    const {accepted,invalid}=validateImportedHistory(payload);
    if(!accepted.length) throw Error('No valid history records found; nothing imported.');
    let added=0,kept=0;
    for(const [key,entry] of accepted) {
      // Existing entries always win. This includes submitted/uncertain orders:
      // importing an older device export MUST NEVER release those locks.
      if(Object.prototype.hasOwnProperty.call(history,key)) {kept++;continue;}
      history[key]=entry;added++;
    }
    persist();refreshPanel();
    trace('info','history-import',null,`Added ${added}, retained ${kept} existing, invalid ${invalid}`);
    log(`History import: ${added} new, ${kept} local kept, ${invalid} invalid ignored. No checkout was submitted.`);
    return {added,kept,invalid};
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
    a.download = 'fab-collector-v2.9.2-history.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function performanceReport() {
    const m=state.metrics;
    const info={mode:state.claimMode,cartStaged:state.cartStaged,cartStatus:state.cartStatus,
      listingCount:m.listingCount,listingAverageMs:m.listingCount?Math.round(m.listingMs/m.listingCount):null,
      cartCount:m.cartCount,cartAverageMs:m.cartCount?Math.round(m.cartMs/m.cartCount):null,
      checkoutUiMs:m.checkoutUiMs};
    console.table(info);return info;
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
    // Explicit Clear skipped action; do not show a browser confirm dialog.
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
    const catalogDetails = panel.querySelector('[data-fab-catalog]');
    const bundleNotice = panel.querySelector('[data-fab-bundles]');
    const retryNowButton = panel.querySelector('[data-fab-check-now]');
    const cartNotice = panel.querySelector('[data-fab-cart-status]');
    const captchaNotice = panel.querySelector('[data-fab-captcha]');
    const savedNotice = panel.querySelector('[data-fab-checkpoint]');
    const includeBundlesBox = panel.querySelector('[data-fab-include-bundles]');
    const startButton = panel.querySelector('[data-fab-start]');
    const batchCount = panel.querySelector('[data-fab-limit]');
    const { counts: historyCounts, byLicense } = historySummary();
    if (counters) counters.textContent = `Checked ${state.inspected} · Accepted ${state.accepted} · Already ${state.already} · Skipped ${state.skipped} · Failed ${state.failed} (saved ${historyCounts.failed || 0}) · Uncertain ${state.uncertain} (saved ${historyCounts.uncertain || 0})`;
    if (totals) totals.textContent = `Recorded: Professional ${byLicense.professional || 0} · Personal ${byLicense.personal || 0} · CC-BY ${byLicense['cc-by'] || 0}`;
    if (bundleNotice) {
      const n = collectBundles().length;
      bundleNotice.textContent = n ? `📦 ${n} Bundle(s) visible · verified ${state.bundlesVerified} · runner ${state.bundleRunner}` : '';
    }
    if (cartNotice) cartNotice.textContent = state.claimMode==='direct'
      ? 'Direct: existing Listing API + official Bundle Checkout.'
      : `${state.claimMode.toUpperCase()}: ${state.cartStaged} zero-price items staged (NOT owned). Check out at Fab /cart; no auto-cart order submission.`;
    if(captchaNotice) {
      captchaNotice.hidden=!state.captchaWaiting;
      captchaNotice.textContent=state.captchaWaiting
        ? `⚠ CAPTCHA — Complete human verification in the Bundle runner. ${state.captchaPhase || ''}. The batch will resume automatically after the challenge closes.` : '';
    }
    if(savedNotice) savedNotice.textContent=checkpoint && !state.running
      ? `Saved checkpoint: ${checkpoint.completed.length}/${checkpoint.options.limit} completed${MOBILE&&checkpoint.mobile?.mode==='manual'?' · Bundle needs review on same tab':''} · Resume saved batch to continue.` : '';
    if (current) current.textContent = state.running
      ? `${state.captchaWaiting ? 'WAITING FOR CAPTCHA' : state.paused ? 'PAUSED' : state.connection === 'offline' ? 'WAITING FOR NETWORK' : 'RUNNING'}: ${state.current || 'loading'}`
      : `Idle · v${VERSION} · ${seenOnPage.size} listings + ${seenBundles.size} bundles seen`;
    if (progress) {
      const last = state.lastRun;
      progress.textContent = state.running
        ? `This batch: ${state.batchInspected} / ${state.batchLimit} inspected · ${Math.round(100 * state.batchInspected / (state.batchLimit || 1))}%`
        : last
          ? `Last batch: ${last.inspected}/${last.limit || '?'} checked · ${last.accepted} library requests · ${last.verified} verified Bundles · ${last.failed} failed · ${finishReasonText(last.finishReason)}${last.completedTarget ? '' : ' · Check checkpoint'}`
          : `Ready · ${Object.keys(history).length} saved history entries`;
    }
    if (network) {
      const hint = state.connection === 'offline'
        ? 'Connection/proxy suspected unavailable; waiting for Fab GET recovery'
        : state.connection === 'retrying' ? 'Transient GET failure: retrying'
        : state.connection === 'checking' ? 'Checking Fab connection'
        : state.connection === 'rate-limited' ? `HTTP 429 cooldown; ${Math.max(0,Math.ceil((Date.parse(state.cooldownUntil||'')-Date.now())/1000))}s remaining`
        : state.connection === 'stopped' ? 'Stopped' : 'Online / no active network error';
      network.textContent = `Network: ${hint}`;
      network.style.color = ['offline','retrying','checking','rate-limited'].includes(state.connection) ? '#ffd27f' : '#a8e2b5';
    }
    if (retryDetails) {
      const secs = state.nextCheckAt ? Math.max(0, Math.ceil((state.nextCheckAt - Date.now()) / 1000)) : null;
      retryDetails.textContent = `Parallel ${state.adaptiveConcurrency}/${state.directConcurrency} · HTTP 429 ${state.rateLimitCount} · GET retries ${state.getRetries} · Recovery checks ${state.recoveryChecks} · Recoveries ${state.recoveries}` +
        (secs !== null ? ` · Next check ~${secs}s (or Check now)` : '') +
        (state.lastNetworkIssue ? ` · Last: ${state.lastNetworkIssue}` : '');
    }
    if (catalogDetails) catalogDetails.textContent = `Discovery: ${state.catalogMode==='api-cursor'?'read-only cursor API':'page auto-scroll'} · ${state.catalogPages} API pages` + (state.catalogError ? ` · ${state.catalogError}` : '');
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
    panel.id = 'fab-collector-v27-panel';
    panel.style.cssText = [
      'position:fixed',MOBILE?'right:8px':'right:16px',MOBILE?'bottom:60px':'bottom:16px',
      MOBILE?'width:min(360px,calc(100vw - 16px))':'width:325px','max-width:calc(100vw - 16px)',
      'padding:13px','border-radius:12px','z-index:2147483646','background:#19202b',
      MOBILE?'max-height:min(72dvh,650px)':'max-height:calc(100vh - 32px)','overflow-y:auto',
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
    const catalogDetails = document.createElement('div'); catalogDetails.dataset.fabCatalog = '';
    catalogDetails.style.cssText = 'font-size:10px;color:#b9d5fb;margin-bottom:6px;overflow-wrap:anywhere';
    const bundleNotice = document.createElement('div'); bundleNotice.dataset.fabBundles = '';
    bundleNotice.style.cssText = 'font-size:11px;color:#ffd27f;margin-bottom:7px;overflow-wrap:anywhere';
    const cartNotice = document.createElement('div'); cartNotice.dataset.fabCartStatus = '';
    cartNotice.style.cssText = 'font-size:11px;color:#93c5fd;margin-bottom:7px;overflow-wrap:anywhere';
    const captchaNotice = document.createElement('div'); captchaNotice.dataset.fabCaptcha='';
    captchaNotice.style.cssText='background:#4b3520;color:#ffe0a3;padding:8px;border:1px solid #d69e43;border-radius:6px;margin-bottom:8px';
    captchaNotice.hidden=true;
    const savedNotice = document.createElement('div');savedNotice.dataset.fabCheckpoint='';
    savedNotice.style.cssText='font-size:11px;color:#a4e6cf;margin-bottom:6px';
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
    bundleLabel.append(includeBundles, document.createTextNode('Auto-claim verified FREE Bundles'));
    const modeLabel=document.createElement('label');
    modeLabel.textContent='Claim mode ';
    const modeSelect=document.createElement('select');modeSelect.dataset.fabMode='';
    for(const [value,title] of [['direct','Direct'],['cart','Cart'],['hybrid','Hybrid']]) {
      const option=document.createElement('option');option.value=value;option.textContent=title;modeSelect.appendChild(option);
    }
    modeSelect.value='direct';modeSelect.style.cssText='background:#29384b;color:#fff;padding:5px;border-radius:5px';
    modeLabel.appendChild(modeSelect);
    const concurrencyLabel=document.createElement('label');concurrencyLabel.textContent='Parallel direct listings ';
    const concurrencyInput=document.createElement('input');concurrencyInput.type='number';concurrencyInput.value='4';
    concurrencyInput.min='1';concurrencyInput.max='20';concurrencyInput.step='1';
    concurrencyInput.style.cssText='width:54px;background:#29384b;color:#fff;border-radius:5px;padding:5px';
    concurrencyLabel.appendChild(concurrencyInput);
    const cartSizeLabel=document.createElement('label');cartSizeLabel.textContent='Cart batch ';
    const cartSize=document.createElement('input');cartSize.type='number';cartSize.value='25';cartSize.min='1';cartSize.max='400';
    cartSize.style.cssText='width:54px;background:#29384b;color:#fff;border-radius:5px;padding:5px';
    cartSizeLabel.appendChild(cartSize);
    settings.append(countLabel,scrollLabel,bundleLabel,modeLabel,concurrencyLabel,cartSizeLabel);
    const limitError = document.createElement('div');
    limitError.dataset.fabLimitError = '';
    limitError.style.cssText = 'font-size:11px;color:#c5d0df;margin:-4px 0 9px';
    const buttons = document.createElement('div');
    buttons.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px';
    function add(text, fn, main=false) {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = text;
      b.style.cssText = `background:${main ? '#167f56' : '#37485c'};color:white;border:1px solid #758498;border-radius:5px;padding:${MOBILE?'10px 12px':'6px 9px'};cursor:pointer;min-height:${MOBILE?'40px':'auto'}`;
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
        retryFailed: true, delayMs: 3000, mode:modeSelect.value, cartBatchSize:Number(cartSize.value), directConcurrency:Number(concurrencyInput.value)
      });
    }, true);
    batchButton.dataset.fabStart = '';
    add('Preview',preview);
    add('Bundles',bundleReport);
    add('Test Bundle ×1',() => start({limit:1,onlyBundles:true,includeBundles:true}));
    add('Check cart',cartStatus);
    add('Performance report',performanceReport);
    add('Review existing cart',openCart);
    add('Verify cart Bundles',verifyBundleCheckout);
    add('Claim current FREE Bundle',() => claimCurrentFreeBundle());
    add('Dry run ×1',() => start({limit:1,dryRun:true}));
    add('Claim ×1',() => start({limit:1}));
    add('Pause',() => {state.paused = true;refreshPanel();});
    add('Resume',() => {state.paused = false;forceCheck = true;refreshPanel();});
    add('Stop',triggerStop);
    const checkNowButton = add('Check now',retryNow);
    checkNowButton.dataset.fabCheckNow = '';
    add('Resume saved batch',resumeSavedBatch);
    add('Discard saved checkpoint',discardSavedCheckpoint);
    add('Retry failed',retryFailedFromPage);
    add('Export JSON',exportHistory);
    const importInput=document.createElement('input');
    importInput.type='file';importInput.accept='.json,application/json';importInput.hidden=true;
    importInput.addEventListener('change',async()=>{
      const file=importInput.files?.[0];
      if(!file)return;
      try {
        const result=await importHistoryJson(file);
        showFinishNotice({completedTarget:true,finishReason:'history-import',
          inspected:result.added,limit:result.added,accepted:0,verified:0,
          already:result.kept,skipped:result.invalid,failed:0,uncertain:0});
      } catch(e) {console.error(PREFIX,'History import failed:',e);warn(String(e.message||e));}
      finally {importInput.value='';}
    });
    add('Import history JSON',()=>importInput.click());
    buttons.appendChild(importInput);
    add('Export diagnostics',downloadDiagnostics);
    add('Export CSV',exportCsv);
    add('Hide',() => {panel.hidden=true;});
    panel.append(title,current,count,totals,progress,network,retryDetails,catalogDetails,bundleNotice,cartNotice,captchaNotice,savedNotice,settings,limitError,buttons);
    document.body.appendChild(panel);
    if(MOBILE) {
      if(!mobileQuickToggle) {
        mobileQuickToggle=document.createElement('button');
        mobileQuickToggle.type='button';mobileQuickToggle.textContent='📦 Fab 2.9';
        mobileQuickToggle.style.cssText='position:fixed;bottom:8px;right:8px;z-index:2147483646;background:#167f56;color:white;border:1px solid white;border-radius:99px;padding:10px 16px;font:700 14px system-ui;min-height:44px;box-shadow:0 3px 12px #0008';
        mobileQuickToggle.onclick=()=>{panel.hidden=!panel.hidden;if(!panel.hidden)refreshPanel();};
        document.body.appendChild(mobileQuickToggle);
      }
      // Do not cover the product grid as soon as the page loads.
      panel.hidden=true;
    }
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
    // Direct user action authorizes zero-price checkout; no browser confirm dialog.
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
    version: VERSION, preview, start, status, report, specialReport, bundleReport, bundleAudit, approveBundleRetry,
    cartStatus, openCart, verifyBundleCheckout, claimCurrentFreeBundle, performanceReport,
    exportHistory, exportCsv, importHistoryJson, downloadDiagnostics, eventLog, savedBatch, resumeSavedBatch, discardSavedCheckpoint,
    history: () => ({...history}), diagnostics: () => [...diagnostics.values()],
    resetSession, clearSkipped, retryNow, retryFailedFromPage, showPanel, hidePanel,
    pause() { state.paused = true; log('Paused; current request may finish'); refreshPanel(); },
    resume() { state.paused = false; forceCheck = true; log('Resumed'); refreshPanel(); },
    stop() { triggerStop(); log('Stop requested'); },
    dispose() { window.removeEventListener('online', onlineListener); finishRunner(true); panel?.remove(); mobileQuickToggle?.remove(); }
  };
  log(`v${VERSION} loaded. CAPTCHA requires human verification; the waiting batch will continue automatically.`);
  if(checkpoint) log('Saved batch checkpoint detected. Use Resume saved batch to continue after a reload.');
  showPanel();
  if(MOBILE) {
    if(checkpoint?.mobile?.mode==='worker') {
      setTimeout(()=>mobileWorker().catch(e=>console.error(PREFIX,'Mobile worker crashed:',e)),650);
    } else maybeAutoResumeMobile();
  }
})();
