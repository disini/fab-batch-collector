# Fab Batch Collector v2.9.3 — IndexedDB History Storage

> **Migration safety**: Before first use, save an **Export JSON** backup from the currently running version, and copy your saved batch checkpoint separately. Do not clear Fab site data.

## What changed in v2.9.3

- Claim history is stored in the browser's **IndexedDB** database `fab-batch-collector-history`, object store `claims`, one record per Listing or Bundle. Normal claims no longer rewrite the complete multi-megabyte history JSON into `localStorage`.
- On first startup, the script reads the existing `fab-batch-collector-v2.1-history` localStorage key and any earlier history, transfers entries to IndexedDB in a database transaction, then **reads them back and checks every key**. Only after successful verification does it remove the large legacy localStorage copy to free quota.
- If migration fails, the old history stays untouched and the script refuses to start; no claim POST is sent.
- Before posting a Listing, cart item, or Bundle checkout, a `*_pending` write-ahead record is committed to IndexedDB. Post-acceptance results are flushed at the end of each concurrent group. This preserves recovery and avoids blind retries.
- The old localStorage checkpoint and event keys are preserved for v2.9.1 and prior-version compatibility.
- Exports and imports still support the project's existing JSON format. Imports wait for IndexedDB writes before reporting completion.
- Use `fabCollector.storageStatus()` to view the selected backend, entry count, and write errors.
- This release has been **tested offline only**; actual Fab/Chrome/Android storage behavior must be checked in your own logged-in browser before a large batch. Do not run an older collector concurrently in another tab, or it may repopulate stale localStorage data.

### First run after migration

1. Back up the prior version's JSON history and saved checkpoint before switching scripts.
2. Reload the Fab page and load **only** v2.9.3. Wait for the `Migrated ... entries to IndexedDB` message (or inspect `fabCollector.storageStatus()`).
3. Check the entry count against your exported history. Confirm `fabCollector.savedBatch()` still describes the interrupted batch.
4. Only then click **Resume saved batch**; do not discard the checkpoint. Review any uncertain/pending items manually before retrying.
5. If IndexedDB is unavailable, the older localStorage backend may be used with its original size limit. Do not attempt a multi-thousand-item job in this mode.

---

### Parallel Direct Listing mode (v2.9.1)

The default **Direct** mode supports `directConcurrency` from 1 to 8 (default 4), controlled by **Parallel direct listings** in the panel. It sends separate, independently verified, zero-price `add-to-library` requests in bounded overlapping groups; it does **not** claim that a single multi-ID Bulk API exists. Bundle checkouts are always sequential. A prior write-ahead marker is kept for each Listing, and uncertain submissions are not replayed automatically. Start with 2–4 and monitor for 429s or errors; the official server may limit throughput.

Example: `fabCollector.start({limit:200,autoScroll:true,mode:'direct',directConcurrency:4,includeBundles:true})`.

# Fab Batch Collector v2.9.0 — Desktop + Android

## New in v2.9.0: Direct / Cart / Hybrid (experimental)

The collection panel now offers **Claim mode** and **Cart batch** (1–400, default 25). **Direct** is the existing proven pathway (Listing direct-to-library API and Bundle official one-at-a-time zero-price checkout). **Hybrid** claims Listings directly while placing eligible free Bundles into Fab's official cart. **Cart** additionally attempts to stage Listings with an unambiguous Fab `listingLicenseId`; Listings lacking the exact license mapping safely fall back to Direct.

Cart staging checks the official cart response **after every addition**, requires uniquely identifiable cart lines and explicitly zero amounts, and stops if the cart is not initially empty or is changed elsewhere. Previously submitted/uncertain cart operations are write-ahead recorded and must never be blindly retried. A batch stops at the configured cart limit, displays a completion dialog with a **Review FREE cart checkout** action, and saves its checkpoint.

**Important limitation:** v2.9.0 automates *cart staging*, **not multi-item checkout submission**. You must inspect the official cart and finish the zero-total order yourself at `https://www.fab.com/cart`. Cart items are marked `carted`, **not owned**; the script does not claim that cart checkout succeeded merely because child assets are already owned. Do not discard or retry uncertain cart operations before investigating the official cart. Run `fabCollector.performanceReport()` for basic elapsed-time metrics. This implementation may not be faster for already-direct-claimable Listings: compare modes on a small test batch.

No hCaptcha challenges are solved or bypassed. This uses Fab's undocumented internal cart API and therefore requires live verification; always test on a small batch before larger runs. The existing desktop and Android userscript entry points remain available.


An **unofficial, experimental** desktop-console **and Tampermonkey userscript** tool for collecting eligible free Fab assets. The same **Claim batch** action can scan both ordinary `/listings/` results and `/bundles/` results.

> **Experimental warning:** The unified Bundle checkout runner has passed only offline browser simulations, **not a real multi-Bundle checkout on Fab**. The Fab website, checkout state, purchase terms and internal endpoints may change. Test **one free Bundle** first. A free checkout is still an account/order action. The script never submits a nonzero or unverifiable price, and does not solve or bypass CAPTCHA or account verification.

