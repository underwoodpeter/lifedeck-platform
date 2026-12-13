// ─── HOME DOORS ───────────────────────────────────────────────────────────────
// One ESP32 door controller per door (a hard-wired strike in the frame, a
// relay pulse opens it). The board speaks its own small MQTT protocol:
//   access/<device>/command    {"command":"OPEN","request_id","duration_ms"}
//   access/<device>/event      {"request_id","result":"relay_closed"}
//   access/<device>/heartbeat  {"status","rssi","uptime_s","reset_reason","firmware"} every 60 s
// The heat Lambda hands those to handler() here (and the 5-minute offline
// check, {check:"doors"}); getDoors / openDoor back GET and POST /home/doors
// (index.js). Doors come from HOME_DOORS (cdk/config.json "heat"."doors").
// State lives in the heat table: LATEST per door, plus D#<iso> history rows.
// A door with a "mac" also shows which Wi-Fi AP it's on, from the always-on
// Mac's AP poller row ("home"."aps" in the heartbeat table).
//
// An OPEN is never retained -- a board that reconnects later must not fire.
// It has no lock sensor: LifeDeck knows opens and online/offline, not
// "locked". A hidden key covers a power cut.

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, QueryCommand, GetCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { IoTClient, DescribeEndpointCommand } = require("@aws-sdk/client-iot");
const { IoTDataPlaneClient, PublishCommand } = require("@aws-sdk/client-iot-data-plane");
const { randomUUID } = require("crypto");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const TABLE = process.env.HEAT_TABLE_NAME;
const DOORS = JSON.parse(process.env.HOME_DOORS || "[]");
const APS = JSON.parse(process.env.HOME_STATUS || "null")?.aps;
const BEATS = process.env.MINI_HEARTBEAT_TABLE;
const HISTORY_DAYS = 90;
const OFFLINE_MS = 5 * 6e4;      // heartbeats come every 60 s
const COOLDOWN_MS = 3000;

const doorOf = id => DOORS.find(d => d.id === id);
const ttl = () => Math.floor(Date.now() / 1000) + HISTORY_DAYS * 864e2;
const latest = async device => (await ddb.send(new GetCommand({ TableName: TABLE, Key: { device, ts: "LATEST" } }))).Item;
const setLatest = (device, fields, remove = []) => {
  const keys = Object.keys(fields);
  return ddb.send(new UpdateCommand({
    TableName: TABLE, Key: { device, ts: "LATEST" },
    UpdateExpression: (keys.length ? "SET " + keys.map((k, i) => `#k${i} = :v${i}`).join(", ") : "") + (remove.length ? " REMOVE " + remove.map((k, i) => `#r${i}`).join(", ") : ""),
    ExpressionAttributeNames: { ...Object.fromEntries(keys.map((k, i) => [`#k${i}`, k])), ...Object.fromEntries(remove.map((k, i) => [`#r${i}`, k])) },
    ...(keys.length ? { ExpressionAttributeValues: Object.fromEntries(keys.map((k, i) => [`:v${i}`, fields[k]])) } : {}),
  }));
};
// History keys are D#<iso>#<random>, so two rows in the same millisecond don't collide.
const rowKey = (d = new Date()) => `D#${d.toISOString()}#${randomUUID().slice(0, 6)}`;
const log = (device, row) => ddb.send(new PutCommand({ TableName: TABLE, Item: { device, ts: rowKey(), ttl: ttl(), ...row } }));

exports.handler = async (event) => {
  if (event.check === "doors") return checkOffline();
  const m = String(event.topic || "").match(/^access\/([^/]+)\/(heartbeat|event)$/);
  if (!m) return;
  const [, device, kind] = m;
  const door = doorOf(device);
  if (!door) return;
  let msg = {};
  try { msg = JSON.parse(Buffer.from(event.payload || "", "base64").toString("utf8")); } catch { return; }
  const now = new Date().toISOString();
  const cur = await latest(device) || {};

  if (kind === "heartbeat") {
    await setLatest(device, { lastSeen: now, rssi: msg.rssi ?? null, uptimeS: msg.uptime_s ?? null, firmware: msg.firmware ?? null, resetReason: msg.reset_reason ?? null, offlineAlerted: false });
    // Uptime going backwards is a restart (power cut, crash); a heartbeat after an alert is the door back.
    if (cur.uptimeS != null && msg.uptime_s != null && msg.uptime_s < cur.uptimeS) await log(device, { kind: "restart", detail: msg.reset_reason || "" });
    if (cur.offlineAlerted) await log(device, { kind: "online" });
    return;
  }

  // An event: the relay pulsed. Ours (from openDoor) gets its row confirmed;
  // anything else was opened from another app.
  const pending = cur.pendingOpen;
  if (pending?.id && pending.id === msg.request_id) {
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: { device, ts: pending.ts },
      UpdateExpression: "SET #r = :r, confirmedAt = :t", ExpressionAttributeNames: { "#r": "result" }, ExpressionAttributeValues: { ":r": msg.result || "done", ":t": now } }));
    await setLatest(device, { lastSeen: now }, ["pendingOpen"]);
  } else {
    await log(device, { kind: "open", by: "other", requestId: msg.request_id || null, result: msg.result || "done" });
    await setLatest(device, { lastSeen: now });
  }
};

