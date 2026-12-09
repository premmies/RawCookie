# RawCookie

Follow the crumbs. A Chrome extension for reviewing session behavior and CSRF signals, with cookie inspection and an evidence map.

## Load it in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select this `RawCookie` folder (the one containing `manifest.json`).
4. Open an HTTP or HTTPS website, then open **RawCookie** from the extensions menu. Pin it for easier access.
5. Click **Inspect cookies** and allow access to that website if Chrome asks.

No installation command, build step, or backend is needed. Requires Chrome 120 or newer. To pick up manifest changes, click Reload on the extension's card.

## Features

- Cookie names, domains, paths, and expiry.
- Secure, HttpOnly, and SameSite flags.
- Search by name, domain, or path; manually refresh the snapshot.
- Views: All, Important, Session / auth, CSRF, Analytics / ads, and Starred.
- A reason for each classification under **Why this label?**.
- Star cookies to remember them locally across popup openings and value changes.
- Live map: actions → requests → important cookies, across pages, subdomains, and login windows opened by the tracked tab.
- Clickable connections, domain filtering, request details, and Stop/Clear controls.
- Separate cookie value versions, so session/token rotation keeps earlier requests attached to their original value version.
- A focused Findings view for unchanged session values around login/logout and missing observed CSRF token signals.
- Session-cookie selection, login/logout checkpoints, grouped review items, and a map restricted to each finding's evidence.
- Empty, unsupported-page, permission-denied, and error states.

The **Inspect cookies snapshot** reads unpartitioned cookies matching the current page URL, including its path and scheme. It does not enumerate embedded third-party contexts or other paths. Snapshot matching does not prove that a cookie was transmitted in a particular request. The live map separately observes request headers; neither view proves an endpoint depends on a cookie. Flags alone do not establish a vulnerability.

## Filtering and starring

After inspecting a site, choose a view and optionally type a search. Search and the selected view apply together. View counts and the Secure/HttpOnly totals describe the whole snapshot; the inventory counter shows how many cookies are visible.

**Important** combines session/authentication candidates, CSRF candidates, and anything you star. **All** always includes unclassified cookies. Automatic labels are name-based hints, not confirmed purposes: a cookie named `session_id` may serve another purpose, and an unfamiliar name may hold a login token. Secure, HttpOnly, and session-only expiry do not make a cookie an authentication candidate. Recognized analytics name patterns take precedence over generic session words.

Click **☆** to save a star on this browser, or **★** to remove it. Stars identify cookies by cookie store, domain, path, and name. They survive value rotation and popup reopening but do not carry across different scopes or normal/incognito cookie stores. The Starred view shows only starred cookies present in the current snapshot. A saved star remains until you unstar that cookie or remove the extension.

## Live mapping

1. Reload RawCookie at `chrome://extensions` after updating to v0.2.0.
2. Open your site, open RawCookie, and click **Start live map**. Allow access to this site and its subdomains if Chrome asks.
3. The capture opens in a new tab, starting on **Findings**. Click **Return to site**, then click links/buttons, submit forms, and navigate normally.
4. Return to the capture tab, or choose **Open map** in RawCookie. Review the focused items, or choose **Full map** to explore every retained connection. Select a node for details, or use **Domain** to focus on a host.
5. **Stop capture** keeps the map for review. **Clear map** removes observations; if capture is running, subsequent activity fills it again. Starting a new capture replaces the previous map.

Only requests sending or setting **session/auth candidates, CSRF candidates, or starred cookies** enter the graph. Analytics/ads cookies stay out unless you explicitly star them. Stars affect subsequent observations; existing observations retain their original labels. A button with no related important-cookie request does not appear in the graph.

## Focused session and CSRF review

**Findings** is the default view. Routine cookie value rotations are available in Full map and do not create review items by themselves. Repeated observations are grouped by session cookie and check, or by request method/endpoint for CSRF. Choose a specific **Session cookie** to remove unrelated session candidates from the review. The default analyzes session/auth name candidates; an explicitly starred custom cookie can also be selected.