## v2.9.0 — Cursor fallback for infinite-scroll stalls (120 cards)

**Problem fixed:** Fab sometimes stops appending results to the page DOM after 120 (or another finite number of) cards. The old scroll-only collector stopped even when thousands of catalogue records remained. v2.9.0 first scrolls the actual result grid, then **uses same-origin, read-only GET `/i/listings/search` cursor pagination** when new DOM cards stop appearing.

- On `/category/3d-model?is_free=1`, the fallback retains the **3D model** and **free-only** filters with `listing_types=3d-model` and `is_free=1`, and uses the API's opaque `cursors.next`. It never decodes, invents, or skips cursor values. Query facets for supported search and channel pages are also retained.
- The read-only cursor results are fed into the **same existing Listing / Bundle task queue**. License and zero-price verifications, write-ahead checkpoints, rate-limit responses, and CAPTCHA handling remain unchanged. Search results alone are **not** proof that an offer is free.
- A checkpoint now stores the **filter scope, exact next cursor, and page count**, and discovered result IDs are saved before advancing the cursor. Resuming the saved batch will preserve previous accepted history and prevent replay of uncertain orders.
- Unknown category path mappings deliberately disable the API fallback instead of scanning the wrong category. A checkpoint from another search scope is rejected when resuming. The panel shows whether it is using page scrolling or read-only cursor pagination.
- 84 offline tests passed, including a reproduction with 120 previously processed resources and a 121st item on cursor page six. **Not verified against live Fab pagination or authenticated sessions**; the endpoint is undocumented and may change.

**To resume a v2.9.0 stalled batch:** stay on the same Fab category URL, load v2.9.0, and click **Resume saved batch**. Do **not** discard the previous checkpoint just because it says `120/1000`. If your run already has no saved checkpoint, start a new batch; accepted history is retained and excluded from resubmission. Check `fabCollector.status().catalogPages`, `fabCollector.status().catalogMode`, and `fabCollector.savedBatch()?.discovery` for pagination diagnostics.

## v2.9.0 — Android Firefox / Tampermonkey + Windows desktop

### What's included

| File | Purpose |
| --- | --- |
| `fab-batch-collector.js` | Complete desktop Chrome/Chromium console build; paste once after loading the Fab result page. |
| `fab-batch-collector.user.js` | **Self-contained Tampermonkey userscript**, usable in **Firefox for Android** and also desktop Firefox/Chrome with Tampermonkey. Does not use any CDN or remote `@require` script. |
| `README.md` | English reference and setup instructions. |
| `ANDROID_SETUP_EN.md` | English Android tablet installation and troubleshooting guide. |
| `CHANGELOG.md` | Version history. |
| `tests/run-tests.js` | Offline simulation suite (84 checks). |

### Install on Android tablet (Firefox + Tampermonkey)

1. Install **Firefox for Android** and the **Tampermonkey extension** from the official Mozilla Add-ons store: <https://addons.mozilla.org/en-US/android/addon/tampermonkey/>.
2. In Firefox, open Tampermonkey Dashboard → **Create a new script**; replace the sample with the **entire contents** of `fab-batch-collector.user.js`, then **Save**. Some Tampermonkey versions also offer Utilities → Import from file.
3. Sign into <https://www.fab.com/> in the same Firefox profile. Open a Fab search/category page with Free filtering enabled.
4. Tap the **📦 Fab 2.8** floating button (bottom right). The panel is collapsed initially to avoid obscuring the asset grid.
5. Keep Auto-scroll checked, start with **Test Bundle ×1** or a batch of 5–10 resources, and verify in My Library before increasing the quantity.
6. **Important:** On Android a Bundle is processed using **same-tab navigation**, not a popup. The Collector saves its checkpoint before navigating to the Bundle, processes Fab's *own* free checkout, then navigates back and resumes the remaining saved queue. **Keep the Firefox tab foregrounded**; Android may suspend or terminate background tabs. If a browser kill or reload interrupts a batch, reopen the saved search and select **Resume saved batch**. It will not blindly repeat potentially submitted orders.
7. Complete hCaptcha yourself if requested. No CAPTCHA imagery/answer detection or challenge bypass is implemented. An uncertain checkout **stops for manual review** rather than retrying the submission.

The `@match` is limited to `https://www.fab.com/*`. The userscript runs at document-idle with `@noframes` and `@grant none`. Checkout iframe access relies only on the same-origin documents accessible to the page; cross-origin verification frames are never accessed or manipulated.

**Mobile scope:** Free ordinary Listings use the existing server-accepted Listing action. Free Bundles use the same zero-total/offer-ID/license checks and write-ahead logging as the desktop code, but on a **single tab**. Persistent state is kept in Fab origin's localStorage. Mobile behavior has been simulated offline, **not tested against a logged-in Fab account on a physical Android tablet**. Android Chrome does not provide the desktop DevTools Console workflow and is not the recommended mobile target.

