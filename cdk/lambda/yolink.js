// ─── YOLINK SENSORS ───────────────────────────────────────────────────────────
// Battery LoRa temperature sensors on a YoLink hub, read every 5 minutes
// from YoLink's cloud API (no local API on the YS1603 hub). Each one is
// mapped in HEAT_YOLINK (cdk/config.json "heat"."yolink"): a room sensor
// (air temperature, maybe humidity) or a baseboard probe (clipped to the
// pipe -- shows whether hot water actually reaches the zone), optionally
// tied to a heat zone. Rows go in the heat table as yolink-<deviceId>:
// LATEST plus a history row per new report. Room sensors with warnF raise
// freeze alerts like the zones do; all raise offline and low-battery ones.
// Credentials: SSM /tripdeck/yolink-uaid and /tripdeck/yolink-secret
// (SecureString) -- the YoLink app's User Access Credentials.

const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { SSMClient, GetParametersCommand } = require("@aws-sdk/client-ssm");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const HEAT_TABLE = process.env.HEAT_TABLE_NAME;
const SENSORS = JSON.parse(process.env.HEAT_YOLINK || "[]");
const API = "https://api.yosmart.com/open/yolink";
const HISTORY_DAYS = 400;   // the charts scroll back through it (heat.getHeatHistory)
const LOW_BATTERY = 1;   // YoLink reports 0-4

const toF = c => Math.round((c * 9 / 5 + 32) * 10) / 10;
const key = s => `yolink-${s.id}`;

// Access token (2 h) and the device list (each device's own token) kept
// for the life of the container; dropped on any API error.
let creds, token, devices;
async function auth() {
  if (token && token.until > Date.now()) return token.value;
  if (!creds) {
    const { Parameters } = await new SSMClient({}).send(new GetParametersCommand({ Names: ["/tripdeck/yolink-uaid", "/tripdeck/yolink-secret"], WithDecryption: true }));
    creds = Object.fromEntries(Parameters.map(p => [p.Name.split("-").pop(), p.Value]));
  }
  const r = await fetch(`${API}/token`, { method: "POST", body: new URLSearchParams({ grant_type: "client_credentials", client_id: creds.uaid, client_secret: creds.secret }) });
  const j = await r.json();
  if (!j.access_token) throw new Error(`YoLink token: ${j.msg || r.status}`);
  token = { value: j.access_token, until: Date.now() + (j.expires_in - 300) * 1000 };
  return token.value;
}
async function call(method, extra = {}) {
  const r = await fetch(`${API}/v2/api`, {
    method: "POST", headers: { Authorization: `Bearer ${await auth()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ method, time: Date.now(), ...extra }),
  });
  const j = await r.json();
  if (j.code !== "000000") { token = devices = null; throw new Error(`YoLink ${method}: ${j.code} ${j.desc || ""}`); }
  return j.data;
}

async function update(s, set) {
  const k = Object.keys(set);
  const { Attributes } = await ddb.send(new UpdateCommand({
    TableName: HEAT_TABLE, Key: { device: key(s), ts: "LATEST" }, ReturnValues: "ALL_NEW",
    UpdateExpression: "SET " + k.map((x, i) => `#k${i} = :v${i}`).join(", "),
    ExpressionAttributeNames: Object.fromEntries(k.map((x, i) => [`#k${i}`, x])),
    ExpressionAttributeValues: Object.fromEntries(k.map((x, i) => [`:v${i}`, set[x]])),
  }));
  return Attributes;
}

