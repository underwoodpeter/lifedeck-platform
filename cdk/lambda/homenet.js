// ─── HOME STATUS (power · network · compute) ─────────────────────────────────
// The home's machines report two ways:
//   - heartbeat rows in the workstation heartbeat table (MINI_HEARTBEAT_TABLE),
//     written by the scripts on the always-on Mac: the router's log
//     listener, the UPS watcher, and each computer's own stats;
//   - instant events on AWS IoT, lifedeck/home/<source>/event, JSON
//     {kind, level: "red"|"amber"|"ok", title, detail}: a router reboot or
//     firmware change, the WAN dropping, power out / back / low battery, or
//     recovery events ("ok").
// handler() files each event (history row + Inbox item for red/amber; red also
// notifies; ok records recovery in history without raising an alert).
// checkSilent() runs with the doors' 5-minute check and raises one alert
// when a heartbeat goes quiet -- the always-on Mac going silent means home
// telemetry is stale. getHome() backs GET /home/status: one summary per
// area for the Homeowner status strip and the 🏠 Home cards, distinguishing
// confirmed device failure, stale telemetry, collector overload and unknown
// status while preserving backward compatibility with existing DynamoDB rows.

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, QueryCommand, GetCommand, DeleteCommand, BatchGetCommand } = require("@aws-sdk/lib-dynamodb");
const { randomUUID } = require("crypto");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.HEAT_TABLE_NAME;
const BEATS = process.env.MINI_HEARTBEAT_TABLE;
const HOME = JSON.parse(process.env.HOME_STATUS || "null");
const KEY = "home";                       // the heat table's partition for these rows
const HISTORY_DAYS = 365;
const SILENT_MS = 30 * 6e4;               // router and UPS beat every 10 min, the Macs every 5-10
const DUP_MS = 60 * 6e4;                  // the same event within an hour is one alert

const ttl = () => Math.floor(Date.now() / 1000) + HISTORY_DAYS * 864e2;
const rowKey = p => `${p}#${new Date().toISOString()}#${randomUUID().slice(0, 6)}`;
const ids = (home = HOME) => home ? [home.router, home.ups, home.aps, ...(home.computers || [])].filter(Boolean) : [];
const WIFI_FAILING = 20;                  // failed joins on one AP in the last hour
const WIFI_BUSY = 70;                     // % of the time a radio's channel is in use (last 15 min)
const PING_LOSS = 40;                     // % of the router's pings to a node lost (2 of 5)

exports.isHome = id => ids().includes(id);

const fmtDurMs = ms => {
  const m = Math.max(1, Math.round(ms / 6e4));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

const isOverloadedRow = b => Boolean(
  b?.overloaded === true
  || (b?.load_1m != null && b?.cpu_count != null && Number(b.cpu_count) > 0 && Number(b.load_1m) > 2 * Number(b.cpu_count))
);

// An event from the home (the Mac's scripts). Logged; red and amber both
// become Inbox items, red also a notification; "ok" records recovery in
// history without filing a noisy alert. The same kind+title within an hour
// (a flapping WAN, a reboot logged twice) is filed once.
exports.handler = async (event) => {
  const m = String(event.topic || "").match(/^lifedeck\/home\/([^/]+)\/event$/);
  if (!m || !HOME) return;
  let e;
  try { e = JSON.parse(Buffer.from(event.payload || "", "base64").toString("utf8")); } catch { return; }
  if (!e?.title) return;
  const source = m[1];
  const level = e.level === "red" ? "red" : e.level === "ok" ? "ok" : "amber";
  const dupKey = `${source}|${e.kind || ""}|${e.title}`;
  const { Item: last } = await ddb.send(new GetCommand({ TableName: TABLE, Key: { device: KEY, ts: `DUP#${dupKey}` } }));
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { device: KEY, ts: rowKey("E"), source, kind: e.kind || null, level, title: e.title, detail: e.detail || null, ttl: ttl() } }));
  if (level === "ok") return;
  if (last && Date.now() - Date.parse(last.at) < DUP_MS) return;
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { device: KEY, ts: `DUP#${dupKey}`, at: new Date().toISOString(), ttl: ttl() } }));
  await require("./heat").alert({ id: source }, e.title, e.detail || e.title, { notify: level === "red", vendor: "Home" });
};

