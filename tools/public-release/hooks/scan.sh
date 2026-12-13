#!/bin/bash
# The local gate before anything reaches a public commit or push: the personal-
# value scan (denylist.local + the private configuration) and an independent
# secret scan (secretlint) over exactly what would be published. Installed as
# the pre-commit and pre-push hooks by install.sh. Fails closed: without
# denylist.local it refuses, unless LIFEDECK_NO_DENYLIST=1 says this checkout
# has no owner's values to protect (a contributor's).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ref="${1:-worktree}"
if [[ ! -f "$here/denylist.local" && "${LIFEDECK_NO_DENYLIST:-}" != "1" ]]; then
  echo "✗ personal-value scan: tools/public-release/denylist.local is missing (set LIFEDECK_NO_DENYLIST=1 only in a checkout with no owner's values)" >&2
  exit 1
fi
out="$(mktemp -d "${TMPDIR:-/tmp}/lifedeck-scan.XXXXXX")"
trap 'rm -rf "$out"' EXIT
node "$here/release.js" export --out "$out" --ref "$ref" >/dev/null
node "$here/release.js" scan --out "$out" || { echo "✗ personal values found: see above (fix the source; placeholders in comments and fixtures)" >&2; exit 1; }
node "$here/release.js" secrets --out "$out" || { echo "✗ secretlint found a secret" >&2; exit 1; }
