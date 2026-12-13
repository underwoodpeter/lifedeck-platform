#!/usr/bin/env bash
# Adds a Midea mini-split (a SLWF-01Pro dongle) end to end, short of the
# parts that need hands: its certificate for the Mini's relay, its relay
# password, its ESPHome file (minisplit-common.yaml does the rest), and the
# relay config. Safe to re-run -- each step skips what's already there.
#
#   ./add-minisplit.sh heat-bedroom Bedroom
#
# Before: its zone in cdk/config.json ("minisplit": true, "boiler": <zone>)
# and `cdk deploy TripdeckStack`, which makes the IoT thing.
# After (it prints these): restart the relay, add the dongle's MAC to the
# exceptions network's allowlist on the router, flash it once over USB-C.
set -euo pipefail
cd "$(dirname "$0")"
thing="${1:?usage: add-minisplit.sh heat-<room> <Label>}"
label="${2:?usage: add-minisplit.sh heat-<room> <Label>}"
key="${thing//-/_}"
config="$(cd ../.. && pwd)/cdk/config.json"
LABEL="com.$(id -un).heat-bridge"

# 1. Its zone, as a mini-split.
python3 - "$config" "$thing" <<'PY' || exit 1
import json, sys
z = next((z for z in json.load(open(sys.argv[1])).get("heat", {}).get("zones", []) if z["id"] == sys.argv[2]), None)
if not z or not z.get("minisplit"):
    print(f'''{"No zone" if not z else "Zone isn't a mini-split"} "{sys.argv[2]}" in {sys.argv[1]}. Add to "heat"."zones":
  {{"id":"{sys.argv[2]}","label":"<Room>","title":"<Room> mini-split","minisplit":true,"minF":63,"maxF":86,"warnF":45,"urgentF":40,"boiler":<its oil-heat zone>}}
  (no "boiler" for a unit on no oil-heat zone, like the gym: it gets a card of its own)
then: cd cdk && cdk deploy TripdeckStack, and run this again.''', file=sys.stderr)
    sys.exit(1)
PY
aws iot describe-thing --thing-name "$thing" >/dev/null 2>&1 || { echo "No IoT thing $thing yet -- cdk deploy TripdeckStack first" >&2; exit 1; }

# 2. Its certificate (the relay connects to IoT Core as this thing).
./provision.sh "$thing" >/dev/null && echo "✓ certificate  certs/$thing.crt"

# 3. Its password on the relay (made once, never printed).
if grep -q "^${key}_bridge_password:" secrets.yaml; then
  echo "✓ password     ${key}_bridge_password (already in secrets.yaml)"
else
  printf '%s_bridge_password: "%s"\n' "$key" "$(openssl rand -hex 16)" >> secrets.yaml
  chmod 600 secrets.yaml
  echo "✓ password     ${key}_bridge_password added to secrets.yaml"
fi

# 4. Its ESPHome file.
if [ -f "$thing.yaml" ]; then
  echo "✓ firmware     $thing.yaml (already there)"
else
  cat > "$thing.yaml" <<YAML
# $label mini-split. Everything else: minisplit-common.yaml.
substitutions:
  device: $thing
  label: $label

packages:
  common: !include minisplit-common.yaml

mqtt:
  password: !secret ${key}_bridge_password
YAML
  echo "✓ firmware     $thing.yaml written"
fi

# 5. The relay's config (reads the mini-split zones from cdk/config.json).
bridge/install.sh >/dev/null && echo "✓ relay config ~/Library/heat-bridge"
if sudo -n /bin/launchctl kickstart -k "system/$LABEL" 2>/dev/null; then
  echo "✓ relay        restarted"
  restart=""
else
  restart="sudo launchctl kickstart -k system/$LABEL   # restart the relay with $thing in it"
fi

cat <<NEXT

Left to do by hand:
${restart:+  $restart
}  Router: add the dongle's MAC to the exceptions network's allowlist (esptool prints it while flashing).
  Flash once: USB-C into the Mini, holding FLSH while plugging in:
    esphome run $thing.yaml --device /dev/cu.usbserial-<n>
  (back up its stock firmware first -- see README). Later updates go over Wi-Fi: esphome run $thing.yaml
  Plug it into the indoor unit's USB port; it shows in its zone's card on the Heat tab.
NEXT
