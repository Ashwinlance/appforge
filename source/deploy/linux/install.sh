#!/usr/bin/env bash
# Installs AppForge as a systemd service on Linux. Run as root from the AppForge folder:
#   sudo bash deploy/linux/install.sh
# Program → /opt/appforge (owned by root), data → /var/lib/appforge (owned by the "appforge" user),
# settings → /etc/appforge/appforge.env (root-only). Re-running it upgrades the program files and keeps the data.
set -euo pipefail
SRC="$(cd "$(dirname "$0")/../.." && pwd)"
[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)." >&2; exit 1; }
command -v node >/dev/null || { echo "Install Node.js 22.13 or newer first." >&2; exit 1; }
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' || { echo "Node.js 22.13 or newer is required." >&2; exit 1; }

id appforge >/dev/null 2>&1 || useradd --system --home /var/lib/appforge --shell /usr/sbin/nologin appforge
install -d -o root -g root -m 0755 /opt/appforge
install -d -o appforge -g appforge -m 0700 /var/lib/appforge
install -d -o root -g root -m 0700 /etc/appforge

# Program files (no local database, data or secrets).
tar -C "$SRC" --exclude=./node_modules --exclude=./data --exclude='./*.db*' --exclude=./config/local.json --exclude='./config/*.pem' --exclude='./config/*.key' -cf - . | tar -C /opt/appforge -xf -
chown -R root:root /opt/appforge
(cd /opt/appforge && npm ci --omit=dev --no-audit --no-fund)

if [ ! -f /etc/appforge/appforge.env ]; then
  cat > /etc/appforge/appforge.env <<'EOF'
# AppForge settings (see documentation/CONFIGURATION.md). Readable by root only.
# Public address used in email links:
APP_URL=https://appforge.example.com
# Behind nginx/Caddy on this machine:
TRUST_PROXY=true
# SMTP_HOST=
# SMTP_PORT=587
# SMTP_USER=
# SMTP_PASS=
# MAIL_FROM=AppForge <noreply@example.com>
EOF
  chmod 0600 /etc/appforge/appforge.env
  echo "Created /etc/appforge/appforge.env – edit it, then: systemctl restart appforge"
fi

install -m 0644 "$SRC/deploy/linux/appforge.service" /etc/systemd/system/appforge.service
systemctl daemon-reload
systemctl enable --now appforge
systemctl --no-pager status appforge || true
echo "AppForge listens on 127.0.0.1:5178. Put an HTTPS proxy in front (example: deploy/nginx/appforge.conf)."