async function readOne(s, { alert, level }) {
  const d = devices.find(x => x.deviceId === s.id);
  if (!d) { console.warn(`YoLink ${s.id} (${s.label}) not on the account`); return; }
  const data = await call(`${d.type}.getState`, { targetDevice: d.deviceId, token: d.token });
  const st = data.state || {};
  const { Item: prev = {} } = await ddb.send(new GetCommand({ TableName: HEAT_TABLE, Key: { device: key(s), ts: "LATEST" } }));
  const reportAt = data.reportAt || null;
  const set = { online: !!data.online, battery: st.battery ?? null, reportAt, lastPolled: new Date().toISOString() };
  if (st.temperature != null) set.tempF = toF(st.temperature);
  if (s.kind === "room" && d.modelName !== "YS8004-UC" && st.humidity != null) set.humidity = Math.round(st.humidity);
  const cur = await update(s, set);

  // One history row per new report (the sensor reports on its own interval
  // or on a change), keyed by the report's minute.
  if (reportAt && reportAt !== prev.reportAt && cur.tempF != null) {
    await ddb.send(new PutCommand({ TableName: HEAT_TABLE, Item: {
      device: key(s), ts: `H#${reportAt.slice(0, 16)}`, tempF: cur.tempF, humidity: cur.humidity ?? null,
      ttl: Math.floor(Date.now() / 1000) + HISTORY_DAYS * 864e2,
    } }));
  }

  const flags = {};
  if (s.warnF != null && reportAt !== prev.reportAt) {
    const lv = level(s, cur.tempF, cur.alertLevel);
    if (lv !== (cur.alertLevel || "ok")) {
      flags.alertLevel = lv;
      if (lv === "urgent" || (lv === "warn" && cur.alertLevel !== "urgent"))
        await alert(s, `${s.label} is ${cur.tempF}°F${lv === "urgent" ? " -- pipes at risk" : ""}`,
          `The ${s.label} YoLink sensor read ${cur.tempF}°F (alert below ${lv === "urgent" ? s.urgentF : s.warnF}°F). Check the heat for that area.`, { vendor: "YoLink" });
    }
  }
  if (!cur.online && !cur.offlineAlerted) {
    flags.offlineAlerted = true;
    await alert(s, `${s.label} sensor offline`, `The ${s.label} YoLink sensor stopped reporting (battery, or out of the hub's range). The YoLink hub itself is on router port LAN 3.`, { vendor: "YoLink" });
  } else if (cur.online && cur.offlineAlerted) flags.offlineAlerted = false;
  if (cur.battery != null && cur.battery <= LOW_BATTERY && !cur.batteryAlerted) {
    flags.batteryAlerted = true;
    await alert(s, `${s.label} sensor battery low`, `The ${s.label} YoLink sensor's battery is low (${cur.battery}/4). It takes 2 AAA lithium batteries.`, { notify: false, vendor: "YoLink" });
  } else if (cur.battery > LOW_BATTERY && cur.batteryAlerted) flags.batteryAlerted = false;
  if (Object.keys(flags).length) await update(s, flags);
}

// The 5-minute poll (EventBridge {check: "yolink"} into heat.js).
exports.poll = async (helpers) => {
  if (!SENSORS.length) return;
  if (!devices) devices = (await call("Home.getDeviceList")).devices;
  for (const s of SENSORS) {
    try { await readOne(s, helpers); }
    catch (e) { console.error(`YoLink ${s.label}: ${e.message}`); }
  }
};

// For GET /home/heat: each sensor with its latest state and the last
// `hours` of readings (oldest first).
exports.sensors = (hours) => {
  const since = `H#${new Date(Date.now() - hours * 36e5).toISOString().slice(0, 16)}`;
  return Promise.all(SENSORS.map(async s => {
    const [{ Item: latest }, hist] = await Promise.all([
      ddb.send(new GetCommand({ TableName: HEAT_TABLE, Key: { device: key(s), ts: "LATEST" } })),
      ddb.send(new QueryCommand({ TableName: HEAT_TABLE, KeyConditionExpression: "device = :d AND ts BETWEEN :a AND :b",
        ExpressionAttributeValues: { ":d": key(s), ":a": since, ":b": "H#~" } })),
    ]);
    const { device, ts, ...state } = latest || {};
    return { ...s, state: latest ? state : null, history: (hist.Items || []).map(r => ({ t: r.ts.slice(2), tempF: r.tempF, humidity: r.humidity })) };
  }));
};

exports.SENSORS = SENSORS;
exports.key = key;
