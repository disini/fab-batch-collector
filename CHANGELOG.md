## v2.9.2 — Adaptive rate limiting and checkpoint-safe recovery

- Set conservative Direct default to 4 (configurable 1–20), preserving parallel Listing processing.
- Handle explicit 429 with `Retry-After`-aware cooldown (minimum 60 seconds), adaptive concurrency reduction, and serialized one-time POST retry after read-only ownership verification.
- On repeated 429, stop cleanly with a `rate-limited` result; preserve item history and resumable checkpoint. Unknown POST results remain locked and are never automatically replayed.
- Increase effective concurrency slowly after 40 confirmed Listing POST successes; display effective/max concurrency, rate-limit events and cooldown in the panel.
- Keep Windows Console and Android Tampermonkey variants in sync. All documentation remains in English.
- 94 offline simulation checks; no live Fab operations performed during testing.

## v2.9.1 — 20-concurrency configuration update

- Increased the Direct Listing concurrency validation and panel maximum from 8 to 20; default is now 20.
- Updated both Windows Console and Android Tampermonkey builds, documentation, and tests.
- No change to individual zero-price checks, POST handling, sequential Bundle checkout, or checkpoints.
- A concurrency of 20 has not been verified against the live service; reduce the value if rate limits or errors occur.

## v2.9.1 — Parallel Direct Listing Collector

- Default Direct mode processes up to 4 independent free Listings concurrently (configurable 1–8).
- The captured Launcher workflow uses multiple `/i/listings/{id}/add-to-library` submissions with a single `offer_id` per request, rather than a confirmed multi-ID Bulk API.
- Each independent Listing retains its write-ahead history record; uncertain POSTs are never automatically retried.
- Bundle checkouts remain sequential, and Cart/Hybrid logic is unchanged.
- A short pause between groups replaces the long per-item delay for parallel Listing batches.
- `directConcurrency` is stored in new checkpoints and restored on resume.
- This is an experimental throughput optimization; no live Fab account test is claimed.

## 2.9.0 — Cart batch limit and header correction

- Raised the user-configurable cart staging batch maximum from 40 to 400 on desktop and Android. Default remains 25.
- Aligned the source file header version with the runtime version, v2.9.0.
- Large carts remain subject to Fab server limits; cart staging does not submit checkout.

## 2.9.0 — High-Speed Cart Staging (experimental)

- Added Direct, Cart and Hybrid modes in the on-page panel and `fabCollector.start({mode:'direct'|'cart'|'hybrid',cartBatchSize:25})`.
- Integrated the existing Fab cart endpoints into the main batch queue, with single-line verification, zero-price checks and conservative pending/uncertain transaction records.
- Added 1–400 cart staging cap, staged-not-owned counters, checkout-review button, checkpoint persistence and performance report.
- Cart mode tries explicit Listing license IDs; ambiguous Listings use the existing safe direct-claim workflow.
- Corrected the legacy Bundle cart checker so owning all included assets alone is not treated as proof of acquiring the Bundle product.
- Existing v2.8.1 checkpoints and history remain compatible; Android and Windows builds updated together.
- **Cart checkout itself is not automated**: final multi-item zero-cost submission requires the user to inspect and finish the official Fab cart. This release has not been tested against a signed-in live Fab cart.

# Changelog

## v2.8.1 — Resume beyond 120 DOM cards with cursor pagination

- Fix a real-world reproduction where category pages stop adding visible search cards at 120 and `Claim batch` ends with `load-stalled` despite a goal of 1000 items.
- After two unsuccessful attempts at DOM lazy-loading, use a same-origin read-only `/i/listings/search` cursor API fallback (24 results per page, bounded requests, explicit free/category filters).
- Translate `/category/3d-model` to `listing_types=3d-model` rather than an incorrect taxonomy category; preserve supported facets and avoid silently broadening unknown category paths.
- Discover ordinary listings and Bundles via the existing guarded claim queue. The fallback adds **GET discovery only**; the original price/license checks, write-ahead no-replay protection, CAPTCHA human interaction, and desktop/mobile Bundle flows remain in place.
- Save source filter scope, next opaque cursor, and progress in the existing checkpoint. Resume reads the actual saved cursor and refuses a mismatched search scope.
- Show discovery mode and search page count in the collector panel and `status()`; report unavailable or exhausted pagination without falsely claiming the target was reached.
- 84 offline simulations passed (including 120 recorded items + page-six discovery, resume, migration, wrong-category safeguards); no live Fab API transaction was executed in tests.

