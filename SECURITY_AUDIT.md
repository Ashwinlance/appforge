# AppForge – security audit

**Date:** 2026-11-25. **Code:** `source/` at the commit that adds this file.
**Method:** code review, plus **active probes against a running server**. These are automated so they run with every `npm test`: `tests/security.test.js` (11 tests) and the security checks in the feature test files. Also used: `npm audit`, a secret scan of the whole git history, and ESLint.

## 1. Result

| | |
|---|---|
| Vulnerabilities found and fixed in this audit | **1** – API keys could reach account-security and admin endpoints (§3) |
| Security fixes found earlier in the project | **8** – SSRF, stored XSS, forwarded-header spoofing, SMS-limit race and more (§3) |
| Open vulnerabilities known | **0** |
| Dependency vulnerabilities (`npm audit`) | **0** |
| Secrets in the repository or its history | **none**: no live payment keys, cloud keys, tokens or private keys, no database or key files, no personal email addresses |
| Accepted residual risks | 6, listed in §4 |

## 2. What was checked, and how

| Area | How it's protected | Evidence (automated unless noted) | Result |
|---|---|---|---|
| **Authentication** | Passwords hashed with **scrypt** and a 16-byte random salt; at least 8 characters. Optional TOTP two-step sign-in with one-time recovery codes; passkeys (WebAuthn); OIDC single sign-on with PKCE, state, nonce and signature checks | security: stored hashes are `salt:scrypt`, and no password appears anywhere in the database file; auth2 (6), securityui (4) | PASS |
| **Brute force** | Sign-in locks for 15 minutes after 10 failures (even with the right password); rate limits on reset, 2FA, passkeys, uploads, AI, MCP, webhooks, payments | security: lock-out after 10; tests in auth2 | PASS |
| **Account discovery** | "Forgot password" answers identically whether the email exists or not; first-run setup can't be repeated (409) | security | PASS |
| **Sessions** | Random 256-bit token, stored hashed; cookie `HttpOnly; SameSite=Strict`, plus `Secure` under HTTPS; 7 days; sign-out deletes it on the server | security: cookie flags; the old cookie fails after sign-out | PASS |
| **Authorization** | Every endpoint checks the signed-in person. Admin, builder, user and portal roles; app access; per-app roles with record rules and hidden or read-only fields (#31); portal customers see only their own records | security: 37 endpoint groups refuse without a session, 13 admin/builder endpoints refuse a user, other apps are invisible to users and portal accounts, and a user can't make themselves admin; permissions (7), portal (5) | PASS |
| **API keys** | Stored hashed; usable only for app data, files, approvals and MCP | security (2): revoking works; an admin's key can't reach backups, audit, users, 2FA, keys or payments settings | **FIXED** in this audit |
| **Cross-site request forgery** | Writes need JSON (an HTML form can't send it without a preflight), and a cross-site `Origin` is refused; `SameSite=Strict` cookie | security: cross-site POST → 403; form-encoded POST → 415 | PASS |
| **SQL injection** | Every query uses prepared statements. Field names in filters, sorting and grouping are checked against the form; values are bound | security: 4 payloads × 5 query shapes and record ids: no errors, nothing changed, nothing from other apps | PASS |
| **Cross-site scripting** | Every value is escaped when shown; rich text goes through an allow-list sanitizer; links allow only `http(s)`/`mailto`; Content-Security-Policy | security: 5 payloads (img/onerror, svg/onload, `javascript:`, `<script>`, template injection) in records and lookups: shown as text, never run (real browser); fields (16 payloads); bugfixes B7 | PASS |
| **Response headers** | `Content-Security-Policy` (default-src 'self', object-src 'none', frame-ancestors 'none', base-uri/form-action 'self'), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy`, HSTS under HTTPS, no `X-Powered-By` | security | PASS |
| **Error messages** | No stack traces or file paths in responses; malformed JSON → 400 | security | PASS |
| **Path traversal** | Static files are served only from `public/`; uploads are served by id | security: 7 encoded `../` variants can't read `server.js` or the database | PASS |
| **File uploads** | Size limit (10 MB, `UPLOAD_MAX_MB`); type taken from the file's content, not its name; per-user rate limit; downloads sandboxed (`Content-Disposition`, `nosniff`, CSP) | fields (7) | PASS |
| **Server-side request forgery** | Webhooks, connectors, payments, SMS and scripts' `http.get/post` go through one guarded client that refuses private and loopback addresses (checked at DNS time); push endpoints must be known push services | integrations, scripting, notify, bugfixes B8 | PASS |
| **Secrets at rest** | Connection tokens, connector secrets and TOTP secrets are encrypted with **AES-256-GCM** (`SECRETS_KEY` or `DATA_DIR/secret.key`) and never sent to browsers; payment, SMS, SMTP and AI keys come only from server settings | integrations (encryption at rest), payments (no secrets in responses) | PASS |
| **Webhooks in** | Per-hook secret token or HMAC-SHA256 signature; Stripe and Razorpay signatures with a replay window; each event handled once | integrations, payments | PASS |
| **Scripting** | User scripts run in a QuickJS sandbox in a separate worker: 32 MB memory, 256 KB stack, 1 s of CPU before save (30 s after save, including HTTP), at most 10 HTTP calls; no access to Node, files or the network except the guarded client in after-save scripts | scripting (9) | PASS |
| **AI** | The assistant and agents act with the person's permissions through the same tools as MCP; changes need the person's confirmation; never deletes; the local model (Ollama) only | assistant (7) | PASS |
| **Audit trail** | Sign-ins, failures, user and role changes, keys, design changes, deletions, backups, AI and payment actions; record history kept by database triggers that no code path can skip | audit (7), restart | PASS |
| **Transport** | HTTPS directly (TLS 1.2+) or behind a proxy with `TRUST_PROXY`; with `NODE_ENV=production` it refuses to start on a public address without HTTPS; forwarded headers are ignored unless the proxy is trusted | deploy (6) | PASS (the certificate check is skipped on this PC: Avast re-signs localhost TLS) |
| **Availability** | Rate limits; request size limits; 40 simultaneous people with 0 errors; killed mid-write: 0 confirmed records lost, integrity check `ok` | resilience (2) | PASS |
| **Mobile app** | Release builds only `https://`; WebView debugging off; the address is checked to be AppForge; no secrets in the app | mobile/test (3 + 5 on an emulator) | PASS |
| **Dependencies** | 9 runtime dependencies, all actively maintained | `npm audit`: 0 | PASS |

## 3. Vulnerabilities found and fixed

| # | Severity | Issue | Fix | Test |
|---|---|---|---|---|
| S1 (this audit) | **Medium** | **API keys went beyond their purpose.** The "keys are for app data" rule ran only after the feature modules, so a key could reach module endpoints. Examples: backups and restore, the audit log and payment settings with an admin's key, plus every `/api/me/*` endpoint (2FA, passkeys, a new key, and the password change with the current password). A leaked key therefore meant far more than access to app data. | The rule now runs before every module: keys may use app data, files, approvals, MCP, and `GET /api/me` (`server.js`) | `tests/security.test.js`: 2 tests, both fail without the fix |
| B7 (earlier) | High | Stored XSS through `javascript:` URLs in URL fields | URL allow-list on the server and in the browser | bugfixes |
| B8 (earlier) | High | SSRF through workflow webhooks to internal addresses | Guarded DNS lookup that refuses private addresses | bugfixes |
| Mission (earlier) | Medium | Forwarded headers trusted without `TRUST_PROXY` (fake HTTPS detection; all visitors sharing one IP for lock-outs) | Trusted only with `TRUST_PROXY` | deploy |
| Mission (earlier) | Medium | SMS hourly limit could be exceeded by messages sent at the same moment (cost abuse) | Each message is counted before it is sent | notify |
| QA (earlier) | High (data access) | Portal: a hidden required lookup blocked orders. The fix keeps isolation: the customer's own records only, checked on the server | – | portal (5) |
| Mission (earlier) | Medium | `checkPassword` threw on accounts without a password (single sign-on), crashing sign-in | Returns false | auth2 |
| QA (earlier) | Critical (availability) | Server couldn't restart on its own database | SQL functions registered at open | restart |

## 4. Accepted residual risks

0. **Automatic sign-in on this computer (`AUTO_LOGIN`, added 2026-12-02 on request).**
   - What it does: on a local, non-production setup, a request without a session that comes from this machine and is addressed to `localhost`/`127.0.0.1` is treated as the first admin. Anyone who can use this computer's browser is therefore the admin, without a password.
   - What still protects it (tested in `tests/autologin.test.js`):
     - It is off in production, behind a proxy, and for any other host name, so other devices and DNS-rebinding web pages must sign in.
     - Cross-site writes are still refused.
     - It never applies to portal accounts or to an account with two-step sign-in.
     - A real session or API key always takes precedence.
   - Turn it off with `AUTO_LOGIN=false` on a shared computer. It is off automatically for a production setup that uses the example settings (`NODE_ENV=production`).

1. **`'unsafe-inline'` in the Content-Security-Policy.**
   - Why: the interface uses inline event handlers, so the policy can't forbid inline script.
   - Mitigation: every value is escaped and rich text is sanitized (proven above). The policy still blocks foreign scripts, framing, plugins and foreign connections.
   - Removing it means moving every handler to `addEventListener`, which is a large change.
2. **One server, one SQLite file.**
   - Mitigations: write-ahead logging; daily automatic backups with 14 kept; a safety backup before any restore; integrity proven after a hard kill.
   - Still not covered: high availability or replication. Keep the backups folder on another disk or copy it off the machine.
3. **Password reset depends on your email security.** The reset link is valid for 1 hour and only once, and its token is stored hashed.
4. **Uploads aren't virus-scanned.** Files are typed by content and served as downloads that can't run in the page. Scan them with your own antivirus if users share files.
5. **Two-step sign-in is optional.** Turn it on for admins (My account → Security).
6. **The secrets key lives next to the data** (`DATA_DIR/secret.key`) unless `SECRETS_KEY` is set. Set `SECRETS_KEY` from your secret store in production, and back it up separately.

## 5. Recommendations for going live

- Run behind HTTPS (reverse proxy with `TRUST_PROXY=true`, or `TLS_CERT`/`TLS_KEY`), with `NODE_ENV=production`.
- Set `SECRETS_KEY`, and keep `config/local.json` readable only by the service account. The installers do this.
- Turn on two-step sign-in for every admin; give API keys only to integrations that need them, and revoke unused ones.
- Keep backups off the machine; test a restore now and then (System → Backups).
- Keep Node.js updated, and run `npm audit` after updates.
- Payments: use live keys only with `PAYMENTS_ALLOW_LIVE=true`, and make the payment-status field read-only for users in Permissions.
