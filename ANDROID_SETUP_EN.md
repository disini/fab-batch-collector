## Adaptive Direct rate limiting (v2.9.2)

For Android and desktop the default is **4** concurrent free Listing claims (adjustable 1–20). If Fab returns HTTP 429, the script honors the server cooldown, reduces effective concurrency, and performs at most one guarded replay of an explicitly rejected POST after checking current ownership. Ambiguous submission outcomes are not retried. A second 429 stops the batch with a preserved checkpoint; return to the same search URL and tap **Resume saved batch** later. On Android keep Firefox in the foreground during a cooldown: the operating system may suspend the tab. Do not treat `accepted` as independent My Library verification.

# Fab Batch Collector v2.9.0: Android Tablet Setup Guide

## 1. Files Included

- `fab-batch-collector.user.js`: A **complete, standalone userscript** for Android Firefox + Tampermonkey.
- `fab-batch-collector.js`: The complete script intended for the **DevTools Console** in Windows Chrome / Chromium.
- Both files share the same core functionality but use different entry points. **Do not inject both versions into the same Fab page at once.**

## 2. Installing on an Android Tablet

1. Install **Firefox for Android** (preferably the latest version).
2. In Firefox, open the menu and navigate to **Extensions / Add-ons**, then install **Tampermonkey**. You can also visit its official Mozilla listing: <https://addons.mozilla.org/en-US/android/addon/tampermonkey/>.
3. Open the Tampermonkey **Dashboard** and select **Create a new script**. Remove the example code, paste the **entire contents** of `fab-batch-collector.user.js` from the ZIP, and save. Some versions also support importing a userscript file under **Utilities**.
4. Sign in to <https://www.fab.com/> using that Firefox browser, and open a search or category page filtered to free assets.
5. A floating **📦 Fab 2.8** button should appear in the bottom-right corner. Tap it to expand the control panel; tap again to collapse it.
6. Enable **Auto-scroll**. For your first run, use **Test Bundle ×1** or set **Batch quantity** to 5–10. Confirm the results before increasing the batch size.

## 3. How Listings and Bundles Are Handled

- **Regular Listings:** On the search page, the script checks the available free license and uses the existing add-to-library workflow.
- **Free Bundles:** The script first saves a checkpoint, then navigates to the Bundle details page **in the current tab**. It verifies the license, Offer ID, and zero-price checkout. After submission, it checks the resulting ownership state and, when safe, automatically returns to the search page to continue. **No desktop-style popup window is required.**
- **CAPTCHA:** If hCaptcha appears, automation pauses while you complete the challenge manually. Processing resumes automatically afterward. The script neither identifies CAPTCHA answers nor completes the challenge for you.
- **Uncertain checkout outcome:** The script does not click checkout again. It stays on the Bundle page and asks you to review the result. You can select **Return to search (keep checkpoint)** to go back without losing the saved state, then inspect the history.

## 4. Transferring History Between Devices

On your computer, open the control panel and select **Export JSON**. Transfer the exported history file to your tablet. On the tablet, open the control panel, select **Import history JSON**, and choose that file.

**Import behavior:** Only asset IDs missing from the tablet's local history are added. Existing records remain unchanged, including `checkout_pending` and `checkout_uncertain`. Login cookies and tokens are not imported, and active batch checkpoints are not transferred between devices. This is a **manual history merge**, not real-time cloud synchronization.

## 5. Important Usage Notes

- Android may suspend JavaScript when the browser moves **into the background**. For long-running batches, keep Firefox in the foreground and the screen awake when possible.
- Firefox for Android may render Fab and its Checkout UI differently from the desktop browser. **The mobile workflow has been tested in offline simulations, but it has not been verified end-to-end on an actual Android tablet with a signed-in Fab session.**
- If you refresh the page or Android terminates the browser process, reopen the original search page and select **Resume saved batch**. Previously submitted states are not automatically replayed.
- A batch may stop if Fab stops loading new cards. If you see `INCOMPLETE` or `load-stalled`, you can attempt to resume from the same page, but continued loading is not guaranteed.
- Before updating the script, stop any running batch. Replace the Tampermonkey script and refresh the page. Existing history and checkpoints in `localStorage` are retained.

## 6. Using the Windows Desktop Version

On Windows, you can continue pasting `fab-batch-collector.js` into the Fab page's **Chrome DevTools Console**. The desktop workflow retains its reusable Bundle popup window and does not require Tampermonkey.

## 7. Troubleshooting

- **Floating button does not appear:** Confirm that the page is under `https://www.fab.com/`, the Tampermonkey script is enabled, and the page has been refreshed.
- **An old checkpoint warning appears:** Select **Resume saved batch**, or **Discard saved checkpoint** if you no longer need that task. Discarding the checkpoint does not delete the claim history.
- **CAPTCHA remains visible:** Complete it manually on the Fab page. Do not repeatedly click **Add to library**.
- **History import fails:** Select a `.json` file produced by **Export JSON**, not **Export CSV** or **Export diagnostics**. The import file size limit is 20 MB.
- **Bundle processing does not continue:** Inspect the saved checkpoint and history for `checkout_uncertain`. Do not erase history and blindly resubmit potentially completed checkouts.

## 8. v2.9.0: Continuing Beyond 120 Assets with Cursor Pagination

When infinite scrolling no longer adds cards, the script attempts to discover additional assets through Fab's read-only search endpoint, `GET /i/listings/search`, using the returned `cursors.next` pagination cursor. For the current 3D Models category at `/category/3d-model?is_free=1`, the script includes a specific mapping to `listing_types=3d-model`. API fallback is disabled for some unrecognized categories to avoid searching an incorrect category.

If a batch stops partway through, **return to the same search page URL** and select **Resume saved batch**. Do not clear your history or checkpoint merely because a run stopped at 120 assets. Existing claim records remain saved and are not automatically resubmitted.

The panel's **Discovery** line indicates whether the script is using `page auto-scroll` or `read-only cursor API`, along with the number of API pages retrieved. If Fab responds with HTTP 401, 403, or 429, the script stops or handles the condition conservatively; it does not bypass website verification or rate limits. These changes have been tested with offline simulations and still require validation on the live Fab website.

## v2.9.0: Cart staging on Android

The Tampermonkey panel now includes **Claim mode** (Direct, Cart, Hybrid) and **Cart batch** (1–400). Hybrid stages zero-price Bundles and directly claims Listings; Cart also attempts to stage eligible standard-license Listings. If a cart batch is staged, use **Review FREE cart checkout** and manually verify that Fab shows a zero-total order before submitting it. A staged cart item is **not a successful acquisition**. Keep the app in the foreground, and do not discard pending/uncertain records without checking the Fab cart and order status.

The experimental cart mode may behave differently on Android due to mobile navigation and browser lifecycle; test a single free Bundle first.

### Parallel Direct mode (v2.9.1)

In the panel set **Parallel direct listings** (1–20, default 4). Listings may be submitted in overlapping groups; Bundle checkout remains sequential, and the script retains per-item history and checkpoint safeguards. Avoid background tab suspension during long Android batches.