## v2.8.0 — Desktop + Android Tampermonkey

- Ship a fully self-contained `fab-batch-collector.user.js` for Firefox Android / Tampermonkey and keep `fab-batch-collector.js` as the unchanged desktop Console entrypoint.
- Detect Android and replace desktop popup navigation for Bundles with **same-tab checkpoint handoff**, automatic processing on the Fab Bundle detail page, navigation back to the original search page, and automatic safe resume of remaining batch items.
- Never replay potentially submitted orders on a mobile reload: ownership-only recovery for `checkout_pending` or `checkout_uncertain`; block/retain uncertain results for review. Do not solve CAPTCHA or bypass website verification.
- Add a floating `📦 Fab 2.8` touch launcher and larger touch buttons; keep the panel collapsed on mobile to avoid blocking browsing.
- Add validated **Import history JSON** to complement Export JSON; import missing UUID records only, keep all current-device records as-is including uncertain transaction locks. No cookies/tokens/checkpoint are imported.
- Add Android installation guide in Chinese, mobile usage and limitations in English README, and Tampermonkey metadata with strict Fab-only `@match` and `@noframes`.
- 76 isolated offline browser/Node simulations pass; no live Fab transaction or physical tablet test performed.


## v2.7.9 — Lazy-load continuation, resumable stalls, and finish notice

- Replace the premature five-scroll no-results stop with progressively slower result checks, bottom-sentinel re-entry, and support for an unambiguous visible Load more / Next page control.
- Distinguish `target-reached`, `load-stalled`, `page-exhausted`, and `stopped` in `lastRun.finishReason`; include `completedTarget` in `status()` and the console result.
- When the requested limit was not reached, keep the existing saved checkpoint and history instead of clearing it; `Resume saved batch` can continue safely without resubmitting accepted or uncertain resources.
- Show a prominent dismissible end-of-run popup with reason, counts, and next step, and mark the browser tab title for visibility. This is a terminal status notification, not an extra checkout confirmation.
- Limit diagnostic tables to 20 excluded items to avoid flooding DevTools when hundreds were previously accepted.
- Preserve the v2.7.4 storage key and add v2.7.8 checkpoint compatibility.
- 68 offline tests pass; real Fab lazy-loading behavior is still unverified.

## v2.7.8 — Close verified Bundle windows and reconcile delayed official success

- Recognize a static product-sidebar **Saved in My Library** badge as direct Bundle purchase evidence, not just a button; never infer from child-card badges or partial membership banners.
- Automatically close the script-created, reusable Bundle popup when processing finishes successfully, and retain/reuse the window if the browser blocks closing.
- After an ambiguous post-submit result, monitor the same Bundle's official saved state read-only for up to 120 seconds. If confirmed, update local history to `verified` and close the runner; otherwise retain it for inspection. No checkout is replayed.
- On a later search-page load, reconcile older `checkout_uncertain`/`checkout_pending` records using an exact Bundle search card explicitly showing saved, without a new purchase.
- Exclude human CAPTCHA verification wait from the 60-second post-submit result-verification timer.
- 61 offline regression simulations pass, including v2.7.7 safety checks; no live Fab account was accessed during testing.

## v2.7.7 — Handle official free Personal offer when no Bundle license selector exists

