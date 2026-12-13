// ─── HEAT ZONES ───────────────────────────────────────────────────────────────
// One ESP32 (ESPHome) per zone runs the thermostat itself and talks MQTT to
// AWS IoT Core under lifedeck/heat/<device>/... (ESPHome's own topic
// layout). An IoT rule hands every message to handler() here, which keeps
// the zone's latest state, a reading a minute for history, and raises
// freeze / offline / damp alerts. getHeat / setHeat back the app's
// GET and POST /home/heat (index.js). Zones and their limits come from
// HEAT_ZONES (cdk/config.json "heat"), in the boiler's zone order; a
// sensorsOnly zone has no unit, just its YoLink sensors (yolink.js).
//
// The device is the safety: it holds its last setpoint with no cloud, and
// each zone keeps its mechanical thermostat wired in parallel as a backup.
// The cloud only suggests a setpoint, clamped to the zone's min/max.
//
// A "minisplit" zone is a mini-split's own controller on an ESP8266 dongle
// (devices/heat/heat-kitchen.yaml). It can't hold an IoT certificate, so the
// Mac Mini's mosquitto relays its topics (devices/heat/bridge) and reports
// itself on .../bridge ("1" up, "0" its will when it drops). No backup
// thermostat: the unit's remote still works without any of this.

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, QueryCommand, GetCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { IoTClient, DescribeEndpointCommand } = require("@aws-sdk/client-iot");
const { IoTDataPlaneClient, PublishCommand: IotPublish } = require("@aws-sdk/client-iot-data-plane");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const { randomUUID } = require("crypto");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});
const HEAT_TABLE = process.env.HEAT_TABLE_NAME;
const PENDING_TABLE = process.env.PENDING_TABLE_NAME;
const ALERT_TOPIC = process.env.ALERT_TOPIC_ARN;
const ZONES = JSON.parse(process.env.HEAT_ZONES || "[]").sort((a, b) => (a.boiler ?? 99) - (b.boiler ?? 99));
const HISTORY_DAYS = 400;   // the charts scroll back through it (getHeatHistory)
const OUTDOOR = JSON.parse(process.env.HEAT_OUTDOOR || "null");   // {lat, lon} -- the home's town is close enough

const zoneOf = id => ZONES.find(z => z.id === id);
// What keeps the zone safe when LifeDeck can't: the wall thermostat, or a
// mini-split's own controller.
const backupNote = z => z.minisplit ? "The mini-split keeps running on its own settings and remote" : `The mechanical thermostat holds ${z.backupF}°F`;
const toF = c => Math.round((c * 9 / 5 + 32) * 10) / 10;
const toC = f => Math.round((f - 32) * 5 / 9 * 100) / 100;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

// ESPHome topic (after lifedeck/heat/<device>/) → the state field it sets.
function parse(rest, text) {
  const n = parseFloat(text);
  switch (rest) {
    case "status": return { online: text === "online" };
    case "bridge": return text === "0" ? { online: false } : null;  // the Mini's relay dropped (minisplit zones)
    // The mini-split's outdoor unit. Midea sends its "no reading" byte (0xFE/0xFF,
    // decoded as ~102 °C = 215°F) while the outdoor unit is idle or off -- clear it.
    case "sensor/outdoor_temperature/state": return isNaN(n) ? null : { outdoorF: n > -40 && n < 60 ? toF(n) : null };
    case "sensor/temperature/state": return isNaN(n) ? { tempF: null } : { tempF: toF(n) };
    case "sensor/humidity/state": return isNaN(n) ? { humidity: null } : { humidity: Math.round(n) };
    case "climate/heat/target_temperature/state": return isNaN(n) ? null : { setpointF: toF(n) };
    case "climate/heat/action/state": return { action: text };       // heating · idle · off
    case "climate/heat/fan_mode/state": return { fan: text.toLowerCase() };  // a mini-split's fan setting: auto · low · medium · high (not its actual speed)
    case "climate/heat/mode/state": return { mode: text };           // heat · off (a mini-split also: cool · heat_cool · dry · fan_only)
    case "switch/relay/state": return { relay: text === "ON" };
    default: return null;
  }
}

