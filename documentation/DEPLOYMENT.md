# AppForge – deploying to a server

AppForge is one Node.js process with an SQLite database. It needs no separate database server.

## Requirements

- Node.js **22.13 or newer** (uses the built-in `node:sqlite`). Tested on Node 24.
- About 200 MB disk for the program, plus your data and backups.
- For HTTPS: a certificate for your domain (e.g. Let's Encrypt), or a reverse proxy that handles it.
- Optional: an SMTP account for email; [Ollama](https://ollama.com) for the local AI app generator.

## 1. Install

```bash
cd source
npm ci --omit=dev
cp config/local.example.json config/local.json      # then edit it (see CONFIGURATION.md)
npm start                                           # first run: open the URL and create the admin account
```

Before going live, open **System** (admins) and clear the warnings it lists.

## 2. Choose how HTTPS is handled

**A. Reverse proxy (recommended).** nginx, Caddy or IIS terminates HTTPS and forwards to AppForge on `127.0.0.1:5178`.
Set `HOST=127.0.0.1`, `TRUST_PROXY=true` and `APP_URL=https://your.domain`. An nginx example is in `source/deploy/nginx/appforge.conf`. The proxy must *append* the visitor's address to `X-Forwarded-For`, which nginx's `$proxy_add_x_forwarded_for` does.

Caddy equivalent (automatic certificates):
```
appforge.example.com {
    reverse_proxy 127.0.0.1:5178
}
```

**B. AppForge serves HTTPS itself.** Set `TLS_CERT` and `TLS_KEY` (PEM files), `PORT=443` and optionally `HTTP_REDIRECT_PORT=80`. Ports below 1024 need extra rights on Linux (`setcap cap_net_bind_service=+ep $(which node)`), so option A is simpler there.

With `NODE_ENV=production` AppForge **refuses to start** on a public address without HTTPS, so passwords can't be sent in clear text by mistake.

## 3. Run it as a service

### Windows

From an elevated PowerShell in the AppForge `source` folder:

```powershell
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1 -WhatIf   # shows what it will do
powershell -ExecutionPolicy Bypass -File deploy\windows\install-service.ps1
```

This registers a startup **Scheduled Task** named `AppForge`. It runs `node server.js` as the low-privilege `LocalService` account and restarts every minute if it stops. The account may write only to the data folder, so put the database there first: `"DB": "data/appforge.db"`. Remove it with `deploy\windows\uninstall-service.ps1`. Your data is kept.

Check it: `Get-ScheduledTask AppForge`, then open `http://127.0.0.1:5178/health`.

### Linux (systemd)

```bash
sudo bash deploy/linux/install.sh
sudo nano /etc/appforge/appforge.env     # APP_URL, SMTP…, then:
sudo systemctl restart appforge
journalctl -u appforge -f
```

Program files go to `/opt/appforge` (read-only for the service) and data to `/var/lib/appforge`. The unit (`deploy/linux/appforge.service`) runs as the unprivileged `appforge` user with systemd sandboxing: no privilege escalation, read-only system, private /tmp. Re-running `install.sh` upgrades the program and keeps the data.

## 4. Firewall

Open only 443 (and 80 for the redirect). Port 5178 should not be reachable from outside when you use a proxy. Ollama (11434) must stay local.

## 5. Backups and restore

- Automatic backup every night (`BACKUP_HOUR`), newest `BACKUP_KEEP` kept, in `BACKUP_DIR`. Each backup is a folder with a consistent database copy, the uploads, and a SHA-256 manifest.
- Admins can create, restore and delete backups on the **System** page. A restore checks the checksums first and makes a "pre-restore" backup of the current data.
- **Copy backups off the machine** (another disk, a NAS or cloud storage). A backup on the same disk doesn't protect against disk failure.
- Manual restore when the server won't start: stop AppForge, copy `appforge.db` from a backup folder over the `DB` file (delete any `-wal`/`-shm` files next to it), copy its `uploads` folder into `DATA_DIR`, start AppForge.

## 6. Upgrading

1. Make a backup (System → Create backup).
2. Stop the service. Replace the program files, keeping `config/local.json` and your data folder.
3. `npm ci --omit=dev`, then start the service. Database changes are applied automatically at startup.
4. Check `/health` and the System page.

## 7. Monitoring

- `GET /health`: public. Returns `200` with `"status":"ok"`, or `"degraded"` when email failed in the last hour or the scheduler stalled. Returns `503` with `"down"` when the database can't be read. The `checks` field says which part failed. Point your uptime monitor at it.
- System page: uptime, memory, request counts, error rate, recent log entries and warnings.
- Log files: `LOG_DIR/appforge-YYYY-MM-DD.log` (JSON lines).

## Go-live checklist

- [ ] `NODE_ENV=production`, HTTPS working, `APP_URL` set
- [ ] `HOST=127.0.0.1` behind a proxy (with `TRUST_PROXY=true`), or TLS configured in AppForge
- [ ] Secrets only in `config/local.json` / the service environment file, with restricted permissions
- [ ] SMTP set and a test email received
- [ ] Backups run, and are copied off the machine
- [ ] Firewall: only 80/443 open
- [ ] System page shows no warnings
