#!/bin/bash
# Installs the scan as this checkout's pre-commit and pre-push hooks.
set -euo pipefail
repo="$(git rev-parse --show-toplevel)"
hooks="$(git -C "$repo" rev-parse --git-path hooks)"; mkdir -p "$hooks"
cat > "$hooks/pre-commit" <<HOOK
#!/bin/bash
# What is staged -- new files too -- scanned as it would be published.
exec "$repo/tools/public-release/hooks/scan.sh" "\$(git write-tree)"
HOOK
cat > "$hooks/pre-push" <<HOOK
#!/bin/bash
# Each pushed commit is scanned as it would be published.
while read -r _ local_sha _ _; do
  [[ "\$local_sha" =~ ^0+$ ]] && continue
  "$repo/tools/public-release/hooks/scan.sh" "\$local_sha" || exit 1
done
HOOK
chmod +x "$hooks/pre-commit" "$hooks/pre-push"
echo "installed: $hooks/pre-commit, $hooks/pre-push"
