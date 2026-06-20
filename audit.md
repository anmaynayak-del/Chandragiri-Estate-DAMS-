# Site Audit Report
**Date:** 2026-06-17
**Project:** Chandragiri Farm Management App / Chandragiri Estate
**Detected stack:** Static HTML/CSS/JavaScript app. No `package.json` or lockfile found. Firebase compat SDK `10.8.1` loaded from gstatic, Firestore/Auth, SheetJS `xlsx` `0.18.5` from CDN, Google Fonts Inter, PWA manifest/service worker, Cloudflare `_headers`, Firestore security rules, app version `6.1.0` in `app.js`.
**Detected audience/goal:** Internal farm/estate operators managing farms, workers, attendance, wages, loans, backups, Google Sheets sync, and an AI assistant over operational data.
**Design system maturity:** Partially tokenized. Theme variables exist in `styles.css:5-38`, but hardcoded colors and inline styles recur across `index.html`, `styles.css`, and `app.js` (173 hex-color matches and 263 inline-style matches).

---

## Anti-Pattern Verdict
Does this look AI-generated? Partially. The app has real domain functionality and is not just a generic landing page, but several AI-builder tells are present:

- Decorative theme language and emoji-coded comments in `styles.css:1-4`, `styles.css:40-43`, `styles.css:71-74`, and `styles.css:102-105` read like generated design narration rather than a maintainable system spec.
- The "vibrant" theme uses the default AI-tool purple/pink/indigo palette in `styles.css:75-100`; `manifest.json:4` also sets a purple theme color that does not match the light farm-management UI.
- Glassmorphism is used decoratively on the login panel (`index.html:172-181`) and multiple UI surfaces (`styles.css:1217-1218`, `styles.css:1627-1649`, `styles.css:1729-1730`).
- Card-heavy grouping appears throughout dashboard/admin/workers/payments (`index.html:305-315`, `index.html:455`, `index.html:538`, `index.html:1050-1058`) even where denser operational layouts would scan better.
- Generic Inter/system font stack is used globally (`index.html:15-22`, `styles.css:455-457`) with no distinct typographic direction.
- Emoji/text symbols are used as structural icons in the AI controls (`index.html:686-704`, `app.js:6131`, `app.js:6151`) and search empty states (`index.html:431`, `index.html:557`).
- The AI status says "Active Now" (`index.html:679-681`) but no actual presence/health state is wired to that text in the inspected markup.

Anti-pattern score: **1/4**. The domain workflows are real, but the visual language has multiple generated-UI signatures.

## Audit Health Score

| # | Dimension | Score | Key finding |
|---|-----------|-------|-------------|
| 1 | Accessibility | 2/4 | Modals lack focus trap, Escape close, return focus, and `aria-modal`; login/admin fields also miss explicit labels. |
| 2 | Performance | 2/4 | Large unbundled static assets and CDN scripts, plus decorative blur/shadow-heavy surfaces; some good service-worker and reduced-motion work exists. |
| 3 | Security | 1/4 | Firestore rules allow any authenticated active user to read/write the shared app state; sensitive keys and session data are exposed client-side. |
| 4 | Theming & design system | 2/4 | Theme tokens exist, but 173 hardcoded hex colors and 263 inline-style matches bypass the system. |
| 5 | Responsive design | 3/4 | Mobile drawer and table adaptations exist; AI chat and admin controls have fixed dimensions that can crowd small screens. |
| 6 | Anti-patterns | 1/4 | Multiple AI-generated visual tells: purple theme, glass, cards, emoji icons, generic typography. |
| | **Total** | **11/24** | Acceptable |

**Legal & compliance flags:** Privacy Policy missing · Terms missing · Cookie consent missing · GDPR signals missing · COPPA n-a

---

## Executive Summary
This is a functional internal operations app with real farm/payroll workflows, i18n, backups, Firestore sync, and several good defensive coding habits. It is not launch-ready from a security/compliance standpoint because database rules and client-side storage expose sensitive worker/payroll data and API keys beyond the UI permission model. Accessibility is partially addressed, but modal behavior and labeling gaps will exclude keyboard and screen-reader users in key workflows. The fastest path to a safer release is to move authorization and AI/Google integration controls out of client-only trust, add policy/legal pages, then tighten the design system and dialog accessibility.

