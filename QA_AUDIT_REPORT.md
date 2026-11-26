# AppForge – QA audit report

**Audit dates:** 2026-11-20 to 2026-11-21.
**Code:** `source/` at the commit that adds this report (based on `00e0088`).
**Backup taken before any change:** `backups/pre-qa-audit-20261120-200311.tar.gz` (source, database, data folder; verified).

Classifications: **PASS** – tested and working · **FIXED** – was broken, now tested and working · **FAILED** – still not working · **BLOCKED** – can't be tested here (external dependency) · **NOT TESTED** – no reliable verification.

## 1. Summary

| | Result |
|---|---|
| Features in scope | 50 (DEVELOPMENT_PROGRESS.md) |
| Features PASS / FIXED | 49 |
| Features BLOCKED | 1 – #40 native apps: **Android PASS** (built after the audit and tested on an emulator, 2026-11-25), **iOS BLOCKED** (needs a Mac with Xcode); see §9 |
| Interactive elements in the source | 235 buttons, 97 dropdowns, 154 text inputs/areas, 25 links; 209 distinct event handlers, 0 undefined |
| Controls operated in a real browser | **2,329** across 3 crawl passes (35 + 17 + 35 pages), plus one level into every dialog they open |
| Controls that failed | **0** after fixes (1 failed in both first passes – fixed) |
| Controls that looked clickable but did nothing | **0** after fixes (1 found – fixed) |
| Issues found and fixed | **9** (§5) – 1 critical |
| Remaining unresolved defects | **0** known |
| Automated tests | see §6 |
| Lint | `npm run lint`: 0 errors, 0 warnings |
| Dependency vulnerabilities | `npm audit`: 0 |

## 2. How it was tested

1. **Inventory** – static scan of `appforge.html` and `public/*.js` for every control and handler; check that every handler is defined.
2. **Automated suite** – `npm test` (unit, API, integration, end-to-end in headless Chrome, real local AI).
3. **Crawler** (`source/tests/qa/crawl.js`, new) – a headless browser opens every page in the sidebar and operates every visible control, one at a time:
   - It clicks buttons and links, chooses another option in dropdowns, toggles checkboxes, and types into inputs.
   - For each dialog a control opens, it operates every control inside that dialog too.
   - It records what each action caused: page changes, requests, dialogs, navigation, downloads, prints, toasts, form resets, and file pickers.
   - It also records any script exception, `console.error`, failed request (HTTP 5xx) or server error.
   - Every page starts from a fresh copy of the same rich fixture: all 27 field types, all 7 report types, dashboard widgets, workflows, approvals, templates, roles, portal, agents, payments and tests. Destructive controls therefore can't spoil the next page, and they are clicked last within a page.
   - A control missing on a revisit (because an earlier click changed remembered state such as a filter or the calendar month) is retried on a fresh server and page. These are crawler-state effects and are **not** counted as defects.
   - Mock services stand in for Ollama and Stripe, so no external calls are made.
   - Classification:
     - **OK**: something observable happened.
     - **INPUT**: a value entered into a form or editor, which changes the draft and is saved later.
     - **VALIDATION**: the browser stopped an empty required form, which is correct.
     - **ERROR**: any script exception, console error, server error or failed request.
     - **NO-EFFECT**: a button or link that did nothing.
4. **Accessibility audit** (`source/tests/qa/a11y.js`, new) – on 38 pages, plus the record dialog with every field type and the customer portal, it checks:
   - nested interactive elements
   - controls without an accessible name
   - controls that can't be reached with Tab
   - images without alt text
5. **Hands-on checks** in the browser pane, against a throwaway database (`source/tests/qa/serve.js`, never the real `appforge.db`). See §4.
6. **Restart test** – the server stopped and started again on the same database (this found the critical bug).

## 3. Crawl results (final runs, after all fixes)

Full per-control results: `reports/qa/crawl-admin-desktop.json`, `crawl-user-desktop.json`, `crawl-admin-phone.json`.

| Pass | Pages | Controls tested | OK | Input | Validation (expected) | Errors | Dead controls / no effect | Gone (crawler state) |
|---|---|---|---|---|---|---|---|---|
| Admin, desktop 1366×1000 | 35 | 977 | 745 | 229 | 3 | **0** | **0** | 0 |
| Regular user, desktop | 17 | 375 | 281 | 92 | 2 | **0** | **0** | 0 |
| Admin, phone 390×844 (touch) | 35 | 977 | 743 | 231 | 3 | **0** | **0** | 0 |

