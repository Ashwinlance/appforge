# AppForge

AppForge is a self-hosted platform for building business apps without code: forms, reports, dashboards, workflows, approvals and a customer portal. It also has an AI app generator and an assistant that run on a **local** AI model. Everything runs as one Node.js process with an SQLite database, on your own computer or server. Nothing needs a cloud service unless you choose one, for example email, payments or SMS.

**Status:** 49 of 50 agreed features verified, and 1 blocked. Native apps: Android verified; iOS needs a Mac to build. See [FINAL_COMPLETION_REPORT.md](FINAL_COMPLETION_REPORT.md).

## What you can do with it

**Build:**
- Forms with 23 field types: text, numbers, money, dates, choices, lookups between forms, formulas, rich text, files, images, signatures, addresses and line items.
- Field validation, defaults and formulas.
- Bulk import and export (CSV, JSON).
- App versions: draft, staging and production, with roll-back.

**See:**
- Reports as tables, kanban boards, charts, calendars, timelines, pivot tables and maps; dashboards.
- Quick filters and search.
- PDFs and print layouts from record templates.
- Up to 100,000+ records per form, handled by the server.

**Automate:**
- Workflows on create, edit, delete or a schedule.
- Approvals with several levels.
- Emails, in-app and push notifications, SMS.
- Webhooks in and out; Slack, Teams and API connectors.
- JavaScript scripts in a sandbox.
- Payment links (Stripe, Razorpay).
- Automated tests for your apps, optionally required before publishing.

**AI, all on a local model through Ollama:**
- Describe an app and it is generated.
- An assistant inside every app answers questions from your data, with your permissions, and confirms before changing anything.
- Agents and AI workflow steps.
- An MCP server for outside AI assistants.

**People and security:**
- Roles; per-app roles with record rules and hidden fields.
- Two-step sign-in, passkeys, single sign-on.
- A customer portal where customers see only their own records.
- Audit log and record history; backups and restore.
- Interface in English, Hindi, Spanish, French and German.

**Phone:**
- The web app works on phones.
- Native app for Android, and iOS from a Mac (`source/mobile`).

## Quick start (your own computer)

Needs **Node.js 22.13 or newer** (24 recommended).

```bash
cd source
npm ci --omit=dev
npm start
```

Open <http://127.0.0.1:5178>, create the admin account, then click **Add sample app** or **✨ Generate with AI**.

To start it from a **Desktop icon** instead:

- Windows: `powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\create-desktop-shortcut.ps1`
- Linux: `bash deploy/linux/install-desktop-launcher.sh`

See [INSTALLATION_GUIDE.md](INSTALLATION_GUIDE.md), step 4.

For a server, with HTTPS, a service and backups, follow **[INSTALLATION_GUIDE.md](INSTALLATION_GUIDE.md)**.

## Documentation

| Document | For |
|---|---|
| [INSTALLATION_GUIDE.md](INSTALLATION_GUIDE.md) | Installing on Windows or Linux, HTTPS, running as a service, upgrading |
| [documentation/CONFIGURATION.md](documentation/CONFIGURATION.md) | Every setting |
| [documentation/DEPLOYMENT.md](documentation/DEPLOYMENT.md) | Reverse proxy, service details, production checks |
| [documentation/AI_SETUP.md](documentation/AI_SETUP.md) | The local AI model: install, choose, use |
| [documentation/MCP.md](documentation/MCP.md) | Connecting outside AI assistants |
| [documentation/INTEGRATIONS.md](documentation/INTEGRATIONS.md) | Webhooks, Slack, Teams, APIs |
| [documentation/PAYMENTS.md](documentation/PAYMENTS.md) | Stripe and Razorpay |
| [documentation/APP_TESTS.md](documentation/APP_TESTS.md) | Testing the apps you build |
| [documentation/MOBILE.md](documentation/MOBILE.md) | Android and iOS apps |
| [SECURITY_AUDIT.md](SECURITY_AUDIT.md) | How it is secured, what was tested, residual risks |
| [QA_AUDIT_REPORT.md](QA_AUDIT_REPORT.md) | Every page and control tested in a real browser |
| [DEVELOPMENT_PROGRESS.md](DEVELOPMENT_PROGRESS.md) | Every feature, with files, tests and results |

## Project layout

```
source/              the application
  server.js          HTTP server, core API, workflows
  lib/               features (permissions, query engine, audit, AI, payments, MCP, …)
  public/            browser code; appforge.html is the page
  tests/             automated tests (npm test); tests/qa/ has the QA crawler and accessibility audit
  deploy/            Windows service, Linux systemd, nginx, Ollama model installers
  mobile/            Android and iOS app (Capacitor)
documentation/       guides
reports/             QA and mobile test reports
release/             release package (see INSTALLATION_GUIDE.md)
backups/             backups made during development
```

## Tests

```bash
cd source
npm test          # everything (the regular suite in parallel, then the real-AI tests)
npm run test:quick
npm run lint
```

The suite covers the API, the database, real browsers (headless Chrome), security probes, concurrency, crash recovery and the real local AI model. See [FINAL_COMPLETION_REPORT.md](FINAL_COMPLETION_REPORT.md) for the latest results.

## License

Private project. Third-party components keep their own licenses (MIT, BSD, ISC, MPL-2.0 for `web-push`); see `source/package.json` and `source/public/vendor/leaflet`.