Total findings by severity: P0 2 · P1 8 · P2 10 · P3 4

---

## Quick Wins
The highest-impact issues that are also straightforward to fix:
1. Add CSP/HSTS/X-Frame-Options-style headers in `_headers` (P1) - reduce XSS and clickjacking blast radius.
2. Add `aria-modal`, focus trap, Escape close, and return-focus behavior to `toggleModal` (P1) - makes all modals usable by keyboard/screen-reader users.
3. Add real labels to login and admin username/password controls (P1) - fixes a common screen-reader failure in authentication/admin flows.
4. Remove `no-cors` success fallback for Google Sheets sync or verify the response server-side (P2) - prevents false "uploaded" status.
5. Add Privacy Policy and Terms links in the UI (P1) - required before collecting names, phone numbers, bank data, wages, and loans.

## Usability Heuristics Pass

| Heuristic | Assessment |
|---|---|
| Visibility of system status | Mixed. Loading/sync/toast/status patterns exist, but AI "Active Now" is static and Google Sheets `no-cors` can report success without proof. |
| Match between system and real world | Strong domain language around farms, workers, attendance, wages, loans, and backups. Some tech terms like "Firestore" are visible in destructive warnings. |
| User control and freedom | Undo exists for user deletion and cancel buttons exist in modals; Escape/focus return are missing for modal workflows. |
| Consistency and standards | Core buttons/forms are recognizable, but inline styles and emoji icons create inconsistent visual and interaction patterns. |
| Error prevention | Destructive attendance clearing has a confirmation modal; AI tool calls can perform state changes without a separate confirmation step. |
| Recognition over recall | Navigation labels and dashboard cards help recognition; no breadcrumbs are needed for this single-page layout. Empty states exist in workers/payments. |
| Flexibility and efficiency | Search, export, backup, Google Sheets sync, and AI shortcuts improve efficiency; power features need safer guardrails. |
| Aesthetic and minimalist design | Operational density is decent, but card/blur/shadow usage and oversized section headings add visual weight. |
| Error recovery | Login and upload errors exist, but messages are not announced to screen readers and some errors do not clearly tell users the next step. |
| Help and documentation | README and inline AI setup steps exist; no in-app help for privacy, data retention, backup restore risk, or permissions. |
| Affordances and signifiers | Buttons generally look clickable; emoji-only AI icon buttons rely on title tooltips and are not screen-reader friendly. |
| Structure | Sidebar/mobile drawer and sections are clear; admin modal is large and lacks dialog labeling/focus management. |
| Accessibility | Partial effort: focus-visible and reduced-motion support exist, but labeling, dialog behavior, live regions, and icon labels have gaps. |
| Perceptibility | Status and color states are visible for sighted users; some state is color/text only and not programmatically exposed. |
| Tolerance and forgiveness | Session expiry and backup restore paths exist; AI-driven destructive actions and broad Firestore write rules reduce forgiveness. |

## Findings

### P0 - Blocking

#### Firestore rules bypass UI permissions for all app data
- **Category:** Security
- **Location:** `firestore.rules:51-52`
- **Issue:** `appData/masterState` allows `read, write` for any authenticated active user. The app has client-side permission flags in `app.js:2098-2104` and hides UI in `app.js:1477-1493`, but the database rule does not enforce those permissions.
- **User impact:** Any active account, including a limited account, can directly alter worker records, payroll, loans, attendance, and payment history outside the UI. This can corrupt pay records or expose private worker data.
- **Fix:** Enforce role/permission checks in Firestore rules or split sensitive data into documents with rule-checkable ownership/permission fields. Treat client-side hiding as convenience only.

#### User passwords are stored and verified from Firestore user documents
- **Category:** Security
- **Location:** `app.js:1194-1207`, `app.js:1359-1364`, `app.js:2145-2148`
- **Issue:** The fallback login path verifies a plaintext `password` field or legacy `passwordHash` from Firestore, and new/edited users are written with `userPayload.password = p`.
- **User impact:** If a user document is exposed through a rules bug, admin mistake, browser compromise, or export, real account passwords can be recovered or replayed. Users can lose access integrity across the estate-management system.
- **Fix:** Remove client-side password verification and plaintext password fields. Use Firebase Auth only, migrate legacy users to Auth-managed credentials, and never store reusable passwords in Firestore.