### Windows desktop

Keep using `fab-batch-collector.js` in Chrome/Chromium DevTools Console exactly as before. On desktop this remains the existing **single reusable child-window** Bundle runner. Alternatively install `fab-batch-collector.user.js` through Tampermonkey for automatic injection on each Fab page. **Do not run both entrypoints on the same page**; choose one.

### Transfer claim history between computer and tablet

1. On the first device, open the panel and select **Export JSON**; save the exported `fab-collector-v2.9.0-history.json`.
2. Transfer that JSON file to the other device by your preferred safe file transfer method.
3. On the second device, select **Import history JSON** and choose the file.
4. The importer validates resource IDs, imports **only missing IDs** and **never overwrites existing entries**, in particular never clears `checkout_pending`, `checkout_uncertain`, or other anti-replay records. It does not import cookies, credentials, checkpoints or a running job; nor does it verify prior Library ownership. Review the import log/summary.
5. Each browser/profile has its own localStorage. Export/import is manual, not real-time sync.

**Warning:** If a resource is `accepted`, that records Fab's server acceptance of the Listing request, not an independently verified Library audit. A Bundle is counted `verified` only when the Collector can establish an appropriate official success signal; unknown outcomes remain locked until reviewed. Importing history from another device should be done before starting a new batch, not concurrently with an active job.

### Recovery and limitations

- **Mobile job handoff:** A Bundle job saves `checkpoint.mobile` with `mode:worker` before navigation. After a successful/known-safe outcome it sets `mode:returning`, returns to the original search URL and auto-resumes. The saved queue and completed IDs prevent previously processed resources from being resubmitted.
- **Interrupted/uncertain checkout:** If the tab reloads after `checkout_pending`, only an ownership-only recovery is attempted. If success is not conclusive, the worker stays on the Bundle page for review and offers **Return to search (keep checkpoint)**. It will not click Add to library twice.
- **Popup restrictions:** The Android path does not open a new window. Desktop still uses a popup, falling back to a visible same-origin iframe when permitted by the site.
- **Large catalogs:** Auto-scroll improves loading but does not guarantee every Fab asset or every server-side result page will be returned. A stalled scan shows an incomplete-finish notice and preserves its checkpoint.
- **Foreground requirement:** The Android browser/OS may suspend JavaScript, cancel background network activity, or discard a tab. No Android background-service guarantee exists.
- **Legal/checkout state:** Only zero-cost offers with explicit matching license/offer identity are submitted using Fab's official UI. A new captcha, charge, uncertain price, or incomplete ownership proof stops the relevant automation.

**Offline test coverage:** 76 Node VM/mock checks (68 previous + 8 new Android handoff, safe pending recovery, history import and touch UI checks). These tests make **no Fab API calls** and cannot prove that the Fab site or Android browser will behave the same way. To run: `node tests/run-tests.js`.

## v2.7.9 — Keep searching beyond the first loaded results; show an end-of-run popup

**Observed problem:** With **Auto-scroll** enabled and a requested batch size of **999**, the previous script collected **384** results and then displayed `Finished` because five brief scroll checks produced no new cards. This was a **lazy-loading stall**, not proof that Fab had no more free items. The 384 previously accepted Listing submissions remain in durable history and must not be replayed.

- **Stronger automatic discovery:** Move steadily through the actual search-results scroller, briefly scroll away from and back to the bottom to re-trigger intersection-based lazy loaders, and wait progressively longer for delayed batches of cards. If an unambiguous official **Load more** / **Show more results** control is visible, click it. No fabricated pagination URLs or undocumented search requests are used.
- **Never silently claim the entire catalog was exhausted:** After nine unsuccessful end-of-results attempts, report **`load-stalled` (INCOMPLETE)** rather than pretending the 999-item target was met. Actual Fab search rendering is outside the script's control; some server-side limits or loading failures may still prevent further discovery.
- **Preserve unfinished progress:** Keep the saved checkpoint, completed IDs, settings and history when scrolling stalls or Auto-scroll is off before the requested limit. Clicking **Resume saved batch** resumes the scan without submitting already accepted Listing POSTs again or replaying uncertain Bundle checkouts. The old v2.7.4 checkpoint key is unchanged, including upgrades from **v2.7.8**.
- **Visible finish notification:** Every batch end now displays a dismissible in-page dialog that distinguishes **target reached**, **loading stalled**, **no further visible results**, and **stopped for a safety/manual reason**. It shows checked/target counts, accepted Listing requests, verified Bundles, and errors, and updates the browser tab title for extra visibility. It is an end-of-run **notification**, not a confirmation before each claim.
- **Cleaner logs:** When hundreds of previously accepted items are excluded, log a short sample plus the reason and totals instead of dumping an enormous console table and misleadingly saying no checkout was attempted in the whole run.
- **Tests:** 68 isolated offline simulations (original 61 plus 7 new checks for late-loaded results, explicit Load more, incomplete checkpoints, non-replay, popup, and migration). This is not proof that Fab's live 21k+ search catalog will always continue past a server-side rendering cap.

