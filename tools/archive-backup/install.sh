#!/bin/zsh
# Installs the daily extraction-archive backup on this Mac (rerun after editing archive_backup.py).
# Needs ~/Library/Application Support/archive-backup/config.json (from config.example.json) and the
# archive uploader's access key in the AWS profile it names (RUNBOOK.md -> Mail agent extraction archive).
set -e
here=${0:A:h}
dest="$HOME/Library/Application Support/archive-backup"
logs="$HOME/Library/Logs/archive-backup"
label=lifedeck.archive-backup
mkdir -p "$dest" "$logs"
chmod 700 "$dest"
cp "$here/archive_backup.py" "$dest/"
[[ -f "$dest/config.json" ]] || { echo "first: cp $here/config.example.json \"$dest/config.json\" and fill it in"; exit 1; }
py=$(command -v python3)
cat > "$HOME/Library/LaunchAgents/$label.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>$label</string>
	<key>ProgramArguments</key>
	<array><string>$py</string><string>$dest/archive_backup.py</string><string>backup</string></array>
	<key>EnvironmentVariables</key>
	<dict><key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
	<key>StartCalendarInterval</key>
	<dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
	<key>StandardOutPath</key><string>$logs/stdout.log</string>
	<key>StandardErrorPath</key><string>$logs/stderr.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$label.plist"
echo "installed; runs daily at 03:30 (or on wake) -- log: $logs/stdout.log"
