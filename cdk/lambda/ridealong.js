// ─── RIDE-ALONG HEAT ──────────────────────────────────────────────────────────
// A zone that only needs keeping warm (the crawlspace) takes its heat while
// another zone is calling, or just after, when the boiler is already firing
// or still full of hot water -- instead of starting the burner on its own.
// A zone opts in with "rideAlong": { lowF, highF, afterMin } in its HEAT_ZONES
// entry: its board's setpoint goes to highF while another zone calls and for
// afterMin (15) minutes after, and back to lowF otherwise. Runs after each
// 5-minute YoLink poll (heat.js), since a zone with no board (the tenant's)
// only shows its calls on its baseboard pipe probe.
//
// The board still does the switching (5 minutes on / off at least, its own
// deadband), and keeps the last setpoint if the cloud goes quiet; lowF is the
// floor it holds on its own, and the mechanical backup is below that.
// A setpoint changed by hand in the app is left alone until the next switch.
const { DynamoDBClient } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const HEAT_TABLE = process.env.HEAT_TABLE_NAME;
const ZONES = JSON.parse(process.env.HEAT_ZONES || "[]");
const MIN = 6e4;
const tOf = t => Date.parse(t + ":00Z");
const label = z => z.title || z.label || z.id;

// Which other zones are heating now (or stopped within afterMin): from a
// board's relay, or a pipe probe's warm-up (boiler.js warmUps -- an
// unfinished one ends at its latest warm reading). Pure, for the tests.
function decide({ zone, others, now }) {
  const { lowF, highF, afterMin = 15 } = zone.rideAlong;
  const recent = at => at != null && now - at <= afterMin * MIN;
  const why = others.filter(o => o.relay || recent(o.relayOffAt) || o.warmUps.some(w => recent(w.end))).map(o => o.label);
  return { setF: why.length ? highF : lowF, why };
}
exports.decide = decide;

const latest = device => ddb.send(new GetCommand({ TableName: HEAT_TABLE, Key: { device, ts: "LATEST" } })).then(r => r.Item || {});

exports.run = async () => {
  const riders = ZONES.filter(z => z.rideAlong && !z.sensorsOnly && !z.minisplit);
  if (!riders.length) return;
  const { historyRows, setHeat } = require("./heat");
  const { warmUps } = require("./boiler");
  const yl = require("./yolink");
  const now = Date.now();
  const since = `H#${new Date(now - 90 * MIN).toISOString().slice(0, 16)}`;
  for (const zone of riders) {
    try {
      const others = await Promise.all(ZONES.filter(o => o !== zone && !o.minisplit).map(async o => {
        const st = o.sensorsOnly ? {} : await latest(o.id);
        const pipes = await Promise.all(yl.SENSORS.filter(s => s.zone === o.id && s.kind === "baseboard").map(s => historyRows(yl.key(s), since, "H#~")));
        return { label: label(o), relay: !!st.relay, relayOffAt: st.relay === false && st.relayAt ? Date.parse(st.relayAt) : null,
          warmUps: pipes.flatMap(rows => warmUps(rows.filter(r => typeof r.tempF === "number").map(r => ({ at: tOf(r.ts.slice(2, 18)), f: r.tempF })))) };
      }));
      const { setF, why } = decide({ zone, others, now });
      const me = await latest(zone.id);
      const whyText = why.length ? `${why.join(" + ")} heating` : "no other zone heating";
      if (me.rideAlongF === setF) {
        if (me.rideAlongWhy !== whyText) await save(zone.id, { rideAlongWhy: whyText });
        continue;
      }
      await setHeat({ device: zone.id, setpointF: setF });
      await save(zone.id, { rideAlongF: setF, rideAlongAt: new Date(now).toISOString(), rideAlongWhy: whyText });
      console.log(`ride-along ${zone.id}: ${setF}°F (${whyText})`);
    } catch (e) { console.error(`ride-along ${zone.id}: ${e.message}`); }
  }
};

function save(device, set) {
  const k = Object.keys(set);
  return ddb.send(new UpdateCommand({ TableName: HEAT_TABLE, Key: { device, ts: "LATEST" },
    UpdateExpression: "SET " + k.map((x, i) => `#k${i} = :v${i}`).join(", "),
    ExpressionAttributeNames: Object.fromEntries(k.map((x, i) => [`#k${i}`, x])),
    ExpressionAttributeValues: Object.fromEntries(k.map((x, i) => [`:v${i}`, set[x]])) }));
}