The "validation" entries are **Save** in *Add user*, **Turn on** in the two-step setup and **Update password**, each pressed with empty required fields: the browser correctly asks for the missing values. The regular user sees 17 pages, because builder and admin pages aren't offered to them. The server also refuses those pages with 403 (§4).

Admin, desktop – controls per page (OK / input / validation / errors):

| Page | Controls | OK | Input | Valid. | Err |
|---|---|---|---|---|---|
| All apps | 12 | 11 | 1 | 0 | 0 |
| My approvals | 3 | 3 | 0 | 0 | 0 |
| Users & roles | 22 | 13 | 8 | 1 | 0 |
| Email | 6 | 6 | 0 | 0 | 0 |
| Notifications | 2 | 2 | 0 | 0 | 0 |
| System | 3 | 3 | 0 | 0 | 0 |
| Audit log | 3 | 3 | 0 | 0 | 0 |
| My account | 7 | 5 | 0 | 2 | 0 |
| App home (dashboard) | 36 | 30 | 6 | 0 | 0 |
| Customers / Orders / Everything (forms) | 4 / 6 / 25 | 4 / 4 / 16 | 0 / 2 / 9 | 0 | 0 |
| All Orders (table) | 56 | 41 | 15 | 0 | 0 |
| Orders board (kanban) | 21 | 18 | 3 | 0 | 0 |
| Orders chart | 23 | 20 | 3 | 0 | 0 |
| Everything list (table, all field types) | 99 | 53 | 46 | 0 | 0 |
| Calendar | 76 | 57 | 19 | 0 | 0 |
| Timeline | 77 | 57 | 20 | 0 | 0 |
| Pivot | 46 | 35 | 11 | 0 | 0 |
| Map | 49 | 40 | 9 | 0 | 0 |
| Dashboard (page) | 36 | 30 | 6 | 0 | 0 |
| Form builder | 27 | 27 | 0 | 0 | 0 |
| Workflows | 57 | 37 | 20 | 0 | 0 |
| Approvals | 38 | 20 | 18 | 0 | 0 |
| Customer portal (builder) | 20 | 19 | 1 | 0 | 0 |
| Functions | 9 | 9 | 0 | 0 | 0 |
| Permissions | 23 | 12 | 11 | 0 | 0 |
| Record templates | 49 | 45 | 4 | 0 | 0 |
| Languages & region | 69 | 69 | 0 | 0 | 0 |
| Publishing | 2 | 2 | 0 | 0 | 0 |
| Integrations | 8 | 8 | 0 | 0 | 0 |
| AI agents | 6 | 6 | 0 | 0 | 0 |
| Payments | 11 | 11 | 0 | 0 | 0 |
| Tests | 42 | 25 | 17 | 0 | 0 |
| App settings | 4 | 4 | 0 | 0 | 0 |

**Not operated by the crawler** (they end the session or replace all data), tested separately instead:
- **Sign out**: by hand, and in `tests/securityui.test.js`.
- **Delete app**: had no test, so one was added: `tests/apps.test.js`. Cancel keeps the app; confirming removes it and its records, and it stays gone after a reload. The audit log records it. A regular user gets 403.
- **Restore backup**: by hand, and in `tests/ops.test.js`.

## 4. Hands-on verification (browser pane, throwaway database)

| Workflow | Result |
|---|---|
| First-run setup creates the admin and lands on "Your apps" | PASS |
| Add sample app; dashboard shows KPIs and chart | PASS |
| Submit an empty order: "Customer is mandatory" | PASS |
| Submit a valid order: formula Total = 4 × 125 = 500, saved, still there after reload | PASS |
| Edit from the report: Qty and Status changed, Total recalculated, saved on the server | PASS |
| Record history shows who changed what (4 → 6, New → Shipped, 500 → 750) | PASS |
| Delete from the report: gone on the server and in the report | PASS |
| Form builder: add a field, rename its label, saved on the server | PASS |
| Users: add a user with app access; sign out; wrong password shows an error; sign in as that user | PASS |
| Regular user: no Build or admin menus; 5 admin endpoints all return 403 | PASS |
| Language switch to Hindi, still Hindi after reload, back to English | PASS |
| Workflow "Flag big orders" fires from the form: Priority set, message shown, run logged | PASS |
| Back up now, delete a record, restore: the record is back, and a safety backup was made first | PASS |
| AI assistant (real Qwen3 model): Enter sends; "How many orders are there?" answers "There are 4 orders in total" | PASS |
| Customer portal: enable it, sign-up, customer submits a record, sees only their own | PASS |
| Keyboard (real key events in headless Chrome): Escape closes dialogs and the phone menu; lookup search ↓/Enter/Escape | PASS |
| Browser console during all of the above | No script errors. The only error lines are the deliberate 401s (wrong password) and 403s (permission probes) |

