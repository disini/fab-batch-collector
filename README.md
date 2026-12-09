# Fab Batch Collector v2.5.0

An **unofficial, experimental** JavaScript helper for reviewing and adding eligible free [Fab](https://www.fab.com/) assets to **My Library** from your own authenticated browser session. It is not affiliated with Epic Games or Fab.

> **Important:** This tool uses undocumented Fab page structures and endpoints. They can change. Test a single resource, review any license terms, and verify the result in My Library before running larger batches. An accepted HTTP response is **not** independent proof of ownership.

## What's new in v2.5

- **GET retries:** up to two extra attempts after a temporary connection failure, timeout, or HTTP 500/502/503/504. Waits 1.5 and 4 seconds before these retries.
- **Network/proxy interruption handling:** after those failed GET attempts, the current batch waits instead of marking the asset failed. It probes the **same GET** every 30 seconds.
- **Automatic resume:** when that GET works again, processing continues with the same asset, while the Fab tab stays open and the user has not paused/stopped the task.
- **Manual `Check now` button:** trigger a connectivity recheck immediately when the script is in the network-waiting state.
- **`Retry failed` button:** retry previously failed items that have been discovered on the currently open results page. This is not a retry of ambiguous POST outcomes.
- **Improved progress panel:** shows total and saved failed/uncertain counts, network state, retry attempts, recovery checks and last network issue.
- **POST safety:** POST requests to add items are **never automatically retried** after a connection failure or timeout. Such outcomes are saved as `uncertain` until you manually verify the item in My Library.

## Installation

1. Finish or stop any previous collector run, then refresh the Fab page.
2. Open an authenticated [Fab free-assets results page](https://www.fab.com/search?is_free=1) in Chrome or another modern browser.
3. Press **F12**, open **Console**, paste the entire contents of `fab-batch-collector.js`, and press Enter.
4. The **Fab Batch Collector v2.5.0** panel appears on the lower-right side of the page. Loading the script does **not** start collecting resources.

## Using the panel

1. Enter a whole number from **1 to 99999** under **Batch quantity**. This is a maximum number of **items inspected**, not a guarantee that many will be added. The default is **100**. Large limits do not imply that Fab has that many eligible items or that the script can reach them all.
2. Keep **Auto-scroll** checked to scan more results where the site supports scrolling.
3. Click **Claim batch** and review the confirmation dialog.
4. Watch the panel's **Network**, **GET retries**, **Recovery checks**, **Failed**, and **Uncertain** fields.
5. Use **Pause**, **Resume**, or **Stop** whenever you need. Use **Check now** only during a network wait.
6. After the batch, verify newly added items in **My Library**. For a very large limit (e.g., 99999), the browser tab must remain open; the job may run for a long time, stop on a rate limit, or finish early when no more results load. Prefer smaller batches and respect Fab service limits.

### Network handling in detail

| Situation | Behavior |
|---|---|
| Transient GET failure or timeout | Up to two additional GET attempts, then a network-wait state |
| Continued GET failure / suspected proxy outage | Repeat the same GET at ~30-second intervals (or use `Check now`) |
| GET recovers | Resume the current resource automatically |
| Browser's online event | Schedule a sooner check; a successful Fab GET is still required |
| HTTP 401, 403, or 429 | Stop; no automatic retry or bypass |
| HTTP 400/404 | Report a resource failure; no network polling |
| POST response lost/timeout or HTTP 500/502/503/504 | Stop and mark that item `uncertain`; **do not automatically retry** |

The browser does **not** expose the exact Chrome `net::ERR_PROXY_CONNECTION_FAILED` error code to normal page JavaScript. The tool infers possible network/proxy interruption from repeated same-origin GET failures. It cannot distinguish every proxy problem from a temporary server failure.

Automatic rechecks work **only while the Fab page/script remains open**. They are not a background service. Browser timer throttling can delay checks in inactive tabs. If you click **Pause**, network checks are also paused until you click **Resume**.

### Retry behavior

**Retry failed** works on items that are available in the current page's discovered results and recorded as `failed`. If an earlier failed item is not in the active results/filter, navigate to it or load the matching results first.

- `failed`: a request failed in a way that did not indicate a potentially successful POST. May be retried deliberately.
- `uncertain`: a POST may have succeeded despite a lost response. **Not eligible** for automatic retry. Check My Library first.
- `accepted`: the server responded successfully, but independent My Library verification is still recommended.
- `already`: the ownership check or server reported the asset already in the library.
- `skipped`: no safe, clearly free offer was identified.

## License selection

1. Prefer an explicitly free **Professional** license.
2. If unavailable, use an explicitly free **Personal** license.
3. For confirmed free **CC-BY** listings, use a safely identified CC-BY offer. **Attribution is required** according to the asset's license terms.
4. Skip unsupported or ambiguous offers for manual review; do not guess offer IDs.

## Console commands

```javascript
fabCollector.preview();
fabCollector.start({
  limit: 100,
  tier: 'professional',
  fallbackToPersonal: true,
  delayMs: 3000,
  autoScroll: true,
  retrySkipped: true,
  retryFailed: true
});
fabCollector.status();
fabCollector.pause();
fabCollector.resume();
fabCollector.stop();
fabCollector.retryNow();
fabCollector.retryFailedFromPage();
fabCollector.report();
fabCollector.exportHistory();
fabCollector.exportCsv();
fabCollector.showPanel();
```

Use `fabCollector.start({limit:1,dryRun:true})` to inspect one asset without submitting an add-to-library request. For a real single-resource test, use `fabCollector.start({limit:1})`.

## History and data handling

- History remains in your browser's `localStorage`, under `fab-batch-collector-v2.1-history`, preserving compatible records from v2.4 and earlier versions.
- Historical `accepted` / `already` entries are skipped by default. `uncertain` entries are **not automatically retried**, even with `retryFailed:true`.
- The panel shows both session failures and saved failure counts.
- Use **Export JSON** or **Export CSV** to retain a local copy of results. Files may contain asset identifiers, names, source links, author names and license metadata but should not contain credentials.
- Clearing site data, switching browser profiles or private sessions can remove the local history. Export it if needed.

## Limitations and responsible use

The collector does not download asset files; it attempts to add eligible assets to My Library. It does not bypass authentication, license requirements, payment or service rate limits. Keep request volume reasonable and stop when the service reports an access or rate-limit error. No automated claims are made until you explicitly confirm a run.

This release has been checked with JavaScript syntax validation and mocked browser/network tests. **Live Fab v2.5 compatibility and real network-recovery behavior have not yet been tested in your signed-in session.** Begin with a dry run and a single real asset, then a small batch.
