#!/usr/bin/env python3
"""Circuit power from the panel energy monitors (Refoss EM16) into LifeDeck.

Runs every minute on the always-on Mac (launchd, install.sh). Each EM16
answers local HTTP requests signed with an empty key -- no account, no
cloud. (The units sit on the IoT network, a routed subnet, so macOS Local
Network privacy doesn't stop a launchd job reaching them; the router's own
curl/wget return nothing, so don't route through it.)

Writes to the heat table, partition "power":
  LATEST           every run: each unit's channels {label, w, kwh_month}
  D#<local date>   once a day: the month counters at the day's first poll,
                   so the API can tell today's kWh
  H#<iso time>     every 5 minutes: watts per channel (400 days)

Channel labels and unit IPs: config.json beside this file (gitignored;
config.example.json). On the EM16, channels 1-18 are A1-A6, B1-B6, C1-C6;
A1 and B1 are the mains clamps (one per leg). A unit's "v240" lists the
channels clamped on one wire of a 240 V circuit: the clamp sees half the
load, so their watts and kWh are doubled (exact for heaters, near enough
for most 240 V loads).

Stdlib only + the aws CLI, like router_syslog.py.
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
AWS = "/usr/local/bin/aws"
REGION = "us-east-1"
TABLE = "tripdeck-heat"
HISTORY_DAYS = 400
MAINS = (1, 7)
# No proxy lookup: urllib's default asks macOS (_scproxy), which loads the
# Network framework's threads, and the aws CLI's fork then segfaults in the
# child now and then (macOS 27).
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def request(ns, payload):
    mid, ts = uuid.uuid4().hex, int(time.time())
    return json.dumps({"header": {"messageId": mid, "method": "GET", "namespace": ns, "payloadVersion": 1, "from": "/lifedeck",
                                  "timestamp": ts, "timestampMs": 0, "sign": hashlib.md5(f"{mid}{ts}".encode()).hexdigest()},
                       "payload": payload})


def read_units(units):
    """{ip: [electricity rows]} for every unit that answered."""
    out = {}
    for u in units:
        body = request("Appliance.Control.ElectricityX", {"electricity": [{"channel": 65535}]}).encode()
        req = urllib.request.Request(f"http://{u['ip']}/config", data=body, headers={"Content-Type": "application/json"})
        try:
            out[u["ip"]] = json.loads(OPENER.open(req, timeout=8).read())["payload"]["electricity"]
        except (OSError, ValueError, KeyError, TypeError) as e:
            print(f"{u['name']}: {e}", file=sys.stderr)
    return out


def put(item, only_new=False, timeout=30):
    """One row via the aws CLI (the item goes in a file -- a long --item
    argument crashes the old CLI). only_new: keep a row that exists (the
    day's first counters stay put)."""
    def attr(v):
        return {"N": str(v)} if isinstance(v, (int, float)) else {"S": str(v)}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump({k: attr(v) for k, v in item.items()}, f)
    try:
        cond = ["--condition-expression", "attribute_not_exists(ts)"] if only_new else []
        try:
            r = subprocess.run([AWS, "dynamodb", "put-item", "--region", REGION,
                                "--cli-connect-timeout", "10", "--cli-read-timeout", "20",
                                "--table-name", TABLE, *cond, "--item", f"file://{f.name}"],
                               capture_output=True, text=True, timeout=timeout)
        except (subprocess.TimeoutExpired, OSError) as e:
            print(f"put {item['ts']} failed: {e}", file=sys.stderr)
            return False
        if r.returncode and not (only_new and "ConditionalCheckFailed" in r.stderr):
            print(f"put {item['ts']}: {r.stderr.strip() or r.returncode}", file=sys.stderr)
            return False
        return True
    finally:
        os.unlink(f.name)


def load_last_good():
    path = os.path.join(HERE, "last_good.json")
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_last_good(cache):
    path = os.path.join(HERE, "last_good.json")
    try:
        with open(path, "w") as f:
            json.dump(cache, f)
    except OSError:
        pass


def main():
    with open(os.path.join(HERE, "config.json")) as f:
        units = json.load(f)["units"]
    readings = read_units(units)
    now = datetime.now(timezone.utc)
    at = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    last_good = load_last_good()
    snapshot = []
    for u in units:
        rows = sorted(readings.get(u["ip"], []), key=lambda e: e["channel"])
        x = lambda e: 2 if e["channel"] in u.get("v240", []) else 1
        if rows:
            ch = [{"n": e["channel"], "label": u["labels"][e["channel"] - 1] if e["channel"] <= len(u["labels"]) else f"ch{e['channel']}",
                   "mains": e["channel"] in MAINS, "w": round(max(0, e["power"]) * x(e) / 1000, 1),
                   "kwh_month": round(max(0, e["mConsume"]) * x(e) / 1000, 3)} for e in rows]
            last_good[u["name"]] = {"at": at, "ch": ch}
            snapshot.append({"unit": u["name"], "ok": True, "at": at, "ch": ch})
        else:
            prev = last_good.get(u["name"], {})
            snapshot.append({"unit": u["name"], "ok": False, "last_good_at": prev.get("at"), "ch": prev.get("ch", [])})
    save_last_good(last_good)
    if not any(s["ok"] for s in snapshot):
        print(f"{at} no unit answered", file=sys.stderr)
        return
    ttl = int(now.timestamp()) + HISTORY_DAYS * 86400
    put({"device": "power", "ts": "LATEST", "at": at, "units": json.dumps(snapshot)})
    # The day's first poll (local time) keeps the month counters it started from.
    day = datetime.now().strftime("%Y-%m-%d")
    put({"device": "power", "ts": f"D#{day}", "at": at, "ttl": ttl,
             "counters": json.dumps({s["unit"]: [c["kwh_month"] for c in s["ch"]] for s in snapshot if s["ok"]})}, only_new=True)
    # One row per 5-minute slot: launchd's minute drifts, so a run can land
    # on either side of :05 -- remember the last slot written.
    slot, state = now.strftime("%Y-%m-%dT%H:") + f"{now.minute // 5 * 5:02d}", os.path.join(HERE, "last_slot")
    try:
        with open(state) as f:
            last = f.read().strip()
    except OSError:
        last = ""
    if slot != last:
        with open(state, "w") as f:
            f.write(slot)
        put({"device": "power", "ts": f"H#{at}", "ttl": ttl,
             "w": json.dumps({s["unit"]: [c["w"] for c in s["ch"]] for s in snapshot if s["ok"]})})


if __name__ == "__main__":
    main()