// Every 5 minutes: a home heartbeat silent for 30 minutes raises one alert
// (the laptop travels and sleeps, so only the always-on machines count);
// its return is logged with duration and clears it.
exports.checkSilent = async () => {
  if (!HOME || !BEATS) return;
  const watch = [HOME.router, HOME.ups, HOME.alwaysOn].filter(Boolean);
  const beats = await heartbeats(watch);
  const now = Date.now();
  const alwaysOnSeen = HOME.alwaysOn ? beats[HOME.alwaysOn]?.last_seen_at : null;
  const alwaysOnSilent = Boolean(HOME.alwaysOn && (!alwaysOnSeen || now - Date.parse(alwaysOnSeen) > SILENT_MS));
  for (const id of watch) {
    const seen = beats[id]?.last_seen_at;
    const silent = !seen || now - Date.parse(seen) > SILENT_MS;
    const { Item: flag } = await ddb.send(new GetCommand({ TableName: TABLE, Key: { device: KEY, ts: `SILENT#${id}` } }));
    if (silent && !flag) {
      await ddb.send(new PutCommand({ TableName: TABLE, Item: { device: KEY, ts: `SILENT#${id}`, since: seen || null, flagged_at: new Date(now).toISOString() } }));
      await ddb.send(new PutCommand({ TableName: TABLE, Item: { device: KEY, ts: rowKey("E"), source: id, kind: "silent", level: "red", title: `${label(id)} telemetry stale`, ttl: ttl() } }));
      await require("./heat").alert({ id }, `${label(id)} telemetry stale`, silentNote(id, seen, alwaysOnSilent), { vendor: "Home" });
    } else if (!silent && flag) {
      const startMs = Date.parse(flag.since || flag.flagged_at || "");
      const dur = Number.isFinite(startMs) ? ` (after ${fmtDurMs(now - startMs)})` : "";
      await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { device: KEY, ts: `SILENT#${id}` } }));
      await ddb.send(new PutCommand({ TableName: TABLE, Item: { device: KEY, ts: rowKey("E"), source: id, kind: "back", level: "ok", title: `${label(id)} reporting again${dur}`, ttl: ttl() } }));
    }
  }
};

const label = (id, home = HOME) => id === home?.router ? "Router log" : id === home?.ups ? "UPS monitor" : id === home?.alwaysOn ? "Always-on Mac" : id;
const when = iso => iso ? new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
const silentNote = (id, seen, alwaysOnSilent = false) => id === HOME?.alwaysOn
  ? `The always-on Mac hasn't checked in since ${when(seen)}. It runs the router log and UPS watch, so home telemetry is stale until it's back (power, sleep, overload or a crash).`
  : alwaysOnSilent
    ? `${label(id)} hasn't reported since ${when(seen)} -- the always-on Mac is also silent, so this is stale collector telemetry rather than a confirmed device failure.`
    : `${label(id)} hasn't reported since ${when(seen)}. Its script runs on the always-on Mac -- check that the Mac is up and the script is running.`;

async function heartbeats(list) {
  if (!list.length) return {};
  const r = await ddb.send(new BatchGetCommand({ RequestItems: { [BEATS]: { Keys: list.map(device_id => ({ device_id })) } } }));
  return Object.fromEntries((r.Responses?.[BEATS] || []).map(i => [i.device_id, i]));
}

