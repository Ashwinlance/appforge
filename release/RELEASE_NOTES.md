# AppForge 1.0.0 – release notes

**Package:** `appforge-1.0.0.zip`. Check it with `sha256sum -c appforge-1.0.0.zip.sha256`; on Windows use `Get-FileHash appforge-1.0.0.zip` and compare.

**Contents:**
- the application (`source/`): server, browser app, tests, deploy scripts, Android and iOS projects
- all documentation, the QA, security and completion reports, and test reports

Built with `git archive` from the release commit. It contains **no** dependencies (`npm ci` installs them), databases, keys, settings files, uploads or logs.

**Install:** see `INSTALLATION_GUIDE.md`.
- Short version: `cd source`, `npm ci --omit=dev`, `npm start`, then open <http://127.0.0.1:5178>.
- Needs Node.js 22.13 or newer.

## What's in 1.0.0

**Features:** 49 of 50 verified. The 50th is the native apps: Android verified, iOS needs a Mac to build. Full list: `FINAL_COMPLETION_REPORT.md`, §3.

**Tests:** 224 of 224 passed on the release commit: the whole suite, the timing-sensitive tests on their own, and the real local AI.

**Verified from a clean unpack of this package:**
- checksum OK
- `npm ci`
- the whole suite without AI
- lint
- `npm audit`

**Security:** `SECURITY_AUDIT.md`. 0 open vulnerabilities, 0 dependency vulnerabilities.

**QA:** `QA_AUDIT_REPORT.md`. Every control on every page was operated in a real browser.

## Upgrading from the development copy

Your existing database (`source/appforge.db`) works with this version. The restart problem that affected databases with record history is fixed.

To run AppForge as a Windows service, move the database into `source/data/` first, as described in `INSTALLATION_GUIDE.md`, step 6.

## Needs your accounts or hardware

- iOS build (Mac)
- Google Play signing key
- phone push notifications (Firebase or APNs)
- live payments (Stripe or Razorpay)
- SMS (Twilio)
- Slack, Teams, Google and Microsoft connectors
- single sign-on
- SMTP email

See `FINAL_COMPLETION_REPORT.md`, §7.
