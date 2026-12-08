# Tray

Fast, minimalist, open-source multi-account Gmail notifier and quick mail preview Chrome extension (Manifest V3).

## Features

- **Unified unread triage tray** — Parallel slot scanning across signed-in Chrome Gmail sessions (`/mail/u/0`..`/mail/u/9`) merged into a single reverse-chronological unread stream, with account source badges, conditional per-account filter pills when multiple accounts have unread mail, a quiet Inbox Zero state with quick inbox links, and keyboard triage shortcuts (`j`/`k`, `Enter`, `e`, `r`, `#`, `s`, `o`, `Esc`).
- **Per-account 3-state filtering** — Configure each account by email address (surviving sign-out/re-login slot reshuffles):
  - **Active** (default): shown in list, counted in toolbar badge, triggers desktop notifications.
  - **Muted**: shown in list, excluded from badge count and desktop notifications.
  - **Ignored**: hidden from popup and skipped during background polling.
- **Lazy quick preview in Shadow DOM** — Background polling only fetches lightweight Atom XML. Opening a message lazily fetches print-view HTML, renders it inside an isolated Shadow DOM with light/dark mode handling, and marks the message as read immediately.
- **Reliable write synchronization** — Reads fresh `GMAIL_AT` cookies on every write, inspects HTTP 200 response bodies for `Invalid action token` and `/spreauth` redirects, performs silent background tab session recovery when required, and rolls back optimistic UI state if re-authentication is needed.
- **Quick actions** — Hover any row or use the preview toolbar to Archive, Report spam, Delete, Mark as read/unread, Star, or Open in Gmail (reusing an existing tab for that exact account slot).

## Privacy & Permissions

Tray talks exclusively to `https://mail.google.com` using your browser's existing Gmail session cookies (plus `www.google.com/s2/favicons` for brand sender icons). Zero external servers, zero telemetry, zero Gmail OAuth setup. See [PRIVACY.md](./PRIVACY.md) for full details.

Required Chrome permissions:
- `storage` — Persist per-account filter rules and cached inbox state locally.
- `cookies` — Read fresh `GMAIL_AT` action tokens per Gmail account slot.
- `alarms` — Run periodic background polling.
- `notifications` — Display native desktop notifications with quick actions for active accounts.
- `webRequest` — Detect Gmail web tab `/sync/*` activity (throttled) to keep unread counts synchronized rapidly.
- `scripting` — Execute Gmail write actions same-origin inside an existing or temporary background Gmail tab when needed to satisfy Gmail's `/spreauth` session checks.
- `https://mail.google.com/*` — Access Gmail Atom feeds, print-view message bodies, and write action endpoints.

## Installation (Load Unpacked)

```bash
git clone https://github.com/Sukitly/tray.git
cd tray
bun install
bun run build
```

1. Open `chrome://extensions` in Chrome (`127+`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the generated `dist/` directory.

## Development

```bash
bun install          # Install dependencies
bun run dev          # Start Vite dev server with CRXJS HMR
bun run build        # Production build to dist/
bun run test         # Run unit tests with Bun
bun run lint         # Type-check and auto-format with Biome
bun run ci           # Run tests, tsc --noEmit, biome check, and build
```

## License & Branding

Tray's source code is licensed under the **GNU General Public License v3.0** (`LICENSE`).

**Trademark & Branding Notice**: The name **Tray** and the Tray icon/logo (`public/icons/`) are not covered by the GPL-3.0 license. Any fork or redistributed build must use a different name and icon.