// Every 5 minutes: a door with no heartbeat for 5 minutes is offline --
// one Inbox item and notification until it comes back.
async function checkOffline() {
  const { alert } = require("./heat");
  for (const door of DOORS) {
    const cur = await latest(door.id);
    if (!cur?.lastSeen || cur.offlineAlerted || Date.now() - Date.parse(cur.lastSeen) < OFFLINE_MS) continue;
    await setLatest(door.id, { offlineAlerted: true });
    await log(door.id, { kind: "offline" });
    await alert(door, `${door.label} door offline`,
      `The ${door.label} door controller hasn't checked in since ${new Date(cur.lastSeen).toLocaleString("en-US", { timeZone: "America/New_York" })} (power or Wi-Fi). It can't be opened from LifeDeck until it's back -- use the key.`);
  }
}

// GET /home/doors -- each door, its latest state and recent activity (newest first).
// {ap, ssid, rssi} per MAC from the AP poller's latest run (every 5 min; older than 15 is stale).
async function wifiClients() {
  if (!APS || !BEATS || !DOORS.some(d => d.mac)) return {};
  const { Item } = await ddb.send(new GetCommand({ TableName: BEATS, Key: { device_id: APS } })).catch(() => ({}));
  if (!Item?.last_seen_at || Date.now() - Date.parse(Item.last_seen_at) > 15 * 6e4) return {};
  return Object.fromEntries(Object.entries(Item.clients || {}).map(([mac, v]) => {
    const [ap, ssid, rssi] = String(v).split("|");
    return [mac.toUpperCase(), { ap, ssid: ssid.trim(), rssi: Number(rssi) || null }];
  }));
}

exports.getDoors = async () => {
  const wifi = await wifiClients();
  return { doors: await Promise.all(DOORS.map(async d => {
    const [cur, hist] = await Promise.all([latest(d.id), ddb.send(new QueryCommand({ TableName: TABLE,
      KeyConditionExpression: "device = :d AND begins_with(ts, :p)", ExpressionAttributeValues: { ":d": d.id, ":p": "D#" }, ScanIndexForward: false, Limit: 30 }))]);
    const { device, ts, ...state } = cur || {};
    return { id: d.id, label: d.label, state: cur ? state : null, via: (d.mac && wifi[d.mac.toUpperCase()]) || null,
      history: (hist.Items || []).map(r => ({ id: r.ts, t: r.ts.split("#")[1], kind: r.kind, by: r.by, result: r.result, requestId: r.requestId, detail: r.detail })) };
  })) };
};

// POST /home/doors {device} -- open it: a one-off command, at most one
// every few seconds per door, logged before it's sent.
let iotData;
async function dataClient() {
  if (!iotData) {
    const { endpointAddress } = await new IoTClient({}).send(new DescribeEndpointCommand({ endpointType: "iot:Data-ATS" }));
    iotData = new IoTDataPlaneClient({ endpoint: `https://${endpointAddress}` });
  }
  return iotData;
}
exports.openDoor = async ({ device }) => {
  const door = doorOf(device);
  if (!door) return { status: 404, body: { error: "Unknown door" } };
  const now = new Date(), id = randomUUID(), ts = rowKey(now);
  try {
    await ddb.send(new UpdateCommand({ TableName: TABLE, Key: { device, ts: "LATEST" },
      UpdateExpression: "SET lastOpenAt = :n, pendingOpen = :p",
      ConditionExpression: "attribute_not_exists(lastOpenAt) OR lastOpenAt < :c",
      ExpressionAttributeValues: { ":n": now.toISOString(), ":c": new Date(now - COOLDOWN_MS).toISOString(), ":p": { id, ts } } }));
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") return { status: 429, body: { error: "Just opened -- give it a few seconds" } };
    throw e;
  }
  await ddb.send(new PutCommand({ TableName: TABLE, Item: { device, ts, kind: "open", by: "lifedeck", requestId: id, result: "sent", ttl: ttl() } }));
  await (await dataClient()).send(new PublishCommand({ topic: `access/${device}/command`, qos: 1, retain: false,
    payload: Buffer.from(JSON.stringify({ command: "OPEN", request_id: id, duration_ms: door.pulseMs || 1000 })) }));
  const cur = await latest(device);
  const online = !!cur?.lastSeen && Date.now() - Date.parse(cur.lastSeen) < OFFLINE_MS;
  return { status: 200, body: { requestId: id, online } };
};