### P1 - Major

#### Gemini API keys are readable by every active user and persisted in browser storage
- **Category:** Security
- **Location:** `firestore.rules:59-61`, `app.js:5124-5128`, `app.js:5185-5187`
- **Issue:** `appSettings/aiConfig` containing Gemini keys is readable by any authenticated active user. The same keys are also saved to `localStorage` as `chandragiri_gemini_keys`.
- **User impact:** A normal active user or compromised browser profile can extract paid AI keys and use them outside the app, creating billing abuse and service disruption.
- **Fix:** Move Gemini calls to a server/worker endpoint with per-user authorization and rate limits. Do not expose provider keys to client code or Firestore-readable documents.

#### No rate limiting around paid Gemini calls
- **Category:** Security / Performance
- **Location:** `app.js:5232-5237`
- **Issue:** The browser calls Gemini directly for every AI message with no server-side rate limit, quota guard, abuse detection, or per-user throttling.
- **User impact:** A single user, loop, or stolen key can rapidly consume quota and make the assistant unavailable or expensive for everyone.
- **Fix:** Proxy AI calls through a backend/Cloudflare Worker that enforces auth, quotas, input size limits, and request logging before calling Gemini.

#### AI assistant can execute payroll and deletion actions without explicit confirmation
- **Category:** Security / Error prevention / Tolerance and forgiveness
- **Location:** `app.js:5321-5322`, `app.js:5339-5497`, `app.js:5983-6005`
- **Issue:** The model can call tools that mark attendance, add/update/delete workers/farms, record payments, give/repay loans, clear attendance, trigger backups, and sync Google Sheets. The code executes the function call immediately.
- **User impact:** A misunderstood prompt or prompt-injection style response can change payroll/attendance records before the user reviews the exact action, increasing accidental deletion or incorrect wage risk.
- **Fix:** Require an explicit confirmation step for all state-changing AI tools, showing the target worker/farm/date/amount and the before/after state.

#### Missing security headers and CSP
- **Category:** Security
- **Location:** `_headers:1-4`
- **Issue:** The only configured header is `Cache-Control`. There is no Content Security Policy, frame-ancestors/X-Frame-Options, HSTS, Referrer-Policy, Permissions-Policy, or MIME sniffing protection.
- **User impact:** If any script injection or malicious embedding occurs, the browser has fewer defenses. Sensitive payroll/admin screens could be clickjacked or exposed through referrer leaks.
- **Fix:** Add a CSP tailored to Firebase, Google Fonts, SheetJS CDN, Open-Meteo, and Gemini/proxy endpoints; add HSTS on HTTPS deployments, `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, and a strict referrer policy.

#### Third-party CDN scripts are loaded without Subresource Integrity
- **Category:** Security
- **Location:** `index.html:1325-1328`
- **Issue:** Firebase compat scripts and SheetJS are loaded directly from external CDNs without `integrity` attributes.
- **User impact:** If a CDN response is compromised or unexpectedly changed, hostile code can run in the same origin as worker bank/payroll data.
- **Fix:** Pin exact assets with SRI hashes or self-host vetted copies. Prefer a build pipeline that locks dependency versions.

#### Modals are not fully accessible dialogs
- **Category:** Accessibility / User control and freedom
- **Location:** `index.html:715-1267`, `app.js:3288-3294`
- **Issue:** Modals use `role="dialog"` in several places, but `toggleModal` only toggles a class and `aria-hidden`. There is no `aria-modal="true"`, focus trap, Escape-to-close, initial focus, click-outside behavior for most dialogs, or return-focus-on-close.
- **User impact:** Keyboard and screen-reader users can tab into background content, lose their place after closing, or be unable to dismiss a modal efficiently.
- **Fix:** Implement a shared modal controller that sets `aria-modal`, stores/restores focus, moves focus into the dialog, traps Tab/Shift+Tab, closes on Escape where safe, and prevents background interaction.

#### Login inputs are visually labeled but not programmatically labeled
- **Category:** Accessibility
- **Location:** `index.html:190-209`
- **Issue:** The Username and Password labels lack `for` attributes, so they are not associated with `#login-user` and `#login-pass`.
- **User impact:** Screen-reader users may hear only generic edit fields or placeholder text in the login flow, making sign-in slower and more error-prone.
- **Fix:** Add `for="login-user"` and `for="login-pass"` to the visible labels, or wrap each input inside its label.

