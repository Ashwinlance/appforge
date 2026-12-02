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

**Tests:** 224 of 224 passed on 2026-11-26: the whole suite, the timing-sensitive tests on their own, and the real local AI.

**Added 2026-12-02:**
- **Desktop shortcut and icon:** Windows and Linux launchers (`INSTALLATION_GUIDE.md`, step 4).
- **Automatic sign-in on this computer:** a local setup opens straight into the app as the admin; `AUTO_LOGIN=false` turns it off; see `documentation/CONFIGURATION.md`.
- **Tests on that version:** the whole suite passed 215 of 215, including 7 new automatic sign-in tests. Lint clean.
- **Speed check:** the 100,000-record test missed its 2 s target, because the laptop was on battery in "Silent" mode. The previous code failed the same way under the same conditions. See `FINAL_COMPLETION_REPORT.md`, §5.
- The real-AI tests were not re-run: nothing they use changed.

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
