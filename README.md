# Fab Batch Collector

A lightweight JavaScript utility for discovering and batch-adding free assets from [Fab.com](https://www.fab.com/) to your Epic Games library.

Fab Batch Collector runs directly in your browser's Developer Tools Console. No additional software, browser extensions, or external dependencies are required.

> **Project Status: Experimental**
>
> This is an unofficial community tool. It uses internal Fab APIs that may change without notice. The current version has not been fully tested against Fab's live services. Use it responsibly and at your own risk.

## Features

- **Free Asset Discovery** — Detects asset listings on the current Fab page.
- **Batch Collection** — Attempts to add eligible free assets to your library.
- **Preview Mode** — Inspect discovered assets without making any purchase or collection requests.
- **Configurable Limits** — Process between 1 and 500 assets per run.
- **Automatic Scrolling** — Optionally load additional assets while processing.
- **Duplicate Prevention** — Avoids reprocessing assets within the current script session.
- **License Validation** — Skips listings when a single eligible free offer cannot be identified.
- **CSRF Authentication** — Reads the `fab_csrftoken` cookie from the current browser session.
- **Rate Limiting** — Supports configurable delays between requests.
- **Error Protection** — Stops on HTTP 401, 403, or 429 responses.
- **Execution Controls** — Pause, resume, stop, and inspect progress.
- **Detailed Logging** — Displays processing results in the browser console.

## Requirements

- Google Chrome, Microsoft Edge, Firefox, or another modern browser
- An Epic Games account
- An active login session on [Fab.com](https://www.fab.com/)
- Access to the browser's Developer Tools Console

No Node.js, Python, npm packages, or Tampermonkey installation is required.

## Installation

### 1. Open Fab

Visit:

https://www.fab.com/search?is_free=1

Log in with your Epic Games account.

Apply any desired filters, such as 3D models, Unreal Engine assets, or specific categories.

### 2. Open Developer Tools

Press `F12`, or use:

- **Chrome / Edge:** `Ctrl + Shift + J`
- **Firefox:** `Ctrl + Shift + K`

Select the **Console** tab.

### 3. Load the Script

Open [`fab-batch-collector.js`](./fab-batch-collector.js) in this repository.

Copy the entire JavaScript source code, paste it into the Console, and press Enter.

The following message should appear:

```text
[FabCollector] 已加载。先运行 fabCollector.preview()；确认后运行 fabCollector.start({limit:1})
```

The current script logs some status messages in Chinese.

The script does not automatically collect assets when loaded.

## Usage

### Preview Available Assets

```javascript
fabCollector.preview()
```

Displays up to 20 discovered assets and reports the total number of recognized listings.

**Preview mode does not submit any collection requests.**

### Test with One Asset

```javascript
fabCollector.start({limit:1})
```

Attempts to process one asset from the current page.

A confirmation dialog appears before execution.

**Always verify the result in your Fab library before running larger batches.**

### Process 10 Assets

```javascript
fabCollector.start({limit:10})
```

Attempts to process up to 10 assets.

### Process 100 Assets with Automatic Scrolling

```javascript
fabCollector.start({
    limit: 100,
    delayMs: 2000,
    autoScroll: true
})
```

This configuration:

- Processes up to 100 assets.
- Waits at least 2 seconds between processed assets.
- Scrolls the page when no unprocessed listings remain.

### Pause Execution

```javascript
fabCollector.pause()
```

Pauses further processing. An in-progress network request may still finish.

### Resume Execution

```javascript
fabCollector.resume()
```

### Stop Execution

```javascript
fabCollector.stop()
```

Requests a stop after the current operation.

### Check Status

```javascript
fabCollector.status()
```

Returns an object containing fields such as:

```javascript
{
    running: false,
    paused: false,
    stop: false,
    inspected: 10,
    added: 7,
    already: 1,
    failed: 0,
    skipped: 2,
    lastError: null,
    discovered: 237,
    processedThisSession: 10
}
```

These values are illustrative, not actual results.

## Configuration

The `start()` method accepts the following options:

| Parameter | Default | Description |
|---|---|---|
| `limit` | `1` | Maximum number of assets to inspect per run |
| `delayMs` | `2000` | Delay between assets in milliseconds |
| `autoScroll` | `false` | Automatically scroll to discover more assets |

### Limits

- `limit` must be an integer between 1 and 500.
- `delayMs` must be an integer of at least 1500 milliseconds.
- The number of successfully added assets may be lower than the requested limit.
- Assets are tracked in memory to avoid reprocessing during the same script session.

## How It Works

The collector follows this workflow:

1. Scans the current page for Fab listing URLs.
2. Extracts and validates listing UUIDs.
3. Associates listing links with their asset cards.
4. Reads the current session's CSRF cookie.
5. Requests pricing information for each listing.
6. Checks whether exactly one eligible free offer is available.
7. Attempts to add the selected offer to the user's library.
8. Records the result and waits before processing the next listing.

The collector does not download the actual asset files. It only attempts to add eligible listings to the account's library.

### Important Implementation Details

The current version uses internal endpoints resembling:

```text
GET  /i/listings/{listingId}/prices-infos
POST /i/listings/{listingId}/add-to-library
```

These are not documented public APIs. Their request formats, response structures, and authentication requirements may change.

A successful HTTP response should not be treated as definitive proof that an asset has been added. Verify results in **My Library**.

## Troubleshooting

### No Assets Found

Run:

```javascript
fabCollector.preview()
```

If zero assets are detected:

- Confirm you are on a Fab search or category page.
- Wait for the asset grid to finish loading.
- Scroll the page to load additional results.
- Check whether Fab has changed its page structure.

### CSRF Cookie Not Found

The script expects a readable cookie named `fab_csrftoken`.

Make sure you are logged in to Fab and refresh the page.

Do not share authentication cookies or tokens in GitHub Issues, screenshots, or console logs.

### HTTP 401 or 403

The request may have been rejected due to authentication, permissions, or changes to the internal API.

The collector stops further processing when these responses occur.

### HTTP 429

The service has rejected requests due to rate limiting.

Stop the script and respect the platform's restrictions. Do not attempt to bypass rate limits or access controls.

### No Eligible Free Offer

The current implementation requires exactly one offer with a numeric price of zero and a valid `offerId`.

Listings with ambiguous or unsupported offer structures are skipped.

This conservative behavior helps avoid selecting an unintended license.

### Collection Requests Fail

The internal Fab API may have changed.

Inspect the browser's Network and Console tabs to diagnose the issue. Do not publish sensitive request headers, cookies, or account credentials.

## Known Limitations

- The project is experimental and has not been fully validated against live Fab APIs.
- CSS selectors may break when Fab updates its website.
- Pricing responses may use structures not supported by the current implementation.
- Listings with multiple eligible free offers are skipped.
- Duplicate prevention is limited to the current script session.
- The current script does not persist progress across browser refreshes.
- The collector does not provide a graphical interface.
- Automatic scrolling may not discover every listing.
- The tool does not guarantee successful collection.
- The script does not automatically check Fab's terms or license eligibility.

## Security and Responsible Use

This script runs in the context of your authenticated Fab session.

Before using it:

1. Review the source code.
2. Test with a single asset.
3. Confirm that the asset appears in your library.
4. Avoid excessive automated requests.
5. Respect Fab's Terms of Service and applicable asset licenses.
6. Never share session cookies, CSRF tokens, or authorization credentials.

This tool is not intended to bypass authentication, payment requirements, rate limits, or platform access controls.

## Project Structure

```text
fab-batch-collector/
├── fab-batch-collector.js
└── README.md
```

## Roadmap

Potential future improvements include:

- [ ] English and Chinese interface support
- [ ] Browser-based control panel
- [ ] Tampermonkey userscript support
- [ ] Improved asset and license detection
- [ ] Persistent collection history
- [ ] Progress export to JSON or CSV
- [ ] More detailed API diagnostics
- [ ] Improved compatibility with future Fab updates
- [ ] Automated tests for response parsing

These are planned ideas, not implemented features.

## Credits

This project is adapted from:

**Fab Batch Add Enhanced** by Bathur

Original source:

https://gist.github.com/Bathur/4cc1ab17a2b09e706485eb95307ac73f

Thanks to the original author for the initial implementation and inspiration.

## License

A license has not yet been selected for this repository.

Before redistributing modified code, verify the original project's licensing terms and ensure that any required attribution or permissions are respected.

## Disclaimer

Fab Batch Collector is an independent community project.

It is **not affiliated with, endorsed by, or officially supported by Epic Games or Fab**.

Epic Games, Fab, Unreal Engine, and related names are trademarks of their respective owners.

Use this software at your own risk. The maintainers are not responsible for account restrictions, failed requests, changes to third-party services, or other consequences arising from its use.