**After updating:** Refresh the Fab category page, run the v2.7.9 script, keep **Auto-scroll** checked, and use **Claim batch**. If the dialog says **INCOMPLETE / load-stalled** before the requested limit, inspect the result page and click **Resume saved batch** to retry loading later. Do not discard the checkpoint merely to force another POST. If v2.7.8 already completed a run and cleared its checkpoint, the existing accepted Listing history is still kept; starting a new batch skips those IDs. No change is made to Fab's account or security verification requirements.

## v2.7.8 — Automatically close a verified Bundle runner popup

**Observed on Fab:** After adding *Crimson Free Plugins Bundle*, the official detail window displayed **Saved in My Library**, but v2.7.7 could still report `checkout_uncertain` and leave the child window open. The exact Bundle-level saved indicator is stronger evidence than unchanged `7/7` pre-owned children; a delay or human CAPTCHA can also consume the previous verification timer.

- **Reliable direct status:** Detect the exact **Saved in My Library** label in the Bundle's purchase sidebar even when Fab renders it as static text instead of a clickable button. The detector rejects child-card labels, other search-result cards, the "Some items are already saved" banner, and any page that still visibly offers **Buy now**.
- **Automatic cleanup:** Reuse one script-created popup for every Bundle in a batch. After the last resource finishes and no manual review is needed, close that popup automatically. If the browser prevents `window.close()`, keep the reference for reuse instead of losing track of the still-open window.
- **Late success after uncertain:** If the post-submit result remains uncertain, observe the *same* Bundle's official page read-only for up to two minutes. If Fab subsequently shows the product's saved state, reconcile the record to `verified` and close the popup. Otherwise leave it open for inspection; **never submit the order twice**.
- **After reloading:** If a Bundle previously had `checkout_uncertain` but its *specific search card* now explicitly shows **Saved in My Library**, safely update the local history from that official state without another checkout.
- **CAPTCHA time accounting:** Human verification time is excluded from the post-submit ownership-verification timeout. Completion of a visible challenge alone is still not proof of acquisition.
- **Tests:** 61 offline DOM/browser simulations, including static saved badges, delayed confirmation, popup closure, history reconciliation, and pre-existing paid/unknown-price/duplicate-submit protection. Live Fab behavior remains unverified by the tests.

**Usage:** Replace `fab-batch-collector.js`, refresh the Fab search page, and paste the new script. Keep a legitimate `checkout_uncertain` history until the official Bundle-level saved label or your Fab/Epic order history resolves it. Existing already-open windows from older script sessions may need to be closed manually.

## v2.7.7 — Fix no-selector free checkout fallback (Crimson), saved-batch resume and uncertain orders

**Observed issue:** For `Crimson Free Plugins Bundle`, Fab opened the official checkout showing **"This is free" / ¥0** and a single **Add to library** button, but the checkout used the **Personal** offer while the Collector preferred **Professional**. The Bundle page offered a generic **Free** label without a Personal/Professional selector. v2.7.6 rejected this safe, explicitly permitted fallback before any checkout submission.

- **Guarded Personal fallback:** When both Professional **and** Personal offers are individually confirmed free in Fab's own metadata, and **no license selector** is available in the actual Bundle page, the collector may accept Fab's Personal checkout offer **only when `fallbackToPersonal:true`** (the existing default). It records an explicit warning (`bundle-free-personal-fallback`). A checkout for an unknown offer or charged amount is always blocked.
- **Do not downgrade a selected license silently:** If an actual dropdown was used to select Professional and the checkout unexpectedly displays Personal, the collector still stops for review. It also refuses Personal when `fallbackToPersonal:false`.
- **Final verification unchanged:** Explicit free text, all displayed currency amounts zero, exact unique offer-ID match, post-CAPTCHA recheck, write-ahead `checkout_pending`, one and only one click, and post-click verification remain mandatory. No submitted or uncertain checkout is retried automatically.
- **Bake to Root is a different problem:** Its saved `checkout_uncertain` history means an earlier order may have been submitted. v2.7.7 does **not** discard this guard. Check Fab/Epic order history first. Only after confirming there was no purchase, use:

```js
fabCollector.approveBundleRetry(
  'eef7ba96-0e32-4e17-9525-a24ae936ab7a',
  {confirmedNotPurchased:true}
);
```

  This releases **only that Bundle** for one future safeguarded attempt; it does **not** click checkout immediately. A prior finished-but-stopped checkpoint can still prevent starting a new batch. Inspect `fabCollector.savedBatch()` and use `fabCollector.discardSavedCheckpoint()` **only after reviewing** its status (this leaves claim history untouched). `fabCollector.bundleAudit()` now includes an explicit `nextAction` for each blocked Bundle.

