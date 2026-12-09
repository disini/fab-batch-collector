/** Fab Batch Collector v2.1 — unofficial experimental tool.
 * Run in DevTools on www.fab.com. Never paste credentials into third-party sites.
 */
(() => {
  'use strict';
  if (location.hostname !== 'www.fab.com') throw Error('Run on www.fab.com');
  if (window.fabCollector?.status?.().running) throw Error('Stop existing run first');
  const KEY = 'fab-batch-collector-v2.1-history';
  const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const state = {version:'2.1.0',running:false,paused:false,stop:false,inspected:0,added:0,already:0,skipped:0,failed:0,lastError:null};
  const processed = new Set();
  const log = (...a) => console.log('[FabCollector]', ...a);
  let history;
  try { history = JSON.parse(localStorage.getItem(KEY) || '{}'); if (!history || typeof history !== 'object' || Array.isArray(history)) history = {}; }
  catch { history = {}; }
  function save(id, result, name, note='') { history[id] = {result,name,note,at:new Date().toISOString()}; try {localStorage.setItem(KEY,JSON.stringify(history));} catch(e){console.warn('[FabCollector] History save failed:',e.message);} }
  function csrf() {const part=document.cookie.split(';').map(x=>x.trim()).find(x=>x.startsWith('fab_csrftoken='));return part ? decodeURIComponent(part.slice(14)) : null;}
  function collect() {
    const found = new Map();
    document.querySelectorAll('a[href*="/listings/"]').forEach(a => {
      let u;try {u=new URL(a.href,location.href);} catch{return;}
      const id=u.pathname.match(/\/listings\/([a-f\d-]{36})(?:\/|$)/i)?.[1];
      if (!id || !UUID.test(id) || !a.closest('.nTa5u2sc')) return;
      found.set(id,{id,name:(a.textContent || a.getAttribute('aria-label') || id).trim().replace(/\s+/g,' ').slice(0,100)});
    });
    return [...found.values()];
  }
  function status() {return {...state,discovered:collect().length,processedThisSession:processed.size,historyCount:Object.keys(history).length};}
  function preview(){const items=collect();console.table(items.slice(0,30).map(x=>({...x,history:history[x.id]?.result||'new'})));log('Discovered',items.length,'CSRF present',!!csrf());return {count:items.length,csrfPresent:!!csrf()};}
  function pause(){state.paused=true;log('Paused after current request');}
  function resume(){state.paused=false;log('Resumed');}
  function stop(){state.stop=true;state.paused=false;log('Stop requested');}
  async function request(url,opts={}) {
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),20000);
    try {
      const r=await fetch(url,{credentials:'include',...opts,signal:controller.signal});
      if ([401,403,429].includes(r.status)) {state.stop=true;throw Error(`HTTP ${r.status}: authentication/permission/rate limit; stopped`);}
      if (!r.ok) throw Error(`HTTP ${r.status}`);
      return r;
    } finally {clearTimeout(timer);}
  }
  function extractLicenses(html,id) {
    const doc=new DOMParser().parseFromString(html,'text/html');
    const script=doc.getElementById('js-json-data-prefetched-data');
    if (!script) throw Error('Listing prefetched JSON missing');
    const data=JSON.parse(script.textContent);
    const listings=data?.initialState?.entities?.listings;
    const listing=listings?.[id] || Object.values(listings||{}).find(x=>x?.uid===id || x?.id===id);
    if (!Array.isArray(listing?.licenses)) throw Error('Listing licenses missing');
    return listing.licenses;
  }
  function selectOffer(info,licenses,tier) {
    const matches=licenses.filter(l=>String(l?.slug||'').toLowerCase()===tier && typeof l?.offerId==='string');
    if (matches.length!==1) return {reason:`Expected exactly one ${tier} license; found ${matches.length}`};
    const offers=Array.isArray(info?.offers)?info.offers:[];
    const matchesById=offers.filter(o=>o?.offerId===matches[0].offerId);
    if (matchesById.length!==1) return {reason:`Expected one matching priced offer; found ${matchesById.length}`};
    const o=matchesById[0];
    if (o.price!==0 || (o.discountedPrice!=null && o.discountedPrice!==0)) return {reason:'Selected license not confirmed free'};
    return {offer:o,license:matches[0]};
  }
  async function processItem(item,tier,dryRun) {
    const [page,price]=await Promise.all([
      request(`/listings/${item.id}`,{headers:{Accept:'text/html'}}),
      request(`/i/listings/${item.id}/prices-infos`,{headers:{Accept:'application/json'}})
    ]);
    const licenses=extractLicenses(await page.text(),item.id);
    const choice=selectOffer(await price.json(),licenses,tier);
    if (!choice.offer){state.skipped++;save(item.id,'skipped',item.name,choice.reason);log('Skipped:',item.name,choice.reason);return;}
    if (dryRun){log('DRY RUN — matched free license:',item.name,tier);return;}
    const token=csrf();if (!token){state.stop=true;throw Error('Missing fab_csrftoken');}
    const form=new FormData();form.append('offer_id',choice.offer.offerId);
    const response=await fetch(`/i/listings/${item.id}/add-to-library`,{
      method:'POST',credentials:'include',headers:{Accept:'application/json, text/plain, */*','X-CSRFToken':token,'X-Requested-With':'XMLHttpRequest'},body:form
    });
    if ([401,403,429].includes(response.status)){state.stop=true;throw Error(`HTTP ${response.status}; stopped`);}
    if (response.status===409){state.already++;save(item.id,'already',item.name,tier);log('Already in library:',item.name);return;}
    if (!response.ok) throw Error(`Add failed HTTP ${response.status}`);
    state.added++;save(item.id,'accepted',item.name,tier);log('Server accepted:',item.name,'— verify in My Library');
  }
  async function start({limit=1,delayMs=2500,autoScroll=false,tier='professional',dryRun=false,retrySkipped=true}={}) {
    if(state.running) return log('Already running');
    if(!Number.isInteger(limit)||limit<1||limit>500) throw Error('limit must be 1..500');
    if(!Number.isInteger(delayMs)||delayMs<1500) throw Error('delayMs must be >=1500');
    if(!['professional','personal'].includes(tier)) throw Error('tier must be professional or personal');
    if(!dryRun&&!csrf()) throw Error('Sign in; CSRF cookie missing');
    if(!confirm(`Fab Collector v2.1: inspect up to ${limit} listings; ${dryRun?'DRY RUN only':`request add-to-library with ${tier} license`}. Continue?`))return;
    Object.assign(state,{running:true,paused:false,stop:false,lastError:null});
    let attempted=0,unchanged=0;
    try {
      while(!state.stop&&attempted<limit){
        const candidates=collect().filter(x=>!processed.has(x.id)&&!['accepted','already'].includes(history[x.id]?.result)&&(retrySkipped||history[x.id]?.result!=='skipped'));
        if(!candidates.length){
          if(!autoScroll||unchanged>=3)break;
          const before=collect().length;window.scrollTo(0,document.documentElement.scrollHeight);await sleep(2200);
          unchanged=collect().length===before?unchanged+1:0;continue;
        }
        for(const item of candidates){
          if(state.stop||attempted>=limit)break;
          while(state.paused&&!state.stop)await sleep(250);
          if(state.stop)break;
          processed.add(item.id);attempted++;state.inspected++;
          try{await processItem(item,tier,dryRun);}
          catch(e){state.failed++;state.lastError=e.message;save(item.id,'failed',item.name,e.message);console.error('[FabCollector]',item.name,e.message);}
          if(!state.stop)await sleep(delayMs);
        }
      }
    }finally{state.running=false;log('Finished',status());}
  }
  window.fabCollector={preview,start,status,pause,resume,stop,history:()=>({...history}),resetSession:()=>{if(state.running)throw Error('Stop first');processed.clear();log('Session queue reset');}};
  log('v2.1 loaded. preview(), then start({limit:1,dryRun:true}), then start({limit:1}) after resetSession().');
})();
