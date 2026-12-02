#!/usr/bin/env bash
# Starts AppForge (if it isn't already running) and opens it in the default browser. Used by the desktop launcher.
#   appforge-launch.sh            start if needed, then open the browser
#   appforge-launch.sh --stop     stop an AppForge started by this script (not the systemd service)
#   appforge-launch.sh --no-browser
# Settings: config/local.json and environment variables, exactly as for "npm start". Output: data/logs/launcher.log
set -u
SOURCE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
cd "$SOURCE" || exit 1

notify() {   # a desktop message when there is no terminal, otherwise the terminal
  if [ -t 1 ]; then echo "AppForge: $1"; return; fi
  if command -v notify-send >/dev/null 2>&1; then notify-send -i "$SOURCE/public/icons/appforge-256.png" AppForge "$1"
  elif command -v zenity >/dev/null 2>&1; then zenity --info --title=AppForge --text="$1" 2>/dev/null
  else echo "AppForge: $1" >&2; fi
}
command -v node >/dev/null 2>&1 || { notify "Node.js was not found. Install Node.js 22.13 or newer (https://nodejs.org)."; exit 1; }

# the same settings the server uses: environment > config/local.json > defaults
setting() {
  local v="${!1:-}"
  if [ -z "$v" ] && [ -f "${APPFORGE_CONFIG:-config/local.json}" ]; then
    v="$(node -e 'try{const c=require(require("path").resolve(process.argv[1]));const v=c[process.argv[2]];if(v!==undefined&&v!==null&&v!=="")process.stdout.write(String(v))}catch{}' "${APPFORGE_CONFIG:-config/local.json}" "$1")"
  fi
  echo "${v:-$2}"
}
PORT="$(setting PORT 5178)"
SCHEME=http; [ -n "$(setting TLS_CERT '')" ] && [ -n "$(setting TLS_KEY '')" ] && SCHEME=https
LOCAL="$SCHEME://127.0.0.1:$PORT"
DATA_DIR="$(setting DATA_DIR "$SOURCE/data")"; case "$DATA_DIR" in /*) ;; *) DATA_DIR="$SOURCE/$DATA_DIR" ;; esac
PIDFILE="$DATA_DIR/launcher.pid"; LOGDIR="$DATA_DIR/logs"

up() { curl -ks --max-time 3 "$LOCAL/health" 2>/dev/null | grep -q '"checks"'; }
ours() { [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; }

if [ "${1:-}" = "--stop" ]; then
  if ours; then kill "$(cat "$PIDFILE")"; rm -f "$PIDFILE"; notify "AppForge has stopped."
  else rm -f "$PIDFILE"; notify "AppForge was not started by this launcher, or has already stopped."; fi
  exit 0
fi

if ! up; then
  [ -d node_modules ] || { notify "AppForge's components are not installed yet: run 'npm ci --omit=dev' in $SOURCE"; exit 1; }
  if (command -v ss >/dev/null 2>&1 && ss -ltn "( sport = :$PORT )" 2>/dev/null | grep -q LISTEN); then
    notify "Port $PORT is used by another program, so AppForge can't start. Change PORT in config/local.json."; exit 1
  fi
  mkdir -p "$LOGDIR"
  nohup node server.js >>"$LOGDIR/launcher.log" 2>>"$LOGDIR/launcher-errors.log" </dev/null &   # detached from this script
  echo $! >"$PIDFILE"
  for _ in $(seq 1 112); do
    up && break
    if ! ours; then notify "AppForge could not start: $(tail -n 3 "$LOGDIR/launcher-errors.log" 2>/dev/null) – see $LOGDIR"; rm -f "$PIDFILE"; exit 1; fi
    sleep 0.4
  done
  up || { notify "AppForge did not answer in time – see $LOGDIR"; exit 1; }
fi
[ "${1:-}" = "--no-browser" ] || { xdg-open "$LOCAL/" >/dev/null 2>&1 || open "$LOCAL/" >/dev/null 2>&1 || notify "AppForge is running at $LOCAL/"; } &
exit 0