#### Admin username/password fields rely on placeholders instead of labels
- **Category:** Accessibility / Error prevention
- **Location:** `index.html:1066-1075`
- **Issue:** `#new-username` and `#new-password` have placeholders but no visible or programmatic labels.
- **User impact:** Admins using assistive technology may not know which field is focused, and sighted users lose the prompt once they type, increasing account-creation mistakes.
- **Fix:** Add persistent labels tied to each admin account input.

#### Legal policies are missing while personal and financial data is collected
- **Category:** Legal & compliance
- **Location:** `index.html:571-635`, `index.html:888-944`
- **Issue:** The app collects profile names, phone numbers, bank names, account numbers, IFSC codes, wages, loans, and attendance, but there are no visible Privacy Policy or Terms links found in `index.html`, `README.md`, or routing.
- **User impact:** Users have no clear notice of what data is collected, how it is used, retained, exported, or deleted. This creates FTC/privacy exposure and erodes trust for workers whose financial details are stored.
- **Fix:** Add linked Privacy Policy and Terms in the login screen and authenticated UI, covering data categories, purpose, retention, deletion/export process, processors, and contact path.

### P2 - Minor

#### Google Sheets sync can report success without verifying upload
- **Category:** Security / Visibility of system status
- **Location:** `app.js:3828-3844`
- **Issue:** If CORS upload fails, the fallback uses `mode: 'no-cors'` and sets `uploaded = true` without being able to read the response.
- **User impact:** Users can believe payroll/attendance data reached Google Sheets when the request was blocked, malformed, or rejected.
- **Fix:** Use a CORS-capable endpoint and require a verified success response, or route the sync through a backend that can validate the upload.

#### Session data is stored in localStorage
- **Category:** Security / Storage
- **Location:** `app.js:150-168`, `index.html:1298-1299`
- **Issue:** The sanitized current user and expiry are stored in `localStorage`.
- **User impact:** Any successful XSS or shared-device browser access can recover the session profile and permission flags until expiry.
- **Fix:** Prefer Firebase Auth state and server-enforced authorization. If local session metadata remains, keep it minimal and do not trust it for permissions.

#### AI context sends worker financial and bank data to Gemini
- **Category:** Legal & compliance / Privacy / Security
- **Location:** `app.js:5270-5296`
- **Issue:** The AI context includes worker names, wages, paid amounts, loan balances, phone, bank name, account number, and IFSC before sending requests to Gemini.
- **User impact:** Worker personal/financial data is disclosed to an external AI processor, which may violate user expectations or policy requirements if not disclosed and consented.
- **Fix:** Minimize context, redact bank/account data by default, require admin opt-in, and document this processing in the Privacy Policy.

#### Dialog labels are missing on admin and recovery modals
- **Category:** Accessibility / Structure
- **Location:** `index.html:1039-1044`, `index.html:1264-1268`
- **Issue:** `#admin-modal` and `#recovery-panel` use `role="dialog"` but their dialog containers lack `aria-labelledby`.
- **User impact:** Screen-reader users may enter a dialog without hearing its title or purpose.
- **Fix:** Give the headings IDs and reference them with `aria-labelledby` on the dialog containers.

#### Error/status messages are not announced consistently
- **Category:** Accessibility / Error recovery / Visibility of system status
- **Location:** `index.html:229-231`, `index.html:640`, `index.html:1284`, `app.js:5077-5085`
- **Issue:** Login/profile/toast status areas are updated visually, but only the user-delete toast stack has `aria-live`. The general toast container and login error do not expose live status semantics.
- **User impact:** Screen-reader users may miss failed login, save success, upload failure, or other important status changes.
- **Fix:** Add appropriate `role="alert"` or `aria-live` regions and tie field-specific errors with `aria-describedby`.

