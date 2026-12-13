# Heat zones

One ESP32 per heating zone runs that zone's thermostat (ESPHome) and reports
to LifeDeck through AWS IoT Core. The existing two-wire mechanical thermostat
stays: the board's relay is wired **in parallel** with it, so either one
calls for heat. Set the mechanical thermostat low (about 50°F for a room,
40°F for a crawlspace) and it becomes the backup if the board, Wi-Fi or AWS
fail.

```
outlet ── USB 5V ──▶ ESP32 ── relay (COM, NO) ──┐
                       └── SHT31 probe          │  parallel with the
thermostat wire A ──┬── mechanical thermostat ──┬── wire B
                    └────── relay COM / NO ─────┘
```

## Parts (per zone)

- ESP32 dev board (ESP32-WROOM-32), USB powered
- 1-channel 5V relay module with optocoupler, jumper on **HIGH** trigger
- SHT31 probe (temperature + humidity, I2C)
- Box (sealed IP65 with cable glands for a crawlspace), USB charger and cable
- Wago 221 connectors for the thermostat taps and the probe wires

## Wiring

| From | To |
|---|---|
| ESP32 5V (VIN) | relay VCC |
| ESP32 GND | relay GND, probe GND (black) |
| ESP32 GPIO26 | relay IN |
| ESP32 3V3 | probe VCC (red) |
| ESP32 GPIO21 | probe SDA (green on the FS400-SHT31; other probes vary, check the label) |
| ESP32 GPIO22 | probe SCL (yellow on the FS400-SHT31; other probes vary) |
| relay COM, NO | the two thermostat wires (either way round; 24VAC) |

Turn the boiler's power off before tapping the thermostat wires. Keep the
probe outside the box, at thermostat height, away from the radiator.

## Setup

1. Add `"heat"` to `cdk/config.json` (shape in `config.example.json`) and
   `cdk deploy TripdeckStack` -- makes the IoT things, the device policy,
   the rule and the heat table.
2. `cp secrets.example.yaml secrets.yaml` and fill in the Wi-Fi and passwords.
3. `./provision.sh heat-living-room` and `./provision.sh heat-crawlspace` --
   one certificate each, written into `secrets.yaml` (gitignored; the keys
   never leave this folder and the board).
4. Plug the board into the Mac by USB: `esphome run heat-living-room.yaml`.
   Later updates go over Wi-Fi.
5. Test: turn the setpoint up in LifeDeck (Homeowner → 🌡 Heat); the relay
   clicks and the zone calls for heat exactly as if the dial were turned up.

## How it behaves

- Thermostat on the board: about 0.7°F under the setpoint to start, 0.5°F
  over to stop, at least 5 minutes on and 5 off (no short cycling).
- No Wi-Fi or cloud: keeps its last setpoint (kept in flash across power cuts).
- No good reading for 3 minutes: the relay opens; the mechanical thermostat
  takes over.
- Reports every 30 s; LifeDeck keeps a reading a minute for 35 days and
  sends Inbox items and a notification on a freeze, a dropped-off board, a
  failed probe, or (where set) damp.

MQTT topics are ESPHome's own under `lifedeck/heat/<thing>/`, e.g.
`sensor/temperature/state`, `climate/heat/target_temperature/command`.

## Mini-splits (SLWF-01Pro, relayed by the Mac Mini)

Each mini-split (the kitchen's so far: `heat-kitchen`) isn't a relay board.
It's a SMLIGHT **SLWF-01Pro r2.2** Midea dongle (ESP-12F = **ESP8266**) in
the indoor unit's USB port, running ESPHome's `midea` climate. Everything the
dongles share is in `minisplit-common.yaml`; a unit's own file
(`heat-kitchen.yaml`) is just its name, label and relay password. The dongle's
USB-A plug carries the unit's UART on D+/D− (IO12 TX, IO14 RX, 9600 baud), so
plugging *that* end into a computer only powers it. Flash it through the
board's separate **USB-C** port. The stock firmware's hotspot is `AC-wifi` /
`slwf01pro`.

An ESP8266 can't do the client certificate AWS IoT requires. Instead it joins
**the exceptions network** (its own subnet, MAC allowlist). The router
walls the IoT network off from the main LAN in both directions, but this one is
allowed through. From there it logs in with a password to **mosquitto on the
Mac Mini** (`bridge/`). mosquitto bridges only that device's topics to IoT
Core, as its own thing with its own certificate: state goes up, `…/command`
comes down. The relay serves every `"minisplit": true` zone in
cdk/config.json. The topics are the heat boards' own, so heat.js and the Heat
tab treat it as a zone. The unit shows as a row in the card of the boiler zone
it shares (`"boiler"`), with Off · Heat · Cool and its setpoint. When the
relay drops, its will (`lifedeck/heat/<thing>/bridge` = `0`) marks the zone
offline. A fresh outdoor-unit reading (last 30 min) is the Heat header's
"outside" temperature instead of the forecast's. The unit and its remote keep working without any of this. The app
and the remote share control (the last change wins): its commands aren't
retained, so a dongle that reconnects doesn't undo what the remote did.

**Adding one** (a dongle per indoor unit):

1. Add its zone to cdk/config.json, e.g.
   `{"id":"heat-bedroom","label":"Bedroom","title":"Bedroom mini-split","minisplit":true,"minF":63,"maxF":86,"warnF":45,"urgentF":40,"boiler":2}`,
   then `cdk deploy TripdeckStack` (makes the thing). `"boiler"` puts its row
   in that oil-heat zone's card (living room → 2, kitchen → 3); leave it out
   for a unit on no boiler zone (the gym), which gets a card of its own.
2. `./add-minisplit.sh heat-bedroom Bedroom`. This makes its certificate,
   relay password and `heat-bedroom.yaml`, rewrites the relay config, and
   restarts the relay (or prints the `sudo launchctl kickstart` to do it).
3. Back up the stock firmware. Hold FLSH while plugging its USB-C into the
   Mini, then run
   `/opt/homebrew/opt/esphome/libexec/bin/esptool --port /dev/cu.usbserial-<n> --baud 115200 read_flash 0 0x400000 firmware-backups/slwf01pro-<mac>.bin`
   (115200: faster rates drop it out of flash mode). esptool prints the MAC:
   add it to the exceptions network's allowlist on the router.
4. Flash it: still in flash mode, `esphome run heat-bedroom.yaml --device /dev/cu.usbserial-<n>`.
   Replug without the button to boot it. Later updates go over Wi-Fi:
   `esphome run heat-bedroom.yaml`.
5. Plug it into the indoor unit's USB port.

One-time setup (done): `secrets.yaml` has `exceptions_wifi_ssid`,
`exceptions_wifi_password` and `bridge_host` (the Mini's reserved LAN IP), and
the relay daemon is installed (`sudo bridge/install.sh daemon`). It runs as
you from `~/Library/heat-bridge`, with logs in `~/Library/Logs/heat-bridge`.

Watch one: `mosquitto_sub -h 127.0.0.1 -u heat-kitchen -P <password> -t 'lifedeck/heat/heat-kitchen/#' -v`.
