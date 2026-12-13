# Chandragiri Estate Management

[Live demo](https://chandragiri-estate.anmaynayak712.workers.dev/login/)

Chandragiri is a static Next.js interface with an Express API. The API stores estate records in **Google Cloud Firestore**. It can run locally as two processes or be deployed as one Cloudflare Worker with static assets.

## Local setup

1. Install dependencies with `npm install`, `npm --prefix backend install`, and `npm --prefix frontend install`.
2. Copy `backend/.env.example` to `backend/.env`. Set a unique `JWT_SECRET` of at least 32 characters and Firestore configuration:
   - `FIRESTORE_PROJECT_ID` is required.
   - Use `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080` only with a local emulator and a disposable `demo-*` project.
   - Otherwise set `FIRESTORE_SERVICE_ACCOUNT` to the full one-line JSON of a Firestore-enabled service account. Keep this file private.
3. Copy `frontend/.env.example` to `frontend/.env.local` and retain the default local API URL.
4. Run `npm run dev`, then open `http://localhost:3000`.

The test suite uses an isolated in-memory Firestore REST double; it never reads or writes a real Firestore project. Run `npm test`.

The root `npm run deploy` command runs all regression tests and backend type checks before building and publishing. A failed check stops deployment. Reliability tests cover duplicate payment submissions and lost-response retries, exact payment balances, attendance re-entry after export/deletion, unsaved navigation warnings, and stalled API requests.

Excel data import is disabled. The dashboard has no workbook upload control, and exports do not restore or import records. Building and deploying update application code and assets; they do not seed or migrate estate data.

`npm run prisma:generate` generates the legacy model types used by TypeScript. Prisma 7 CLI configuration is in `backend/prisma.config.ts`; the running API continues to use Firestore. Generation and schema validation do not import data. Legacy SQLite migration/seed scripts are separate manual utilities and are not part of the build or deployment.

## Cloudflare deployment

The recommended target is a **Cloudflare Worker with static assets**, not Pages: the Worker serves `/api/*` and the static Next export together. Sign in to Cloudflare, then from `frontend` configure non-secret values and secrets:

```powershell
npx wrangler@4 secret put JWT_SECRET
npx wrangler@4 secret put FIRESTORE_SERVICE_ACCOUNT
npx wrangler@4 secret put GEMINI_API_KEYS # JSON array of 2-3 keys; optional for AI answers
```

Set `FIRESTORE_PROJECT_ID` (and optional `FIRESTORE_DATABASE_ID` / `GEMINI_MODEL`) as Worker variables in the Cloudflare dashboard or with Wrangler. Do not set `FIRESTORE_EMULATOR_HOST` in Cloudflare. Then run `npm run worker:check` followed by `npm run deploy` from the repository root.

Before the first production deployment, enable Firestore Native mode in the selected Google Cloud project and grant the service account access appropriate to the database. The service-account JSON and JWT secret are runtime-only Worker secrets; neither is included in the static export.

The production Firestore rules in `frontend/firestore.rules` deny direct browser/mobile access to all documents. The API uses the service account through IAM and checks roles itself. Keep these rules deployed when changing Firestore settings. The `PASSWORD_HASHER` Durable Object runs bcrypt outside the free Worker's short CPU budget.

The AI uses question-specific fresh reads: general questions do not load estate collections, and estate overviews use aggregation counts. Attendance and earnings questions require a date or inclusive range of up to 31 days; today, yesterday, this month and last month are supported. Matching farm/date/worker filters run before record limits. Use exact names such as `worker "Asha"` and `farm "General"` to select records. Complete historical-rate totals are calculated by the server with separate days and hours. Selections exceeding 200 matching attendance records, 200 payments or 64 queries ask for a narrower selection or Export Data instead of returning sample totals. Detail rows may be shortened without changing complete totals. Payments are estate-wide worker records, not farm allocations. Current balances require a selected worker and estate-wide financial access.

New and reset passwords require 12 to 128 characters. Versioned SHA-256 prehashing before bcrypt preserves all UTF-8 password bytes, including characters after bcrypt's normal 72-byte boundary. Existing bcrypt passwords remain verifiable and upgrade on successful login. Worker/farm/user mutations, ordinary attendance and payment mutations, credential/session changes and AI question completion commit their audit events atomically; notification delivery follows the committed outbox and can retry.

The AI chat can read current estate data and prepare attendance changes without sending a write request to Gemini. It asks for confirmation before saving or deleting attendance in Firestore. `GEMINI_API_KEYS` is a Cloudflare secret containing a JSON array of keys; the server rotates between them and tries the next key on quota, authentication, or service failures. A single `GEMINI_API_KEY` remains supported for local development.

The AI page uses a dark conversation layout with the Chandragiri logo, recent-chat sidebar and voice options. Enter sends, Shift+Enter adds a line, and composing text does not submit early. Each user can reopen their latest ten conversations from Firestore, with up to fifty question/reply pairs per conversation. Older conversations are removed from Firestore only after their monthly Google Sheets archive is verified. Failed backups preserve the Firestore copies and retry. No browser chat cache is used. Saved attendance previews cannot authorize changes; users must prepare and confirm a fresh preview.

Private chat exports merge live and archived messages. Admin **Export Data (Excel) > All Data** defaults to all dates/farms, audit logs and all users' chats, and includes complete worker/farm lists, balances, attendance/payment records and worker change history. Chat downloads require administrator access. Regular-user estate exports contain no chats and do not depend on chat archives. Keep service-account access to older archive spreadsheets when changing the backup destination. Missing or modified archives cause administrator chat exports to fail clearly rather than silently omit history.

Choose **Attendance** in the AI header or type **edit attendance** to open the guided editor. Select an attendance date and an assigned farm, then choose full day, half day, full day plus overtime, absent, or hours for hourly workers. Unselected workers stay unchanged. **Review attendance** shows the previous and new values; **Yes, update attendance** confirms a signed ten-minute preview. Nothing is saved during selection or review. Conflicting edits require a fresh reload, and each review supports up to 100 workers. This workflow does not require a Gemini key.

Confirmed AI attendance, per-worker change history, the `AI_ATTENDANCE_CHANGE` audit event and notification outbox are committed together in Firestore. The audit description and change history use **Changes done in AI**, with the authenticated username and previous/new values. Excel and Google Sheets reports include an **Attendance Changes** sheet with AI as the source; ordinary Excel reports also include the change notices. The Google Sheets audit and worker-change archives pick up those records on the existing five-minute sync schedule and deduplicate retries. Google Sheets controls remain administrator-only.

## Checks

```powershell
npm test
npm run build
npm --prefix frontend run worker:check
npm --prefix backend run test:live # current account passwords must be supplied through environment variables
```

`worker:check` validates the Worker without publishing it. Publishing requires an authenticated Cloudflare account and creates or updates the `chandragiri-estate` Worker.

## Attendance and administration

Every signed-in user can edit existing workers, including name, gender, phone, daily/hourly basis, work type, wages, overtime rates, active status and loan/paid balances. Wage changes require an effective date and preserve earlier rates. Balance corrections are recorded in worker history without creating payment records. Worker forms detect concurrent changes and require reloading before saving again; records without a legacy timestamp remain editable. Adding workers/farms still follows the account's creation grants. Archiving/restoring and Google Sheets backup controls remain administrator-only. Attendance farm assignments and report restrictions continue to apply.

Regular users can record wage payouts, advances and loan repayments on the Payments page, including accounts with assigned farms. Recording a payment updates the worker's estate-wide balance and creates an audit entry. Payment history, earnings totals and payment exports require estate-wide access. Deleting payment records requires an administrator.

Attendance loads when the selected day or farm changes; it no longer polls every five seconds. Daily workers have a status dropdown; hourly workers have an hours field. Changes save automatically through a serialized, version-checked queue. Failed saves retain visible choices and offer retry; conflicts require reloading. Setup failures also offer retry. Read-only staff can select and view their permitted farms without gaining write access. Administrators can edit usernames, reset passwords and assign attendance farms from the Admin panel. Credential or permission changes invalidate previous sessions. Existing accounts retain all-farm attendance access until an administrator assigns a restricted list; an explicitly empty list grants no attendance access. These restrictions apply to the attendance API and confirmed AI changes.

The Profile screen offers Olive Cream, Light and Dark themes. Password changes are managed by administrators. Voice typing uses live interim transcription in browsers supporting the Web Speech API and requires microphone permission.

## Google Sheets backups and audit archive

`GOOGLE_SHEETS_ID` in `frontend/wrangler.toml` points to the dedicated estate backup spreadsheet. To connect a different spreadsheet, use Admin → Backup & Google Sheets. The URL is validated and stored in Firestore, so all administrator devices use the same destination.

Enable the Google Sheets API in the service account's Google Cloud project. Grant that existing service account Editor access to the destination spreadsheet. Its email is displayed in the Admin backup panel; no private key is sent to the browser. A successful **Back up now** verifies the connection and records the completion time. Failed requests display an error and are not reported as successful backups.

Cloudflare Cron runs the daily backup at 18:35 UTC (12:05 AM in India). It also retries the complete audit archive every five minutes. The website displays at most 100 matching audit events, while Firestore retains the full history and the Sheets archive deduplicates records by their audit ID. A Durable Object serializes Sheets synchronization to prevent overlapping manual and scheduled uploads. Daily data snapshots are retained on dated tabs. Backups require a deployed Worker, the configured Cron triggers, the Sheets API and spreadsheet sharing; creating the spreadsheet alone does not activate backups.

Excel and Sheets reports follow the reference workbook's annual attendance calendar (`ATT-YY`) and monthly wage sheets (`MW-YY`). Exports support inclusive date ranges and selected farms. Audit logs are optional and administrator-only; ordinary Excel exports remain available to users. Overtime counts as one attendance day plus the worker's overtime charge. Payment rows belong to workers and are not allocated to individual farms.

## Fresh pages and data

Pages, images, unversioned files and API responses use `Cache-Control: no-store`. Only fingerprinted JavaScript, CSS and font files present in the current build receive immutable browser-cache headers. Build scripts generate exact-file `_headers` rules within Cloudflare's rule limit; missing assets remain uncached. API callers fetch with `cache: no-store`. Conditional validators are removed when requests pass through the Worker. Successful API responses, authentication errors and parser errors must not emit ETags or allow response caching.

Each page load clears legacy app CacheStorage, and a browser Back/Forward restoration reloads the page to fetch fresh data. Responses do not send `Clear-Site-Data`, avoiding browser-wide cache scans that can stall navigation. The service worker handles push notifications and legacy cleanup only, with no request interception, offline page fallback or response storage. Sign-in, personal preferences and pending-payment retry IDs are retained. Google service-account credential reuse and build tooling are separate from estate-data caching. Cloudflare manages its underlying static-asset distribution.

## Sign-in sessions and deployments

Sign-in is retained in this browser's local storage across visits. Sessions retain the existing seven-day security expiry. Explicit logout revokes the account's existing sessions, and password/access changes also require sign-in again. Production tokens include Cloudflare's Worker version ID from the `CF_VERSION_METADATA` binding in `wrangler.toml`; a different deployed version rejects older sessions on their next authenticated request. Local tests/development use `AUTH_RELEASE` or the fixed local-development version.

Returning to a tab rechecks its session without periodic polling. Temporary connection failures preserve a valid existing sign-in and expose a retry action during initial verification. Existing permitted push subscriptions are renewed after sign-in without requesting notification permission again.

## Notification inbox and device notifications

The bell on signed-in pages opens the account's saved Firestore inbox, with unread counts, individual/displayed read actions, detail links and older-message pagination. Alerts generated while an account is logged out remain available at its next sign-in. Attendance/farm alerts follow farm access; worker/payment alerts follow estate financial access; backup failures and first-of-month export reminders are administrator-only. Permissions are checked again for inbox reads and mark-as-read requests, so account changes also restrict older alerts.

Audit entries and notification events are stored atomically. Inbox delivery uses deterministic recipient IDs and retries pending events with the existing five-minute Cron. Daily snapshots include notifications and pending events. The inbox loads on page entry, opening the bell, a throttled return to the tab and push events; it has no timed polling or browser/offline response cache. Indexed mailbox pagination and aggregation queries avoid downloading the whole notification history to count unread alerts.

Device notifications remain optional under My Profile > Enable Notifications. Only generic estate updates are sent to push providers; private details stay behind sign-in. Subscriptions are tied to the account revision, deployed version and session expiry. Logout, expiry and deployment changes stop future sends to older subscriptions. Browser/device permission and provider delivery remain prerequisites, and physical phone delivery must be verified on the device.

## Device compatibility

Profile → Enable Notifications registers a Web Push subscription, saves it to the authenticated account and sends a test request to the push provider. Attendance and payment changes trigger generic estate-update notifications without exposing wages or other private data in the notification payload. VAPID keys remain on the server. HTTPS and browser notification permission are required. On iPhone and iPad, open the installed Home Screen app to enable Web Push. Real-device delivery still depends on the device/browser and push provider.