// A dated to-do in the Inbox (filed as is on approval -- pending.js) and a
// notification on the alert topic.
async function alert(zone, title, notes, { notify = true, inbox = true, vendor = "Heat" } = {}) {
  const id = randomUUID(), now = new Date().toISOString();
  const lifedeck_event = { type: "task", date: today(), venueName: title, notes, persona: "homeowner", actions: [], _saved: true, _source: "heat" };
  await Promise.all([
    inbox && PENDING_TABLE && ddb.send(new PutCommand({ TableName: PENDING_TABLE, Item: {
      PK: `PENDING#${id}`, SK: "EVENT_TYPE#task", id, status: "pending_approval", event_type: "task", persona: "owner", title,
      raw_json: JSON.stringify({ event_type: "task", title, start_date: today(), notes, vendor, lifedeck_event }),
      agent_version: "heat", vendor, extracted_at: now, created_at: now, ttl: Math.floor(Date.now() / 1000) + 30 * 864e2,
    } })),
    notify && ALERT_TOPIC && sns.send(new PublishCommand({ TopicArn: ALERT_TOPIC, Subject: `LifeDeck: ${title}`.slice(0, 99), Message: notes })),
  ]);
  console.log(`${vendor} alert: ${zone.id} -- ${title}`);
}

// Freeze level with 1°F of hysteresis so a reading hovering at the line
// doesn't alert over and over.
function level(z, f, prev) {
  if (f == null) return prev || "ok";
  if (f < z.urgentF) return "urgent";
  if (f < z.warnF) return prev === "urgent" && f < z.urgentF + 1 ? "urgent" : "warn";
  return (prev === "warn" || prev === "urgent") && f < z.warnF + 1 ? prev : "ok";
}

