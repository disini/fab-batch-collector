
/**
 * Fab Batch Collector — community adaptation of Bathur's Fab Batch Add Enhanced
 * Original: https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f
 * Unofficial; internal Fab endpoints may change. Review before use.
 * Paste into DevTools Console on www.fab.com. Does NOT auto-claim.
 * Commands: fabCollector.preview(), fabCollector.start({limit:1}),
 * fabCollector.pause(), fabCollector.resume(), fabCollector.stop(), fabCollector.status()
 */
(() => {
  'use strict';
  if (location.hostname !== 'www.fab.com') {
    console.error('[FabCollector] 仅在 https://www.fab.com 运行');
    return;
  }
  if (window.fabCollector?.status().running) {
    console.warn('[FabCollector] 已有任务运行，请先停止');
    return;
  }
  const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const state = { running:false, paused:false, stop:false, inspected:0, added:0, already:0, failed:0, skipped:0, lastError:null };
  const processed = new Set();
  const log = (...args) => console.log('[FabCollector]', ...args);
  function csrf() {
    const entry = document.cookie.split(';').map(s => s.trim()).find(s => s.startsWith('fab_csrftoken='));
    return entry ? decodeURIComponent(entry.slice('fab_csrftoken='.length)) : null;
  }
  function collect() {
    const map = new Map();
    document.querySelectorAll('a[href*="/listings/"]').forEach(a => {
      const path = new URL(a.href, location.href).pathname;
      const id = path.match(/\/listings\/([a-f\d-]{36})(?:\/|$)/i)?.[1];
      if (!id || !UUID.test(id)) return;
      const card = a.closest('.nTa5u2sc');
      if (!card) return;
      const name = (a.textContent || a.getAttribute('aria-label') || id).trim().replace(/\s+/g, ' ').slice(0, 80);
      map.set(id, {id, name});
    });
    return [...map.values()];
  }
  function status() { return {...state, discovered:collect().length, processedThisSession:processed.size}; }
  function preview() {
    const items = collect();
    console.table(items.slice(0, 20).map(x => ({name:x.name, id:x.id})));
    log(`识别到 ${items.length} 个唯一资源；CSRF Cookie ${csrf() ? '存在' : '不存在'}；预览不会领取。`);
    return {count:items.length, csrfPresent:!!csrf()};
  }
  async function request(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, {credentials:'include', ...options, signal:controller.signal});
      if (response.status === 401 || response.status === 403 || response.status === 429) {
        state.stop = true;
        throw new Error(`HTTP ${response.status}：认证失败或触发限流，已停止`);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } finally { clearTimeout(timer); }
  }
  function freeOffer(offers) {
    if (!Array.isArray(offers)) return null;
    const eligible = offers.filter(o => o && o.price === 0 && typeof o.offerId === 'string' && o.offerId.length > 0);
    // Do not infer license tier from array order. If several offers exist, require manual review.
    if (eligible.length !== 1) return null;
    return eligible[0];
  }
  async function processItem(item) {
    const token = csrf();
    if (!token) { state.stop = true; throw new Error('找不到 fab_csrftoken'); }
    const headers = {'Accept':'application/json','X-CSRFToken':token,'X-Requested-With':'XMLHttpRequest'};
    const priceResponse = await request(`/i/listings/${item.id}/prices-infos`, {headers});
    const info = await priceResponse.json();
    const offer = freeOffer(info?.offers);
    if (!offer) { state.skipped++; log('跳过（没有唯一、可明确识别的免费报价）:',item.name); return; }
    const form = new FormData();
    form.append('offer_id',offer.offerId);
    // Browser generates the multipart boundary; never set Content-Type manually.
    const response = await fetch(`/i/listings/${item.id}/add-to-library`, {
      method:'POST', credentials:'include', headers:{'Accept':'application/json, text/plain, */*','X-CSRFToken':token,'X-Requested-With':'XMLHttpRequest'}, body:form
    });
    if ([401,403,429].includes(response.status)) { state.stop = true; throw new Error(`HTTP ${response.status}：已停止`); }
    if (response.status === 409) { state.already++; log('已在库中:',item.name); return; }
    if (!response.ok) throw new Error(`领取失败 HTTP ${response.status}`);
    state.added++;
    log('服务器接受加入库请求:',item.name,'（请在我的库中核实）');
  }
  async function start({limit=1, delayMs=2000, autoScroll=false}={}) {
    if (state.running) { log('任务已在运行'); return; }
    if (!Number.isInteger(limit) || limit<1 || limit>500) throw new Error('limit 必须为 1～500 的整数');
    if (!Number.isInteger(delayMs) || delayMs<1500) throw new Error('delayMs 不得小于 1500 毫秒');
    if (!csrf()) throw new Error('找不到 fab_csrftoken，请确认已登录');
    if (!confirm(`将在当前 Fab 页面尝试加入最多 ${limit} 个免费资源到你的库。是否继续？`)) return;
    state.running=true; state.paused=false; state.stop=false; state.lastError=null;
    let attempted=0, unchanged=0;
    try {
      while (!state.stop && attempted<limit) {
        const candidates=collect().filter(x=>!processed.has(x.id));
        if (!candidates.length) {
          if (!autoScroll || unchanged>=3) break;
          const before=collect().length;
          window.scrollTo(0,document.documentElement.scrollHeight);
          await sleep(2000);
          unchanged = collect().length===before ? unchanged+1 : 0;
          continue;
        }
        for (const item of candidates) {
          if (state.stop || attempted>=limit) break;
          while (state.paused && !state.stop) await sleep(250);
          if (state.stop) break;
          processed.add(item.id); attempted++; state.inspected++;
          try { await processItem(item); }
          catch(e) { state.failed++; state.lastError=e.message; console.error('[FabCollector]',item.name,e.message); }
          if (!state.stop) await sleep(delayMs);
        }
      }
    } finally { state.running=false; log('本次结束',status()); }
  }
  window.fabCollector = {
    preview, start, status,
    pause(){state.paused=true;log('已暂停（当前请求可能继续完成）');},
    resume(){state.paused=false;log('继续');},
    stop(){state.stop=true;state.paused=false;log('已请求停止（当前请求可能继续完成）');}
  };
  log('已加载。先运行 fabCollector.preview()；确认后运行 fabCollector.start({limit:1})');
})();