- **Resume pre-submit reviews:** Older checkpoints could incorrectly mark a `needs_review` Bundle as completed even though no checkout had been sent. `Resume saved batch` now requeues just these safely pre-submit review records. It **never** requeues `checkout_uncertain` or `checkout_pending`.
- **Regression tests:** Simulated no-selector + two free tiers + Personal-only Checkout; disabled fallback; explicit selector mismatch; paid/unknown Checkout; and uncertain history. These are **offline** browser mocks, not a test against a signed-in Fab account.

## v2.7.6 — Separate Bundle checkout from child asset entitlements

**Root cause, demonstrated in the user's v2.7.5 Console:** `Crimson Free Plugins Bundle` showed `7/7` child assets owned, but the Fab search card still offered `Buy now` instead of `Saved in My Library`. The prior code wrongly reported the entire Bundle as owned. `Bake to Root and Ryan Picker Page Bundle` had `checkout_uncertain` history, so the existing anti-double-submit guard blocked it from being automatically retried.

- **Bundle identity matters:** Owning the children individually is **not proof that the Bundle product was purchased**. The Collector now uses an explicit Bundle-level saved indicator (only from that exact search card or a non-ambiguous product-level action) to classify a Bundle as `already`. A `7/7` child ownership result by itself no longer suppresses zero-price checkout.
- **Legacy history migration:** Old `verified` records whose notes only say all child assets were owned are downgraded to `needs_review` (including the v2.7.5 `7/7` false-positive). Genuine direct Bundle-saved records are retained. The original history entries' last note is kept in the migration note.
- **More honest post-submit verification:** A previously full set of children cannot be credited as a newly successful Bundle checkout. The checker looks for a Bundle-level saved state, a confirmed checkout-success message plus all child entitlements, or newly granted child entitlements. Otherwise it records `checkout_uncertain`, **not** a verified success.
- **No automatic replay of uncertain orders:** Existing `checkout_pending` / `checkout_uncertain` records remain blocked, and the script does not clear them on upgrade. A user may explicitly release exactly one Bundle after confirming in Fab/Epic order history that the earlier order **did not** complete:

```javascript
fabCollector.approveBundleRetry(
  'eef7ba96-0e32-4e17-9525-a24ae936ab7a',
  { confirmedNotPurchased: true }
);
```

This command **changes only the recorded state to `needs_review`**, and does not submit a checkout. Then start a small new batch (or resume an appropriate pre-submit checkpoint). If a stale checkpoint represents a finished review-only run, inspect `fabCollector.savedBatch()` and discard it explicitly before a new batch; discarding a checkpoint **never deletes claim history**. Do **not** run `approveBundleRetry` unless you checked order history; an unmarked search card by itself is not definitive proof that no prior checkout succeeded.

```javascript
fabCollector.bundleAudit();
fabCollector.savedBatch();
// If the old checkpoint is no longer useful, manually discard it:
// fabCollector.discardSavedCheckpoint();
fabCollector.start({limit:2,onlyBundles:true,includeBundles:true,autoScroll:false,
  tier:'professional',fallbackToPersonal:true,retrySkipped:true,retryFailed:true});
```

- Preserves the existing v2.7.4 checkpoint storage key and supports checkpoints from **v2.7.4 and v2.7.5**.
- Retains the strict **free license → exact offer ID → ¥0 Checkout → single click**, CAPTCHA human verification, and error log protections.
- **57 offline simulations pass; no live Fab order was submitted by the tests.** Fab may not expose a distinct purchase confirmation in the browser; if confirmation remains ambiguous, the program deliberately reports `checkout_uncertain` rather than claiming success.

## v2.7.5 — Fix "0 inspected" despite visible, unclaimed Bundles

- **Root cause:** prior versions excluded Bundles whose *stored* history said `verified` or `already` before checking their live ownership. In addition, an in-memory `processedThisSession` set could suppress retries after a completed run. The result could be `Bundle runner opened` immediately followed by `Finished: inspected: 0` on a page showing four Bundles.
- **Fix:** each NEW batch now clears the previous run's volatile processed-ID set, while retaining **all durable claim history and checkpoints**. Previously `verified` / `already` Bundles are eligible for fresh verification, subject to the v2.7.6 Bundle-level evidence and anti-duplicate safeguards.
- **No duplicate checkout:** any record marked `checkout_pending`, `checkout_uncertain`, `uncertain`, `cart_uncertain`, or `carted` is **not automatically resubmitted**. Use My Library to resolve the status. Existing zero-total / correct-offer / CAPTCHA safeguards remain unchanged.
- **Clear diagnostics:** `fabCollector.bundleAudit()` prints each observed Bundle's last saved status, whether it can be inspected, and the exact reason when it cannot. `fabCollector.bundleReport()` also shows eligibility. When a batch processes **zero items**, the Console displays the exclusion reasons instead of silently returning success.
- **Prioritize likely unfinished cards:** `Test Bundle ×1` examines search cards lacking "Saved in My Library" first, but the card label is **only a scheduling hint**; confirmed ownership still comes from the entitlement endpoint.
- **Safer ownership:** if Fab's member ownership endpoint cannot answer conclusively, the script does not advance to checkout. It pauses for review.
- **Checkpoint-compatible upgrade:** the v2.7.4 localStorage checkpoint key is intentionally preserved, and saved v2.7.4 queues/phases are migrated without dropping progress or replaying uncertain submissions.
- **44 offline tests passed.** Live Fab checkout remains unverified. The bug fix ensures tasks are inspected rather than silently skipped; it does not guarantee the site's checkout succeeds.