- Fix the Crimson Free Plugins Bundle case: a free checkout may show the Personal offer while metadata lists free Professional and Personal, and the detail UI provides no tier selector. With `fallbackToPersonal:true` and a matching uniquely free Personal offer ID, the collector may use Personal, subject to strict zero-checkout verification.
- Preserve Professional preference in actual selector UI: a mismatched Checkout offer after selecting a specific tier still stops safely. `fallbackToPersonal:false` forbids the fallback.
- Add `bundle-free-personal-fallback` audit trace, visible notice, and `bundleAudit().nextAction` explaining safe manual unlock of a prior `checkout_uncertain` state.
- Fix Resume saved batch retaining a pre-submit `needs_review` Bundle in the completed set forever: safely requeue only those pre-submit reviews; never an uncertain/pending checkout.
- Keep crash-safe checkpoints, once-only checkout clicks, hCaptcha human verification, and previous Bundle ownership corrections.

## v2.7.6 — Correct Bundle purchase vs. already-owned child listings

- Fix a false-positive `verified` classification when all of a Bundle's individual child assets were owned separately. In particular, `7/7 members owned` on a Bundle page is **not** evidence that the Bundle checkout itself occurred.
- Respect explicit product-level `Saved in My Library` indicators scoped to the actual Bundle card; never infer this from a separate card or a child asset banner.
- Migrate all-members-only legacy verification notes to `needs_review` without clearing history or re-enabling an uncertain submission automatically.
- Require independent Bundle-level or post-checkout evidence before reporting a successful claim. Track prior child ownership in the checkpoint so ownership-only recovery cannot mislabel a previously complete set of members as a new purchase.
- Keep `checkout_uncertain` and `checkout_pending` guarded from automatic replay. Add `approveBundleRetry(bundleId, {confirmedNotPurchased:true})` as a named, explicit post-audit release operation (no checkout is initiated by this method).
- Preserve older checkpoint versions and add targeted regression tests covering the reported Crimson/Bake-to-Root failure modes.
- 49 offline DOM/browser tests pass. Real Fab checkout and exact purchase-state markup have not been independently validated.

## v2.7.5 — Repair Bundle eligibility filtering and explain zero-work batches

- Restore re-inspection of previously `verified` and `already` Bundles, rather than treating historical markers as a permanent skip decision.
- Clear the previous run's transient processed set when explicitly starting a new batch (the write-ahead checkpoint and durable history still protect against duplicate checkout submissions).
- Order Bundle test candidates to prefer cards without a visible `Saved in My Library` marker. This is only a scheduling signal, never entitlement proof.
- Block any checkout after an inconclusive ownership pre-check. When a previously trustworthy all-member verification conflicts with current missing ownership, stop and require manual review instead of submitting again.
- Keep `checkout_pending`, `checkout_uncertain`, `uncertain`, `cart_uncertain`, and `carted` Bundles nonretryable by automatic checkout.
- Add `bundleAudit()` with explicit per-Bundle reasons; log a decision table when no resource was eligible, instead of silently printing `inspected: 0`.
- Upgrade compatible v2.7.4 checkpoints in place while retaining its queue, pending submission state, and existing diagnostics.
- 44 local simulated checks pass; no real Fab checkout was executed during testing.

## v2.7.4 — CAPTCHA human pause/resume, safe checkpoint recovery, diagnostic logs

- Detect active visible CAPTCHA/security challenges passively within the Bundle runner and accessible nested checkout frames, without touching or solving CAPTCHA content.
- Show a clear CAPTCHA wait state in the panel, hold the same Bundle and queue, and auto-resume after the user finishes verification and the visible challenge disappears.
- Repeat official offer-ID, preferred free license and zero-amount checks immediately before clicking the checkout submission button.
- Handle CAPTCHA challenges occurring AFTER the checkout click by waiting for human completion and verifying member ownership, never clicking checkout a second time.
- Save a write-ahead stage marker and persistent queue checkpoint in localStorage. Persist discovered IDs, current resource, completion IDs, run options and statistics.
- Offer `Resume saved batch` after reload, with an ownership-only recovery path for previously submitted/possibly submitted Bundle checkouts and Listing POSTs. Refuse to overwrite incomplete checkpoints silently; explicit discard never clears claim history.
- Add timestamped rolling error/event log and `Export diagnostics` JSON without credentials, cookies, tokens or CAPTCHA data.
- Treat uncertain POST replies as uncertain and nonretryable, including unexpected errors after a submission marker is recorded.
- Preserve v2.7.3 automatic free license selection, amount and offer checks, multi-item batch handling, 1–99999 limit, no script confirmation dialogs, network recovery and historical records.
- 36 offline simulated checks passed. Fab live site and hCaptcha behavior are not verified.