// Pure evaluation of home status from heartbeat rows + events + circuits.
// Exported for direct unit testing without DynamoDB.
// Status classification (`state`):
//   "ok"         -- fresh, positive evidence that the device/area is healthy
//   "failure"    -- confirmed device failure supported by independent evidence
//                   (NEVER suppressed by collector overload)
//   "stale"      -- telemetry is stale/missing; device health is unconfirmed
//   "overloaded" -- collector Mac is overloaded; Mac-dependent readings unreliable
//   "unknown"    -- insufficient/missing evidence (never reported as healthy/offline)
//   "none"       -- not configured
function evaluateHome({ home, beats = {}, events = [], circuitsData = null, now = Date.now() }) {
  if (!home) return { configured: false };
  const fresh = (b, ms = SILENT_MS) => Boolean(b?.last_seen_at && Number.isFinite(Date.parse(b.last_seen_at)) && now - Date.parse(b.last_seen_at) < ms);
  const lastOf = (source, kinds) => events.find(e => e.source === source && kinds.includes(e.kind))?.t || null;

  // ── Compute (evaluated first so collector state informs downstream areas) ──
  const machines = (home.computers || []).map(id => {
    const b = beats[id];
    const hasSeen = Boolean(b?.last_seen_at);
    const isFresh = fresh(b, 15 * 6e4);
    const overloaded = isFresh && isOverloadedRow(b);
    const state = !hasSeen ? "unknown" : !isFresh ? "stale" : overloaded ? "overloaded" : "ok";
    return {
      id,
      lastSeen: b?.last_seen_at || null,
      disk: b?.disk_used_pct != null ? Number(b.disk_used_pct) : null,
      diskAt: b?.disk_measured_at || null,
      diskError: b?.disk_error || null,
      mem: b?.mem_used_pct != null ? Number(b.mem_used_pct) : null,
      memAt: b?.mem_measured_at || null,
      memError: b?.mem_error || null,
      // Busy right now (top's last 1s sample, 10-min heartbeat), alongside load.
      cpu: b?.cpu_used_pct != null ? Number(b.cpu_used_pct) : null,
      cpuAt: b?.cpu_measured_at || null,
      cpuError: b?.cpu_error || null,
      load: b?.load_1m != null ? Number(b.load_1m) : null,
      cpus: b?.cpu_count != null ? Number(b.cpu_count) : null,
      overloaded,
      alwaysOn: id === home.alwaysOn,
      online: isFresh,
      state,
    };
  });
  const mac = machines.find(c => c.alwaysOn);
  const collectorOverloaded = Boolean(mac?.state === "overloaded");
  const collectorStale = Boolean(mac?.state === "stale");
  const fullDisk = machines.find(c => c.disk != null && c.disk >= 90);
  const diagIssue = machines.find(c => c.online && (c.diskError || c.memError));
  let compute;
  if (!machines.length) {
    compute = { level: "none", state: "none", status: "Not set up", machines };
  } else if (mac && mac.state === "stale") {
    compute = { level: "red", state: "stale", status: `${mac.id} telemetry stale`, machines };
  } else if (mac && mac.state === "unknown") {
    compute = { level: "amber", state: "unknown", status: `${mac.id} status unknown`, machines };
  } else if (fullDisk) {
    // Genuine high-disk condition is never suppressed by overload.
    compute = { level: "amber", state: "failure", status: `${fullDisk.id} disk ${fullDisk.disk}%`, machines };
  } else if (collectorOverloaded) {
    const loadTxt = mac.load != null && mac.cpus ? ` (load ${mac.load.toFixed(0)}/${mac.cpus})` : "";
    compute = { level: "amber", state: "overloaded", status: `${mac.id} overloaded${loadTxt}`, machines };
  } else if (diagIssue) {
    compute = { level: "amber", state: "stale", status: `${diagIssue.id} diagnostics degraded`, machines };
  } else if (machines.every(c => c.state === "unknown")) {
    compute = { level: "amber", state: "unknown", status: "Status unknown", machines };
  } else {
    compute = {
      level: "ok",
      state: "ok",
      status: machines.map(c => `${c.id} ${c.online ? "✓" : c.state === "unknown" ? "?" : "away"}`).join(" · "),
      machines,
    };
  }

  // ── Power (UPS + panel circuits) ───────────────────────────────────────────
  const ups = beats[home.ups];
  const upsFresh = fresh(ups);
  const upsOverloaded = Boolean((upsFresh && isOverloadedRow(ups)) || collectorOverloaded);
  const onBattery = upsFresh && /^on battery/i.test(ups?.status || "");
  let health = {};
  try { health = JSON.parse(ups?.health || "{}"); } catch { /* bad row */ }
  const worn = upsFresh && Boolean(health.replace || /fail|error/i.test(health.test || ""));
  const upsMissing = upsFresh && /not detected/i.test(ups?.status || "");
  const hasStatus = Boolean((ups?.status || "").trim());

  let powerLevel, powerState, powerStatus;
  if (!ups) {
    powerLevel = "none"; powerState = "none"; powerStatus = "Not set up";
  } else if (onBattery) {
    // Independent evidence from UPS/NUT: never suppressed by collector overload.
    powerLevel = "red"; powerState = "failure"; powerStatus = ups.status;
  } else if (worn) {
    // Independent battery health flag from UPS: never suppressed by overload.
    powerLevel = "amber"; powerState = "failure"; powerStatus = health.replace ? "Replace the UPS battery" : "UPS self-test failed";
  } else if (!ups.last_seen_at) {
    powerLevel = "amber"; powerState = "unknown"; powerStatus = "UPS status unknown";
  } else if (!upsFresh) {
    powerLevel = upsOverloaded ? "amber" : "red";
    powerState = upsOverloaded ? "overloaded" : "stale";
    powerStatus = upsOverloaded ? "UPS telemetry stale (Mac overloaded)" : collectorStale ? "UPS telemetry stale (Mac silent)" : "UPS telemetry stale";
  } else if (upsMissing) {
    if (upsOverloaded) {
      powerLevel = "amber"; powerState = "overloaded"; powerStatus = "UPS unreadable (Mac overloaded)";
    } else {
      powerLevel = "amber"; powerState = "failure"; powerStatus = "UPS not detected";
    }
  } else if (ups.read_ok === false) {
    powerLevel = "amber";
    powerState = upsOverloaded ? "overloaded" : "unknown";
    powerStatus = upsOverloaded ? "UPS read delayed (Mac overloaded)" : "UPS read pending";
  } else if (!hasStatus) {
    powerLevel = "amber"; powerState = "unknown"; powerStatus = "UPS status unknown";
  } else {
    powerLevel = "ok"; powerState = "ok"; powerStatus = ups.status;
  }

  const power = {
    level: powerLevel,
    state: powerState,
    status: powerStatus,
    lastSeen: ups?.last_seen_at || null,
    events: ups?.events || [],
    health,
    healthAt: ups?.health_at || null,
    lastGoodStatus: ups?.last_good_status || null,
    lastGoodAt: ups?.last_good_at || null,
    collectorOverloaded: upsOverloaded,
  };

  // ── Network (router syslog + internet canaries + speed) ────────────────────
  const router = beats[home.router];
  const routerFresh = fresh(router);
  const routerOverloaded = Boolean((routerFresh && isOverloadedRow(router)) || collectorOverloaded);
  const routerEvents = events.filter(e => e.source === home.router);
  // WAN down is only active if no newer wan_up/wan_blip recovery arrived after it.
  const latestWan = routerEvents.find(e => ["wan_down", "wan_up", "wan_blip"].includes(e.kind) && now - Date.parse(e.t) < 36e5);
  const wanDownActive = latestWan?.kind === "wan_down";
  // A silent spell is judged live (fresh() above); "test", "ok" recoveries, and
  // already-recovered wan_down events never hold the area amber.
  const recentAmber = routerEvents.find(e => e.level !== "ok" && !["silent", "test"].includes(e.kind) && (e.kind !== "wan_down" || wanDownActive) && now - Date.parse(e.t) < 24 * 36e5);

  let netLevel, netState, netStatus;
  if (!router) {
    netLevel = "none"; netState = "none"; netStatus = "Not set up";
  } else if (wanDownActive) {
    // Independent router syslog evidence: never suppressed by Mac overload.
    netLevel = "red"; netState = "failure"; netStatus = latestWan.title || "Internet down (router WAN)";
  } else if (!router.last_seen_at) {
    netLevel = "amber"; netState = "unknown"; netStatus = "Router status unknown";
  } else if (!routerFresh) {
    netLevel = routerOverloaded ? "amber" : "red";
    netState = routerOverloaded ? "overloaded" : "stale";
    netStatus = routerOverloaded ? "Router telemetry stale (Mac overloaded)" : collectorStale ? "Router telemetry stale (Mac silent)" : "Router telemetry stale";
  } else if (recentAmber) {
    netLevel = "amber"; netState = "failure"; netStatus = recentAmber.title;
  } else {
    netLevel = "ok"; netState = "ok"; netStatus = "Router up";
  }

  const network = {
    level: netLevel,
    state: netState,
    status: netStatus,
    lastSeen: router?.last_seen_at || null,
    lastLineAt: router?.last_line_at || null,
    lastReboot: lastOf(home.router, ["reboot"]),
    lastFirmware: lastOf(home.router, ["firmware"]),
    errors: (router?.recent_errors || []).slice(0, 5),
    collectorOverloaded: routerOverloaded,
  };

  // ── Wi-Fi (AiMesh AP poller + internet canaries) ───────────────────────────
  const ap = beats[home.aps];
  let wifi = { level: "none", state: "none", status: "Not set up" };
  if (ap) {
    let w = {};
    try { w = JSON.parse(ap.wifi || "{}"); } catch { /* old row */ }
    const apFresh = fresh(ap, 15 * 6e4);
    const apOverloaded = Boolean((apFresh && isOverloadedRow(ap)) || collectorOverloaded);
    const down = (ap.nodes || []).filter(n => /unreachable|timed out/.test(n));
    const failing = (w.aps || []).filter(a => a.failing_1h >= WIFI_FAILING);
    const busy = (w.aps || []).flatMap(a => Object.entries(a.radios || {}).filter(([, r]) => r.busy >= WIFI_BUSY).map(([b, r]) => `${a.ap} ${b} GHz ${r.busy}% busy`));
    const lossy = (w.aps || []).filter(a => a.loss >= PING_LOSS);
    const clients = Object.entries(ap.clients || {}).map(([macAddr, v]) => {
      const [apName, ssid, rssi, name, vendor, rate, retry] = String(v).split("|");
      return {
        mac: macAddr, ap: apName, ssid: (ssid || "").trim(), rssi: Number(rssi) || null, name: name || "", vendor: (vendor || "").trim(),
        rate: Number(rate) || null, retry: retry ? Number(retry) : null,
      };
    });

    let wifiLevel, wifiState, wifiStatus;
    if (!ap.last_seen_at) {
      wifiLevel = "amber"; wifiState = "unknown"; wifiStatus = "AP status unknown";
    } else if (apFresh && failing.length) {
      // Independent AP syslog evidence: never suppressed by overload.
      wifiLevel = "amber"; wifiState = "failure"; wifiStatus = `${failing.map(a => a.ap).join(", ")} AP turning devices away`;
    } else if (apFresh && down.length) {
      // Independent router ping evidence: never suppressed by overload.
      wifiLevel = "amber"; wifiState = "failure"; wifiStatus = `${down.length} AP${down.length > 1 ? "s" : ""} unreachable`;
    } else if (apFresh && busy.length) {
      wifiLevel = "amber"; wifiState = "failure"; wifiStatus = `Congested: ${busy.join(", ")}`;
    } else if (apFresh && lossy.length) {
      wifiLevel = "amber"; wifiState = "failure"; wifiStatus = `${lossy.map(a => a.ap).join(", ")} AP losing pings`;
    } else if (!apFresh) {
      wifiLevel = "amber";
      wifiState = apOverloaded ? "overloaded" : "stale";
      wifiStatus = apOverloaded ? "AP telemetry stale (Mac overloaded)" : "AP telemetry stale";
    } else if (ap.poll_error) {
      wifiLevel = "amber";
      wifiState = apOverloaded ? "overloaded" : "stale";
      wifiStatus = apOverloaded ? "AP poll failed (Mac overloaded)" : "AP poll failed (showing last known)";
    } else if (!(w.aps || []).length) {
      wifiLevel = "amber"; wifiState = "unknown"; wifiStatus = "AP status unknown";
    } else {
      wifiLevel = "ok"; wifiState = "ok"; wifiStatus = `${(w.aps || []).length} APs · ${clients.length} devices`;
    }

    wifi = {
      level: wifiLevel,
      state: wifiState,
      status: wifiStatus,
      lastSeen: ap.last_seen_at || null,
      wifiAt: ap.wifi_at || ap.last_seen_at || null,
      pollError: ap.poll_error || null,
      collectorOverloaded: apOverloaded,
      aps: w.aps || [],
      problems: w.problems || [],
      clients,
      down,
    };
    try { wifi.neighbours = JSON.parse(ap.neighbours || "null"); } catch { /* not run yet */ }
    if (network.level === "ok" && wifi.level === "amber") {
      Object.assign(network, { level: "amber", state: wifi.state, status: wifi.status });
    }
    try { network.speed = JSON.parse(ap.speed || "null"); } catch { /* not run yet */ }
    try { network.internet = JSON.parse(ap.net || "null"); } catch { /* not run yet */ }
    if (network.internet && apFresh && network.level === "ok") {
      const netOv = Boolean(network.internet.overloaded || /overloaded/i.test(network.internet.verdict || ""));
      if (netOv) {
        Object.assign(network, { level: "amber", state: "overloaded", status: network.internet.verdict });
      } else if (network.internet.level === "amber") {
        Object.assign(network, { level: "amber", state: "failure", status: network.internet.verdict });
      } else if (network.internet.level === "none") {
        Object.assign(network, { level: "amber", state: "unknown", status: "Internet check unavailable" });
      }
    }
  }

  power.circuits = circuitsData;
  if (power.circuits && power.level === "ok" && !power.circuits.stale && power.circuits.units?.some(u => u.ok)) {
    power.status = `${power.status} · ${kw(power.circuits.mainsW)} now`;
  }
  return { configured: true, power, network, wifi, compute, events: events.slice(0, 20) };
}

