#!/bin/bash
# Installs/updates the panel power poller as a per-user LaunchAgent on the
# always-on Mac. Re-run after editing power_poll.py or config.json.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/Library/Application Support/power-poll"
LABEL="com.$(id -un).power-poll"
mkdir -p "$DEST"
cp "$HERE/power_poll.py" "$HERE/config.json" "$DEST/"
sed "s|__LABEL__|$LABEL|g; s|__HOME__|$HOME|g" "$HERE/power-poll.plist" > "$HOME/Library/LaunchAgents/$LABEL.plist"
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$LABEL.plist"
echo "Installed. Errors: ~/Library/Logs/power-poll.log"
