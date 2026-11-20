# AppForge – development progress

Statuses: NOT STARTED · IN PROGRESS · IMPLEMENTED · TESTING · VERIFIED · BLOCKED.
A feature is only VERIFIED after its tests pass. Percentages count VERIFIED features only.

## Summary
| | Count |
|---|---|
| Agreed features | 50 |
| VERIFIED | 40 |
| BLOCKED (needs something outside this machine) | 0 |
| IN PROGRESS / NOT STARTED | 10 |
| Bugs B1–B8 | 8 fixed, 8 verified |
| Bugs found during the mission | 10 fixed (backup names; sync edit dropped unsent fields; script recursion could crash the server; CSP blocked eval in filter editor; App settings page scrolled sideways on phones (long code text); test servers could pick the same random port when run in parallel; forwarded headers were trusted without TRUST_PROXY – a client could set X-Forwarded-Proto, and behind a proxy all visitors shared one IP for login lockout; composite field widgets inside <label> elements had their buttons clicked by any click in the field, e.g. finishing a signature cleared it – found and fixed before release; AI-generated apps failed to save when the model wrote web addresses without https://; a small model could drop a whole form when asked for a change) |
| **Verified completion** | **40 / 50 = 80%** |

## Phase log
| Phase | Status | Notes |
|---|---|---|
| 0 – Protect the project | VERIFIED | Backup zip + SHA-256 list in `backups/`, verified by extraction (0 mismatches). Working copy in `source/` (0 mismatches). Original left at `E:\project\AppForge`. Git baseline commit. Original configuration in `documentation/ORIGINAL_CONFIGURATION.md`. |
| 1 – Fix the 8 bugs | VERIFIED | Fixed before the move; re-run in `source/`: `npm test` 12/12 pass. |

## Bugs
| Bug | Status | Files | Tests | Result |
|---|---|---|---|---|
| B1 Field rename breaks references | VERIFIED | appforge.html (`renameFieldRefs`) | Browser check: 13 reference types + server formula | Pass |
| B2 App import loses records | VERIFIED | appforge.html (`freshRecordIds`), server.js (409 on id clash) | `tests/bugfixes.test.js` + browser import ×2 | Pass |
| B3 Sync skips validation | VERIFIED | server.js (`cleanSync`) | 5 tests | Pass |
| B4 Sync accepts unknown forms | VERIFIED | server.js | 1 test | Pass |
| B5 REST ignores defaults | VERIFIED | server.js (`cleanData` defaults) | 2 tests | Pass |
| B6 Wrong error when Ollama is down | VERIFIED | server.js (`generateApi`) | 1 test | Pass |
| B7 javascript: URLs (stored XSS) | VERIFIED | server.js (`SAFE_URL`), appforge.html | 1 test (5 variants) + browser | Pass |
| B8 Webhook SSRF | VERIFIED | server.js (`postWebhook`, `guardedLookup`) | 1 test (4 address types) + public/allow-flag check | Pass |

## Features
| # | Feature | Status | Files changed | Tests | Result | Remaining work |
|---|---|---|---|---|---|---|
| 1–27 | Features verified in the audit (builder, reports, workflows, approvals, portal, email, AI generator…) | VERIFIED | – | Audit run 2026-11-19 (~110 checks) | Pass | – |
| 28 | App JSON import/export | VERIFIED | appforge.html, server.js | B2 tests | Pass | – |
| 29 | AI app generator – local model (Ollama, model from Hugging Face) | VERIFIED | generator.js (best installed model chosen by default; sample data cleaned to server rules; forms dropped by a change request are restored; review loop checks kept forms), server.js (default model check), deploy/ollama/install-model.ps1/.sh + pull-with-retry.ps1 (new), documentation/AI_SETUP.md (new) | tests/ai.test.js (3 real generations through the API on this laptop’s RTX 3050 Ti: CRM app generated, saved and reloaded in 52–80 s; change request applied) + tests/generator.test.js (2) | Pass with **Qwen3-4B-Instruct-2507 Q4_K_M** from Hugging Face (installed as qwen3-4b-instruct, the default): CRM generated in 199 s, change in 122 s – slower than qwen2.5:3b (52–80 s) on this 4 GB GPU because part of the model runs on the CPU. Also passes with qwen2.5:3b, selectable in the dialog. Claude provider: implemented, not tested (no API key). |
| 30 | Mobile-friendly web UI | VERIFIED | appforge.html (mobile/touch CSS, top bar, kanban data attributes, shared moveRec, go() navigation event), public/responsive.js (new: slide-in menu, touch drag for kanban, builder scroll), tests/browser.js (new: headless Chrome/Edge driver, no extra packages) | tests/mobile.test.js (6 tests, real headless browser with touch emulation: menu open/close/Escape/outside tap, 17 pages without sideways scroll at 375px, long-press drag saves to server, tap opens / swipe does not move, full-width record form, desktop unchanged at 1280px, sign-in and portal fit); browser pane check at 375px | Pass | – |
| 31 | Advanced permissions | VERIFIED | lib/permissions.js (new), server.js (app load, REST, sync, approvals inbox), lib/audit.js (history), appforge.html (viewForm/mayDo), public/permissions-ui.js (new) | tests/permissions.test.js (7 tests); browser check as a rep (rule filter, hidden Cost, read-only Discount, no Delete, edit keeps hidden values) and as admin (role editor save, member role assignment) | Pass | – |
| 32 | Scripting (sandbox, functions, editor, debugger, external calls) | VERIFIED | public/formula.js, lib/scripting.js, lib/script-worker.js, lib/netguard.js, public/scripting-ui.js, appforge.html, server.js | tests/formula.test.js (7), tests/scripting.test.js (9) + browser (editor, test run, syntax check, functions, real save) | Pass | – |
| 33 | Integrations | NOT STARTED | | | | |
| 34 | Additional field types | VERIFIED | lib/fields.js (new: uploads with content sniffing, size/rate limits, uploader+app checks, sandboxed downloads, cleanup of unused uploads; validation of all new types), public/richtext.js (new: shared allowlist sanitizer), public/fields-ui.js (new: upload widgets, rich-text editor with sanitized paste/drop, signature pad, address, subform tables with live row formulas, subform column editor), public/formula.js (SUMOF, COUNTOF), server.js (hook, request app id, portal subFields), appforge.html (fieldBox, hooks), public/bigdata.js (CSV) | tests/fields.test.js (7: forged types, oversize, empty, path tricks in names, cross-user/cross-app/wrong-kind files, download headers, cleanup, 16 XSS payloads, signature/address/subform validation) + tests/fieldsui.test.js (4 headless-browser tests: builder, real file inputs, real paste, real mouse signature, live row formulas, display, lossless re-save) | Pass | Limits: file access is by app access + the unguessable file id (not record-level); files of deleted records are kept; uploads need the server (not browser-only mode); sub-field link names are fixed once created. |
| 35 | Additional report types | VERIFIED | public/reports-ui.js (new: calendar with multi-day records and overflow list, timeline with zoom/scroll/today line, pivot with row/column/grand totals, map with colour-by and record popups; report editor settings and checks), lib/query.js (two-key grouping, extra condition sets), public/bigdata.js (bigQuery), appforge.html (editor/renderer hooks, field-rename support, styles), public/vendor/leaflet (Leaflet 1.9.4, BSD-2-Clause, checksum verified against the npm registry) | tests/reports.test.js (11 headless-browser tests, each report type on a small form and on a large server-side form, values checked against expected data) | Pass | Limits: maps need latitude/longitude fields (no address geocoding) and an internet connection for OpenStreetMap tiles; calendars show up to 2,000 and timelines 500 records per view on large forms. |
| 36 | Record history / audit trail | VERIFIED | lib/audit.js (DB triggers + request context), server.js (17 audit points), lib/ops.js, appforge.html (History), public/admin.js (Audit log) | tests/audit.test.js (7 tests) + browser | Pass | – |
| 37 | 2FA, SSO, passkeys | NOT STARTED | | | | |
| 38 | AI assistant and agents | NOT STARTED | | | | |
| 39 | MCP access | NOT STARTED | | | | |
| 40 | Native Android / iOS apps | NOT STARTED | | | | |
| 41 | Staging / production publishing | NOT STARTED | | | | |
| 42 | Backup and restore | VERIFIED | lib/ops.js, public/admin.js, server.js | tests/ops.test.js (4 tests) + browser restore | Pass | – |
| 43 | Monitoring, health, logs | VERIFIED | lib/log.js, lib/ops.js, public/admin.js | tests/ops.test.js (3 tests) + browser | Pass | – |
| 44 | Production deployment | VERIFIED | lib/config.js, server.js (HTTPS with TLS 1.2+, HTTP→HTTPS redirect, TRUST_PROXY-aware client IP and HTTPS detection, production refuses plain HTTP on public addresses, clear startup errors, startup warnings), config/local.example.json, deploy/windows/*.ps1, deploy/linux/appforge.service + install.sh, deploy/nginx/appforge.conf, documentation/CONFIGURATION.md, documentation/DEPLOYMENT.md | tests/deploy.test.js (6 tests) + tests/ops.test.js (2) | Pass | Service scripts were syntax-checked and the Windows installer dry-run (-WhatIf); they were not installed on this PC (needs admin rights) and the systemd unit was not run on a Linux host. Certificate validation in the HTTPS test is skipped on this PC because Avast re-signs localhost TLS; all other HTTPS checks ran. |
| 45 | Large-data support | VERIFIED | lib/query.js (new: SQL filtering/search/sort/paging/totals/grouping with permissions inside the query, titles, bulk insert, clear), server.js (large forms not sent with the app, server-side field rename, REST lists via the query engine), public/bigdata.js (new: paged table, kanban, chart, KPI, lookup search box, CSV export/import, REST writes), appforge.html (hooks), lib/permissions.js | tests/large.test.js (10 tests, **100,000 records**: app load 42 ms, page 31 ms, filters 140–300 ms, totals/groups 250–650 ms, search ~1.1 s, rename across 100k records 1.2 s, bulk insert 100k in 23 s; answers checked against the same data computed in JS) + tests/bigui.test.js (6 headless-browser tests) + browser pane check with 20,000 records | Pass | Limits: date filters on large forms compare ISO dates (YYYY-MM-DD…), so values imported in other date formats are not matched; search matches stored values, not formatted ones (e.g. not “₹”); kanban shows 50 cards per column; the customer portal and scheduled workflows still read up to 100,000 records per form in memory. |
| 46 | Record templates / PDF / print | VERIFIED | lib/pdf.js (new: record PDFs – standard layout or record templates with {{placeholders}}, rich text, embedded images/signatures, subform tables, page footers; report PDFs via the permission-aware query engine; email attachments), public/pdf-ui.js (new: PDF/Print buttons, report PDF download, Build → Record templates editor with placeholder insertion and preview, attach-PDF option in email actions), assets/fonts (DejaVu Sans, free licence, covers ₹), server.js (templates in the definition, email attach column + sender), appforge.html (print CSS, hooks), package.json (pdfkit 0.21.0, MIT) | tests/pdf.test.js (5: PDF structure, page sizes, links, multi-page subforms, hidden fields left out, access refused, report PDFs, a real SMTP email carrying the PDF) + tests/pdfui.test.js (5 headless-browser tests incl. print media) + sample invoice PDFs inspected visually (found and fixed overlapping lines and lost links) | Pass | Limits: server PDFs use DejaVu Sans, which has no Devanagari and other Indic scripts – print from the browser for those; a PDF attached to an email shows every field, including hidden ones, to its recipients (the editor warns). |
| 47 | Internationalization | NOT STARTED | | | | |
| 48 | Payments | NOT STARTED | | | | |
| 49 | Notifications (in-app, SMS, push) | NOT STARTED | | | | |
| 50 | Automated testing for apps | NOT STARTED | | | | |