exports.handler = async (event) => {
  // The doors' messages and their offline check share this Lambda (doors.js).
  // After the YoLink poll: alert units still offline (checkOffline), and with the pipe probes
  // fresh, time the ride-along zones (ridealong.js).
  if (event.check === "yolink") { await require("./yolink").poll({ alert, level }); await exports.checkOffline(); return require("./ridealong").run(); }
  if (event.check === "doors") return Promise.all([require("./doors").handler(event), require("./homenet").checkSilent()]);
  if (String(event.topic || "").startsWith("access/")) return require("./doors").handler(event);
  if (String(event.topic || "").startsWith("lifedeck/home/")) return require("./homenet").handler(event);
  const m = String(event.topic || "").match(/^lifedeck\/heat\/([^/]+)\/(.+)$/);
  if (!m || m[2].endsWith("/command")) return;
  const [, device, rest] = m;
  const zone = zoneOf(device);
  if (!zone || zone.sensorsOnly) { console.warn(`Unknown heat device ${device}`); return; }
  const text = Buffer.from(event.payload || "", "base64").toString("utf8").trim();
  const fields = parse(rest, text);
  if (!fields) return;

  const now = new Date().toISOString();
  const set = { ...fields, lastSeen: now, ...(fields.online === false ? {} : { online: fields.online ?? true }) };
  // When it dropped: the offline alert waits OFFLINE_GRACE_MIN (checkOffline).
  if (fields.online === false) set.offlineSince = now;
  if (fields.outdoorF != null) set.outdoorAt = now;   // the header's "outside" prefers a fresh one (getHeat)
  // ESPHome sends the relay's state when it changes (and on reconnect): when
  // it went off is when the burner's 5-minute rest started.
  if ("relay" in fields) set.relayAt = now;
  const names = Object.fromEntries(Object.keys(set).map((k, i) => [`#k${i}`, k]));
  const values = Object.fromEntries(Object.keys(set).map((k, i) => [`:v${i}`, set[k]]));
  const { Attributes: cur } = await ddb.send(new UpdateCommand({
    TableName: HEAT_TABLE, Key: { device, ts: "LATEST" }, ReturnValues: "ALL_NEW",
    UpdateExpression: "SET " + Object.keys(set).map((k, i) => `#k${i} = :v${i}`).join(", "),
    ExpressionAttributeNames: names, ExpressionAttributeValues: values,
  }));

  // One history row a minute, written when a temperature comes in.
  if ("tempF" in fields) {
    await ddb.send(new PutCommand({ TableName: HEAT_TABLE, Item: {
      device, ts: `H#${now.slice(0, 16)}`, tempF: cur.tempF, humidity: cur.humidity ?? null, setpointF: cur.setpointF ?? null,
      // The relay is the truth (the board turns it off on a lost sensor
      // even while the thermostat still says heating).
      heating: cur.relay ?? cur.action === "heating", ttl: Math.floor(Date.now() / 1000) + HISTORY_DAYS * 864e2,
    } }));
  }

  // Alerts: freeze level getting worse, offline, a sensor gone, damp.
  const flags = {};
  if ("tempF" in fields) {
    const lv = level(zone, cur.tempF, cur.alertLevel);
    if (lv !== (cur.alertLevel || "ok")) {
      flags.alertLevel = lv;
      if (lv === "urgent" || (lv === "warn" && cur.alertLevel !== "urgent"))
        await alert(zone, `${zone.label} is ${cur.tempF}°F${lv === "urgent" ? " -- pipes at risk" : ""}`,
          `${zone.label} read ${cur.tempF}°F (alert below ${lv === "urgent" ? zone.urgentF : zone.warnF}°F). Setpoint ${cur.setpointF ?? "?"}°F, ${cur.action === "heating" ? "calling for heat" : "not calling for heat"}. ${zone.minisplit ? "Check the mini-split is on and in heat mode" : `The mechanical thermostat backs it up at ${zone.backupF}°F -- check the boiler`} if it keeps falling.`);
    }
    if (cur.tempF == null && !cur.sensorAlerted) {
      flags.sensorAlerted = true;
      await alert(zone, `${zone.label} temperature sensor not reading`, zone.minisplit ? `The ${zone.label} mini-split stopped reporting its room temperature. ${backupNote(zone)}.` : `The ${zone.label} unit can't read its sensor, so it has stopped calling for heat. ${backupNote(zone)} until it's fixed.`);
    } else if (cur.tempF != null && cur.sensorAlerted) flags.sensorAlerted = false;
  }
  // Offline is alerted by checkOffline once it has lasted a while (a Wi-Fi
  // blip reconnects in seconds); back online, say so if that alert went out.
  if (fields.online !== false && cur.offlineAlerted) {
    flags.offlineAlerted = false;
    const min = Math.round((Date.parse(now) - Date.parse(cur.offlineSince || now)) / 6e4);
    await alert(zone, `${zone.label} heat unit back online`, `The ${zone.label} ${zone.minisplit ? "mini-split" : "unit"} is back on LifeDeck after ${min < 120 ? `${min} min` : `${(min / 60).toFixed(1)} h`}. Now ${cur.tempF ?? "?"}°F, setpoint ${cur.setpointF ?? "?"}°F.`, { inbox: false });
  }
  if ("humidity" in fields && zone.humidityWarn) {
    const day = today();
    if (cur.humidity > zone.humidityWarn && cur.dampAlerted !== day) {
      flags.dampAlerted = day;
      await alert(zone, `${zone.label} humidity ${cur.humidity}%`, `${zone.label} humidity is ${cur.humidity}% (alert above ${zone.humidityWarn}%). Sustained damp in a crawlspace invites mold -- check the vapor barrier, vents or a dehumidifier.`);
    }
  }
  if (Object.keys(flags).length) {
    await ddb.send(new UpdateCommand({
      TableName: HEAT_TABLE, Key: { device, ts: "LATEST" },
      UpdateExpression: "SET " + Object.keys(flags).map((k, i) => `#f${i} = :f${i}`).join(", "),
      ExpressionAttributeNames: Object.fromEntries(Object.keys(flags).map((k, i) => [`#f${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(Object.keys(flags).map((k, i) => [`:f${i}`, flags[k]])),
    }));
  }
};

exports.alert = alert;

// After each 5-minute YoLink poll: a unit whose MQTT will said offline and
// that hasn't come back within OFFLINE_GRACE_MIN gets its offline alert.
const OFFLINE_GRACE_MIN = 10;
exports.checkOffline = async () => {
  for (const zone of ZONES.filter(z => !z.sensorsOnly)) {
    const { Item: cur } = await ddb.send(new GetCommand({ TableName: HEAT_TABLE, Key: { device: zone.id, ts: "LATEST" } }));
    if (!cur || cur.online !== false || cur.offlineAlerted || Date.now() - Date.parse(cur.offlineSince || cur.lastSeen) < OFFLINE_GRACE_MIN * 6e4) continue;
    await ddb.send(new UpdateCommand({ TableName: HEAT_TABLE, Key: { device: zone.id, ts: "LATEST" },
      UpdateExpression: "SET offlineAlerted = :t", ExpressionAttributeValues: { ":t": true } }));
    const since = new Date(cur.offlineSince || cur.lastSeen).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
    await alert(zone, `${zone.label} heat unit offline`, zone.minisplit ? `The ${zone.label} mini-split dropped off LifeDeck at ${since} (its dongle's power or Wi-Fi, or the Mac Mini's relay). ${backupNote(zone)}.` : `The ${zone.label} unit dropped off at ${since} (power or Wi-Fi). If it's still running it holds its last setpoint; if it's off, the mechanical thermostat holds ${zone.backupF}°F.`);
  }
};

// A mini-split's own circuit on the panel monitor (devices/power/power_poll.py
// writes device "power": LATEST with each channel's label and watts, and an
// H# row every 5 minutes with each unit's watts by channel). The circuit is
// the one labelled "<zone label> heat pump" -- the Midea unit doesn't report
// its own power or whether the compressor runs, so this is how to tell.
// Returns label => { label, w, at, history: [{t, w}] } or null.
async function circuitPower(since, until = "H#~") {
  try {
    const [{ Item: latest }, items] = await Promise.all([
      ddb.send(new GetCommand({ TableName: HEAT_TABLE, Key: { device: "power", ts: "LATEST" } })),
      historyRows("power", since, until),
    ]);
    if (!latest?.units) return null;
    const units = JSON.parse(latest.units);
    const rows = items.map(r => { try { return [r.ts.slice(2, 18), JSON.parse(r.w)]; } catch { return null; } }).filter(Boolean);
    return zoneLabel => {
      const want = `${zoneLabel.toLowerCase()} heat pump`;
      for (const u of units) {
        const ch = (u.ch || []).find(c => !c.mains && (c.label || "").toLowerCase().startsWith(want));
        if (ch) return { label: ch.label, w: ch.w, at: u.at || latest.at,
          history: rows.map(([t, w]) => ({ t, w: w[u.unit]?.[ch.n - 1] })).filter(r => r.w != null) };
      }
      return null;
    };
  } catch (e) {
    console.error("circuitPower", e.message);
    return null;
  }
}

// Every H# row of a device between two keys -- all pages (a day of minute
// readings fits in one; weeks don't).
async function historyRows(device, a, b) {
  const out = [];
  let start;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: HEAT_TABLE, KeyConditionExpression: "device = :d AND ts BETWEEN :a AND :b",
      ExpressionAttributeValues: { ":d": device, ":a": a, ":b": b }, ExclusiveStartKey: start }));
    out.push(...(r.Items || []));
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}
exports.historyRows = historyRows;

// GET /home/heat?before=<iso>&days=N -- the charts' scroll-back: each zone's,
// YoLink sensor's and mini-split circuit's readings in the `days` before
// `before`, averaged into 15-minute steps (m: 15) so weeks of minute
// readings stay small. Oldest first; a step with any heat call is heating.
const STEP = 15;
const stepOf = t => { const m = Number(t.slice(14, 16)); return `${t.slice(0, 14)}${String(m - m % STEP).padStart(2, "0")}`; };
const avg = xs => xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length * 10) / 10 : null;
function bucket(rows, fold) {
  const by = new Map();
  for (const r of rows) { const k = stepOf(r.t); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  return [...by].map(([t, rs]) => ({ t, m: STEP, ...fold(rs) }));
}
const num = v => typeof v === "number" ? v : null;
const tempFold = rs => {
  const out = { tempF: avg(rs.map(r => num(r.tempF)).filter(v => v != null)) };
  const sp = rs.map(r => num(r.setpointF)).filter(v => v != null);
  if (sp.length) out.setpointF = sp[sp.length - 1];
  if (rs.some(r => "heating" in r)) out.heating = rs.some(r => r.heating);
  return out;
};
exports.getHeatHistory = async (before, days) => {
  const end = Date.parse(before);
  if (!Number.isFinite(end)) return { zones: {}, sensors: {}, power: {} };
  const a = `H#${new Date(end - days * 864e5).toISOString().slice(0, 16)}`, b = `H#${new Date(end).toISOString().slice(0, 16)}`;
  const rowsOf = items => items.map(r => ({ ...r, t: r.ts.slice(2, 18) }));
  const power = ZONES.some(z => z.minisplit) ? await circuitPower(a, b) : null;
  const zones = {}, powerOut = {};
  await Promise.all(ZONES.filter(z => !z.sensorsOnly).map(async z => {
    zones[z.id] = bucket(rowsOf(await historyRows(z.id, a, b)), tempFold);
    const p = z.minisplit && power ? power(z.label) : null;
    if (p) powerOut[z.id] = bucket(p.history, rs => ({ w: avg(rs.map(r => r.w).filter(v => typeof v === "number")) }));
  }));
  const yl = require("./yolink");
  const sensors = {};
  await Promise.all(yl.SENSORS.map(async s => { sensors[s.id] = bucket(rowsOf(await historyRows(yl.key(s), a, b)), tempFold); }));
  return { zones, sensors, power: powerOut };
};

// GET /home/heat -- each zone with its limits, latest state and the last
// `hours` of readings (oldest first), plus the YoLink sensors (yolink.js).
exports.getHeat = async (hours = 24) => {
  const since = `H#${new Date(Date.now() - hours * 36e5).toISOString().slice(0, 16)}`;
  const power = ZONES.some(z => z.minisplit) ? await circuitPower(since) : null;
  const zones = await Promise.all(ZONES.map(async z => {
    if (z.sensorsOnly) return { ...z, state: null, history: [] };
    const [{ Item: latest }, hist] = await Promise.all([
      ddb.send(new GetCommand({ TableName: HEAT_TABLE, Key: { device: z.id, ts: "LATEST" } })),
      ddb.send(new QueryCommand({ TableName: HEAT_TABLE, KeyConditionExpression: "device = :d AND ts BETWEEN :a AND :b",
        ExpressionAttributeValues: { ":d": z.id, ":a": since, ":b": "H#~" } })),
    ]);
    const { device, ts, ...state } = latest || {};
    return { ...z, state: latest ? state : null, history: (hist.Items || []).map(r => ({ t: r.ts.slice(2), tempF: r.tempF, humidity: r.humidity, setpointF: r.setpointF, heating: r.heating })),
      ...(z.minisplit && power ? { power: power(z.label) } : {}) };
  }));
  // YoLink sensors ride along: on their zone's card, or as rooms of their own.
  const sensors = await require("./yolink").sensors(hours);
  zones.forEach(z => { z.sensors = sensors.filter(s => s.zone === z.id); });
  return { zones, rooms: sensors.filter(s => !zoneOf(s.zone)), outdoor: outside(zones, await outdoor()) };
};

// "Outside now": a mini-split's outdoor unit measures it at the house, so a
// reading from the last 30 minutes beats the forecast's (Open-Meteo keeps
// today's low/high). An idle or off unit sends none (parse), so it falls
// back to the forecast then.
function outside(zones, forecast) {
  const unit = zones.filter(z => z.minisplit && z.state?.outdoorF != null && Date.now() - Date.parse(z.state.outdoorAt || 0) < 18e5)
    .sort((a, b) => Date.parse(b.state.outdoorAt) - Date.parse(a.state.outdoorAt))[0];
  if (!unit) return forecast && { ...forecast, source: "forecast" };
  return { ...(forecast || {}), tempF: unit.state.outdoorF, at: unit.state.outdoorAt, source: unit.label };
}

// The temperature outside now, and today's low/high (Open-Meteo, no key).
// Kept 10 minutes per warm Lambda; a slow or failed lookup is just left out.
let outdoorCache = { at: 0, v: null };
async function outdoor() {
  if (!OUTDOOR) return null;
  if (Date.now() - outdoorCache.at < 6e5) return outdoorCache.v;
  try {
    const q = new URLSearchParams({ latitude: OUTDOOR.lat, longitude: OUTDOOR.lon, current: "temperature_2m",
      daily: "temperature_2m_min,temperature_2m_max", temperature_unit: "fahrenheit", timezone: "America/New_York", forecast_days: "1" });
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`open-meteo ${r.status}`);
    const j = await r.json();
    const v = { tempF: j.current?.temperature_2m ?? null, lowF: j.daily?.temperature_2m_min?.[0] ?? null,
      highF: j.daily?.temperature_2m_max?.[0] ?? null, at: j.current?.time || null };
    outdoorCache = { at: Date.now(), v };
    return v;
  } catch (e) { console.log("outdoor", e.message); return outdoorCache.v; }
}

// POST /home/heat {device, setpointF}, {device, mode} or {device, fan} -- a heat board's
// setpoint is a retained command, so a board that's offline picks it up when
// it reconnects. A mini-split also answers to its own remote, so its commands
// aren't retained: whichever was used last -- the remote or the app -- wins,
// and a dongle that reconnects doesn't undo what the remote did since.
let iotData;
async function dataClient() {
  if (!iotData) {
    const { endpointAddress } = await new IoTClient({}).send(new DescribeEndpointCommand({ endpointType: "iot:Data-ATS" }));
    iotData = new IoTDataPlaneClient({ endpoint: `https://${endpointAddress}` });
  }
  return iotData;
}
const MODES = ["off", "heat", "cool", "heat_cool", "dry", "fan_only"];
const FANS = ["auto", "low", "medium", "high"];
exports.setHeat = async ({ device, setpointF, mode, fan }) => {
  const z = zoneOf(device);
  if (!z || z.sensorsOnly) return { status: 404, body: { error: "Unknown zone" } };
  if (fan != null) {
    if (!z.minisplit) return { status: 400, body: { error: "Only a mini-split has a fan setting" } };
    if (!FANS.includes(fan)) return { status: 400, body: { error: "fan must be auto, low, medium or high" } };
    await (await dataClient()).send(new IotPublish({
      topic: `lifedeck/heat/${device}/climate/heat/fan_mode/command`, qos: 1, retain: false, payload: Buffer.from(fan.toUpperCase()),
    }));
    return { status: 200, body: { device, fan } };
  }
  if (mode != null) {
    if (!z.minisplit) return { status: 400, body: { error: "Only a mini-split turns on and off from here" } };
    if (!MODES.includes(mode)) return { status: 400, body: { error: "Unknown mode" } };
    await (await dataClient()).send(new IotPublish({
      topic: `lifedeck/heat/${device}/climate/heat/mode/command`, qos: 1, retain: false, payload: Buffer.from(mode.toUpperCase()),
    }));
    await ddb.send(new UpdateCommand({ TableName: HEAT_TABLE, Key: { device, ts: "LATEST" },
      UpdateExpression: "SET requestedMode = :m, requestedModeAt = :t", ExpressionAttributeValues: { ":m": mode, ":t": new Date().toISOString() } }));
    return { status: 200, body: { device, mode } };
  }
  const f = Number(setpointF);
  if (!isFinite(f)) return { status: 400, body: { error: "setpointF required" } };
  const clamped = Math.min(z.maxF, Math.max(z.minF, Math.round(f * 2) / 2));
  await (await dataClient()).send(new IotPublish({
    topic: `lifedeck/heat/${device}/climate/heat/target_temperature/command`, qos: 1, retain: !z.minisplit, payload: Buffer.from(String(toC(clamped))),
  }));
  await ddb.send(new UpdateCommand({ TableName: HEAT_TABLE, Key: { device, ts: "LATEST" },
    UpdateExpression: "SET requestedF = :f, requestedAt = :t", ExpressionAttributeValues: { ":f": clamped, ":t": new Date().toISOString() } }));
  return { status: 200, body: { device, setpointF: clamped } };
};
