# AppForge – configuration

AppForge reads its settings from, in order of priority:

1. **Environment variables** (e.g. set by the service, `/etc/appforge/appforge.env`, or your shell)
2. **`source/config/local.json`**: a JSON object of `"NAME": value` pairs. It is git-ignored, so passwords never reach source control. Start from `source/config/local.example.json`.
3. Built-in defaults.

Set `APPFORGE_CONFIG` to use a different settings file. Relative paths (`DB`, `DATA_DIR`, `TLS_CERT`, `TLS_KEY`, `LOG_DIR`, `BACKUP_DIR`) are relative to the `source/` folder. Restart AppForge after changing settings. The **System** page (admins) lists anything that still needs attention before going live.

## Server and HTTPS

| Setting | Default | What it does |
|---|---|---|
| `NODE_ENV` | – | Set to `production` on a live server. In production AppForge refuses to start on a non-local `HOST` without HTTPS (see `ALLOW_INSECURE_HTTP`). |
| `AUTO_LOGIN` | on for a local setup | **Automatic sign-in on this computer.** Opening AppForge here lands straight in the app as the first admin, with no sign-in page. It works only when all of these hold: `HOST` is this computer, `TRUST_PROXY` is off, `NODE_ENV` isn't `production`, the request comes from this machine and is addressed to `localhost`/`127.0.0.1`, and the account has no two-step sign-in. Other devices, the customer portal's customers and API keys sign in as usual. `false` turns it off (everyone signs in); an email address signs in as that account. The System page shows a warning while it's on. |
| `HOST` | `127.0.0.1` | Address to listen on. Keep `127.0.0.1` behind a reverse proxy; `0.0.0.0` listens on all networks. |
| `PORT` | `5178` | Port to listen on. |
| `APP_URL` | `http://HOST:PORT` | Public address, used in email links and the HTTPS redirect. Example: `https://appforge.example.com`. |
| `TLS_CERT`, `TLS_KEY` | – | PEM certificate (full chain) and private key. When both are set AppForge serves HTTPS itself (TLS 1.2+), sends HSTS and marks cookies `Secure`. |
| `HTTP_REDIRECT_PORT` | – | With HTTPS on, also listen for plain HTTP on this port (e.g. `80`) and redirect to HTTPS. |
| `TRUST_PROXY` | `false` | Set `true` only when AppForge sits behind your own reverse proxy (nginx, Caddy, IIS). The visitor's address then comes from the **last** `X-Forwarded-For` entry and HTTPS from `X-Forwarded-Proto`. Without it those headers are ignored, so they can't be faked. |
| `ALLOW_INSECURE_HTTP` | `false` | Overrides the production HTTPS check. Not recommended: passwords and session cookies would cross the network unencrypted. |

## Data, backups and logs

| Setting | Default | What it does |
|---|---|---|
| `DB` | `source/appforge.db` | SQLite database file. For services, put it in the data folder: `data/appforge.db`. |
| `DATA_DIR` | `source/data` | Uploads, logs and backups live here unless set separately. |
| `BACKUP_DIR` | `DATA_DIR/backups` | Where backups are written. Prefer a different disk. |
| `BACKUP_HOUR` | `2` | Hour (server time, 0–23) of the daily automatic backup. `-1` turns automatic backups off. |
| `BACKUP_KEEP` | `14` | Automatic backups to keep. Manual and pre-restore backups are never deleted automatically. |
| `LOG_DIR` | `DATA_DIR/logs` | Daily JSON-lines log files `appforge-YYYY-MM-DD.log`. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `LOG_RETENTION_DAYS` | `14` | Older log files are deleted. |
| `LOG_REQUESTS` | `false` | `true` logs every request (otherwise only errors and requests slower than 2 s). |
| `LOG_CONSOLE` | `false` | `true` also prints info/debug log lines to the console (warnings and errors always are). |
| `AUDIT_RETENTION_DAYS` | `365` | Record history and the audit log are kept this long. |
| `LARGE_FORM_THRESHOLD` | `5000` | A form with more records than this is "large". Its records aren't sent to the browser with the app. Reports, totals, charts, KPIs, search, lookups and CSV export/import for it run on the server, page by page. Tested with 100,000 records: pages load in about 30 ms, filters, totals and charts take under 0.7 s, and search about 1 s. |

## Uploads (file and image fields)

| Setting | Default | What it does |
|---|---|---|
| `UPLOAD_MAX_MB` | `10` | Largest file a person can upload. Put a matching limit in your reverse proxy, e.g. nginx `client_max_body_size`. |
| `UPLOAD_KEEP_UNUSED_MS` | `86400000` (1 day) | Uploads that never got saved into a record are deleted after this long. |
| `UPLOAD_PURGE_INTERVAL_MS` | `3600000` (1 hour) | How often unused uploads are cleaned up. |

