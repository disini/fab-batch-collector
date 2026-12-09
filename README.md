# Fab Batch Collector v2.6.0

An **unofficial, experimental** browser-console helper to collect eligible free assets from [Fab](https://www.fab.com/). Supports ordinary listings and **free Bundles** with separate handling.

> **Important: Bundles cannot go directly into My Library from the search page.** Fab requires a checkout, **even for free Bundles**. This version automatically finds suitable Bundle licenses and stages strictly verified zero-cost entries in the Fab cart. **You must review the final total, accept the relevant terms, and finish checkout yourself.** The script never places an order or completes a payment automatically. After checkout, bundle contents (not the Bundle tile itself) appear individually in My Library.
>
> This tool uses undocumented, unstable internal Fab endpoints and is not affiliated with Epic Games. The live Bundle workflow is **not yet verified on a signed-in account**; local tests use mocked responses. Start with one Bundle and keep your cart empty.

## What's new in v2.6

- **Bundle discovery:** `/listings/{id}` and `/bundles/{id}` are discovered in the same results page.
- **Free Bundle staging:** tries `GET /i/bundles/{id}` for licenses, then `POST /i/cart/items` using the selected `listingLicenseId`. No order is placed.
- **Free tier policy:** Professional first when the Bundle API presents it as free; Personal fallback when Professional is unavailable or the **cart's actual price** is nonzero. Never assume the search result's "From Free" applies to every tier.
- **Cart price safeguard:** reads `GET /i/cart` immediately after staging. A charged **newly added** line is removed, then a lower eligible free tier may be tried. Unknown prices/unknown cart line IDs halt processing for manual review.
- **Existing-cart protection:** refuses to stage bundles into a cart that was not empty before the run. Does not delete pre-existing cart items or clear the cart.
- **Uncertain write safety:** failed/lost cart POST responses are recorded as `cart_uncertain`; they are **never automatically retried**.
- **Dedicated statuses:** `carted` (awaiting checkout) and `verified` (all contained listing IDs are reported owned) are distinct from `accepted` (ordinary listing HTTP success).
- **Checkout controls:** **Check cart**, **Review cart / checkout**, and **Verify Bundles** buttons in the panel.
- **Preserved v2.5 features:** 1–99999 batch quantity, pause/stop/resume, GET retry and proxy/network recovery, local history, JSON/CSV export, and Professional → Personal → CC-BY handling for ordinary listings.

## Installation

1. Complete or stop any currently running collector task. Refresh the [Fab website](https://www.fab.com/search?is_free=1) and sign in.
2. Open Chrome **F12 → Console**.
3. Paste all of `fab-batch-collector.js` and press Enter.
4. The **Fab Batch Collector v2.6.0** panel should appear. The script does not submit anything on load.

## Your first Bundle test

**Please test with one Bundle and an empty Fab cart.** If you already have items in your cart, finish or manually manage that cart first; the tool will not clear it.

1. Navigate to a Fab free-assets search result containing a `/bundles/` card.
2. Click **Preview**. You should see separate counts for listings and bundles.
3. Test without changing your account:

   ```javascript
   fabCollector.start({ limit: 1, dryRun: true, includeBundles: true });
   ```

   If listings precede bundles in the current results, the first item might be a listing. For a Bundle-only test, open a search/filter that shows bundles, or run `fabCollector.bundleReport()` to see available Bundle links.

4. On a Bundle-only results page, use **Claim batch** with quantity `1`. Tick **Include free Bundles (cart only)**. The confirmation clearly states that bundles go into the cart **not the library**.
5. Watch for **BUNDLE ADDED TO CART**, not **Server accepted / library**. Click **Check cart** to verify the cart's current line prices.
6. Click **Review cart / checkout**. The script opens the official `/cart` page only after a fresh cart read shows all reported line prices as zero. **Double-check Fab's own total and license details** before continuing. Any nonzero total means **do not place the order**.
7. Complete Fab's own checkout and any EULA/account verification yourself. The script does **not** auto-click checkout or bypass challenges.
8. Return to the results page, refresh, load the script again, and click **Verify Bundles**. The tool checks each Bundle's member listing ownership statuses. An API limitation or incomplete ownership result remains unverified.

> A "carted" history entry is not ownership. It may remain pending if the cart is abandoned, cleared, or checkout fails.

## Batch controls

The **Batch quantity (1–99999)** field limits the number of items checked in the run, including both ordinary listings and Bundles. It does **not** guarantee the number acquired.

- **Include free Bundles (cart only)**: selected by default. Uncheck to run the old listing-only collection workflow.
- **Auto-scroll**: discovers additional results where Fab exposes them through scrolling.
- **Claim batch**: submits listing library requests and stages eligible free Bundles in the cart. As always, you must confirm the batch before starting.
- **Pause / Resume / Stop**: controls further queue work. An in-flight request may finish.
- **Check now**: checks connectivity when a GET is waiting for recovery.
- **Retry failed**: checks eligible failed results; does not retry `uncertain` or `cart_uncertain` writes.

The script limits one cart staging session to **40 Bundles**. To stage more, finish checkout, refresh the Fab page, reload the script, and start another batch. The session cart baseline must be empty before staging.

## Console API

```javascript
fabCollector.preview();
fabCollector.bundleReport();

// Preview without modifying your cart/library:
fabCollector.start({limit:5, dryRun:true, includeBundles:true});

// Batch: includes ordinary listings + staged free Bundles:
fabCollector.start({
  limit: 100,
  tier: 'professional',
  fallbackToPersonal: true,
  includeBundles: true,
  autoScroll: true,
  retrySkipped: true,
  retryFailed: true,
  delayMs: 3000
});

fabCollector.cartStatus();            // Check cart line price reports
fabCollector.openCart();              // Opens Fab's official cart after a zero-price read
fabCollector.verifyBundleCheckout();  // Verify ownership of bundle member listings
fabCollector.status();
fabCollector.report();
fabCollector.exportHistory();
fabCollector.exportCsv();
fabCollector.pause();
fabCollector.resume();
fabCollector.stop();
```

## Bundle safety rules

- A Bundle's `priceTier` value is **not** considered final proof of the checkout price. The script checks the actual returned cart line's `priceInfo`.
- If a newly staged Professional tier costs money, the tool tries to remove **only that newly staged line**, then may try Personal if the bundle metadata confirms it is free. If removal or cart verification fails, the run stops and requires inspection.
- Non-empty existing carts are not modified. Bundles can conflict with separately added member listings in the same cart.
- Network or server failures on **GET** may be retried. **POST** and uncertain changes are never automatically repeated.
- HTTP 401, 403 and 429 stop the run; do not attempt to circumvent access controls or limits.
- The cart may be adjusted by Fab after each change. **Always review the final amount in Fab's own interface**; nothing in this script authorizes a paid purchase.
- Unverified or ambiguous licenses are skipped. The Bundle feature does not automatically process paid orders.
- If the checkout flow changes, the script should stop safely or ask for manual review rather than guess.

## Persistent history

Uses the existing `fab-batch-collector-v2.1-history` localStorage key and reads compatible old history. Bundle entries use the key prefix `bundle:` to avoid mixing Bundle and listing identities. Export JSON/CSV before clearing browser data.

Statuses: `accepted`, `already`, `verified`, `carted`, `skipped`, `failed`, `uncertain`, `cart_uncertain`, `needs_review`.

- `accepted`: Fab accepted a listing request, but you should still verify My Library.
- `carted`: a Bundle was staged; it **is not yet acquired**.
- `verified`: all Bundle member listings were confirmed owned by the current account via the status API.
- `uncertain` / `cart_uncertain`: a write may have succeeded. Check the library/cart manually before retrying.

## Local tests

Run with Node.js:

```bash
node tests/run-tests.js
```

These are **mock tests** for selection, staging, cart safety, ordinary listing compatibility, and ownership checks. They do not prove compatibility with Fab's live internal APIs or payment screens.

## Responsibility

Review code before running it in an authenticated browser. Do not share cookies, CSRF tokens, account details, or sensitive request headers. Respect Fab's license terms, rate limits, terms of service, and relevant user agreements. CC-BY assets may require attribution. No checkout, purchase, payment or EULA acceptance is automated.


## Experimental same-origin free Checkout click (Bundle detail page)

On a **Bundle detail page** that you have reviewed, load the script and call:

```javascript
fabCollector.claimCurrentFreeBundle()
```

Or use **Claim current FREE Bundle** on the panel. This is a separate, experimental
one-bundle UI workflow (not the ordinary Claim batch/cart workflow). It clicks
Fab's **Buy now**, waits for the same-origin embedded Checkout, requires both an
explicit **This is free** message and a zero-currency total, and clicks the
Checkout **Add to library** button once. No paid or ambiguous checkout is submitted.

If you already have the Checkout open, it skips the Buy now click. On any
failure, inspect the Checkout manually; the tool will never retry that final
click in the same page session. **Server completion/ownership is not yet
independently verified**. Check My Library. Browser security, user activation,
CAPTCHA, or page changes may prevent automation; no bypass is attempted.

**License caveat:** this UI helper does not reliably prove whether Fab selected
Professional or Personal, even when both are shown as free. Use the existing
cart flow to select a known Professional offer ID when license tier matters.
