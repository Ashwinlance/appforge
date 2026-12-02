# AppForge – installation guide

This guide takes you from a fresh machine to a running, secured AppForge. More detail on any step: [documentation/DEPLOYMENT.md](documentation/DEPLOYMENT.md) and [documentation/CONFIGURATION.md](documentation/CONFIGURATION.md).

## 1. What you need

| | |
|---|---|
| Operating system | Windows 10/11 or Server 2019+, or Linux (any systemd distribution). macOS works for testing. |
| Node.js | **22.13 or newer** (AppForge uses Node's built-in SQLite). Tested on Node 24. |
| Disk | About 200 MB for the program, plus your data and backups (14 daily backups are kept). |
| Memory | 512 MB for AppForge. The optional local AI model needs about 4 GB more (a GPU with 4 GB or more helps a lot). |
| For a public server | A domain name and HTTPS: a certificate (for example Let's Encrypt), or a reverse proxy such as nginx, Caddy or IIS. |
| Optional | An SMTP account (email); Ollama (AI features); Stripe/Razorpay (payments); Twilio (SMS). |

## 2. Get the program

**From the release package:** unzip `release/appforge-1.0.0.zip`, then check it:

```bash
sha256sum -c appforge-1.0.0.zip.sha256
```

On Windows: `Get-FileHash appforge-1.0.0.zip -Algorithm SHA256`, then compare with the `.sha256` file.

**From the project folder:** use `source/` as it is.

Then install the dependencies inside `source/` (needs internet once):

```bash
cd source
npm ci --omit=dev
```

## 3. Configure

```bash
cp config/local.example.json config/local.json
```

On Windows use `copy` instead of `cp`. Edit `config/local.json` for at least:

- `APP_URL`: the address people will use, for example `https://apps.example.com`.
- `HOST` and `PORT`: keep `127.0.0.1:5178` behind a reverse proxy.
- `SMTP_*` and `MAIL_FROM`: for password resets and notification emails. Without them, emails are only logged.
- `SECRETS_KEY`: a long random value. It encrypts connector tokens and 2FA secrets; keep a copy somewhere safe. Generate one with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`.

`config/local.json` holds passwords and keys. It is excluded from git; keep it readable only by the account that runs AppForge.

## 4. First start

```bash
npm start
```

1. Open `http://127.0.0.1:5178` on that machine.
2. Create the **admin account** (the first person to open it becomes admin, so do this straight away).
3. As admin, open **System**: it lists anything still to fix (HTTPS, email, production mode…).

After that first account exists, opening AppForge **on this computer** goes straight into the app as that admin, with no sign-in page (automatic sign-in for a local setup).
- Other devices still sign in.
- Automatic sign-in is off in production (`NODE_ENV=production`) and behind a proxy.
- To require sign-in on this computer too (for example, if it is shared), set `AUTO_LOGIN=false`. Details: [CONFIGURATION.md](documentation/CONFIGURATION.md).

### Desktop shortcut (optional, for use on this computer)

A shortcut with the AppForge icon starts AppForge in the background if it isn't running, then opens it in your browser. Clicking it again just opens the browser.

**Windows:**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File deploy\windows\create-desktop-shortcut.ps1 -WithStop
```

- This adds **AppForge** to the Desktop and the Start menu, and **Stop AppForge** to the Start menu.
- AppForge's output goes to `data\logs\launcher.log`. If it can't start (no Node.js, components not installed, port taken), a message says why.
- To remove the shortcuts, run the same command with `-Remove` in place of `-WithStop`.

**Linux** (GNOME, KDE, Xfce, Cinnamon, MATE):

```bash
bash deploy/linux/install-desktop-launcher.sh
```

- This adds **AppForge** to the application menu and the Desktop. Right-click it for **Stop AppForge**.
- If GNOME shows it as untrusted, right-click it → **Allow Launching**.
- `--remove` removes it.

Both launchers use the same settings as `npm start` (`config/local.json`). If you later install AppForge as a service (step 6), the shortcut finds it running and just opens the browser.

## 5. HTTPS

Choose one:

**A. Reverse proxy (recommended).**
- Settings: `HOST=127.0.0.1`, `TRUST_PROXY=true`, `APP_URL=https://your.domain`.
- Point the proxy at `http://127.0.0.1:5178`.
- Examples: `source/deploy/nginx/appforge.conf`, or for Caddy:

```
apps.example.com {
    reverse_proxy 127.0.0.1:5178
}
```

**B. AppForge serves HTTPS itself.**
- Set `TLS_CERT` and `TLS_KEY` (PEM files) and `PORT=443`.
- Optionally set `HTTP_REDIRECT_PORT=80` to redirect plain HTTP.

Then set `NODE_ENV=production`. AppForge then refuses to start on a public address without HTTPS, so passwords can't travel unencrypted by mistake.

## 6. Run it as a service

**Windows.** From an elevated PowerShell in `source\`:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1 -WhatIf
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
```

- The first command only shows what will happen; the second installs.
- It runs AppForge at start-up as the low-privilege `LocalService` account and restarts it if it stops.
- It needs the database inside the `data` folder (`DB=data/appforge.db`, as in the example settings). If your database is still at `source/appforge.db`, stop AppForge, move the file and its `-wal`/`-shm` files into `data/`, and rename it `appforge.db`.
- To remove the service: `deploy\windows\uninstall-service.ps1`.

**Linux:**

```bash
sudo bash deploy/linux/install.sh
sudo nano /etc/appforge/appforge.env
sudo systemctl restart appforge
journalctl -u appforge -f
```

In `appforge.env` set `APP_URL`, SMTP and the rest.

**Check it's running:** open `http://127.0.0.1:5178/health`. It should say `"status":"ok"`.

## 7. Backups

- A backup is made **every day at 02:00**, and the newest 14 are kept (`BACKUP_HOUR`, `BACKUP_KEEP`). They go in `data/backups`.
- **Copy that folder to another disk or machine regularly.**
- **System → Back up now** makes one on demand.
- **Restore** first takes a safety backup of the current state.
- Keep a copy of `SECRETS_KEY` (or `data/secret.key`) with your backups: without it, saved connector tokens and 2FA secrets can't be read.

## 8. Optional features

| Feature | How |
|---|---|
| **AI** (app generator, assistant, agents) | Install [Ollama](https://ollama.com), then run `source/deploy/ollama/install-model.ps1` (Windows) or `install-model.sh` (Linux/macOS). It picks a model that suits your GPU. Details: [AI_SETUP.md](documentation/AI_SETUP.md). |
| **Email** | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`. Test from the **Email** page. |
| **Payments** | Stripe/Razorpay keys and webhook secrets: [PAYMENTS.md](documentation/PAYMENTS.md) |
| **SMS** | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `SMS_FROM` |
| **Single sign-on** | Your identity provider's OIDC settings: [CONFIGURATION.md](documentation/CONFIGURATION.md) |
| **Phone app** | Build it from `source/mobile`: [MOBILE.md](documentation/MOBILE.md) |
| **Outside AI assistants (MCP)** | [MCP.md](documentation/MCP.md) |

## 9. Before going live – checklist

- [ ] HTTPS works, and `NODE_ENV=production` is set
- [ ] The **System** page shows no warnings
- [ ] `SECRETS_KEY` is set and saved somewhere safe
- [ ] Email works (send a test from **Email**)
- [ ] Two-step sign-in is on for every admin (**My account → Security**)
- [ ] Backups are copied off the machine, and one restore has been tried
- [ ] Unused API keys are revoked

## 10. Upgrading

1. Make a backup (**System → Back up now**) and copy `data/` and `config/local.json` somewhere safe.
2. Stop AppForge, replace the program files (keep `data/` and `config/local.json`), run `npm ci --omit=dev`, then start it again.
3. Open **System** and check the version and that everything is normal. Database changes are applied automatically on start.

## 11. Troubleshooting

| Problem | What to do |
|---|---|
| "Refusing to start: NODE_ENV=production … without HTTPS" | Set up HTTPS (step 5), or set `HOST=127.0.0.1` behind a proxy with `TRUST_PROXY=true`. |
| Port already in use | Another program uses 5178: change `PORT`. |
| Can't sign in: "Too many attempts" | 10 wrong passwords lock that sign-in for 15 minutes. An admin can reset the password under **Users**. |
| Emails don't arrive | **Email** page: the queue and its errors. Check the SMTP settings. |
| AI says the model isn't running | Start the Ollama app; check `http://127.0.0.1:11434`. See AI_SETUP.md. |
| Something else | **System → Recent log entries**, or `data/logs/`. Then `/health`. |