#### Icon-only AI buttons lack accessible names
- **Category:** Accessibility / Affordances and signifiers
- **Location:** `index.html:686-704`
- **Issue:** Reset/settings/minimize/mic/send buttons use symbol/emoji text and `title`, but no `aria-label`.
- **User impact:** Screen-reader users may hear unclear symbol names or nothing useful, and touch users do not benefit from hover-only titles.
- **Fix:** Add `aria-label`/localized labels to each icon-only control.

#### External AI Studio link is missing `rel="noopener noreferrer"`
- **Category:** Security
- **Location:** `index.html:655`
- **Issue:** A `target="_blank"` link opens Google AI Studio without `rel="noopener noreferrer"`.
- **User impact:** The new page can access `window.opener` in some browsers, creating a tabnabbing risk.
- **Fix:** Add `rel="noopener noreferrer"` to all external new-tab links.

#### Fixed AI chat dimensions can crowd small screens
- **Category:** Responsive design / Structure
- **Location:** `styles.css:3501-3508`, `styles.css:3930-3937`
- **Issue:** The floating AI chat uses `width: 390px`, `height: 560px`, and mobile override `height: 480px`; it is bounded by viewport max values but remains a large fixed object.
- **User impact:** On small phones or with enlarged text, the chat can crowd the viewport and reduce usable space for the keyboard and input controls.
- **Fix:** Use viewport-relative sizing with safe-area insets and a full-height mobile sheet pattern.

#### Design tokens are bypassed by hardcoded colors and inline styles
- **Category:** Theming & design system
- **Location:** `index.html:222-239`, `index.html:363-374`, `app.js:1974`, `app.js:2940-2983`, `styles.css:480-537`
- **Issue:** Hardcoded colors appear throughout markup, script-generated HTML, and CSS theme overrides. The scan found 173 hex-color matches and 263 inline-style matches.
- **User impact:** Theme changes can leave mismatched colors, weak contrast, and inconsistent states that confuse users switching between light/dark/vibrant/comfort modes.
- **Fix:** Move repeated colors/states into tokens and component classes. Keep inline styles only for dynamic values that cannot be expressed as classes.

#### Large raster images are unoptimized for app-shell use
- **Category:** Performance
- **Location:** `icon-honey.png`, `logo-clean.png`, `index.html:27`, `index.html:183`, `index.html:258`, `index.html:675`
- **Issue:** `icon-honey.png` is about 661 KB and `logo-clean.png` is about 780 KB. They are reused in the splash/login/sidebar/AI UI without visible responsive variants.
- **User impact:** First load and repeated image decode can feel slow on low-end phones or weak farm connectivity.
- **Fix:** Export appropriately sized WebP/PNG variants for 120-150px UI use and keep large assets only where necessary.

### P3 - Polish

#### Manifest theme color is inconsistent with the default light app theme
- **Category:** Theming & design system
- **Location:** `manifest.json:4`, `index.html:124`
- **Issue:** The PWA theme color is purple `#8B5CF6` while the default light app theme uses emerald green.
- **User impact:** Browser/PWA chrome can feel disconnected from the actual app branding.
- **Fix:** Match the manifest/meta theme color to the active/default theme or update it dynamically.

#### Generic alt text on repeated logo images
- **Category:** Accessibility / Perceptibility
- **Location:** `index.html:675`, `app.js:5946`, `app.js:6043`, `app.js:6074`
- **Issue:** Several AI avatar images use `alt="Logo"` or `alt="AI"` rather than decorative empty alt or a specific label.
- **User impact:** Screen-reader users hear repetitive, low-value image announcements inside chat messages.
- **Fix:** Use `alt=""` for decorative avatars or a precise label if the image conveys identity.

#### Static "Active Now" AI status overpromises system state
- **Category:** Visibility of system status
- **Location:** `index.html:679-681`
- **Issue:** The label implies live availability, but it is static markup rather than tied to key/config/network/API health.
- **User impact:** Users may trust the assistant is ready even when no API keys are configured or the API is failing.
- **Fix:** Bind the status to actual AI readiness, such as configured, sending, offline, or error.

