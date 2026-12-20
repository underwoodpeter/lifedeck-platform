#!/bin/bash
# Fetches jsPDF 2.5.1 (the version the shared app loads from cdnjs) for the competition
# build, which serves it from its own origin. The file is not committed (it carries its
# contributors' addresses, which the privacy scan rightly flags); its SHA-256 is, in
# app/src/demo/competition/vendor/SOURCES.json, and this refuses any other file.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VENDOR="$ROOT/app/src/demo/competition/vendor"
WANT="$(node -e 'console.log(require(process.argv[1]).jspdf.sha256)' "$VENDOR/SOURCES.json")"
TMP="$(mktemp -d)"
( cd "$TMP" && npm pack -q jspdf@2.5.1 > /dev/null && tar -xzf jspdf-2.5.1.tgz package/dist/jspdf.umd.min.js )
GOT="$(shasum -a 256 "$TMP/package/dist/jspdf.umd.min.js" | cut -d' ' -f1)"
[ "$GOT" = "$WANT" ] || { echo "jspdf.umd.min.js from npm is $GOT, not the pinned $WANT: refusing" >&2; exit 1; }
cp "$TMP/package/dist/jspdf.umd.min.js" "$VENDOR/jspdf.umd.min.js"
echo "jsPDF 2.5.1 in place ($GOT)"
