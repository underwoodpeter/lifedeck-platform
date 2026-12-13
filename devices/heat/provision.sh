#!/usr/bin/env bash
# Makes an AWS IoT certificate for one heat zone, attaches it to the zone's
# thing and the device policy (both made by `cdk deploy TripdeckStack`), and
# writes the certificate, key, Amazon's root CA and the IoT endpoint into
# secrets.yaml for ESPHome. The private key exists only here (certs/,
# gitignored) and on the board.
#
#   ./provision.sh heat-living-room
#   ./provision.sh heat-crawlspace
set -euo pipefail
cd "$(dirname "$0")"
thing="${1:?usage: provision.sh <thing-name>}"
stack="${STACK:-TripdeckStack}"
key="${thing//-/_}"

aws iot describe-thing --thing-name "$thing" >/dev/null   # deployed?
policy=$(aws cloudformation describe-stacks --stack-name "$stack" \
  --query "Stacks[0].Outputs[?OutputKey=='HeatDevicePolicyName'].OutputValue" --output text)
[ -n "$policy" ] && [ "$policy" != "None" ] || { echo "No HeatDevicePolicyName output on $stack -- deploy it with \"heat\" in cdk/config.json"; exit 1; }

mkdir -p certs
[ -f secrets.yaml ] || { cp secrets.example.yaml secrets.yaml; echo "Made secrets.yaml -- fill in the Wi-Fi and passwords"; }

if [ -f "certs/$thing.crt" ]; then
  echo "certs/$thing.crt already exists -- delete it (and deactivate the old certificate in IoT Core) to make a new one"
else
  arn=$(aws iot create-keys-and-certificate --set-as-active \
    --certificate-pem-outfile "certs/$thing.crt" --private-key-outfile "certs/$thing.key" \
    --query certificateArn --output text)
  chmod 600 "certs/$thing.key"
  aws iot attach-policy --policy-name "$policy" --target "$arn"
  aws iot attach-thing-principal --thing-name "$thing" --principal "$arn"
  echo "$arn" > "certs/$thing.arn"
  echo "Certificate for $thing: $arn"
fi
[ -f certs/AmazonRootCA1.pem ] || curl -fsS -o certs/AmazonRootCA1.pem https://www.amazontrust.com/repository/AmazonRootCA1.pem

# A PEM file as a YAML block, replacing any earlier entry of the same name.
put_block() {
  python3 - "$1" "$2" <<'PY'
import re, sys
name, path = sys.argv[1], sys.argv[2]
s = open("secrets.yaml").read()
s = re.sub(rf"(?ms)^{re.escape(name)}:.*?(?=^\S|\Z)", "", s).rstrip() + "\n"
s += f"{name}: |\n" + "".join("  " + l for l in open(path).read().strip().splitlines(True)) + "\n"
open("secrets.yaml", "w").write(s)
PY
}
endpoint=$(aws iot describe-endpoint --endpoint-type iot:Data-ATS --query endpointAddress --output text)
grep -q '^iot_endpoint:' secrets.yaml || echo "iot_endpoint: \"$endpoint\"" >> secrets.yaml
put_block aws_root_ca certs/AmazonRootCA1.pem
put_block "${key}_cert" "certs/$thing.crt"
put_block "${key}_key" "certs/$thing.key"
chmod 600 secrets.yaml
echo "secrets.yaml has ${key}_cert / ${key}_key. Next: esphome run $thing.yaml"