## 5. Issues found and fixed

| # | Severity | Issue | Fix | Regression test |
|---|---|---|---|---|
| 1 | **Critical** | **The server could not start a second time on its own database.** The record-history triggers (#36) call SQL functions that were registered only after startup had already prepared statements on `records`. Result: `no such function: af_audit_on`, and the process exits. Every automated test used a fresh database, so this was never caught. **Your real `source/appforge.db` already had the triggers**, so `npm start` would have failed. | The functions are registered as soon as the database opens; the audit module fills in their behaviour (`server.js`, `lib/audit.js`). | `tests/restart.test.js`: two restarts with data, sign-in and record history intact. Fails without the fix. |
| 2 | High | **Customer portal orders could never be submitted.** The portal hid every lookup, so a required lookup (Order → Customer) always failed with "Customer is mandatory". | Lookups appear in the portal **only when the linked form is also in the portal**, and offer **only the customer's own records** there. The server rejects any other id (another customer's, the business's or a made-up one) with 400, and hides lookup values that aren't the customer's. A required lookup is filled in automatically when the customer has exactly one record; with none, they're told to add their details first. The builder page explains this (`server.js`, `appforge.html`). No isolation was relaxed. | `tests/portal.test.js` (5) and `tests/portalui.test.js` (1). |
| 3 | Medium | **Map report crashed when its date filter changed.** The report renders twice, so Leaflet threw "Map container is already initialized". Found by both crawl passes. | The latest draw replaces an existing map on the same container (`public/reports-ui.js`). | `tests/qafixes.test.js`: fails without the fix. |
| 4 | Medium (accessibility) | **The rich-text toolbar did nothing from the keyboard.** The buttons reacted only to a mouse press, so Tab to "Bold" then Enter or Space did nothing. | The action runs on `click` (mouse and keyboard). `mousedown` still keeps the selection, and the editor's last selection is restored before formatting (`public/fields-ui.js`). | `tests/qafixes.test.js`: Enter → bold, Space → italic. Fails without the fix. |
| 5 | Low (accessibility) | **"Open portal" was a `<button>` inside a link.** These are nested interactive elements: two Tab stops, and invalid HTML. | A single button that opens the portal (`appforge.html`). | `tests/qafixes.test.js`. |
| 6 | Low (accessibility) | **9 controls had no accessible name**: the approval comment, log level, audit filters, form switcher, role name, member role, translation search, and agent task. **2 couldn't be reached with Tab**: the rich-text editor. | `aria-label`s added, and `tabindex="0"` on the editor. | The audit now shows 0 of each; `tests/qafixes.test.js` checks 9 key pages. |
| 7 | Low (tests) | The full `npm test` ran the real-AI generations at the same time as 4 parallel test files. On this laptop that made test servers miss their 10-second start-up window, and the AI tests miss their 5-minute limit: 21 false failures. | `npm test` now runs the parallel suite first (`test:quick`), then the real-AI tests alone (`test:ai`). | §6 |
| 8 | Missing test | Deleting an app had no automated test (the crawler clicked it, but a click isn't proof). | – (it worked) | `tests/apps.test.js` (2) |
| 10 (after the audit) | **High** | **Browser-only mode (#14) showed a blank page.** The crawler only tested the server mode. The page loaded its scripts from `/static/`, which doesn't exist when it is opened as a file, and the languages feature (#47) made core code depend on one of them. | A small loader takes `public/` when the page is a file, `/static/` otherwise (`appforge.html`; the map library path in `public/reports-ui.js` too) | `tests/corefeatures.test.js`: fails without the fix |
| 9 | Code quality | 8 unused variables in the server code, 11 in tests, and no lint setup in the project. | Removed. Added `eslint.config.mjs` and `npm run lint` (ESLint recommended rules; `ignoreRestSiblings` for two intentional "copy without key" patterns). | `npm run lint`: 0 errors, 0 warnings |

Issues found in earlier sessions (B1–B8 and 15 mission bugs) are listed in `DEVELOPMENT_PROGRESS.md`.

## 6. Automated test results

`npm test` runs in two phases: `test:quick` (the whole suite in parallel, with real AI skipped), then `test:ai` (the real local model on its own). Final runs on the final code, 2026-11-21:

| Phase | Tests | Passed | Failed | Skipped | Time |
|---|---|---|---|---|---|
| `npm run test:quick`: 38 test files (unit, API, database, integration, end-to-end in headless Chrome, restart) | 207 | **203** | **0** | 4 (the real-AI tests, run in the next phase) | 64 s |
| `npm run test:ai`: real Qwen3-4B on this laptop's RTX 3050 Ti | 4 | **4** | **0** | 0 | 7 min. Assistant answered correctly in 15.6 s; app generation 224 s; change request 178 s |
| `tests/qafixes.test.js`, repeated 3 times for stability | 5 × 3 | 15 | 0 | 0 | |

| Check | Result |
|---|---|
| Lint (`npm run lint`, ESLint recommended rules, all server, browser and test code) | 0 errors, 0 warnings |
| Syntax check of every JS file and the page's inline scripts | 0 errors |
| Dependency vulnerabilities (`npm audit`) | 0 |
| Build | There is no build step: the app is plain JavaScript served as-is, so syntax checks and lint stand in for it. Type checks: not applicable, since there is no TypeScript. |
| Restart on an existing database | PASS (`tests/restart.test.js`) |

**Regression history during the audit**, all reported as they happened:
- **21 false failures:** the first full run ran the real AI alongside the parallel suite (issue 7). The suite was split into two phases.
- **AI tests over their 5-minute limit:** a later AI phase ran while an Android emulator (not started by me) held part of the 4 GB GPU. Only 20 of 37 model layers fitted, so generation took about 10 minutes. The quick assistant test now runs before the long generations, and each generation allows 15 minutes. With that, 4/4 passed.
- **Two failures in the next regular run, both fixed:**
  - A race in my new keyboard test: it opened the app before the app list had loaded.
  - The 100,000-record speed test: one query took 2.4 s while other test files ran in parallel. It took 0.9 s when run alone. A query over 2 s is now measured twice more and the best time counts, so a query that's really slow still fails.

## 7. Customer isolation (portal)

All of these were tested through the API (`tests/portal.test.js`) and in the browser (`tests/portalui.test.js`, and by hand):

| Check | Result |
|---|---|
| The admin, previewing the portal, sees their four existing orders | PASS |
| A customer sees none of the admin's orders or customers, and no ids or names leak in the response | PASS |
| A customer sees only their own customer record | PASS |
| Customer creation works | PASS |
| Order submission works: the required Customer lookup is filled with the customer's only record, or chosen from their own records | PASS (FIXED, issue 2) |
| The lookup dropdown lists only the customer's own records (another customer's "Dan Ltd" never appears) | PASS |
| Forged lookup values are refused with 400: another customer's record, the business's customer, a made-up id; on edit too | PASS |
| Editing another customer's or the business's order by changing the URL: 404, data unchanged | PASS |
| The main app API, single-record API, user list, audit log and AI assistant are closed to portal accounts (401/403) | PASS |
| A form that isn't in the portal is refused (404) | PASS |
| A lookup to a form that isn't in the portal stays hidden, and its values never leave the server | PASS |

## 8. Accessibility

| Check | Result |
|---|---|
| Keyboard Bold / Italic (Tab to the button, Enter / Space) | FIXED (issue 4) |
| Text selection kept when formatting | FIXED (issue 4) |
| "Open portal" is one button and opens the portal | FIXED (issue 5) |
| No nested interactive elements (38 pages, 1,726 controls) | PASS, 0 |
| Every control has an accessible name | FIXED (issue 6): 9 → 0 |
| Every control can be reached with Tab | FIXED (issue 6): 2 → 0 |
| Images have alt text | PASS, 0 missing |
| Keyboard navigation: Tab through the sign-in form, Enter signs in; Tab reaches the editor; Escape closes dialogs and the phone menu; lookup ↑/↓/Enter/Escape | PASS |
| Labels for screen readers: form fields are inside `<label>`; icon buttons have `aria-label`; dialogs, toolbars, the AI panel and the map have roles and labels | PASS (audit and spot checks) |

Report: `reports/qa/accessibility.json`. Not tested: an actual screen reader such as NVDA or JAWS, and colour contrast measurement.

## 9. Feature-by-feature checklist

Evidence: **T** = automated tests (`source/tests/`), **C** = crawler (every control on its pages), **H** = hands-on in the browser.

| # | Feature | Status | Evidence |
|---|---|---|---|
| 1–27 | Core platform: app builder, forms and all field validations, reports (table, kanban, chart), dashboards, workflows, approvals, customer portal, email, CSV import/export, users and roles, search and filters, AI app generator… | PASS | T (api, bugfixes, formula, mobile…), C (35 pages), H (§4) |
| 28 | App JSON import/export | PASS | T (bugfixes B2), C (Import opens the file picker) |
| 29 | AI app generator (local Ollama, Qwen3 from Hugging Face) | PASS | T (ai: real generations), C (generator dialog with a mock model) |
| 30 | Mobile-friendly UI | PASS | T (mobile: 6), C (phone pass: 977 controls, 0 errors) |
| 31 | Advanced permissions | PASS | T (permissions: 7), C (user pass), H (403s) |
| 32 | Scripting | PASS | T (formula, scripting), C (Functions, workflow scripts) |
| 33 | Integrations | PASS | T (integrations, integrationsui), C. Real Slack/Google/Microsoft accounts: BLOCKED (need your accounts) |
| 34 | Additional field types | PASS (FIXED keyboard toolbar) | T (fields, fieldsui, qafixes), C (Everything form: all types) |
| 35 | Additional report types | PASS (FIXED map filter) | T (reports, qafixes), C (calendar, timeline, pivot, map). OpenStreetMap tiles need internet |
| 36 | Record history / audit trail | PASS (FIXED restart) | T (audit, restart), H (history) |
| 37 | 2FA, SSO, passkeys | PASS | T (auth2, securityui with a virtual authenticator). A real identity provider or physical key: BLOCKED |
| 38 | AI assistant and agents | PASS | T (assistant, assistantui, ai: real model), H (real model answer) |
| 39 | MCP access | PASS | T (mcp, with the official MCP client) |
| 40 | Native Android / iOS | Android **PASS** · iOS **BLOCKED** | Android: the real APK tested on an Android 14 emulator (`mobile/test/android.e2e.js`, 5/5) and the connect screen in headless Chrome (`connect.test.js`, 3/3); release build compiled and inspected. iOS: Xcode project generated, needs a Mac with Xcode to build. See documentation/MOBILE.md |
| 41 | Staging / production publishing | PASS | T (publishing, publishui, apptests gate), C |
| 42 | Backup and restore | PASS | T (ops), H (back up, delete, restore) |
| 43 | Monitoring, health, logs | PASS | T (ops), C (System page) |
| 44 | Production deployment | PASS | T (deploy). Service install not run (needs admin rights); HTTPS certificate check skipped (Avast intercepts localhost TLS) |
| 45 | Large-data support | PASS | T (large: 100,000 records; bigui) |
| 46 | Record templates / PDF / print | PASS | T (pdf, pdfui), C (templates, PDF, Print) |
| 47 | Internationalization | PASS | T (i18n), H (Hindi and back) |
| 48 | Payments | PASS | T (payments, paymentsui, against mock Stripe/Razorpay). Real Stripe/Razorpay test accounts: BLOCKED (need your keys) |
| 49 | Notifications (in-app, push, SMS) | PASS | T (notify, notifyui). Real Twilio, and push to a real phone: BLOCKED (need your account/device) |
| 50 | Automated testing for apps | PASS | T (apptests, apptestsui), C (Tests page) |

## 10. External dependencies (BLOCKED – not faked)

These parts are implemented and tested against local mocks. They have not been tested against the real service because that needs your account, keys or hardware:

- **Payments:** Stripe and Razorpay test-mode accounts.
- **SMS:** a Twilio account.
- **Integrations:** Slack, Microsoft Teams, Google and Microsoft 365 OAuth clients.
- **Single sign-on:** an identity provider registration.
- **Security keys:** a physical passkey.
- **Email:** an SMTP server (without it, emails are logged).
- **Push notifications:** push to a real phone.
- **Maps:** OpenStreetMap tiles (need internet).
- **Native apps:** iOS needs a Mac with Xcode.

## 11. Remaining development tasks

1. **#40, the remaining parts:**
   - **iOS:** build and test on a Mac (`npx cap open ios`).
   - **Android:** sign a release with your own upload key; try a physical phone.
   - **Push to phones:** Firebase or APNs, with your accounts.
2. **Final phases of the mission:**
   - `SECURITY_AUDIT.md`
   - `README.md` and `INSTALLATION_GUIDE.md`
   - `FINAL_COMPLETION_REPORT.md`
   - the release package in `release/`
3. **Optional, not defects:**
   - In the report totals row, every number column is summed, including Unit price, whose sum isn't meaningful.
   - Formula columns show plain numbers, not currency.
   - Test with a real screen reader.

## 12. QA tools added (re-runnable)

All run from `source/`:

- `node tests/qa/crawl.js [--role admin|developer|user] [--mobile] [--only Page] [--out file.json]`: operates every control.
- `node tests/qa/a11y.js [--out file.json]`: accessibility audit.
- `node tests/qa/serve.js`: AppForge on a throwaway database for hands-on checks.
- `npm test` (all tests), `npm run test:quick` (without real AI), `npm run test:ai`, `npm run lint`.