## v2.7.3 — Correct custom license row selection

- Fix `Personal Free` being misclassified as paid because its eligibility description contains `$100k of revenue`.
- Scope price checks to the requested license's visible option row, rather than an ancestor containing the paid Professional option.
- Locate and click a specific radio/label inside that free row, including sibling radio controls.
- Verify that the selector displays the chosen free tier after clicking before requesting checkout.
- Preserve zero-amount checkout, exact offer-ID matching, no confirmation popups, and verified ownership handling.
- 25 offline checks passed, including realistic Fab dropdown text. Live Fab validation remains pending.

## v2.7.2 — Automatically select a confirmed free Bundle license

- On Bundle detail pages that present **Select a License**, choose the confirmed free tier in the official Fab UI *before* Buy now.
- Prefer free Professional; fall back to free Personal when Professional is not free. A Personal ¥0 / Professional ¥8,839 Bundle selects Personal.
- Require the UI to acknowledge the selection and retain the checkout offer-ID plus zero-total checks. Refuse a paid, ambiguous, or unrecognized option.
- Preserve the v2.7.1 partial-ownership fix, uncertain-checkout safeguards, offline/pause controls, and 1–99999 batch limit.
- Pass 21 offline simulated checks (including free-Personal and double-free dropdown scenarios). Real Fab dropdown behavior still needs validation.


## v2.7.1 — Fix premature Bundle 'already owned' detection

- Remove full-page text matching for `Saved in My Library`, which misread partial ownership banners and child cards as proof the entire Bundle was owned.
- Verify ownership through all Bundle member entitlements for both pre-checkout and post-checkout states.
- Reclassify legacy v2.7 false-positive `verified` records as `needs_review` while retaining legitimate verified and uncertain entries.
- Keep no-confirmation, strict zero-price checkout and safety checks unchanged.

## v2.7.0 — Unified Listing + Bundle collection from search results

- Add **Test Bundle ×1** panel button and `onlyBundles:true` option for an easy controlled first trial.
- Merge ordinary Listing batch processing and official zero-price Bundle checkout into one **Claim batch** queue.
- Automatically navigate a single reusable Bundle runner window to each Bundle detail page (visible same-origin iframe fallback if popup creation is blocked).
- Automate the official **Buy now → zero-cost Checkout → Add to library** UI path, with no additional script `confirm()` dialogs.
- Require explicit zero-price license metadata, match the checkout's offer ID to the selected license, and require all checkout displayed currency amounts to equal zero.
- Prefer a free Professional license; use Personal only if Professional is not confirmed free. Stop on a mismatch rather than submitting a different license.
- Refuse checkout submission on visible CAPTCHA/challenges, paid/unknown totals, inaccessible iframe, ambiguous buttons or unknown license/offer identity.
- Verify actual Bundle ownership from Fab's detail UI or contained listing ownership responses before recording `verified`.
- Record unverified checkout as `checkout_uncertain` and prohibit automatic resubmission.
- Retain the previously working Listing flow, 1–99999 batch quantity, network recovery, local history, CC-BY attribution records, and export.
- Pass 15 **offline simulated browser tests**. Live unified multi-Bundle processing still requires a cautious first-account test.

## v2.6.0 — Initial experimental Bundle support

- Detect `/bundles/` results alongside `/listings/`.
- Separate Bundle cart staging from ordinary Listing collection.
- Introduce experimental same-origin single-Bundle checkout UI helper.