To compare a real login/logout cycle:

1. Start capture before using the login flow, when possible.
2. Complete login on the tracked site, return to RawCookie, and click **Mark logged in**.
3. Complete logout, then click **Mark logged out**.
4. Review whether the chosen cookie has the same numbered value at both checkpoints. **View relevant map** shows only the associated requests and cookies when network evidence is available.

The initial inventory is the baseline for the first checkpoint. Up to 20 checkpoints are retained. Checkpoint labels are your statements about the site's state, not authentication checks performed by RawCookie. The extension also infers login/logout-like events from common English/Thai action labels and common endpoint names. A completed, non-error request must be followed by another request using the same known cookie value within 60 seconds, before another auth boundary, to generate an inferred session lead. Its evidence explicitly says that login/logout completion is unconfirmed. It does not flag the normal use of the old cookie on the logout request itself.

Session findings include **Same cookie value after logout** and **Cookie value unchanged around login**. These are review leads, not proven session invalidation or fixation vulnerabilities. An unchanged browser cookie may already be invalid on the server, and an HTTP 200 response may be a public or login page. Confirm the actual authentication cookie and server behavior before drawing a security conclusion.

CSRF review focuses on completed `POST`, `PUT`, `PATCH`, and `DELETE` requests carrying a session candidate (or your selected cookie). It checks recognized CSRF/XSRF header names and names of fields that Chrome exposes for standard form submissions. Only presence booleans are retained; field/header token values are not stored. A recognized header/form token signal suppresses a missing-signal item, but does not prove server validation. A CSRF cookie alone does not suppress the review: cookies are sent automatically and their presence does not establish that a separate request token is checked.

JSON/raw/unavailable bodies are not inspected. Such requests are labeled **Coverage unknown** and hidden unless **Show uncertain checks** is enabled. Requests without a session candidate, ordinary GET/HEAD traffic, pending requests, and error responses do not generate missing-token CSRF items. This deliberately leaves gaps: login CSRF without a session candidate and state-changing GET endpoints are outside these rules. Unrecognized custom token names may also produce a review lead. Methods alone do not establish that a request changes state.