#### Decorative cards and shadows reduce operational density
- **Category:** Anti-patterns / Aesthetic and minimalist design
- **Location:** `styles.css:945-1014`, `styles.css:1244-1245`, `styles.css:3501-3516`
- **Issue:** Cards, large radii, shadows, and blur are used widely across dashboard/admin/chat surfaces.
- **User impact:** Frequent users must scan through more visual chrome to find operational data.
- **Fix:** Reserve cards for repeated entities or modals, and use flatter sections/dividers for dense admin and payroll views.

---

## Systemic Patterns

- **Authorization is client-led instead of rule-led.** UI permissions are applied in `app.js:1477-1493`, but Firestore grants broad app-state access in `firestore.rules:51-52`. The same pattern appears in AI actions, where permission checks are client-side.
- **Sensitive operational data lives in the browser.** Session metadata, Google Sheets webhook configuration, AI keys, and full AI context are handled client-side (`app.js:150-168`, `app.js:781-807`, `app.js:5127-5187`, `app.js:5270-5296`).
- **Dynamic UI uses HTML strings broadly.** `innerHTML` is common in rendering (`app.js:1733`, `app.js:1992`, `app.js:3089`, `app.js:3197`, `app.js:4677`, `app.js:6042`). Most user content is escaped with `escapeHtml`, which is good, but this pattern raises maintenance risk.
- **Design tokens exist but are not authoritative.** The theme layer in `styles.css:5-130` is a good start, but hardcoded colors/inline styles recur across login, admin, payments, AI, and backup status.
- **Modal mechanics are duplicated through markup but centralized behavior is thin.** Many dialogs share `.modal-overlay`, but `toggleModal` does not manage focus, Escape, `aria-modal`, or return focus.
- **AI assistant is too privileged for a direct-chat surface.** The assistant receives sensitive data and can call state-changing tools in one round trip without a user confirmation checkpoint.

---

## Strengths

- **User-provided dynamic text is usually escaped before insertion.** `escapeHtml` is defined in `app.js:2465` and used in many render paths, including farms/workers/payments/AI messages (`app.js:3097`, `app.js:3134`, `app.js:3207`, `app.js:6035`).
- **Reduced-motion and keyboard focus support are present.** `styles.css:2389-2398` respects `prefers-reduced-motion`, and `styles.css:2400-2404` defines a global `:focus-visible` outline.
- **The service worker intentionally avoids caching business/API data.** `sw.js:31-40` bypasses Firestore/Firebase/Google APIs and uses `no-store` for non-static requests.
- **Core domain workflows are real and specific.** Attendance, payments, loans, backup/export, worker profiles, guest/demo access, and audit logs are implemented rather than placeholder UI.
- **Data sanitization/deduplication exists before persistence.** `sanitizeStateForPersistence` and related sanitizers in `app.js:391-654` show meaningful effort to normalize farms, workers, attendance, payment history, and sync metadata.
- **Destructive attendance clearing includes a visible confirmation flow.** `index.html:786-845` explains the date range and data types affected before deletion.

---

## Recommended Priority Order

1. **Fix Firestore authorization rules first.** This is the highest-risk gap because it lets active users bypass the app's permission model for payroll and attendance data.
2. **Remove password and secret storage from Firestore/localStorage.** Migrate to Firebase Auth-only credentials and server/proxy-held AI keys.
3. **Proxy and gate AI/Google integrations.** Add rate limits, logging, response verification, and explicit confirmation for state-changing AI tools.
4. **Add security headers and SRI/self-hosting.** Browser-level defenses reduce the impact of any future XSS or supply-chain issue.
5. **Make modals and status messages accessible.** One shared dialog/live-region controller will improve all destructive, admin, export, payment, and recovery workflows.
6. **Add Privacy Policy, Terms, and data-rights UX.** The app handles personal and financial data, so notice, retention, deletion/export, and processor disclosure need to be visible.
7. **Consolidate design tokens and reduce inline styling.** This will make themes, contrast, responsive behavior, and long-term maintenance more predictable.