Files are stored in `DATA_DIR/uploads` under random names, and backups include them. A file's type is worked out from its contents, not its name. Images are shown in the page; every other file downloads as an attachment, with a sandboxing Content-Security-Policy.

## Notifications: push and SMS (#49)

| Setting | Default | What it does |
|---|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | generated into `DATA_DIR/vapid.json` | Web Push keys. The private key is **secret**. Changing the keys signs everyone out of push, and they must turn it on again. |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `SMS_FROM` | – | Twilio account, auth token (**secret**) and sending number. Without them, the Send SMS action only logs messages (admins: `GET /api/admin/sms`). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | – | Stripe secret key and webhook signing secret (**secrets**) for payments (#48). See `PAYMENTS.md`. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | – | Razorpay key and secrets (**secrets**) for payments. |
| `PAYMENTS_ALLOW_LIVE` | `false` | `true` allows live payment keys (real money). Test keys always work. |
| `AI_TIMEOUT_MS` | `300000` | How long the AI assistant, agents and AI steps wait for the local model. |
| `SMS_PER_HOUR` | `100` | Most SMS one app may send in an hour. |

Push works only over HTTPS (or on localhost). Push addresses must belong to a known browser push service (Google, Mozilla, Microsoft or Apple). `PUSH_ALLOW_ANY_HOST=true` lifts that, for local testing only.

## Sign-in: single sign-on, two-step sign-in, passkeys (#37)

| Setting | Default | What it does |
|---|---|---|
| `OIDC_ISSUER` | – | Your identity provider's issuer address, e.g. `https://accounts.google.com`, `https://login.microsoftonline.com/<tenant>/v2.0`, or an Okta / Keycloak realm. Turns on the "Sign in with …" button. |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | – | The OAuth client registered with the provider (the secret is **secret**). Redirect address to register: `APP_URL/api/sso/callback`. |
| `OIDC_NAME` | `single sign-on` | Name on the button, e.g. `Google` or `Company login`. |
| `OIDC_AUTO_CREATE` | `false` | `true` creates an account (role *user*, no apps) for people who sign in for the first time. Otherwise an admin adds them first, and they are matched by email. |
| `OIDC_ALLOWED_DOMAINS` | – | Comma-separated email domains allowed through single sign-on, e.g. `example.com`. |

- **Two-step sign-in** (authenticator app codes) and **passkeys** need no settings: each person turns them on in My account → Sign-in security.
- **Passkeys work only on the address in `APP_URL`,** and only over HTTPS or on localhost. If you change your domain, people have to add their passkeys again.
- **Lost phone:** admins can reset someone's two-step sign-in and passkeys from Users.

## Email

| Setting | Default | What it does |
|---|---|---|
| `SMTP_HOST` | – | Mail server. Without it emails are only written to the log. |
| `SMTP_PORT` | `587` | |
| `SMTP_SECURE` | `false` | `true` for implicit TLS (usually port 465). Port 587 upgrades with STARTTLS automatically. |
| `SMTP_USER`, `SMTP_PASS` | – | Mail account. **Secret**: keep in `config/local.json` or the service's environment file, never in source. |
| `MAIL_FROM` | `AppForge <no-reply@localhost>` | Sender shown on emails. |

## AI app generator

| Setting | Default | What it does |
|---|---|---|
| `AI_PROVIDER` | `ollama` | `ollama` (local model, nothing leaves the machine) or `anthropic` (Claude API). |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Ollama server. |
| `OLLAMA_MODEL` | best installed of `qwen3-4b-instruct`, `qwen2.5:3b` | Default local model (people can also pick any installed model in the generator). Install the recommended one with `deploy/ollama/install-model.ps1` / `.sh`. See [AI_SETUP.md](AI_SETUP.md). |
| `ANTHROPIC_API_KEY` | – | Needed for `AI_PROVIDER=anthropic`. **Secret.** |

## Scripts, webhooks and integrations

| Setting | Default | What it does |
|---|---|---|
| `SCRIPT_TIMEOUT_MS` | `1000` | CPU time limit for a before-save script. |
| `SCRIPT_ASYNC_TIMEOUT_MS` | `30000` | Time limit for an after-save script, including its HTTP calls. |
| `SECRETS_KEY` | file `DATA_DIR/secret.key` | 32 random bytes, base64. Encrypts connection secrets and OAuth tokens (#33). **Secret.** Keep a copy apart from the database backups, which don't include it. |
| `ALLOW_PRIVATE_WEBHOOKS` | `false` | `true` lets webhooks and scripts call private/internal addresses (localhost, 10.x, 192.168.x…). Off by default to prevent server-side request forgery. |

## Secrets checklist

- Never commit `config/local.json`, certificates or keys. `.gitignore` already excludes them.
- On Linux the service reads secrets from `/etc/appforge/appforge.env` (mode 600, root only).
- On Windows restrict `config\local.json` to administrators and the service account: `icacls config\local.json /inheritance:r /grant Administrators:F "NT AUTHORITY\LocalService:R"`.