Evidence includes SameSite metadata when known, Origin/Referer presence, a coarse content-type category, and a known Fetch Metadata context. RawCookie does not test whether the server enforces those checks, CORS/custom-header defenses, token validation, or session invalidation. It neither replays requests nor removes cookies/tokens. A blank Findings view does not establish that the site is secure. See the [OWASP session management guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [CSRF prevention guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) for the distinctions behind these checks.

## Capture scope

Capture follows the starting tab and tabs or popup windows it opens, across a registrable site and its subdomains (for example, `www.example.com` and `api.example.com`). Chrome's opener and navigation-source information links those windows to the capture, including site-created `noopener` tabs. Independently opened tabs are excluded. Up to 16 related tabs/windows in the same cookie store can participate; they share the capture history and cookie value comparisons. Clicks and navigation are correlated within each tab, so a click in one window is not assigned to a request in another.

An external login provider stays outside the site's capture. Each tracked window gets a **WAIT** toolbar badge while away; requests from the original site tab continue. Returning to the site resumes that window's observation with the same history and refreshed cookie metadata, and its badge returns to **LIVE**. Activity on the external page is excluded, including its subresource requests back to the tracked site; the navigation returning to the site can still be observed. The map shows **Waiting for site** only when all tracked windows are away. A popup that sets site cookies and closes automatically leaves the original tab's capture running.

**Stop capture**, closing all tracked tabs/windows, or removing required site access ends capture. Closing only the login popup does not stop the original tab. If the original tab closes while a tracked popup remains, capture continues there and **Return to site** opens the remaining tracked tab. A manually stopped map does not resume automatically. Closing the map tab itself does not stop capture. A login window must be linked by Chrome to a tracked tab; an independently opened window is not automatically added. External provider traffic is not collected, even if access to that provider was previously granted.

How connections are determined:

- **Action → request:** the nearest prior click or form submission in the same frame within 1.5 seconds, falling back to navigation. This is a timing estimate, not proof of causation. Several nearby actions can be plausible; delayed/background requests can have an unknown trigger.
- **Request → cookie, sent:** the cookie appeared in the outgoing `Cookie` header. Domain/path metadata is matched against the cookie catalog; temporary value fingerprints help distinguish duplicate names. Scope can still be ambiguous. The server may ignore the cookie.
- **Request → cookie, Set-Cookie:** the response offered that cookie. This does not prove the browser accepted it, changed its value, or retained it.

The first live version observes document navigation, XHR/fetch, and Chrome's `other` request type. It excludes static image/script/style/font requests, WebSockets, unrelated sites, and requests Chrome does not expose to the extension. Action capture covers the top-level document; iframe requests may appear without an action. SPA history changes are recorded. This is not a complete browser traffic recorder or a test of which cookies are required for authentication.

The metadata catalog covers unpartitioned cookies. Request headers do not identify partition keys; an unmatched auth/CSRF header name is shown with unresolved scope and version, not a confirmed cookie instance. Partitioned Set-Cookie entries are skipped. The map retains at most 250 important requests and 150 actions, with the latest 60 matching requests drawn at once. Older action links may become unknown when action history is trimmed. The cookie catalog and pending requests are also bounded.

## Cookie value versions

The right column now separates a cookie into **Version 1**, **Version 2**, and so on when its observed value changes. For example, a request can send `ci_session · Version 1` and receive `Set-Cookie` offering `ci_session · Version 2`; a later request sending that new value links to Version 2. Earlier request observations stay linked to Version 1. Select either box to see its first-observed time and requests.

Numbering is separate for each cookie store, name, domain, and path. The same value reuses its version, including when expiry/flags change or when an older value returns. Deletion headers show **Clear requested** without inventing another value version; the browser may still reject the header. Unknown or ambiguous scope can show **Version unresolved**. A proposed Set-Cookie value can have its own version even if Chrome never accepts it; the edge still says Set-Cookie, not Sent.

These are **cookie value versions, not confirmed login sessions or accounts**. A refresh token can rotate during the same login, a session cookie can change for anonymous visitors, and logging in again with an unchanged value cannot be distinguished this way. There is no retroactive detection for activity before capture. The initial cookie inventory establishes a baseline; cookies created or changed elsewhere in the same browser store can also establish a version, but only tracked tabs' observed requests appear in the graph.

Version comparisons survive background worker suspension and login redirects. Each capture retains at most 4,000 distinct scoped value fingerprints; after that, already-known values still resolve and new ones show **Version unresolved** with a limit message. **Clear map** starts fresh comparisons and numbering. A new capture does too. **Stop capture** deletes the comparison key/fingerprints while preserving the already-numbered map for review.

## Data and permissions

The popup reads cookie objects via Chrome's API and immediately keeps only an explicit list of metadata fields. During live capture, important-cookie values are briefly processed locally to compute HMAC-SHA-256 fingerprints using a fresh random key for each capture. The cookie identity is included in the fingerprint input. Raw values are then discarded: they are never displayed, logged, exported, or saved. There is no outbound network code in the extension.

For CSRF review, Chrome's request-body event is requested, but the handler reads only standard form **field names** and immediately reduces them to a token-presence boolean. It never reads form field values or raw body buffers, and does not retain names or bodies. Header processing retains only CSRF-header presence, Origin/Referer presence, and allowlisted content-type/Fetch Metadata categories. Token values, Origin/Referer URLs, authorization values, and response bodies are not recorded. These booleans/enums and the numbered cookie snapshots at checkpoints remain in temporary session storage with the map.

Snapshot metadata lives in popup memory until it closes. Live observations, the metadata catalog, and the comparison key/fingerprints use `chrome.storage.session`, which stays in memory across service worker restarts and clears when Chrome restarts or the extension reloads, updates, or is disabled. The key/fingerprints are also discarded when capture stops, is cleared, or is replaced. Fingerprints are derived comparison data, not encrypted copies of the raw values, and are never shown in the map or placed in persistent local/sync storage. Closing the map tab does not stop an active capture. Only bookmarks you explicitly star (cookie store, domain, path, and name) persist in `chrome.storage.local`; these are not synced or uploaded.

Live records include timestamps, method, status, host, a shortened URL path, and brief visible button/link labels. URL credentials, queries, and fragments are removed; obvious path identifiers are replaced with `:id`. This path heuristic is not a guarantee that all sensitive text is removed. Visible labels and remaining path segments can contain site-specific information. Everything stays local, and **Clear map** removes the observations.

`activeTab` identifies the tab when you open the extension. `cookies` enables the cookie API. The Inspect button requests HTTP/HTTPS access to the current hostname and its ancestors down to the registrable domain. For example, `www.atptour.com` needs access to both `www.atptour.com` and `atptour.com` to read cookies stored on `.atptour.com`. These are exact host patterns, with no sibling-subdomain wildcard. The query still filters to the current page URL and cookie store.

`storage` saves your starred cookie identities locally. If a storage operation fails, cookie inspection and category filters still work, and the popup reports that stars could not be loaded or saved.

**Start live map** separately requests HTTP/HTTPS access to the registrable site and its subdomains, for example `http://*.example.com/*` and `https://*.example.com/*`. `webRequest` observes cookie headers and the minimal CSRF signals described above, `webNavigation` follows tracked tabs and their newly opened windows, and `scripting` installs the click/submit observer in each tracked page on the site. The observer never reads input values. The background worker coordinates capture, and session storage lets it recover after Chrome suspends it. No traffic is modified or replayed.

The bundled tldts 7.6.6 parser uses public and private suffix rules so permissions stop before suffixes such as `co.uk` and `github.io`. Its license and source details are in `vendor/tldts/`. It runs locally, with no CDN or build step. Chrome remembers granted site permissions; manage them from the extension's details page.

## Development checks

With Node.js installed, run `npm test` and `npm run check`. On Windows PowerShell use `npm.cmd test` and `npm.cmd run check` without changing execution policy.

Run `npm.cmd run test:browser` for the real Chrome regression check. It uses a disposable profile, locally fulfilled fixture pages, and synthetic cookies. It reproduces the original zero-result bug with www-only permissions, then checks the fixed popup using real cookie APIs with pre-granted fixture permissions. A separate fresh extension uses the unchanged shipped manifest and no host grants: it reproduces the wildcard-scheme request rejection, then verifies that the explicit HTTP/HTTPS request stays pending for consent instead of rejecting. The script closes the test browser without accepting that dialog; native Allow/deny interaction is still a manual check. The script defaults to the standard Windows Chrome path; set `RAWCOOKIE_CHROME` to use another Chrome executable that supports the Extensions DevTools protocol.

Run `npm.cmd run test:live` for live mapping checks using real Chrome and a local HTTP server with synthetic domains and cookies. It checks trusted clicks, forms, SPA routes, subdomain navigation, actual sent/Set-Cookie headers, stars, tab/site isolation, graph interaction, worker restart recovery, and stopping/clearing. Its login fixture leaves the site, submits a login form, returns through a callback that rotates a session cookie, and verifies that post-login requests and clicks join the original map. It also checks worker restart while waiting and that manual Stop prevents automatic resume. It saves a fixture screenshot to `.artifacts/live-map.png`. Both browser scripts use disposable profiles and never inspect your existing browser profile.

The live test also rotates a host-only HttpOnly `ci_session` cookie, verifies the old/new request edges and graph boxes, renews its expiry without creating another version, deletes/recreates it, and checks comparison cleanup. A versioned graph screenshot is saved to `.artifacts/cookie-versions.png`. Unit tests cover value reuse, scope separation, worker serialization, duplicate names, late old requests, deletion, and tracking limits. Both levels check that raw synthetic secrets do not enter retained capture data.

The same browser check exercises the default Findings view, real form field/header token signals, unknown JSON bodies, repeated-request grouping, cookie focus, manual login/logout checkpoints, and the restricted evidence map. It saves `.artifacts/findings.png`. Review unit tests cover false-positive controls, cookie-only CSRF signals, auth intent, manual and inferred comparisons, and preservation of field/header value privacy.

## Version 0.2.0 - second release

This release follows the initial v0.1.2 cookie inspector and adds:

- Important-cookie filters, classification hints, and persistent local stars.
- Live action/request/cookie mapping across the tracked site, subdomains, and site-opened login windows, with recovery after redirects and background worker suspension.
- Cookie value versions using temporary local fingerprints, preserving earlier request connections without displaying or saving raw values.
- Session and CSRF review findings, cookie focus, and manual login/logout checkpoints. These are evidence to review, not confirmed vulnerabilities.
- Independent request groups for every action: 1-2 requests stay visible; more than 2 collapse by default. Expand for compact method/path/count rows, cookie connections, and review badges. Background requests use the same threshold. Collection and analysis retain all captured requests within the documented limits.

Reload RawCookie at `chrome://extensions`, refresh the website, and start a new capture. This release adds storage and live-observation permissions; site access is requested when you start capture.

Run `npm.cmd run test:map` to check grouping thresholds, independent expansion, finding badges, cookie connections, and live updates in a disposable Chrome profile.

Manual smoke check:

1. Inspect a website with cookies; expand **Scope & expiry** and compare with Chrome DevTools → Application → Cookies for the current URL. RawCookie intentionally hides values and excludes partitioned cookies.
2. Search for a cookie name and then a nonexistent name; verify the matching and empty states.
3. Use the site, reopen the popup, and inspect again for a fresh snapshot.
4. Open RawCookie on `chrome://extensions`; it should ask you to open a website.
5. On a new website, decline access if prompted; the popup should offer a retry and display no results.
6. Switch between views and combine a view with search. Star an unclassified cookie, reopen the popup, inspect again, and find it under Starred and Important. Unstar it to remove the bookmark.
7. Start a live map, allow site/subdomain access, return to the site, and use a few controls. Open the map and compare its cookie names with DevTools Network request/response headers. Check domain filtering and node details.
8. Leave the site in the tracked tab and verify **Waiting for site** appears. Return or complete a login redirect and verify the same map resumes with its earlier history. Choose Stop while away and verify returning does not resume it. Decline live site access on a fresh site and verify the popup offers a retry.
9. On a site that rotates its session cookie, start capture before login or another normal session-changing action. Verify the map shows separate numbered versions, and that requests using the previous value remain attached to the earlier version. An unchanged cookie value should not produce another version.
10. Choose the session cookie in Findings, mark logged in and logged out after those actions, and inspect any unchanged-value item. Exercise a form with and without a CSRF token on a test site. Check that token signals suppress missing-signal items, raw/JSON bodies remain unknown, and View relevant map shows only the selected evidence.

## References

- [Chrome cookies API](https://developer.chrome.com/docs/extensions/reference/api/cookies)
- [Optional permissions](https://developer.chrome.com/docs/extensions/reference/api/permissions)
- [Loading an unpacked extension](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)
- [Local extension storage](https://developer.chrome.com/docs/extensions/reference/api/storage)
- [Request observation and header access](https://developer.chrome.com/docs/extensions/reference/api/webRequest)
- [Navigation observation](https://developer.chrome.com/docs/extensions/reference/api/webNavigation)
- [Script injection](https://developer.chrome.com/docs/extensions/reference/api/scripting)
- [Web Crypto HMAC signing](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/sign)
- [Google Analytics cookie conventions](https://support.google.com/analytics/answer/11397207)
- [Meta Pixel cookie conventions](https://developers.facebook.com/documentation/ads-commerce/conversions-api/parameters/fbp-and-fbc)
- [TikTok cookie conventions](https://business-api.tiktok.com/portal/docs/send-tiktok-cookie-ttp/v1.3)
- [Bloomreach cookie conventions](https://documentation.bloomreach.com/engagement/docs/cookies-storage)