### Diagnose the four Bundles shown in your screenshots

```javascript
fabCollector.bundleAudit();   // Saved status + exactly why each Bundle is blocked or eligible
fabCollector.savedBatch();    // If non-null, use Resume saved batch instead of starting a new run
fabCollector.start({ limit: 2, onlyBundles: true, includeBundles: true, autoScroll: false,
  tier: 'professional', fallbackToPersonal: true, retrySkipped: true, retryFailed: true });
```

**Important:** Never delete `checkout_uncertain` or `checkout_pending` history just to force another click. If a saved checkpoint exists, resume it; discard only an explicitly inspected pre-submit checkpoint that is no longer useful. The runner may remain open for manual review when a paid, unknown-price, conflicting direct Bundle-saved status or CAPTCHA condition is encountered.

## v2.7.4 — Human CAPTCHA wait, safe auto-resume and durable checkpoints

- **Passive challenge detection:** inspect the Bundle runner and reachable same-origin Checkout documents for a visible, active hCaptcha/reCAPTCHA challenge. Hidden background widgets do not count as active challenges. No CAPTCHA images are classified, no challenge elements are clicked and no verification tokens are manipulated.
- **Pause automatically:** when human verification appears during license selection, checkout loading, immediately before submitting, or after submission, display **CAPTCHA — Complete human verification in the Bundle runner**. Keep the runner visible; do not advance the queue while a challenge is present.
- **Continue automatically in the SAME live page session:** after you manually finish the challenge and its visible UI disappears for a short stabilization interval, the script continues without clicking **Resume**. Before a new zero-price checkout click it **rechecks the currently selected offer ID, free message and final zero amount**. If the conditions changed, it stops and does not submit.
- **After-submit challenge:** if the official checkout button has already been clicked, **never click it again**. Continue only with ownership verification. Without confirmed entitlements, mark `checkout_uncertain`, stop and request manual review.
- **Write-ahead persistence:** each resource's processing stage is saved in `localStorage` before checkout submission, including ordinary Listing POSTs. A refresh while submitting invokes **ownership-only recovery**, never a replay of an uncertain POST. Incomplete, pre-submit work can be re-inspected.
- **Saved queue and options:** processing progress, discovered resource IDs, completed IDs, batch options and current stage persist in `fab-batch-collector-v2.7.4-checkpoint`. The existing `fab-batch-collector-v2.1-history` key is preserved. Use **Resume saved batch** after a refresh or browser restart; the Console script itself must be loaded again first. This manual restart is distinct from automatic continuation after human CAPTCHA verification in the same session.
- **Safety controls:** **Claim batch** refuses to overwrite an unfinished checkpoint. Use **Resume saved batch** to continue it or **Discard saved checkpoint** to intentionally start fresh; discarding does **not** remove claim history or uncertain-result records.
- **Diagnostics:** new **Export diagnostics** button, `fabCollector.eventLog()`, `fabCollector.savedBatch()`, and `fabCollector.downloadDiagnostics()` record bounded, timestamped challenge, recovery, checkpoint and error events. No cookies or CAPTCHA tokens are saved in these records.
- **36 offline browser simulations pass** (including CAPTCHA before/after submit, auto-continuation, stop, reload recovery, POST deduplication, amount change and paid-license safeguards). This does **not** establish live hCaptcha compatibility.

### What happens during an actual hCaptcha

1. Keep the Bundle runner window open and complete Fab's CAPTCHA yourself. The Collector will **not** solve or bypass it.
2. The panel shows a yellow CAPTCHA warning while the challenge is visible. You do not have to press Resume after solving it **as long as the script and runner remain open**.
3. If the main page is refreshed or closed, paste the script into the Console again and click **Resume saved batch**. Resume after reload requires this single explicit click; the script never silently submits a new order on load.
4. If an order submission has already begun, resume verifies entitlements only. Any unconfirmed result is marked uncertain and is **not** counted as claimed or automatically resubmitted.
5. If the challenge frame stays visible, the task keeps waiting until you solve it or click **Stop**. Closing/dismissing a challenge is not itself proof of a successful purchase.

## v2.7.3 — Fix the custom license option click

