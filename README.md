# RawCookie

Follow the crumbs. A small Chrome extension for inspecting cookie metadata on the current page.

## Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this `RawCookie` folder (the one containing `manifest.json`).
4. Open an HTTP or HTTPS website, then open **RawCookie** from the extensions menu. Pin it for easier access.
5. Click **Inspect cookies** and allow access to that website if Chrome asks.

No installation command, build step, or backend is needed. Requires Chrome 120 or newer. To pick up manifest changes, click Reload on the extension's card.

## First milestone

- Cookie names, domains, paths, and expiry.
- Secure, HttpOnly, and SameSite flags.
- Search by name, domain, or path; manually refresh the snapshot.
- Empty, unsupported-page, permission-denied, and error states.

This version reads **unpartitioned cookies matching the current page URL**, including its path and scheme. It does not enumerate embedded third-party contexts or other paths. Matching a URL does not prove that a cookie was transmitted in a particular request or that an endpoint depends on it. Flags alone do not establish a vulnerability.

## Data and permissions

The popup reads cookie objects via Chrome's API and immediately keeps only an explicit list of metadata fields. Cookie values are not displayed, logged, exported, or saved. Metadata lives in popup memory until it closes; there is no persistent storage or outbound network code.

`activeTab` identifies the tab when you open the extension. `cookies` enables the cookie API. The Inspect button requests HTTP/HTTPS access to the current hostname and its ancestors down to the registrable domain. For example, `www.atptour.com` needs access to both `www.atptour.com` and `atptour.com` to read cookies stored on `.atptour.com`. These are exact host patterns, with no sibling-subdomain wildcard. The query still filters to the current page URL and cookie store.

The bundled tldts 7.6.6 parser uses public and private suffix rules so permissions stop before suffixes such as `co.uk` and `github.io`. Its license and source details are in `vendor/tldts/`. It runs locally, with no CDN or build step. Chrome remembers granted site permissions; manage them from the extension's details page. There is no background worker or content script.

## Development checks

With Node.js installed, run `node --test` and `node --check popup.js`. On Windows PowerShell you can also use `npm.cmd test` and `npm.cmd run check` without changing execution policy.

Run `npm.cmd run test:browser` for the real Chrome regression check. It uses a disposable profile, locally fulfilled fixture pages, and synthetic cookies. It reproduces the original zero-result bug with www-only permissions, then checks the fixed popup using real cookie APIs with pre-granted fixture permissions. A separate fresh extension uses the unchanged shipped manifest and no host grants: it reproduces the wildcard-scheme request rejection, then verifies that the explicit HTTP/HTTPS request stays pending for consent instead of rejecting. The script closes the test browser without accepting that dialog; native Allow/deny interaction is still a manual check. The script defaults to the standard Windows Chrome path; set `RAWCOOKIE_CHROME` to use another Chrome executable that supports the Extensions DevTools protocol.

Version 0.1.1 fixes parent-domain cookies being silently missed in 0.1.0. After updating, reload RawCookie at `chrome://extensions`, reopen the popup on the website, and click Inspect cookies. Allow parent-domain access if Chrome asks.

Version 0.1.2 fixes the follow-up permission request error: requests now use separate `http://host/*` and `https://host/*` patterns to match the separately declared optional schemes. The parent-domain fix remains in place.

Manual smoke check:

1. Inspect a website with cookies; expand **Scope & expiry** and compare with Chrome DevTools → Application → Cookies for the current URL. RawCookie intentionally hides values and excludes partitioned cookies.
2. Search for a cookie name and then a nonexistent name; verify the matching and empty states.
3. Use the site, reopen the popup, and inspect again for a fresh snapshot.
4. Open RawCookie on `chrome://extensions`; it should ask you to open a website.
5. On a new website, decline access if prompted; the popup should offer a retry and display no results.

## Next milestone

Track cookie creation, changes, and deletion. Then add endpoint observation, action correlation, and an interactive graph. The first version uses plain JavaScript to keep it easy to run; TypeScript and a richer dashboard can come as the project grows.

## References

- [Chrome cookies API](https://developer.chrome.com/docs/extensions/reference/api/cookies)
- [Optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions)
- [Loading an unpacked extension](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)
