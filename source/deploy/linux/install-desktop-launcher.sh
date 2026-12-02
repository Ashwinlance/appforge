#!/usr/bin/env bash
# Adds an "AppForge" launcher to your application menu and Desktop (Linux, freedesktop.org desktops: GNOME, KDE,
# Xfce, Cinnamon, MATE…). It runs appforge-launch.sh: starts AppForge if needed and opens it in the browser.
#   bash deploy/linux/install-desktop-launcher.sh            install for the current user (no sudo)
#   bash deploy/linux/install-desktop-launcher.sh --remove   remove it again
set -eu
SOURCE="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../.." && pwd)"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
DESKTOP="$( (command -v xdg-user-dir >/dev/null && xdg-user-dir DESKTOP) || echo "$HOME/Desktop")"
if [ "${1:-}" = "--remove" ]; then
  rm -f "$APPS/appforge.desktop" "$DESKTOP/appforge.desktop"; echo "Removed the AppForge launcher."; exit 0
fi
case "$SOURCE" in *$'\n'*|*'"'*|*'@'*) echo "The AppForge folder path contains characters a launcher can't use: $SOURCE" >&2; exit 1 ;; esac
chmod +x "$SOURCE/deploy/linux/appforge-launch.sh"
mkdir -p "$APPS"
# @SOURCE@ → this folder (paths with spaces are fine: Exec is quoted)
sed "s|@SOURCE@|$SOURCE|g" "$SOURCE/deploy/linux/appforge.desktop.in" >"$APPS/appforge.desktop"
chmod +x "$APPS/appforge.desktop"
command -v desktop-file-validate >/dev/null && desktop-file-validate "$APPS/appforge.desktop"
command -v update-desktop-database >/dev/null && update-desktop-database "$APPS" >/dev/null 2>&1 || true
echo "Added to the application menu: $APPS/appforge.desktop"
if [ -d "$DESKTOP" ]; then
  cp "$APPS/appforge.desktop" "$DESKTOP/appforge.desktop"; chmod +x "$DESKTOP/appforge.desktop"
  # GNOME (and Nautilus-based desktops) only run Desktop launchers marked as trusted
  command -v gio >/dev/null && gio set "$DESKTOP/appforge.desktop" metadata::trusted true 2>/dev/null || true
  echo "Added to the Desktop: $DESKTOP/appforge.desktop (if it shows as untrusted, right-click it → Allow Launching)"
fi
