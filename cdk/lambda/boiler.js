// ─── BOILER MINUTES, DAY BY DAY ───────────────────────────────────────────────
// For pricing oil: GET /home/heat?boiler=<YYYY-MM-DD> gives, for each UTC day
// from then to today, how long the boiler ran and which thermostat called in
// each zone. The app divides the gallons of one fill-to-full delivery by the
// boiler hours since the one before to get the burner's gallons an hour.
//
// The calls come from each zone board's relay and, for calls the board
// didn't make (a mechanical backup, or a zone with no board), from its
// baseboard pipe probe warming. The same reading as app/src/lib/heatsystem.js
// -- keep the two in step. A finished day is kept as a D# row on device
// "boiler", so weeks cost one query per day only the first time.
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, QueryCommand } = require("@aws-sdk/lib-dynamodb");
const { historyRows } = require("./heat");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const HEAT_TABLE = process.env.HEAT_TABLE_NAME;
const ZONES = JSON.parse(process.env.HEAT_ZONES || "[]");
const MIN = 6e4, DAY = 864e5;
const tOf = t => Date.parse(t + ":00Z");

// Pipe warm-ups (as heatsystem.js): 3°F within 20 minutes, or 6°F within 45,
// starts one about 5 minutes before the first warm reading; it lasts to the peak.
function warmUps(rs) {
  const out = [];
  let cur = null;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i], next = rs[i + 1];
    if (!cur) {
      if (next && ((next.f - r.f >= 3 && next.at - r.at <= 20 * MIN) || (next.f - r.f >= 6 && next.at - r.at <= 45 * MIN))) cur = { start: Math.max(r.at, next.at - 5 * MIN), end: next.at, peakF: next.f };
      continue;
    }
    if (r.f >= cur.peakF) { cur.peakF = r.f; cur.end = r.at; }
    else if (r.f < cur.peakF - 2) { out.push(cur); cur = null; i--; }
  }
  if (cur) out.push(cur);
  return out.map(w => ({ ...w, end: Math.max(w.end, w.start + 3 * MIN) }));
}
function boardRuns(rows) {
  const out = [];
  let cur = null;
  for (const r of rows) {
    if (!r.heating) continue;
    const at = tOf(r.ts.slice(2, 18));
    if (cur && at - cur.end <= 10 * MIN) cur.end = at + MIN; else { cur && out.push(cur); cur = { start: at, end: at + MIN }; }
  }
  if (cur) out.push(cur);
  return out;
}
const join = spans => [...spans].sort((a, b) => a.start - b.start).reduce((out, s) => {
  const last = out[out.length - 1];
  if (last && s.start <= last.end) last.end = Math.max(last.end, s.end); else out.push({ ...s });
  return out;
}, []);
const minutes = spans => Math.round(spans.reduce((t, s) => t + s.end - s.start, 0) / MIN);

// One UTC day. Readings from an hour either side so a call across midnight
// is seen whole; it counts toward the day it started.
async function computeDay(day) {
  const a = Date.parse(day + "T00:00:00Z"), b = a + DAY;
  const key = ms => `H#${new Date(ms).toISOString().slice(0, 16)}`;
  const yl = require("./yolink");
  const zones = {}, all = [];
  await Promise.all(ZONES.filter(z => !z.minisplit).map(async z => {
    const [board, pipes] = await Promise.all([
      z.sensorsOnly ? [] : historyRows(z.id, key(a - 36e5), key(b + 36e5)),
      Promise.all(yl.SENSORS.filter(s => s.zone === z.id && s.kind === "baseboard").map(s => historyRows(yl.key(s), key(a - 36e5), key(b + 36e5)))),
    ]);
    const runs = boardRuns(board);
    const ups = pipes.flatMap(rows => warmUps(rows.filter(r => typeof r.tempF === "number").map(r => ({ at: tOf(r.ts.slice(2, 18)), f: r.tempF }))));
    const other = ups.filter(w => !runs.some(r => r.start - 10 * MIN <= w.end && r.end >= w.start));
    const inDay = s => s.start >= a && s.start < b;
    const myRuns = runs.filter(inDay), myOther = other.filter(inDay);
    all.push(...myRuns, ...myOther);
    // Covered: the zone had something reporting that day (a board, or a pipe probe).
    const covered = board.some(r => tOf(r.ts.slice(2, 18)) >= a) || pipes.some(rows => rows.some(r => tOf(r.ts.slice(2, 18)) >= a && tOf(r.ts.slice(2, 18)) < b));
    zones[z.id] = { board: minutes(myRuns), boardCalls: myRuns.length, other: minutes(myOther), otherCalls: myOther.length, covered };
  }));
  const runs = join(all);
  return { day, minutes: minutes(runs), runs: runs.length, zones };
}

exports.days = async (from) => {
  const today = new Date().toISOString().slice(0, 10);
  const start = Math.max(Date.parse(from + "T00:00:00Z") || 0, Date.now() - 120 * DAY);
  const list = [];
  for (let t = start; new Date(t).toISOString().slice(0, 10) <= today; t += DAY) list.push(new Date(t).toISOString().slice(0, 10));
  const kept = new Map();
  let k;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: HEAT_TABLE, KeyConditionExpression: "device = :d AND ts BETWEEN :a AND :b",
      ExpressionAttributeValues: { ":d": "boiler", ":a": `D#${list[0]}`, ":b": `D#${today}` }, ExclusiveStartKey: k }));
    for (const it of r.Items || []) kept.set(it.ts.slice(2), it.data);
    k = r.LastEvaluatedKey;
  } while (k);
  const out = await Promise.all(list.map(async day => {
    if (kept.has(day)) return kept.get(day);
    const d = await computeDay(day);
    if (day < today) await ddb.send(new PutCommand({ TableName: HEAT_TABLE, Item: { device: "boiler", ts: `D#${day}`, data: d,
      ttl: Math.floor(Date.now() / 1000) + 400 * 86400 } }));
    return d;
  }));
  return { days: out };
};
exports.warmUps = warmUps;
