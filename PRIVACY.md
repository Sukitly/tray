# Privacy Policy for Tray

_Last updated: December 8, 2026_

Tray is an open-source Chrome extension (GPL-3.0) for multi-account Gmail notifications and quick mail preview. Tray is built with a strict local-first architecture: **zero external servers, zero analytics, zero telemetry, and zero third-party tracking.**

## Data Collection & Transmission

- **No developer servers**: Tray does not operate any backend server and never sends your email addresses, messages, cookies, or settings to the developer or any third party.
- **Direct communication with Google only**:
  - `https://mail.google.com` — Used with your existing Chrome browser session cookies to fetch Gmail Atom unread feeds (`/mail/u/{n}/feed/atom`), lazily fetch message print-view HTML (`?ui=2&view=pt...`) when you open a preview, and submit user-initiated actions (mark as read/unread, archive, delete, report spam, star).
  - `https://www.google.com/s2/favicons` — Used solely in the popup UI to display brand favicons for non-personal sender domains (e.g., `github.com`, `anthropic.com`). Personal webmail domains (such as `gmail.com`, `outlook.com`, `icloud.com`) are excluded, and no email addresses or message contents are transmitted.
- **Local browser storage only**:
  - `chrome.storage.local` stores your per-account filter preferences (`active` / `muted` / `ignored`, keyed by email address), notification toggle, poll interval, and cached unread message summaries so the popup opens instantaneously.
  - `chrome.storage.session` stores transient notification click targets while the browser session is active.
  - Message bodies are fetched on demand and kept only in memory while the popup is open; they are never persisted to disk.

## Permissions Used

Tray requests only the minimum Chrome permissions required for its single purpose:

- `storage` — Persist local settings and cached inbox metadata on your device.
- `cookies` — Read per-account `GMAIL_AT` action tokens from `https://mail.google.com/mail/u/{n}/` to authorize user-initiated write actions.
- `alarms` — Schedule periodic background unread checks.
- `notifications` — Display native desktop notifications with quick actions (`Mark as read`, `Open in Gmail`) for active accounts.
- `webRequest` — Observe `https://mail.google.com/sync/*` activity (read-only, throttled) so unread counts update rapidly when you act in Gmail web tabs.
- `scripting` — Execute Gmail write actions same-origin inside an existing or temporary background `https://mail.google.com/*` tab when needed to satisfy Gmail session verification.
- Host permission `https://mail.google.com/*` — Required to read Gmail Atom feeds, message previews, and submit Gmail actions.

## Data Sharing & Limited Use

Tray does not collect, sell, rent, or transfer user data to third parties for any purpose, including advertising, profiling, or AI training. All handling of Google account data stays strictly within your local browser session and adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements.

## Open Source & Verification

Tray's complete source code is publicly auditable at:
https://github.com/Sukitly/tray

## Contact

For privacy questions or issues, please open an issue at:
https://github.com/Sukitly/tray/issues