- **Fix for Bake to Root and Ryan Picker Page Bundle:** the Personal license text contains an eligibility rule such as `not more than $100k of revenue`. Previous versions interpreted `$100k` as a paid price, even though the actual Personal price was **Free**.
- Inspect the **individual Personal or Professional option card**, not the entire dropdown. A paid Professional sibling (e.g. **¥8,839**) must not contaminate the Personal price check.
- Find the exact visible license heading and its own **Free** price; click the corresponding radio control (including when it is a sibling of the text). Wait for the closed selector to confirm the chosen license before Buy now.
- If Professional and Personal are both free, select Professional. If Professional costs money but Personal is free, select Personal. A conflicting price or uncertain selection still stops before checkout.
- All existing checkout offer-ID, zero-total, CAPTCHA and duplicate-submit safeguards remain.
- **25 offline simulations passed**, including the reported `$100k` / `¥8,839` dropdown, a sibling radio control, both-free preference, and contradictory prices. **Not yet validated on a live logged-in Fab checkout.**

## v2.7.2 automatic free Bundle license selection

- **No manual license dropdown required when Fab exposes a recognizable control.** The Bundle runner now selects the license tier on Fab's own details page **before** clicking **Buy now**.
- The decision is based on the Bundle's verified free metadata, **not** the order of options: **Professional when free; otherwise Personal when free**. For example, if Personal is **¥0** and Professional is **¥8,839**, select Personal.
- The script waits for the control to visibly confirm the chosen tier. If the dropdown, option, or confirmation cannot be found, or the UI appears to show a paid price, **the Bundle is stopped for review without clicking Buy now**.
- After selection, the same strict official Checkout checks remain: the offer ID must match the selected free tier, the checkout must say it is free, all visible currency amounts must be zero, and no visible CAPTCHA may be active.
- This control-handling change was tested in **offline DOM simulations only**. Fab may change the dropdown markup; first test one Bundle with the **Test Bundle ×1** button. Avoid treating a popup or Checkout mismatch as success.

## v2.7.1 ownership-check repair

- Fixes v2.7's incorrect `Already` result when a Bundle says **Some items are already saved in My Library**. A few saved child assets do **not** mean the whole Bundle has been acquired.
- The program now checks member entitlements but does not mistake those alone for proof of a whole-Bundle purchase (see v2.7.6). If it cannot verify ownership after submitting, it uses `checkout_uncertain` and stops instead of incorrectly counting success.
- On load, the program reclassifies only older Bundle history records based on the faulty page-text check as `needs_review`, so the new checker can revisit them. Verified records backed by all-member checks are preserved.
- **Do not blindly retry** a Bundle after a checkout has already been submitted and marked `checkout_uncertain`.

## What's new

- **One queue:** Search page **Claim batch** processes ordinary Listings and free Bundles in one batch.
- **Automated official Bundle UI:** For each Bundle, a reusable Fab-owned runner window opens the **Bundle detail page** automatically, selects the eligible free license in the Fab UI, clicks **Buy now**, checks the embedded official Checkout, and clicks **Add to library** **once** if strict checks pass.
- **No script confirmation popups:** Starting **Claim batch** or **Claim ×1** now acts directly, without the script displaying `confirm()` prompts. Fab's own CAPTCHA, EULA or account dialogs are not dismissed or bypassed.
- **Price + license safeguards:** The script requires a zero-price license in Fab metadata, checks that the Checkout's selected offer ID corresponds to that same license, and requires both an explicit free checkout message and a zero-currency amount. If Professional is free, a checkout for Personal will be **stopped** rather than submitted. Personal is allowed if Professional is unavailable or not free.
- **Ownership verification:** Owning the member listings alone no longer verifies a Bundle purchase. Bundle-level saved state or convincing post-checkout evidence is required. A partial-ownership banner is never sufficient. An unconfirmed checkout is saved as `checkout_uncertain`, **not** as acquired.
- **Network tolerance:** Existing GET retries, network recovery, history, 1–99999 range, pause/resume/stop and ordinary Professional → Personal → CC-BY logic remain.

## Installation / update

1. Finish or stop the old collector. **Refresh the Fab search page** to remove the previous script instance.
2. Open Chrome DevTools (`F12` → `Console`).
3. Copy **all** of `fab-batch-collector.js` from this repository, paste it into Console and press Enter.
4. The **Fab Batch Collector v2.7.9** panel appears. Nothing is claimed just by loading it.

## Batch operation

