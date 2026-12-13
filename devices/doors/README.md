# Doors

One ESP32 door controller per door: a relay pulses a hard-wired electric
strike in the door frame (no batteries; keep a hidden key for power cuts).
LifeDeck shows each door under Homeowner → 🏠 Home with a two-tap Open,
online/offline, and recent activity; an offline door raises an Inbox item
and a notification (cdk/lambda/doors.js).

**Optional, and advanced.** A door board opens a real lock, so it isn't part
of a normal install, and nothing door-related is created unless `heat.doors`
is set in `cdk/config.json`. Read the README's *Optional: home features*
first: only the owner can open, opens are never retained or replayed, every
open is logged, and you keep a mechanical way in.

## Protocol (the board's firmware)

| Topic | Direction | Payload |
|---|---|---|
| `access/<id>/command` | LifeDeck → board | `{"command":"OPEN","request_id":"…","duration_ms":1000}` (never retained) |
| `access/<id>/event` | board → LifeDeck | `{"request_id":"…","result":"relay_closed"}` |
| `access/<id>/heartbeat` | board → LifeDeck, every 60 s | `{"status":"online","rssi":-60,"uptime_s":123,"reset_reason":"…","firmware":"…"}` |

The board de-dupes by `request_id`, so a retried command never fires twice.
It has no lock sensor: LifeDeck knows opens and online/offline, not
"locked".

## Adding a door

1. Add it to `cdk/config.json` under `"heat"."doors"`:
   `{ "id": "door-front", "label": "Front door" }` (`pulseMs` to hold the
   strike longer; `existingThing: true` for a board already provisioned by
   another stack). `cdk deploy TripdeckStack` makes the IoT thing, the
   rule that listens to it, and lets the API open it.
2. Make its certificate (the key stays on the Mac and the board):

   ```bash
   arn=$(aws iot create-keys-and-certificate --set-as-active \
     --certificate-pem-outfile door-front.crt --private-key-outfile door-front.key \
     --query certificateArn --output text)
   aws iot attach-policy --policy-name "$(aws cloudformation describe-stacks --stack-name TripdeckStack \
     --query "Stacks[0].Outputs[?OutputKey=='DoorDevicePolicyName'].OutputValue" --output text)" --target "$arn"
   aws iot attach-thing-principal --thing-name door-front --principal "$arn"
   ```

3. Flash the door controller firmware with `DEVICE_ID` = the id (it must
   also be the MQTT client id), the certificate, key, Amazon root CA and
   the endpoint from `aws iot describe-endpoint --endpoint-type iot:Data-ATS`.
4. Test: Open in LifeDeck; the strike buzzes and the row shows ✓.

## Wiring

12/24V supply → strike, switched through the relay's COM/NO; the ESP32 on
its own USB supply (or a buck converter from the strike supply). A
fail-secure strike stays locked when the power is out -- that's what the
hidden key is for.