exports.evaluateHome = evaluateHome;

// GET /home/status -- each area's state, worst first wins:
// "red" needs action, "amber" worth a look, "ok", "none" not set up.
exports.getHome = async () => {
  if (!HOME) return { configured: false };
  const now = Date.now();
  const beats = BEATS ? await heartbeats(ids()) : {};
  const hist = await ddb.send(new QueryCommand({
    TableName: TABLE, KeyConditionExpression: "device = :d AND begins_with(ts, :p)",
    ExpressionAttributeValues: { ":d": KEY, ":p": "E#" }, ScanIndexForward: false, Limit: 40,
  }));
  const events = (hist.Items || []).map(r => ({ t: r.ts.split("#")[1], source: r.source, kind: r.kind, level: r.level, title: r.title, detail: r.detail }));
  const circuitsData = await circuits(now);
  return evaluateHome({ home: HOME, beats, events, circuitsData, now });
};

// ─── Circuits: the panels' energy monitors ───────────────────────────────────
// devices/power/power_poll.py on the always-on Mac writes partition "power":
// LATEST (each unit's channels: label, watts, kWh this month), D#<date> (the
// month counters at the day's first poll) and H#<time> (watts every 5 min).
// Today's kWh is the month counter now less the day's first; the counters
// restart on the 1st, so a day that starts a month counts from zero.
const kw = w => w >= 1000 ? `${(w / 1000).toFixed(1)} kW` : `${Math.round(w)} W`;
async function circuits(now) {
  const { Item: latest } = await ddb.send(new GetCommand({ TableName: TABLE, Key: { device: "power", ts: "LATEST" } }));
  if (!latest) return null;
  const day = new Date(now).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const since = new Date(now - 24 * 36e5).toISOString();
  const [{ Item: start }, hist] = await Promise.all([
    ddb.send(new GetCommand({ TableName: TABLE, Key: { device: "power", ts: `D#${day}` } })),
    ddb.send(new QueryCommand({
      TableName: TABLE, KeyConditionExpression: "device = :d AND ts BETWEEN :a AND :b",
      ExpressionAttributeValues: { ":d": "power", ":a": `H#${since}`, ":b": "H#~" },
    })),
  ]);
  let units = [], first = {};
  try { units = JSON.parse(latest.units); first = JSON.parse(start?.counters || "{}"); } catch { /* bad row */ }
  const fromZero = day.endsWith("-01") ? {} : first;
  const mainsW = units.reduce((s, u) => s + u.ch.filter(c => c.mains).reduce((a, c) => a + c.w, 0), 0);
  const series = (hist.Items || []).map(r => {
    let w = {};
    try { w = JSON.parse(r.w); } catch { /* bad row */ }
    return [r.ts.slice(2), units.reduce((s, u) => s + u.ch.filter(c => c.mains).reduce((a, c) => a + (w[u.unit]?.[c.n - 1] || 0), 0), 0)];
  }).reverse();   // newest first
  return {
    at: latest.at, stale: now - Date.parse(latest.at) > 10 * 6e4, mainsW, series, dayStart: start?.at || null,
    units: units.map(u => ({
      unit: u.unit, ok: u.ok, at: u.at || null, lastGoodAt: u.last_good_at || null,
      ch: u.ch.map(c => ({ ...c, kwh_today: first[u.unit] ? Math.max(0, +(c.kwh_month - (fromZero[u.unit]?.[c.n - 1] || 0)).toFixed(2)) : null })),
    })),
  };
}