1. Sign in to [Fab](https://www.fab.com/search?is_free=1) and filter **Free**.
2. Click **Preview** to inspect visible ordinary Listings and Bundle counts.
3. First use the **Test Bundle ×1** panel button to test one free Bundle without manually opening its page. Then enter a quantity from **1 to 99999**, leave **Auto-scroll** enabled if desired, and leave **Auto-claim verified FREE Bundles** checked.
4. Click **▶ Claim batch** **once**. The script will not display additional browser `confirm()` dialogs.
5. If Bundles are included, the script may open **one reusable browser popup** that navigates to Bundle detail pages automatically. If the popup is blocked, it tries a visible same-origin iframe runner instead. Keep the runner window available during the batch.
6. Watch the panel and Console. A paid, unknown-price or mismatched-offer Bundle **stops the batch**. An active CAPTCHA **pauses** it until you complete the challenge; the script then revalidates the offer and amount.
7. Verify some newly acquired items in **My Library**. Ordinary Listing `accepted` status is an HTTP success, not an independent entitlement check.

### Start from Console (optional)

```javascript
fabCollector.preview();
// One Bundle only (skips ordinary Listings):
// fabCollector.start({limit:1, onlyBundles:true});

// Non-mutating preview of one resource
fabCollector.start({limit:1, dryRun:true, includeBundles:true, onlyBundles:true});

// Unified batch: ordinary Listings + official FREE Bundle Checkout
fabCollector.start({
  limit:100,
  includeBundles:true,
  tier:'professional',
  fallbackToPersonal:true,
  autoScroll:true,
  delayMs:3000,
  retrySkipped:true,
  retryFailed:true
});

fabCollector.status();
fabCollector.savedBatch();             // Saved interruption checkpoint, if any
fabCollector.eventLog().slice(-30);   // Recent diagnostic events
// After a browser reload, re-paste the script and explicitly resume:
// fabCollector.resumeSavedBatch();
// fabCollector.discardSavedCheckpoint(); // Keeps claim history
fabCollector.report();
fabCollector.exportHistory();
fabCollector.exportCsv();
fabCollector.downloadDiagnostics();
fabCollector.pause();
fabCollector.resume();
fabCollector.stop();
```

## Strict checkout rules

The Bundle runner is **not** an unchecked "Buy now" clicker. It also checks the official on-page license selector before invoking Buy now. It refuses to submit if any of the following apply:

- Bundle metadata does not contain a **uniquely identifiable free** Personal or Professional tier with an `offerId`.
- The Fab **Select a License** control cannot be selected and visibly confirmed as the intended free tier.
- The official Checkout frame cannot be read due to same-origin restrictions.
- The Checkout URL cannot be matched to exactly one of the free license offers.
- Both tiers are free but the Checkout selected Personal instead of preferred Professional.
- The Checkout does not explicitly say the order is **free**, does not show a currency amount of **zero**, or displays a **nonzero** amount.
- A visible CAPTCHA/security challenge remains active. The script pauses for human verification rather than clicking the challenge. After it closes, all checkout safety checks are repeated before any submission.
- Checkout buttons are missing/ambiguous or the runner could not load.

A pending checkout **must not be automatically clicked again** if the result is uncertain. The tool records the Bundle as `checkout_uncertain` and stops. Check your account's My Library before any manual retry.

## What the history statuses mean

The tool preserves the `fab-batch-collector-v2.1-history` localStorage key for compatibility.

| Status | Meaning |
|---|---|
| `accepted` | Ordinary Listing HTTP request accepted; verify in My Library. |
| `already` | Ownership/already-owned signal returned for a Listing. |
| `verified` | Bundle-level saved status or post-checkout evidence confirmed. Child-only ownership is not enough. |
| `listing_pending` | Write-ahead marker before an ordinary Listing POST; after reload, verify ownership only. |
| `captcha_waiting` | Visible human verification before any checkout submission; safe to re-inspect after interrupted run. |
| `checkout_pending` | Zero-price Bundle checkout may have been submitted; entitlement verification still in progress. |
| `checkout_uncertain` | Checkout was clicked once but ownership was not confirmed. **Do not retry blindly.** |
| `needs_review` | Bundle metadata, checkout amount, offer identity, or runner safety checks failed; a CAPTCHA by itself is no longer an error. |
| `skipped` / `failed` | Resource not processed successfully; inspect diagnostics. |
| `carted` / `cart_uncertain` | Older v2.6 cart-flow records; still preserved and not automatically retried. |

`limit` is the maximum number of assets **inspected**, not a guarantee of the number added. Browser throttling, pagination, service-side restrictions, CAPTCHA, network loss and changes to the Fab interface can stop a batch early.

## Browser limitations

The script is a **Console script**, not a Tampermonkey extension. Browser popup blocking, cross-origin navigation restrictions and Fab UI event checks may prevent some automated steps. A fallback iframe is visible and will **not bypass** `frame-ancestors` protections. It is normal for the site to require user intervention for an EULA, CAPTCHA or other account challenge. The script does not automatically solve or dismiss those dialogs. A visible challenge pauses the batch while the script is running.

The **Claim current FREE Bundle** function from earlier v2.6 remains experimental for a Bundle detail page; it is separate from the new search-page batch runner and is not needed for normal bulk use.

## Test and project files

```text
fab-batch-collector/
├── fab-batch-collector.js
├── README.md
├── CHANGELOG.md
└── tests/
    └── run-tests.js
```

Run the offline tests (no live Fab network calls):

```bash
node tests/run-tests.js
```

The included tests use simulated browser and checkout behavior. They do not log into Fab, submit real purchases or prove live compatibility.

## Responsibility

Use only with an account you are authorized to control. Review code before running it within an authenticated session. Do not disclose cookies, CSRF tokens, authorization headers or full HAR files. Respect Fab's terms, asset licenses and request limits. CC-BY assets may require author attribution. Never attempt to bypass rate limits, CAPTCHA or payment checks.
