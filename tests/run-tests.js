// v2.7 offline browser/DOM simulation. No network requests to Fab.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'..','fab-batch-collector.js'),'utf8');
const LISTING='095676d3-9ca9-4716-9318-3d8fb81c66d0';
const BUNDLE='a783d3cc-f844-4145-897d-c0ac662525fe';
const PRO='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PER='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
function element(tag) {
 return {tagName:tag.toUpperCase(),dataset:{},style:{},children:[],value:'',checked:false,isConnected:false,
   disabled:false,hidden:false,setAttribute(k,v){this[k]=v;},addEventListener(){},
   append(...xs){xs.forEach(x=>this.appendChild(x));},
   appendChild(x){this.children.push(x);if(x)x.isConnected=true;return x;},
   remove(){this.isConnected=false;},click(){this.onclick?.();},
   querySelector(sel){ const m=sel.match(/^\[data-fab-([\w-]+)\]$/);if(!m)return null;
     const key='fab'+m[1].split('-').map(s=>s[0].toUpperCase()+s.slice(1)).join('');
     function find(x){ if(x.dataset && Object.hasOwn(x.dataset,key))return x;
       for(const c of x.children||[]){const z=find(c);if(z)return z;}return null;}
     return find(this);
   }
 };
}
function build(opts={}) {
 let logicalClock=0;
 class FastDate extends Date{ static now(){ return Date.now()+(++logicalClock)*2000; } }
 const events=[], hist=opts.sharedHistory || new Map(), clicks=[], navigations=[];
 if(opts.historySeed) hist.set('fab-batch-collector-v2.1-history',JSON.stringify(opts.historySeed));
 if(opts.checkpointSeed) hist.set('fab-batch-collector-v2.7.4-checkpoint',JSON.stringify(opts.checkpointSeed));
 let submits=0, listingPosts=0, buys=0, confirms=0;
 let activeListingPosts=0, maxActiveListingPosts=0;
 const cartContents=[];let cartPosts=0;
 let checkoutOpen=false, acquired=!!opts.alreadyOwned;
 let staticSaved=!!opts.initialStaticSaved;
 let captchaActive=!!opts.captcha, challengePolls=0;
 let selectorOpened=false, chosenTier=opts.selectedTier || null;
 const popup={closed:false,location:{pathname:'/',href:'about:blank',assign(url){this.href=url;this.pathname=new URL(url).pathname;}},close(){this.closed=true;}};
 const purchaseButton={innerText:'Add to library',disabled:false,getAttribute:()=>null,getBoundingClientRect:()=>({width:200,height:40}),click(){clicks.push('Add to library');submits++; if(opts.captchaAfterSubmit)captchaActive=true;
   else if(!opts.noVerify)acquired=true;}};
 const checkoutDoc={body:{get innerText(){return !captchaActive && opts.checkoutTextAfterCaptcha && challengePolls
   ? opts.checkoutTextAfterCaptcha : opts.checkoutText || 'This is free. ¥0 Add to library';}},querySelectorAll(sel){
   if(sel.startsWith('button'))return [purchaseButton];
   if(sel==='iframe') {
     if (captchaActive && opts.captchaAutoClear && ++challengePolls>=4) {
       captchaActive=false;
       if(submits && !opts.noVerify)acquired=true;
     }
     return captchaActive ? [{src:'https://hcaptcha.com/test',disabled:false,
       getAttribute:()=>null,getBoundingClientRect:()=>({width:400,height:300})}] : [];
   }
   return [];
 }};
 const selected=()=> (opts.checkoutTierOverride || chosenTier)==='personal'?PER:PRO;
 const checkoutFrame={disabled:false,getAttribute(k){return k==='src'?`/payment/web/purchase?offers=1-${selected()}--`:null;},
   contentDocument:checkoutDoc,getBoundingClientRect:()=>({width:800,height:800})};
 const buyButton={innerText:'Buy now',disabled:false,getAttribute:()=>null,getBoundingClientRect:()=>({width:200,height:40}),click(){clicks.push('Buy now');buys++;if(!opts.selectorRequired||chosenTier)checkoutOpen=true;}};
 const licenseTrigger={tagName:'BUTTON',disabled:false,children:[],get innerText(){return chosenTier ? (chosenTier==='personal'?'Personal ¥0':'Professional '+(opts.proPrice?`¥${opts.proPrice}`:'¥0')) : 'Select a License (From free to ¥8,839)';},
   getAttribute:k=>k==='aria-haspopup'?'listbox':k==='aria-expanded'?(selectorOpened?'true':'false'):null,
   matches:s=>s.includes('aria-haspopup'),getBoundingClientRect:()=>({width:240,height:64}),
   click(){selectorOpened=true; clicks.push('Open license dropdown');}};
 const licenseOption=tier=>({tagName:'DIV',disabled:false,innerText:tier==='personal'?'Personal ¥0':'Professional '+(opts.proPrice?`¥${opts.proPrice}`:'¥0'),
   getAttribute:()=>null,getBoundingClientRect:()=>({width:220,height:42}),
   click(){chosenTier=tier;selectorOpened=false;clicks.push('Select '+tier);}});
 const options=[licenseOption('personal'),licenseOption('professional')];
 // A screenshot-shaped Fab custom dropdown: radio circles have NO text,
 // heading and price live in sibling nodes, while the description contains
 // "$100k" (license qualification, not a sale price).
 function realisticNode(tag, getter, children=[]) {
   const node={tagName:tag.toUpperCase(),children,disabled:false,parentElement:null,
     get innerText(){return typeof getter==='function'?getter():getter;},
     getBoundingClientRect(){return {width:230,height:65};},
     getAttribute(k){return k==='role'&&tag==='button'?'radio':null;},
     querySelectorAll(sel){return sel.includes('radio')?children.filter(c=>c.tagName==='BUTTON'):[];},
     contains(other){return children.includes(other)||children.some(c=>c.contains?.(other));},
     click(){ clicks.push('Ignored option row click'); }
   };
   children.forEach(c=>{c.parentElement=node;});
   return node;
 }
 const radioP=realisticNode('button','');
 radioP.click=()=>{chosenTier='personal';selectorOpened=false;clicks.push('Select personal');};
 const radioR=realisticNode('button','');
 radioR.click=()=>{chosenTier='professional';selectorOpened=false;clicks.push('Select professional');};
 const headP=realisticNode('span','Personal');
 const headR=realisticNode('span','Professional');
 const rowP=realisticNode('div',()=>
   'Personal\nFor an individual creator or a small team with not more than $100k of revenue or funding in the last 12 months.\n'+
   (opts.forcePersonalPaid?'Free ¥1':'Free'),opts.realisticRadioSibling?[headP]:[headP,radioP]);
 const rowR=realisticNode('div',()=>
   'Professional\nFor studios or other entities with over $100k revenue or funding in the past 12 months.\n'+
   (opts.proPrice?`¥${opts.proPrice.toLocaleString('en-US')} including VAT`:'Free'),opts.realisticRadioSibling?[headR]:[headR,radioR]);
 const cardP=opts.realisticRadioSibling?realisticNode('div',()=>rowP.innerText,[rowP,radioP]):rowP;
 const cardR=opts.realisticRadioSibling?realisticNode('div',()=>rowR.innerText,[rowR,radioR]):rowR;
 const wrapper=realisticNode('div',()=>rowP.innerText+'\n'+rowR.innerText,[cardP,cardR]);
 const bundle={uid:BUNDLE,bundledListings:[LISTING],licenses:[
   {slug:'professional',offerId:PRO,listingLicenseId:'license-pro',priceTier:{price: opts.proPrice??0}},
   {slug:'personal',offerId:PER,listingLicenseId:'license-per',priceTier:{price:opts.perPrice??0}}
 ]};
 const savedBadge={innerText:'Saved in My Library',textContent:'Saved in My Library',children:[],
   closest:()=>null,getBoundingClientRect:()=>opts.childBadgeOnly ? ({left:150,right:380,top:900,width:230,height:30}) : ({left:700,right:930,top:420,width:230,height:30})};
 const formatsHeading={innerText:'Included formats',textContent:'Included formats',children:[],
   getBoundingClientRect:()=>({left:700,right:900,top:600,width:200,height:30})};
 const bundleDoc={readyState:'complete',defaultView:{innerWidth:1040},location:{href:`https://www.fab.com/bundles/${BUNDLE}`},
   body:{get innerText(){return opts.partialOwnedBanner && !acquired ? 'Some items are already saved in My Library. Free Bundle — Buy now' : (acquired && !((opts.allMembersOwnedButBundleUnclaimed && !submits)||(opts.neverShowBundleSaved))?'Saved in My Library':'Free Bundle — Buy now');}},
   getElementById(id){return id==='js-json-data-prefetched-data'
     ? {textContent:JSON.stringify({initialState:{entities:{listings:{[BUNDLE]:bundle}}}})}:null;},
   querySelectorAll(sel){
     if(sel==='iframe')return checkoutOpen?[checkoutFrame]:[];
     if(sel==='div,span,p,strong,b,a')return staticSaved?[savedBadge,formatsHeading]:[];
     if(sel.includes('role="option"'))return opts.selectorRequired && selectorOpened?(opts.realisticDropdown?[radioP,radioR]:options):[];
     if(sel==='span,div,p,strong,b,h3,h4,label')return opts.realisticDropdown && selectorOpened?[headP,headR,rowP,rowR,wrapper]:[];
     if(sel.includes('select,button'))return (opts.hideBuyAfterSubmit && submits>0)?[]:acquired && !((opts.allMembersOwnedButBundleUnclaimed && !submits)||opts.neverShowBundleSaved)?[]:(opts.selectorRequired?[buyButton,licenseTrigger]:[buyButton]);
     if(sel.startsWith('button'))return (opts.hideBuyAfterSubmit && submits>0)?[]:acquired && !((opts.allMembersOwnedButBundleUnclaimed && !submits)||opts.neverShowBundleSaved)?[]:(opts.selectorRequired?[buyButton,licenseTrigger]:[buyButton]);
     if(sel.includes('span,div'))return [];
     return [];
   }
 };
 popup.document=bundleDoc;
 const body=element('body');
 const visibleListing=opts.listing!==false?[{href:`https://www.fab.com/listings/${LISTING}`,textContent:'Test Listing',closest:()=>({})}]:[];
 const bundleIds=opts.bundles||[];
 const links=bundleIds.map((id,i)=>({href:`https://www.fab.com/bundles/${id}`,textContent:opts.bundleLabels?.[id] || `Test Bundle ${i+1}`}));
 if(opts.searchBundleSaved) links.forEach(link=>{
   link.parentElement={innerText:'Saved in My Library',parentElement:null,
     querySelectorAll:()=>[link]};
 });
 const searchDocument={cookie:'fab_csrftoken=mock',body,scrollingElement:{scrollTop:0,scrollHeight:100,clientHeight:100},
   createElement:element,createTextNode:text=>({textContent:text}),getElementById:()=>null,
   querySelectorAll(sel){
     if(sel.includes('a[href*="/listings/"]'))return visibleListing;
     if(sel.includes('a[href*="/bundles/"]'))return links;
     return [];
   }
 };
 const document=opts.workerPage ? Object.assign({},searchDocument,{
   readyState:'complete',defaultView:bundleDoc.defaultView,
   getElementById:id=>bundleDoc.getElementById(id),
   querySelectorAll:sel=>bundleDoc.querySelectorAll(sel)
 }) : searchDocument;
 if(opts.workerPage) Object.defineProperty(body,'innerText',{get:()=>bundleDoc.body.innerText});
 const window={addEventListener(){},removeEventListener(){},open(){
   if(opts.popupBlocked)return null;
   popup.closed=false; return popup;
 }};
 const fetch=async(url,options={})=>{
   const m=options.method||'GET';const path=String(url);events.push([m,path]);
   if(path.startsWith('/i/listings/search?')) {
     const qp=new URL(path,'https://www.fab.com').searchParams;
     const cursor=qp.get('cursor')||'';
     const page=opts.catalogPages?.[cursor] || {results:[],cursors:{next:null}};
     return reply(page);
   }
   if(path==='/i/cart'&&m==='GET')return reply({items:cartContents.map(x=>({...x}))});
   if(path==='/i/cart/items'&&m==='POST'){cartPosts++;
     if(opts.cartPostError)throw new TypeError('cart connection dropped');
     const body=JSON.parse(options.body);
     const line={uid:'cart-'+cartPosts,bundleUid:BUNDLE,listingLicense:body.listingLicense,
       priceInfo:{unitPrice:opts.cartPaid?100:0}};
     cartContents.push(line);return reply({uid:line.uid});
   }
   if(path.startsWith('/i/cart/items/')&&m==='DELETE'){
     const idx=cartContents.findIndex(x=>x.uid===path.slice('/i/cart/items/'.length));
     if(idx>=0)cartContents.splice(idx,1);return reply({},204);
   }
   if(path.includes('/prices-infos'))return reply({offers:[{offerId:'pro-offer',price:0},{offerId:'per-offer',price:0}]});
   if(path.includes('listings-states'))return reply({results:opts.unknownBundleOwnership ? [] : [{uid:LISTING,acquired}]});
   if(path.endsWith('add-to-library')){listingPosts++;activeListingPosts++;maxActiveListingPosts=Math.max(maxActiveListingPosts,activeListingPosts);if(opts.listingPostError)throw new TypeError('connection lost');if(opts.delayListingPosts)await new Promise(r=>setTimeout(r,10));activeListingPosts--;return reply({},204);}
   if(path.startsWith('/listings/'))return reply('MOCK_HTML');
   if(path.startsWith('/i/listings/') && path!==`/i/listings/${BUNDLE}`)return reply('MOCK_HTML');
   if(path===`/i/listings/${BUNDLE}` || path===`/i/bundles/${BUNDLE}`)return reply(bundle);
   if(path.startsWith('/bundles/'))return reply('BUNDLE_HTML');
   throw Error('Unexpected mock request: '+path);
 };
 function reply(data,status=200){return {ok:status>=200&&status<300,status,
   json:async()=>data,text:async()=>typeof data==='string'?data:JSON.stringify(data),clone(){return reply(data,status);}};}
 const listing={uid:LISTING,licenses:[{slug:'professional',offerId:'pro-offer'},{slug:'personal',offerId:'per-offer'}]};
 class Parser{parseFromString(){return {getElementById(){
   const ids=[LISTING,...visibleListing.map(x=>new URL(x.href).pathname.split('/').pop()),
     ...Object.values(opts.catalogPages||{}).flatMap(p=>(p.results||[]).map(r=>r.uid))];
   const listings=Object.fromEntries(ids.map(id=>[id,{...listing,uid:id}]));
   return {textContent:JSON.stringify({initialState:{entities:{listings}}})};
 },querySelectorAll(){return []}};}}
 const consoleMock={log(...a){events.push(['log',...a]);},warn(...a){events.push(['warn',...a]);},error(...a){events.push(['error',...a]);},table(){}};
 const pageUrl=opts.workerPage?`https://www.fab.com/bundles/${BUNDLE}`:(opts.pageUrl||'https://www.fab.com/channels/unreal-engine');
 const ctx={document,window,navigator:{userAgent:opts.android?'Mozilla/5.0 (Linux; Android 16; Tablet)':'Mozilla/5.0 (Windows NT 10.0)'},
   location:{hostname:'www.fab.com',origin:'https://www.fab.com',pathname:new URL(pageUrl).pathname,search:new URL(pageUrl).search,href:pageUrl,
     assign(url){navigations.push(['assign',url]);},replace(url){navigations.push(['replace',url]);}},
   localStorage:{getItem:k=>hist.get(k)||null,setItem:(k,v)=>{if(opts.historyQuota && k==='fab-batch-collector-v2.1-history' && v.length>opts.historyQuota)throw Error('QuotaExceededError');hist.set(k,v);},removeItem:k=>hist.delete(k)},
   indexedDB:opts.indexedDB,
   fetch,console:consoleMock,Date:FastDate,Blob,URL,URLSearchParams,AbortController,FormData,DOMParser:Parser,
   getComputedStyle:()=>({overflowY:'hidden'}),confirm(){confirms++;throw Error('confirm() must not be invoked');},
   setTimeout:(fn)=>setTimeout(fn,1),clearTimeout};
 vm.createContext(ctx);vm.runInContext(source,ctx);
 return {api:window.fabCollector,getApi:()=>window.fabCollector,document,popup,events,clicks,hist,navigations,cartContents,
   cartPosts:()=>cartPosts,maxActiveListingPosts:()=>maxActiveListingPosts,addListing(id){visibleListing.push({href:`https://www.fab.com/listings/${id}`,textContent:'Additional listing',closest:()=>({})});},
   setCaptcha(value){captchaActive=!!value;},setStaticSaved(value){staticSaved=!!value;},counts:()=>({submits,listingPosts,buys,confirms})};
}
// Minimal asynchronous IndexedDB simulator for migration/write-ahead tests.
function makeFakeIndexedDB({failMigration=false}={}) {
 const records=new Map(); let txCount=0;
 const db={objectStoreNames:{contains:name=>name==='claims'},
   createObjectStore(){},
   transaction(_name,mode){
     const tx={error:null,oncomplete:null,onerror:null,onabort:null,pending:0,closed:false};
     const done=()=>{if(!tx.pending && !tx.closed){tx.closed=true;setTimeout(()=>tx.oncomplete?.(),0);}};
     const enqueue=(action)=>{tx.pending++;setTimeout(()=>{
       if(failMigration&&mode==='readwrite' && ++txCount===1){tx.error=Error('simulated quota failure');tx.onabort?.();return;}
       action();tx.pending--;done();},0);};
     tx.objectStore=()=>({
       put(value,key){enqueue(()=>records.set(key,structuredClone(value)));},
       delete(key){enqueue(()=>records.delete(key));},
       openCursor(){const request={onsuccess:null,onerror:null,result:null,error:null};
         const pairs=[...records.entries()];let index=0;tx.pending++;
         const next=()=>setTimeout(()=>{
           if(index<pairs.length){const [key,value]=pairs[index++];request.result={key,value:structuredClone(value),continue:next};}
           else {request.result=null;tx.pending--;done();}
           request.onsuccess?.();
         },0);
         next();return request;
       }
     });
     setTimeout(done,1);
     return tx;
   }};
 return {records,open(){const request={result:db,onupgradeneeded:null,onsuccess:null,onerror:null};
     setTimeout(()=>{request.onupgradeneeded?.();request.onsuccess?.();},0);return request;}};
}
(async()=>{
 let n=0;
 async function test(label,fn){await fn();console.log('PASS',label);n++;}
 await test('script initializes, preserves 1–99999 input, and shows unified toggle',()=>{
   const t=build();assert.equal(t.api.version,'2.9.3');const panel=t.document.body.children[0];
   assert.equal(panel.querySelector('[data-fab-limit]').max,'99999');
   assert.equal(panel.querySelector('[data-fab-include-bundles]').checked,true);
 });
 await test('v2.9.1: concurrent direct Listings overlap independently and honor cap',async()=>{
   const t=build({bundles:[],delayListingPosts:true});
   for(let i=1;i<=3;i++)t.addListing(`aaaaaaa${i}-1234-4123-8123-123456789abc`);
   const r=await t.api.start({limit:4,autoScroll:false,includeBundles:false,delayMs:1500,directConcurrency:4});
   assert.equal(r.accepted,4);assert.equal(t.counts().listingPosts,4);
   assert.equal(t.maxActiveListingPosts(),4);
   assert.equal(t.api.status().directConcurrency,4);
   await assert.rejects(()=>t.api.start({limit:1,directConcurrency:9}),/directConcurrency must be 1–8/);
 });
 await test('v2.9.1: directConcurrency 1 is sequential',async()=>{
   const t=build({bundles:[],delayListingPosts:true});
   t.addListing('bbbbbbbb-1234-4123-8123-123456789abc');
   const r=await t.api.start({limit:2,autoScroll:false,includeBundles:false,delayMs:1500,directConcurrency:1});
   assert.equal(r.accepted,2);assert.equal(t.maxActiveListingPosts(),1);
 });
 await test('v2.9: cart batch accepts 400 and rejects 401; panel maximum matches',async()=>{
   const t=build({listing:false,bundles:[]});
   const panel=t.document.body.children[0];
   const findMax400=(node)=>node?.tagName==='INPUT'&&node.max==='400'?node:(node?.children||[]).map(findMax400).find(Boolean);
   const input=findMax400(panel);
   assert.ok(input,'cart batch input should support 400');
   const r=await t.api.start({limit:1,delayMs:1500,mode:'cart',cartBatchSize:400,autoScroll:false});
   assert.equal(r.carted,0);
   await assert.rejects(()=>t.api.start({limit:1,mode:'cart',cartBatchSize:401}),/cartBatchSize must be 1–400/);
 });
 await test('v2.9: Hybrid stages a free Bundle to official cart, direct-claims Listing, never auto-checks out',async()=>{
   const t=build({bundles:[BUNDLE]});
   const r=await t.api.start({limit:2,delayMs:1500,mode:'hybrid',cartBatchSize:5});
   assert.equal(r.accepted,1);assert.equal(r.carted,1);assert.equal(t.cartPosts(),1);
   assert.equal(t.counts().submits,0);assert.equal(t.cartContents.length,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'carted');
   assert.equal(typeof t.api.cartStatus,'function');
   assert.equal((await t.api.cartStatus()).allZero,true);
   assert.equal(t.api.performanceReport().cartCount,1);
 });
 await test('v2.9: Cart mode stages a free Bundle and stops at its configured cap',async()=>{
   const t=build({listing:false,bundles:[BUNDLE]});
   const r=await t.api.start({limit:20,delayMs:1500,mode:'cart',cartBatchSize:1});
   assert.equal(r.finishReason,'cart-ready');assert.equal(r.carted,1);
   assert.equal(t.cartPosts(),1);assert.equal(t.counts().submits,0);
   assert.ok(t.api.savedBatch());
 });
 await test('v2.9: charged cart line is removed, never counted as free claim',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],cartPaid:true});
   const r=await t.api.start({limit:1,delayMs:1500,mode:'cart',cartBatchSize:1});
   assert.equal(r.carted,0);assert.equal(t.cartContents.length,0);
   assert.equal(t.counts().submits,0);
 });
 await test('v2.9: interruption during cart POST leaves a non-repeatable pending marker',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],cartPostError:true});
   const r=await t.api.start({limit:1,delayMs:1500,mode:'cart'});
   assert.equal(t.cartPosts(),1);assert.ok(r.uncertain>0);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'cart_uncertain');
 });
 await test('preview counts Listing + Bundle accurately',()=>{
   const t=build({bundles:[BUNDLE]});const r=t.api.preview();assert.equal(r.count,2);assert.equal(r.bundles,1);
 });
 await test('one Claim batch handles Listing and zero-cost Bundle, verified separately',async()=>{
   const t=build({bundles:[BUNDLE]});const r=await t.api.start({limit:2,delayMs:1500});
   assert.equal(r.accepted,1);assert.equal(r.verified,1);assert.equal(r.inspected,2);
   assert.equal(t.counts().listingPosts,1);assert.equal(t.counts().submits,1);
   assert.deepEqual(t.clicks,['Buy now','Add to library']);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'verified');assert.equal(t.counts().confirms,0);
   assert.equal(t.popup.closed,true,'Runner window should auto-close after successful batch');
 });

 await test('v2.7.8: static product-sidebar Saved in My Library marker verifies and closes popup',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],noVerify:true,
     hideBuyAfterSubmit:true,alreadyOwned:true,allMembersOwnedButBundleUnclaimed:true});
   // Fab might already own child assets; the Bundle's official static badge is new.
   const onClick=t.popup.document.querySelectorAll('iframe');
   void onClick;
   // Model a synchronous view transition to a static purchase-panel saved label.
   // First submit; the external test hook flips the marker while verifier polls.
   const promise=t.api.start({limit:1,delayMs:1500});
   for(let i=0;i<10 && !t.counts().submits;i++) await new Promise(r=>setTimeout(r,1));
   assert.equal(t.counts().submits,1);
   t.setStaticSaved(true);
   const r=await promise;
   assert.equal(r.verified,1);assert.equal(r.uncertain,0);
   assert.equal(t.popup.closed,true);
 });
 await test('v2.7.8: child-asset Saved badge never closes an unverified Bundle popup',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],noVerify:true,
     hideBuyAfterSubmit:true,childBadgeOnly:true});
   const promise=t.api.start({limit:1,delayMs:1500});
   for(let i=0;i<10 && !t.counts().submits;i++) await new Promise(r=>setTimeout(r,1));
   assert.equal(t.counts().submits,1);
   t.setStaticSaved(true); // Saved marker belongs to a CHILD card, not Bundle sidebar.
   const r=await promise;
   assert.equal(r.verified,0);assert.equal(r.uncertain,1);
   assert.equal(t.popup.closed,false);
 });
 await test('v2.7.8: uncertain result stays open until official saved marker appears, then closes without POST retry',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],noVerify:true,hideBuyAfterSubmit:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.uncertain,1);assert.equal(t.popup.closed,false);
   t.setStaticSaved(true);
   await new Promise(r=>setTimeout(r,40));
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'verified');
   assert.equal(t.popup.closed,true);
   assert.equal(t.counts().submits,1);
 });
 await test('v2.7.8: saved marker reconciles prior uncertain order on refresh without new checkout',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'checkout_uncertain',tier:'personal',name:'Bundle',note:'Verification timed out'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed,searchBundleSaved:true});
   t.api.bundleAudit();
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'verified');
   assert.equal(t.counts().submits,0);
 });
 await test('bundle with only free Personal auto-selects Personal before Buy now',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,proPrice:8839});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.api.history()['bundle:'+BUNDLE].tier,'personal');
   assert.deepEqual(t.clicks,['Open license dropdown','Select personal','Buy now','Add to library']);
 });
 await test('realistic Fab menu selects Personal Free despite $100k eligibility text and ¥8,839 sibling',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,realisticDropdown:true,proPrice:8839});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].tier,'personal');
   assert.deepEqual(t.clicks,['Open license dropdown','Select personal','Buy now','Add to library']);
 });
 await test('free Personal text row selects its sibling radio without clicking parent menu',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,realisticDropdown:true,realisticRadioSibling:true,proPrice:8839});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);
   assert.deepEqual(t.clicks,['Open license dropdown','Select personal','Buy now','Add to library']);
 });
 await test('realistic Fab menu prefers free Professional, ignoring $100k eligibility text',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,realisticDropdown:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].tier,'professional');
   assert.deepEqual(t.clicks,['Open license dropdown','Select professional','Buy now','Add to library']);
 });
 await test('realistic menu with contradictory Personal Free + ¥1 stops before Buy now',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,realisticDropdown:true,proPrice:8839,forcePersonalPaid:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);
   assert.equal(t.counts().buys,0);
   assert.equal(t.counts().submits,0);
 });
 await test('both free tiers auto-select Professional before Buy now',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.api.history()['bundle:'+BUNDLE].tier,'professional');
   assert.deepEqual(t.clicks,['Open license dropdown','Select professional','Buy now','Add to library']);
 });
 await test('partial member-ownership banner does not mark whole Bundle already owned',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],partialOwnedBanner:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.already,0);assert.equal(r.verified,1);
   assert.equal(t.counts().submits,1);
   assert.deepEqual(t.clicks,['Buy now','Add to library']);
 });
 await test('fully owned members are recognized without opening a new checkout',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],alreadyOwned:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.already,1);assert.equal(r.verified,0);
   assert.equal(t.counts().submits,0);
 });
 await test('v2.7 text-only verified history gets reclassified and rechecked',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'verified',name:'Previously mislabeled',note:'Fab detail page already shows Saved in My Library'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'needs_review');
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
 });
 await test('legacy all-member verified history is correctly downgraded for Bundle-level verification',()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'verified',name:'Real',note:'Fab confirms ownership of all 1 Bundle members'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'needs_review');
 });
 await test('v2.7.5: previously verified Bundle is RECHECKED and does not blindly click Buy now when owned',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'verified',name:'Previously verified',note:'Fab confirms ownership of all 1 Bundle members'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed,alreadyOwned:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.inspected,1);assert.equal(r.already,1);
   assert.equal(t.counts().submits,0);assert.equal(t.counts().buys,0);
 });
 await test('v2.7.6: legacy all-member result cannot suppress a genuine unclaimed checkout',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'verified',name:'Conflict',note:'Fab confirms ownership of all 1 Bundle members'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.inspected,1);assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
 });
 await test('v2.7.5: saved already marker cannot silently suppress Bundle ownership check',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'already',name:'Wrong older marker',note:'Fab UI said Saved'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.inspected,1);assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
 });
 await test('v2.7.5: no Bundle checkout when prior ownership API does not conclusively answer',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],unknownBundleOwnership:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);assert.equal(t.counts().buys,0);
 });
 await test('v2.7.5: Test Bundle x1 prioritizes unclaimed-looking card, never treats card label as proof',async()=>{
   const OTHER='e0f0a1b2-c3d4-4a5b-8c6d-0123456789ab';
   const t=build({listing:false,bundles:[OTHER,BUNDLE],bundleLabels:{
     [OTHER]:'Already displayed Saved in My Library',[BUNDLE]:'From Free — not yet claimed'}});
   const r=await t.api.start({limit:1,onlyBundles:true,delayMs:1500});
   assert.equal(r.inspected,1);assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
   assert.ok(t.api.history()['bundle:'+BUNDLE]);
 });
 await test('v2.7.5: bundleAudit explains why an uncertain prior checkout cannot be retried',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'checkout_uncertain',name:'Unknown POST'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   const r=t.api.bundleAudit();
   assert.equal(r.length,1);assert.equal(r[0].history,'checkout_uncertain');
   assert.equal(r[0].eligible,false);assert.match(r[0].reason,/NEVER resubmit/i);
 });
 await test('zero-cost Bundle dry-run cannot click checkout',async()=>{
   const t=build({listing:false,bundles:[BUNDLE]});const r=await t.api.start({limit:1,dryRun:true,delayMs:1500});
   assert.equal(r.dryRuns,1);assert.equal(t.counts().buys,0);assert.equal(t.counts().submits,0);
 });
 await test('paid checkout is rejected and stops the batch without order submission',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],checkoutText:'This is free. ¥10 Add to library'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(r.stopped,true);assert.equal(t.counts().submits,0);
 });
 await test('v2.7.7: screenshot case — no selector, both tiers free, Fab checkout defaults Personal: submit once',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectedTier:'personal'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,0);assert.equal(r.verified,1);
   assert.equal(t.counts().submits,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].tier,'personal');
   assert.ok(t.api.eventLog().some(x=>x.phase==='bundle-free-personal-fallback'));
   assert.deepEqual(t.clicks,['Buy now','Add to library']);
 });
 await test('v2.7.7: disabled fallback refuses free Personal when Professional was preferred',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectedTier:'personal'});
   const r=await t.api.start({limit:1,fallbackToPersonal:false,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);
 });
 await test('v2.7.7: real Professional selection must not silently become Personal in checkout',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,checkoutTierOverride:'personal'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);
   assert.deepEqual(t.clicks,['Open license dropdown','Select professional','Buy now']);
 });
 await test('v2.7.7: Personal fallback cannot match a paid Personal offer',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],perPrice:20,selectedTier:'personal'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);
 });
 await test('v2.7.7: fallback never overrides positive amount even with a known free Personal offer',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectedTier:'personal',checkoutText:'This is free. ¥20 Add to library'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);
 });
 await test('when Professional is paid, free Personal checkout may proceed',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],proPrice:20,selectedTier:'personal'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.api.history()['bundle:'+BUNDLE].tier,'personal');
 });
 await test('CAPTCHA: pause, human resolves challenge, then auto resume without Resume click',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],captcha:true,captchaAutoClear:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
   assert.equal(t.api.status().captchaWaiting,false);
   assert.ok(t.api.status().captchaResolutions>=1);
   assert.ok(t.api.eventLog().some(x=>x.phase==='captcha-detected'));
   assert.ok(t.api.eventLog().some(x=>x.phase==='captcha-cleared'));
 });
 await test('CAPTCHA after clicking checkout waits for human and never repeats checkout',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],captchaAfterSubmit:true,captchaAutoClear:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
   assert.ok(t.api.eventLog().some(e=>e.phase==='captcha-detected' && /post-submit/.test(e.message)));
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'verified');
 });
 await test('CAPTCHA that stays open can be manually stopped with checkpoint retained',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],captcha:true});
   const ongoing=t.api.start({limit:1,delayMs:1500});
   await new Promise(resolve=>setTimeout(resolve,10));
   assert.equal(t.api.status().captchaWaiting,true);
   assert.equal(t.counts().submits,0);
   assert.ok(t.api.savedBatch()?.current);
   t.api.stop();
   const r=await ongoing;
   assert.equal(r.stopped,true);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'captcha_waiting');
   assert.equal(t.counts().submits,0);
   assert.ok(t.api.savedBatch());
 });
 await test('resume from stopped CAPTCHA in SAME JS instance processes the interrupted Bundle',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],captcha:true});
   const ongoing=t.api.start({limit:1,delayMs:1500});
   await new Promise(resolve=>setTimeout(resolve,10));
   t.api.stop();await ongoing;
   t.setCaptcha(false); // User completed human challenge after stopping the batch.
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.inspected,1);assert.equal(r.verified,1);
   assert.equal(t.counts().submits,1);
 });
 await test('resume saved pre-submit CAPTCHA checkpoint safely rechecks and submits once',async()=>{
   const current={id:BUNDLE,kind:'bundle',name:'Test Bundle',phase:'captcha_waiting'};
   const checkpointSeed={version:'2.7.4',options:{limit:1,delayMs:1500,autoScroll:false,
     tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
     retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],current,
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
       dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({listing:false,bundles:[],checkpointSeed,historySeed:{
     ['bundle:'+BUNDLE]:{name:'Test Bundle',kind:'bundle',result:'captcha_waiting'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.inspected,1);assert.equal(r.verified,1);
   assert.equal(t.counts().submits,1);assert.equal(t.api.savedBatch(),null);
 });
 await test('resume saved pending checkout only checks entitlements, never clicks again',async()=>{
   const current={id:BUNDLE,kind:'bundle',name:'Test Bundle',phase:'checkout_pending',tier:'personal',preOwned:0,preTotal:1};
   const checkpointSeed={version:'2.7.4',options:{limit:1,delayMs:1500,autoScroll:false,
     tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
     retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],current,
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
       dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({listing:false,alreadyOwned:true,checkpointSeed,historySeed:{
     ['bundle:'+BUNDLE]:{name:'Test Bundle',kind:'bundle',result:'checkout_pending',tier:'personal'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.verified,1);assert.equal(t.counts().submits,0);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'verified');
 });
 await test('unconfirmed pending checkout after refresh becomes uncertain without resubmit',async()=>{
   const current={id:BUNDLE,kind:'bundle',name:'Test Bundle',phase:'checkout_pending',tier:'personal'};
   const checkpointSeed={version:'2.7.4',options:{limit:1,delayMs:1500,autoScroll:false,
     tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
     retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],current,
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
       dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({listing:false,checkpointSeed,historySeed:{
     ['bundle:'+BUNDLE]:{name:'Test Bundle',kind:'bundle',result:'checkout_pending',tier:'personal'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.uncertain,1);assert.equal(t.counts().submits,0);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'checkout_uncertain');
 });
 await test('submission with unverified ownership is not counted as successful',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],noVerify:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,0);assert.equal(r.uncertain,1);assert.equal(t.counts().submits,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'checkout_uncertain');
 });
 await test('auto Bundle processing can be explicitly disabled',async()=>{
   const t=build({listing:false,bundles:[BUNDLE]});
   const r=await t.api.start({limit:1,includeBundles:false,delayMs:1500});
   assert.equal(r.inspected,0);assert.equal(t.counts().submits,0);
 });
 await test('onlyBundles mode skips listings and claims one Bundle from search results',async()=>{
   const t=build({bundles:[BUNDLE]});
   const r=await t.api.start({limit:1,onlyBundles:true,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(r.accepted,0);assert.equal(t.counts().listingPosts,0);
 });
 await test('old uncertain Bundle record is never automatically resubmitted',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',result:'checkout_uncertain',name:'Pending'} };
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.inspected,0);assert.equal(t.counts().submits,0);
 });
 await test('unknown checkout amount blocks final click and leaves runner for inspection',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],checkoutText:'Order details: amount unavailable; This is free'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);assert.equal(t.popup.closed,false);
 });
 await test('popup blocked: a visible iframe fallback is created without bypassing site framing',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],popupBlocked:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);
   assert.equal(t.api.status().bundleRunner,'iframe');
 });
 await test('unknown Listing POST is write-ahead protected and marked uncertain, no retry',async()=>{
   const t=build({bundles:[],listingPostError:true});
   const r=await t.api.start({limit:1,includeBundles:false,delayMs:1500});
   assert.equal(r.uncertain,1);assert.equal(r.stopped,true);
   assert.equal(t.counts().listingPosts,1);
   assert.equal(t.api.history()[LISTING].result,'uncertain');
   assert.ok(t.api.eventLog().some(x=>x.phase==='listing-post-pending'));
 });
 await test('pending Listing POST after reload: verify ownership, do not replay POST',async()=>{
   const current={id:LISTING,kind:'listing',name:'Listing',phase:'listing_pending',tier:'professional'};
   const checkpointSeed={version:'2.7.4',options:{limit:1,delayMs:1500,autoScroll:false,
     tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
     retryOnlyFailed:false,includeBundles:false,onlyBundles:false},
     queue:[{id:LISTING,kind:'listing',name:'Listing'}],completed:[],current,
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
       dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({alreadyOwned:true,checkpointSeed,historySeed:{
     [LISTING]:{kind:'listing',name:'Listing',result:'listing_pending',tier:'professional'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.already,1);assert.equal(t.counts().listingPosts,0);
   assert.equal(t.api.history()[LISTING].result,'already');
 });
 await test('pending Listing ownership unknown after reload is uncertain, never reposted',async()=>{
   const current={id:LISTING,kind:'listing',name:'Listing',phase:'listing_pending'};
   const checkpointSeed={version:'2.7.4',options:{limit:1,delayMs:1500,autoScroll:false,
     tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
     retryOnlyFailed:false,includeBundles:false,onlyBundles:false},
     queue:[{id:LISTING,kind:'listing',name:'Listing'}],completed:[],current,
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
       dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({checkpointSeed,historySeed:{
     [LISTING]:{kind:'listing',name:'Listing',result:'listing_pending'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.uncertain,1);assert.equal(t.counts().listingPosts,0);
   assert.equal(t.api.history()[LISTING].result,'uncertain');
 });
 await test('unfinished checkpoint cannot be silently overwritten; discard preserves history',async()=>{
   const current={id:BUNDLE,kind:'bundle',name:'Test Bundle',phase:'captcha_waiting'};
   const checkpointSeed={version:'2.7.4',options:{limit:1,delayMs:1500,autoScroll:false,
     tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
     retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],current,
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,
       dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({checkpointSeed,historySeed:{
     ['bundle:'+BUNDLE]:{result:'captcha_waiting',name:'Test Bundle',kind:'bundle'}}});
   await assert.rejects(()=>t.api.start({limit:1}),/unfinished saved batch exists/i);
   assert.ok(t.api.savedBatch());
   t.api.discardSavedCheckpoint();
   assert.equal(t.api.savedBatch(),null);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'captcha_waiting');
 });
 await test('checkout amount changes after CAPTCHA: refuse submission',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],captcha:true,captchaAutoClear:true,
     checkoutTextAfterCaptcha:'This is free. ¥50 Add to library'});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.bundleReview,1);assert.equal(t.counts().submits,0);
 });
 await test('v2.7.5: a prior completed batch cannot hide retryable pre-submit work in same page session',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],selectorRequired:true,realisticDropdown:true,
     forcePersonalPaid:true,proPrice:8839});
   const first=await t.api.start({limit:1,delayMs:1500});
   assert.equal(first.inspected,1);assert.equal(first.bundleReview,1);
   t.api.discardSavedCheckpoint();
   const second=await t.api.start({limit:1,delayMs:1500});
   assert.equal(second.inspected,1);assert.equal(second.bundleReview,1);
   assert.equal(t.counts().submits,0);
 });
 await test('v2.7.5: safely inherits a v2.7.4 checkpoint without deleting the queue or phase',()=>{
   const cp={version:'2.7.4',options:{limit:2,delayMs:1500,includeBundles:true,
      onlyBundles:true,autoScroll:false,tier:'professional',fallbackToPersonal:true,
      retrySkipped:true,retryFailed:true,retryOnlyFailed:false},
     queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],
     current:{id:BUNDLE,kind:'bundle',phase:'captcha_waiting',name:'Test Bundle'},
     stats:{inspected:1,verified:0}};
   const t=build({listing:false,checkpointSeed:cp});
   assert.equal(t.api.savedBatch().queued,1);
   assert.equal(t.api.savedBatch().current.phase,'captcha_waiting');
   assert.equal(JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint')).version,'2.9.3');
 });
 await test('v2.7.7: Resume requeues a stopped pre-submit Bundle review and reaches free Checkout',async()=>{
   const cp={version:'2.7.6',options:{limit:1,delayMs:1500,includeBundles:true,onlyBundles:true,
      autoScroll:false,tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
      retryOnlyFailed:false},queue:[{id:BUNDLE,kind:'bundle',name:'Crimson'}],
      completed:['bundle:'+BUNDLE],current:null,
      stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,dryRuns:0,verified:0,carted:0,bundleReview:1}};
   const t=build({listing:false,checkpointSeed:cp,bundles:[BUNDLE],selectedTier:'personal',
     historySeed:{['bundle:'+BUNDLE]:{kind:'bundle',name:'Crimson',result:'needs_review',note:'Checkout selected personal instead of professional. No order submitted.'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.inspected,1);assert.equal(r.bundleReview,0);assert.equal(r.verified,1);
   assert.equal(t.counts().submits,1);assert.equal(t.api.savedBatch(),null);
   assert.ok(t.api.eventLog().some(x=>x.phase==='checkpoint-reopen-pre-submit'));
 });
 await test('v2.7.7: Resume never releases a completed uncertain checkout',async()=>{
   const cp={version:'2.7.6',options:{limit:1,delayMs:1500,includeBundles:true,onlyBundles:true,
      autoScroll:false,tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
      retryOnlyFailed:false},queue:[{id:BUNDLE,kind:'bundle',name:'Bake to Root'}],
      completed:['bundle:'+BUNDLE],current:null,
      stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:1,dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({listing:false,checkpointSeed:cp,bundles:[BUNDLE],
      historySeed:{['bundle:'+BUNDLE]:{kind:'bundle',name:'Bake to Root',result:'checkout_uncertain'}}});
   const r=await t.api.resumeSavedBatch();
   assert.equal(t.counts().submits,0);assert.equal(r.verified,0);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'checkout_uncertain');
 });
 await test('v2.7.7: v2.7.6 checkpoints are upgraded without losing tasks',()=>{
   const cp={version:'2.7.6',options:{limit:1,delayMs:1500,includeBundles:true,onlyBundles:true,
       autoScroll:false,tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
       retryOnlyFailed:false},queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],
       current:{id:BUNDLE,kind:'bundle',phase:'captcha_waiting',name:'Test Bundle'},stats:{inspected:1}};
   const t=build({listing:false,checkpointSeed:cp});
   assert.equal(t.api.savedBatch().queued,1);
   assert.equal(JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint')).version,'2.9.3');
 });
 await test('v2.7.7: uncertain order audit provides explicit post-order-review action',()=>{
   const t=build({listing:false,bundles:[BUNDLE],historySeed:{
       ['bundle:'+BUNDLE]:{kind:'bundle',name:'Pending',result:'checkout_uncertain'}}});
   const rows=t.api.bundleAudit();
   assert.equal(rows[0].eligible,false);
   assert.match(rows[0].nextAction,/approveBundleRetry/);
   assert.equal(t.counts().submits,0);
 });
 await test('v2.7.6: all child assets owned but Bundle not purchased still opens official zero-price checkout',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],alreadyOwned:true,
     allMembersOwnedButBundleUnclaimed:true,selectorRequired:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.already,0);assert.equal(r.verified,1);
   assert.equal(t.counts().submits,1);
 });
 await test('v2.7.6: all child assets owned but no Bundle success evidence remains uncertain',async()=>{
   const t=build({listing:false,bundles:[BUNDLE],alreadyOwned:true,
     allMembersOwnedButBundleUnclaimed:true,neverShowBundleSaved:true});
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,0);assert.equal(r.uncertain,1);
   assert.equal(t.counts().submits,1);
 });
 await test('v2.7.6: uncertain checkout requires explicit user review before retry',async()=>{
   const seed={['bundle:'+BUNDLE]:{name:'Test Bundle',kind:'bundle',result:'checkout_uncertain',note:'old unknown'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed});
   const initial=await t.api.start({limit:1,delayMs:1500});
   assert.equal(initial.inspected,0);assert.equal(t.counts().submits,0);
   await assert.rejects(()=>t.api.approveBundleRetry(BUNDLE),/First confirm/);
   await assert.rejects(()=>t.api.approveBundleRetry('bad',{confirmedNotPurchased:true}),/UUID/);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'checkout_uncertain');
   const out=await t.api.approveBundleRetry(BUNDLE,{confirmedNotPurchased:true});
   assert.equal(out.result,'needs_review');
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'needs_review');
   // Incomplete batches preserve their checkpoint; resume instead of silently discarding it.
   const next=await t.api.resumeSavedBatch();
   assert.equal(next.verified,1);assert.equal(t.counts().submits,1);
 });
 await test('v2.7.6: all-member legacy verified record migrates to needs_review even if children owned',async()=>{
   const seed={['bundle:'+BUNDLE]:{name:'Test Bundle',kind:'bundle',result:'verified',
     note:'Fab confirms ownership of all 7 Bundle members'}};
   const t=build({listing:false,bundles:[BUNDLE],historySeed:seed,alreadyOwned:true,
     allMembersOwnedButBundleUnclaimed:true});
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'needs_review');
   const r=await t.api.start({limit:1,delayMs:1500});
   assert.equal(r.verified,1);assert.equal(t.counts().submits,1);
 });
 await test('v2.7.6: older v2.7.5 checkpoints can be loaded without losing queue',()=>{
   const cp={version:'2.7.5',options:{limit:1,delayMs:1500,includeBundles:true,onlyBundles:true,
       autoScroll:false,tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
       retryOnlyFailed:false},queue:[{id:BUNDLE,kind:'bundle',name:'Test Bundle'}],completed:[],
       current:{id:BUNDLE,kind:'bundle',phase:'captcha_waiting',name:'Test Bundle'},stats:{inspected:1}};
   const t=build({listing:false,checkpointSeed:cp});
   assert.equal(t.api.savedBatch().queued,1);
   assert.equal(JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint')).version,'2.9.3');
 });
 await test('v2.7.9: reaching target produces an explicit finish popup',async()=>{
   const t=build({listing:true,bundles:[]});
   const r=await t.api.start({limit:1,delayMs:1500,includeBundles:false});
   assert.equal(r.finishReason,'target-reached');assert.equal(r.completedTarget,true);
   const notice=t.document.body.children.find(x=>x.id==='fab-collector-finish-notice');
   assert.ok(notice,'Visible finish dialog is required');
   assert.match(notice.children[0].children[1].textContent,/Checked: 1 \/ 1/);
   assert.equal(t.api.savedBatch(),null);
 });
 await test('v2.7.9: no more visible results does not claim full completion and preserves checkpoint',async()=>{
   const t=build({listing:true,bundles:[]});
   const r=await t.api.start({limit:4,delayMs:1500,includeBundles:false,autoScroll:false});
   assert.equal(r.inspected,1);assert.equal(r.accepted,1);
   assert.equal(r.completedTarget,false);assert.equal(r.finishReason,'page-exhausted');
   assert.ok(t.api.savedBatch(),'Unfinished work should be resumable');
   assert.equal(t.counts().listingPosts,1);
   const notice=t.document.body.children.find(x=>x.id==='fab-collector-finish-notice');
   assert.ok(notice);assert.match(notice.children[0].children[1].textContent,/INCOMPLETE/);
 });
 await test('v2.7.9: lazy loading after scrolling discovers additional listings before stopping',async()=>{
   const t=build({listing:true,bundles:[]});
   const el=t.document.scrollingElement;
   el.scrollHeight=900;el.clientHeight=100;
   let position=0,added=false;
   const second='aaaaaaaa-1234-4567-8123-123456789abc';
   Object.defineProperty(el,'scrollTop',{get(){return position;},set(v){position=v;
     if(!added && v>=700){added=true;t.addListing(second);}
   }});
   const r=await t.api.start({limit:2,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(r.inspected,2);assert.equal(r.accepted,2);
   assert.equal(r.finishReason,'target-reached');
   assert.equal(t.counts().listingPosts,2);
   assert.ok(added);
 });
 await test('v2.7.9: loader stall warns instead of reporting 999 assets complete and keeps progress',async()=>{
   const t=build({listing:true,bundles:[]});
   const r=await t.api.start({limit:999,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(r.inspected,1);assert.equal(r.accepted,1);
   assert.equal(r.finishReason,'load-stalled');assert.equal(r.completedTarget,false);
   assert.ok(t.api.savedBatch());
   assert.equal(t.counts().listingPosts,1);
   assert.ok(t.events.some(e=>e[0]==='warn' && e.join(' ').includes('No NEW eligible resources')));
 });
 await test('v2.7.9: resuming stalled scan never resubmits completed listing',async()=>{
   const t=build({listing:true,bundles:[]});
   const first=await t.api.start({limit:4,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(first.finishReason,'load-stalled');
   const second='aaaaaaaa-1234-4567-8123-123456789abc';
   t.addListing(second);
   const resumed=await t.api.resumeSavedBatch();
   assert.equal(resumed.inspected,2);assert.equal(t.counts().listingPosts,2);
   assert.equal(resumed.finishReason,'load-stalled');
 });
 await test('v2.7.9: explicit Load more control reveals additional results without guessing API pages',async()=>{
   const t=build({listing:true,bundles:[]});
   const original=t.document.querySelectorAll.bind(t.document);
   let clicks=0;
   const more={innerText:'Load more',disabled:false,getAttribute:()=>null,getBoundingClientRect:()=>({width:90,height:32}),
     closest:()=>null,click(){clicks++;t.addListing('bbbbbbbb-1234-4567-8123-123456789abc');}};
   t.document.querySelectorAll=sel=>sel==='button, [role="button"]' && clicks===0 ? [more] : original(sel);
   const r=await t.api.start({limit:2,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(clicks,1);assert.equal(r.inspected,2);assert.equal(r.completedTarget,true);
 });
 await test('v2.7.9: retains v2.7.8 checkpoint files and migrated history',()=>{
   const cp={version:'2.7.8',options:{limit:999,delayMs:1500,includeBundles:false,
     onlyBundles:false,autoScroll:true,tier:'professional',fallbackToPersonal:true,
     retrySkipped:true,retryFailed:true,retryOnlyFailed:false},queue:[],completed:[],
     current:null,stats:{inspected:384,accepted:384}};
   const t=build({listing:false,checkpointSeed:cp});
   assert.equal(t.api.savedBatch().stats.accepted,384);
   assert.equal(JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint')).version,'2.9.3');
 });
 await test('v2.8: Android opens no popup, checkpoints Bundle and navigates current tab',async()=>{
   const t=build({android:true,listing:false,bundles:[BUNDLE]});
   const r=await t.api.start({limit:1,onlyBundles:true,includeBundles:true,autoScroll:false});
   assert.equal(r,null);assert.equal(t.counts().submits,0);
   const cp=JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint'));
   assert.equal(cp.version,'2.9.3');assert.equal(cp.mobile.mode,'worker');
   assert.equal(cp.mobile.item.id,BUNDLE);assert.equal(cp.stats.inspected,1);
   assert.equal(cp.completed.length,0);assert.equal(cp.current.phase,'mobile-navigation');
   assert.ok(t.navigations.some(([method,url])=>method==='assign'&&url.endsWith(BUNDLE)));
   assert.equal(t.api.status().running,false);
 });
 await test('v2.8: Android worker submits one verified free Bundle and returns to source page',async()=>{
   const checkpointSeed={version:'2.8.1',options:{limit:3,delayMs:1500,autoScroll:false,
      tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
      retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Mobile Bundle'}],completed:[],
     current:{id:BUNDLE,kind:'bundle',name:'Mobile Bundle',phase:'mobile-navigation'},
     mobile:{mode:'worker',item:{id:BUNDLE,kind:'bundle',name:'Mobile Bundle'},
       returnUrl:'https://www.fab.com/channels/unreal-engine'},
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({android:true,workerPage:true,listing:false,checkpointSeed});
   await new Promise(resolve=>setTimeout(resolve,85));
   assert.equal(t.counts().submits,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'verified');
   const cp=JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint'));
   assert.equal(cp.mobile.mode,'returning');assert.deepEqual(cp.completed,['bundle:'+BUNDLE]);
   assert.equal(cp.stats.verified,1);
   assert.ok(t.navigations.some(([method,url])=>method==='replace'&&url.includes('unreal-engine')));
 });
 await test('v2.8: Android reloaded pending checkout is ownership-only and never reposted',async()=>{
   const checkpointSeed={version:'2.8.1',options:{limit:2,delayMs:1500,autoScroll:false,
      tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
      retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Mobile Bundle'}],completed:[],
     current:{id:BUNDLE,kind:'bundle',name:'Mobile Bundle',phase:'checkout_pending'},
     mobile:{mode:'worker',item:{id:BUNDLE,kind:'bundle',name:'Mobile Bundle'},
       returnUrl:'https://www.fab.com/channels/unreal-engine'},
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,dryRuns:0,verified:0,carted:0,bundleReview:0}};
   const t=build({android:true,workerPage:true,listing:false,checkpointSeed,
     historySeed:{['bundle:'+BUNDLE]:{kind:'bundle',name:'Mobile Bundle',result:'checkout_pending'}}});
   await new Promise(resolve=>setTimeout(resolve,85));
   assert.equal(t.counts().submits,0);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'checkout_uncertain');
   assert.equal(t.api.savedBatch().mobile.mode,'manual');
   assert.equal(t.navigations.length,0);
 });
 await test('v2.8: history JSON import adds only new records and never releases local uncertain',async()=>{
   const seed={['bundle:'+BUNDLE]:{kind:'bundle',name:'Pending Bundle',result:'checkout_uncertain'}};
   const t=build({historySeed:seed});
   const other='16d15c4c-9e45-4f75-b38c-a355b9e90cab';
   const file={size:350,text:async()=>JSON.stringify({history:{
     ['bundle:'+BUNDLE]:{kind:'bundle',name:'Stale Bundle',result:'verified'},
     [other]:{kind:'listing',name:'Imported Listing',result:'accepted',tier:'professional'},
     ['invalid key']:{result:'accepted'}
   }})};
   const r=await t.api.importHistoryJson(file);
   assert.equal(r.added,1);assert.equal(r.kept,1);assert.equal(r.invalid,1);
   assert.equal(t.api.history()['bundle:'+BUNDLE].result,'checkout_uncertain');
   assert.equal(t.api.history()[other].result,'accepted');
   assert.equal(JSON.parse(t.hist.get('fab-batch-collector-v2.1-history'))[other].name,'Imported Listing');
 });
 await test('v2.8: Android resumed return from Bundle honors completed IDs and avoids duplicate checkout',async()=>{
   const cp={version:'2.8.1',options:{limit:1,delayMs:1500,autoScroll:false,
      tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true,
      retryOnlyFailed:false,includeBundles:true,onlyBundles:true},
     queue:[{id:BUNDLE,kind:'bundle',name:'Claimed Bundle'}],completed:['bundle:'+BUNDLE],current:null,
     mobile:{mode:'returning',returnUrl:'https://www.fab.com/channels/unreal-engine',
       item:{id:BUNDLE,kind:'bundle',name:'Claimed Bundle'}},
     stats:{inspected:1,accepted:0,already:0,skipped:0,failed:0,uncertain:0,dryRuns:0,verified:1,carted:0,bundleReview:0}};
   const t=build({android:true,listing:false,checkpointSeed:cp,
     historySeed:{['bundle:'+BUNDLE]:{kind:'bundle',name:'Claimed Bundle',result:'verified',note:'Official Bundle-level saved state'}}});
   await new Promise(resolve=>setTimeout(resolve,85));
   assert.equal(t.counts().submits,0);
   assert.equal(t.api.savedBatch(),null);
   assert.ok(t.events.some(x=>x[0]==='log'&&x.some(v=>String(v).includes('Finished'))));
 });
 await test('v2.8: Android Listing-only batch still uses the original direct claim workflow',async()=>{
   const t=build({android:true,listing:true,bundles:[]});
   const r=await t.api.start({limit:1,delayMs:1500,includeBundles:false,autoScroll:false});
   assert.equal(r.accepted,1);
   assert.equal(t.counts().listingPosts,1);
   assert.equal(t.counts().submits,0);
   assert.equal(t.navigations.length,0);
 });
 await test('v2.8: importing non-history JSON or oversized file fails safely',async()=>{
   const t=build();
   await assert.rejects(()=>t.api.importHistoryJson({size:10,text:async()=>'{}'}),/not a Fab Collector history/);
   await assert.rejects(()=>t.api.importHistoryJson({size:21*1024*1024,text:async()=>'{}'}),/larger than 20 MB/);
 });
 await test('v2.8: mobile panel is initially collapsed and can open without DevTools',()=>{
   const t=build({android:true});const panel=t.document.body.children[0];
   assert.equal(panel.hidden,true);
   const toggle=t.document.body.children.find(c=>c.textContent==='📦 Fab 2.9');
   assert.ok(toggle);toggle.click();assert.equal(panel.hidden,false);
 });
 await test('v2.8.1: 3D Model search maps to free listing_types rather than category',async()=>{
   const extra='aaaaaaaa-1234-4567-8123-123456789abc';
   const t=build({listing:true,bundles:[],pageUrl:'https://www.fab.com/category/3d-model?is_free=1',catalogPages:{
     '':{results:[{uid:LISTING,title:'Known listing',listingType:'3d-model'}],cursors:{next:'cursor-page2'}},
     'cursor-page2':{results:[{uid:extra,title:'New 3D model',listingType:'3d-model'}],cursors:{next:null}}
   }});
   const r=await t.api.start({limit:2,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(r.inspected,2);assert.equal(r.accepted,2);assert.equal(r.completedTarget,true);
   assert.equal(t.counts().listingPosts,2);
   const calls=t.events.filter(e=>e[0]==='GET'&&e[1].startsWith('/i/listings/search?'));
   assert.equal(calls.length,2);
   assert.ok(calls.every(x=>new URL(x[1],'https://www.fab.com').searchParams.get('listing_types')==='3d-model'));
   assert.ok(calls.every(x=>new URL(x[1],'https://www.fab.com').searchParams.get('is_free')==='1'));
   assert.equal(new URL(calls[1][1],'https://www.fab.com').searchParams.get('cursor'),'cursor-page2');
 });
 await test('v2.8.1: empty API catalogue keeps incomplete checkpoint, never claims false success',async()=>{
   const t=build({listing:true,bundles:[],pageUrl:'https://www.fab.com/category/3d-model?is_free=1'});
   const r=await t.api.start({limit:1000,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(r.inspected,1);assert.equal(r.finishReason,'load-stalled');
   assert.equal(t.api.savedBatch().discovery.exhausted,true);
   assert.equal(t.counts().listingPosts,1);
 });
 await test('v2.8.1: paginated free search with unknown category never broadens filters',async()=>{
   const t=build({listing:true,bundles:[],pageUrl:'https://www.fab.com/category/unknown-type?is_free=1'});
   const r=await t.api.start({limit:5,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(r.inspected,1);assert.equal(r.finishReason,'load-stalled');
   assert.ok(!t.events.some(e=>e[0]==='GET' && e[1].startsWith('/i/listings/search?')));
 });
 await test('v2.8.1: old v2.8.0 checkpoint migrates without forgetting history',async()=>{
   const cp={version:'2.8.0',options:{limit:1000,delayMs:1500,includeBundles:false,onlyBundles:false,
     autoScroll:true,tier:'professional',fallbackToPersonal:true,retrySkipped:true,
     retryFailed:true,retryOnlyFailed:false},queue:[],completed:[],current:null,
     stats:{inspected:120,accepted:120}};
   const t=build({listing:false,checkpointSeed:cp,pageUrl:'https://www.fab.com/category/3d-model?is_free=1'});
   assert.equal(t.api.savedBatch().stats.accepted,120);
   assert.equal(JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint')).version,'2.9.3');
 });
 await test('v2.8.1: 120 recorded items across five cursor pages are skipped, 121st is claimed',async()=>{
   const idFor=i=>(''+i.toString(16).padStart(8,'0')+'-1234-4567-8123-123456789abc');
   const pages={},historySeed={};
   for(let i=1;i<=120;i++)historySeed[idFor(i)]={kind:'listing',result:'accepted',name:'Previously accepted '+i};
   for(let p=0;p<6;p++){
     pages[p===0?'':'next'+p]={results:Array.from({length:p===5?1:24},(_,j)=>({
       uid:idFor(p*24+j+1),title:'Item '+(p*24+j+1),listingType:'3d-model'})),
       cursors:{next:p===5?null:'next'+(p+1)}};
   }
   const t=build({listing:false,bundles:[],historySeed,catalogPages:pages,
     pageUrl:'https://www.fab.com/category/3d-model?is_free=1'});
   const r=await t.api.start({limit:1,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(r.accepted,1);assert.equal(r.inspected,1);assert.equal(r.completedTarget,true);
   assert.equal(t.counts().listingPosts,1);
   assert.equal(t.api.history()[idFor(1)].result,'accepted');
   assert.equal(t.api.history()[idFor(121)].result,'accepted');
   assert.equal(t.api.status().catalogPages,6);
 });
 await test('v2.8.1: restores exact saved search cursor instead of starting from page one',async()=>{
   const extra='bbbbbbbb-1234-4567-8123-123456789abc';
   const cp={version:'2.8.0',options:{limit:2,delayMs:1500,includeBundles:false,onlyBundles:false,
     autoScroll:true,tier:'professional',fallbackToPersonal:true,retrySkipped:true,
     retryFailed:true,retryOnlyFailed:false},queue:[],completed:[],current:null,
     discovery:{scope:'is_free=1&listing_types=3d-model&count=24',cursor:'next-cursor',pages:5,active:true,exhausted:false},
     stats:{inspected:0,accepted:0}};
   const t=build({listing:false,bundles:[],checkpointSeed:cp,
     pageUrl:'https://www.fab.com/category/3d-model?is_free=1',catalogPages:{
       'next-cursor':{results:[{uid:extra,title:'Fresh 3D model',listingType:'3d-model'}],cursors:{next:null}}
     }});
   const r=await t.api.resumeSavedBatch();
   assert.equal(r.accepted,1);assert.equal(r.inspected,1);
   const calls=t.events.filter(e=>e[0]==='GET'&&e[1].startsWith('/i/listings/search?'));
   assert.ok(calls.length);
   assert.equal(new URL(calls[0][1],'https://www.fab.com').searchParams.get('cursor'),'next-cursor');
 });
 await test('v2.8.1: resume refuses a different category rather than broadening source',async()=>{
   const cp={version:'2.8.0',options:{limit:2,delayMs:1500,includeBundles:false,
     autoScroll:true,tier:'professional',fallbackToPersonal:true,retrySkipped:true,
     retryFailed:true,retryOnlyFailed:false},queue:[],completed:[],current:null,
     discovery:{scope:'is_free=1&listing_types=3d-model&count=24',cursor:'next',pages:1,active:true},
     stats:{inspected:0,accepted:0}};
   const t=build({listing:false,checkpointSeed:cp,pageUrl:'https://www.fab.com/search?is_free=1'});
   await assert.rejects(()=>t.api.resumeSavedBatch(),/another search scope/);
   assert.equal(t.api.status().running,false);
 });
 await test('v2.8.1: empty mid-pagination page preserves cursor and safely resumes',async()=>{
   const extra='cccccccc-1234-4567-8123-123456789abc';
   const pages={'':{results:[{uid:LISTING,title:'Known',listingType:'3d-model'}],cursors:{next:'cursor2'}},
     cursor2:{results:[],cursors:{next:null}}};
   const t=build({listing:true,bundles:[],pageUrl:'https://www.fab.com/category/3d-model?is_free=1',catalogPages:pages});
   const first=await t.api.start({limit:2,delayMs:1500,includeBundles:false,autoScroll:true});
   assert.equal(first.finishReason,'load-stalled');
   const cp=JSON.parse(t.hist.get('fab-batch-collector-v2.7.4-checkpoint'));
   assert.equal(cp.discovery.cursor,'cursor2');
   assert.equal(cp.discovery.interrupted,true);
   assert.equal(t.counts().listingPosts,1);
   pages.cursor2={results:[{uid:extra,title:'Recovered result',listingType:'3d-model'}],cursors:{next:null}};
   const resumed=await t.api.resumeSavedBatch();
   assert.equal(resumed.completedTarget,true);
   assert.equal(resumed.accepted,2);
   assert.equal(t.counts().listingPosts,2);
 });
 await test('v2.9.3: IDB migration releases old 9MB localStorage history only after verification',async()=>{
   const db=makeFakeIndexedDB();
   const seed={};
   for(let i=0;i<200;i++){
     const id=i.toString(16).padStart(8,'0')+'-1234-4567-8123-123456789abc';
     seed[id]={kind:'listing',result:'accepted',name:'Large legacy record '+i,note:'x'.repeat(1500)};
   }
   const t=build({indexedDB:db,historySeed:seed,historyQuota:1000,bundles:[]});
   for(let i=0;i<120 && !t.getApi();i++) await new Promise(r=>setTimeout(r,5));
   assert.ok(t.getApi(),'startup should complete after IndexedDB migration');
   assert.equal(t.getApi().storageStatus().engine,'IndexedDB');
   assert.equal(t.getApi().storageStatus().entries,200);
   assert.equal(db.records.size,200);
   assert.equal(t.hist.has('fab-batch-collector-v2.1-history'),false);
   const r=await t.getApi().start({limit:1,includeBundles:false});
   assert.equal(r.accepted,1);
   assert.equal(db.records.get(LISTING).result,'accepted');
   assert.equal(t.hist.has('fab-batch-collector-v2.1-history'),false);
 });
 await test('v2.9.3: migration failure preserves original history and makes no POST',async()=>{
   const id=LISTING; const db=makeFakeIndexedDB({failMigration:true});
   const t=build({indexedDB:db,historySeed:{[id]:{kind:'listing',name:'old',result:'accepted'}},bundles:[]});
   await new Promise(r=>setTimeout(r,50));
   assert.equal(t.getApi(),undefined);
   assert.ok(t.hist.has('fab-batch-collector-v2.1-history'));
   assert.equal(t.counts().listingPosts,0);
 });
 await test('invalid limits rejected without starting',async()=>{
   const t=build();for(const limit of [0,100000,5.5])
     await assert.rejects(()=>t.api.start({limit}),/limit must be an integer/);
 });
 console.log(`${n} offline checks passed; no Fab API used.`);
})().catch(e=>{console.error('FAIL',e);process.exit(1)});
