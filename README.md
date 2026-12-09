# Fab Batch Collector v2.4.0

Unofficial, experimental browser-console helper for managing and adding free Fab assets to My Library.

## New in v2.4

- **Batch quantity field (100–300)**: type any whole number such as 125, 180, or 275. Defaults to 100.
- **Claim batch** button in the on-page panel; the confirmation dialog appears before any real add-to-library request.
- Auto-scroll checkbox; pause/resume/stop controls are retained.
- Live batch progress: inspected / batch limit, with counters for accepted, already owned, skipped, and failed assets.
- History counts by Professional, Personal, and CC-BY license type.
- JSON and CSV history exports, with best-effort attribution metadata for CC-BY assets.
- More gradual scrolling, with the same account-local browser history key as v2.3.1.

## Installation

1. Finish or stop an older Fab Batch Collector run and refresh the Fab page.
2. Sign in to https://www.fab.com and open a filtered free-asset search page.
3. Open Developer Tools (F12), then the Console tab.
4. Open `fab-batch-collector.js` locally, copy all of its contents and paste them into the console. Press Enter.
5. The **Fab Batch Collector v2.4.0** panel appears at the lower-right.

## Using the new batch controls

1. Set **Batch quantity** to a whole number from **100 to 300**.
2. Leave **Auto-scroll** selected if the collector should discover more results while running.
3. Click **Claim batch** and confirm the browser dialog.
4. The panel will show live progress. Use **Pause**, **Resume**, or **Stop** if necessary.

The quantity is the **maximum number of assets inspected in this run**. It is not a promise of that many successful additions. Resources that are already in history as accepted/already will be skipped; uncertain license offers are not submitted.

## License preference

1. Free **Professional** first.
2. If unavailable, free **Personal**.
3. For assets explicitly under **CC-BY**, use a safely identified free CC-BY offer. Attribution remains required.
4. If no unambiguous free offer can be verified, skip the listing and record diagnostic data.

## Advanced console commands

```js
fabCollector.preview();
fabCollector.start({limit: 150, autoScroll: true, delayMs: 3000,
  tier: 'professional', fallbackToPersonal: true,
  retrySkipped: true, retryFailed: true});
fabCollector.status();
fabCollector.report();
fabCollector.showPanel();
fabCollector.pause();
fabCollector.resume();
fabCollector.stop();
fabCollector.exportHistory();
fabCollector.exportCsv();
```

## Important notes

- The tool depends on private Fab endpoints and page HTML; these may change without warning.
- A successful HTTP result (`accepted`) is **not independent proof** that the resource appears in My Library. Verify additions in your account.
- Stored history is kept in browser localStorage under `fab-batch-collector-v2.1-history`. It is browser/profile specific and may disappear if site data is cleared.
- A history record for a CC-BY asset may not contain a verified author or license URL. Check the asset page before reusing it.
- The collector stops on authentication/permission or rate-limit errors (HTTP 401, 403, 429). Do not evade rate limits or access controls.
- No permanent background operation: processing requires the Fab tab and script to remain active. Closing or reloading stops the current run.
- Before running hundreds of operations, test a small batch in a fresh session and review the output.

## Credits


