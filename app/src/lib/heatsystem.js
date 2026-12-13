// ─── THE HEATING SYSTEM AS ONE PICTURE ────────────────────────────────────────
// From GET /home/heat: what the boiler did, zone by zone, and what the
// mini-splits drew. A board only knows its own relay, so each zone's
// baseboard pipe probe (YoLink) fills in the rest -- a pipe that warms
// while the board isn't calling means hot water came from somewhere else:
// the zone's mechanical backup thermostat, or for a zone with no board (the
// tenant's) its own thermostat. Oil isn't metered; the boiler's running
// time (every zone's calls joined up) stands in for it.
const MIN = 6e4;
const tOf = t => Date.parse(t + ":00Z");

// Pipe warm-ups: a rise of 3°F within 20 minutes, or 6°F within 45 (a
// probe reports less often when it's quiet), starts one -- about 5 minutes
// before the first warm reading, since the quiet report before it can be
// half an hour old; it
// lasts until the peak (once the pipe falls 2°F below it, the water's off).
export function warmUps(history = []) {
  const rs = history.filter(r => typeof r.tempF === "number" && r.t).map(r => ({ at: tOf(r.t), f: r.tempF }));
  const out = [];
  let cur = null;
  for (let i = 0; i < rs.length; i++) {
    const r = rs[i], next = rs[i + 1];
    if (!cur) {
      if (next && ((next.f - r.f >= 3 && next.at - r.at <= 20 * MIN) || (next.f - r.f >= 6 && next.at - r.at <= 45 * MIN))) cur = { start: Math.max(r.at, next.at - 5 * MIN), fromF: r.f, end: next.at, peakF: next.f };
      continue;
    }
    if (r.f >= cur.peakF) { cur.peakF = r.f; cur.end = r.at; }
    else if (r.f < cur.peakF - 2) { out.push(cur); cur = null; i--; }
  }
  if (cur) out.push(cur);
  return out.map(w => ({ ...w, minutes: Math.max(3, Math.round((w.end - w.start) / MIN)) }));
}

// Runs of minutes a board's relay was on: [{start, end}].
function boardRuns(history) {
  const out = [];
  let cur = null;
  for (const r of history) {
    const at = tOf(r.t);
    if (r.heating) { if (cur && at - cur.end <= 10 * MIN) cur.end = at + MIN; else { cur && out.push(cur); cur = { start: at, end: at + MIN }; } }
  }
  if (cur) out.push(cur);
  return out;
}

const join = spans => spans.sort((a, b) => a.start - b.start).reduce((out, s) => {
  const last = out[out.length - 1];
  if (last && s.start <= last.end) last.end = Math.max(last.end, s.end); else out.push({ ...s });
  return out;
}, []);
const minutesOf = spans => Math.round(spans.reduce((t, s) => t + s.end - s.start, 0) / MIN);
const avg = a => a.length ? Math.round(a.reduce((s, v) => s + v, 0) / a.length * 10) / 10 : null;

export function heatSystem(heat, hours = 24, now = Date.now()) {
  const since = now - hours * 36e5;
  const inWindow = h => (h || []).filter(r => r.t && tOf(r.t) >= since);
  const zones = heat?.zones || [];
  const boilerSpans = [];
  const out = zones.map(z => {
    const h = inWindow(z.history);
    const temps = h.map(r => r.tempF).filter(v => typeof v === "number"), sets = h.map(r => r.setpointF).filter(v => typeof v === "number");
    const s = z.state || {};
    const base = { id: z.id, label: z.title || z.label, boiler: z.boiler, nowF: s.tempF ?? null, setF: s.setpointF ?? null, action: s.action || null,
      avgF: avg(temps), setAvgF: avg(sets) };
    if (z.minisplit) {
      const pw = inWindow(z.power?.history);
      return { ...base, kind: "electric", heatingMin: minutesOf(boardRuns(h)), watts: z.power ? Math.round(z.power.w) : null,
        kwh: pw.length ? Math.round(pw.reduce((t, r) => t + r.w, 0) * 5 / 60 / 1000 * 10) / 10 : null };
    }
    const runs = z.sensorsOnly ? [] : boardRuns(h);
    const pipes = (z.sensors || []).filter(x => x.kind === "baseboard");
    const ups = pipes.flatMap(p => warmUps(inWindow(p.history)));
    // A warm-up with the relay on (from 10 minutes before) is the board's own call.
    const unseen = ups.filter(w => !runs.some(r => r.start - 10 * MIN <= w.end && r.end >= w.start));
    boilerSpans.push(...runs, ...unseen.map(w => ({ start: w.start, end: w.end })));
    return { ...base, kind: "oil", hasBoard: !z.sensorsOnly, hasPipe: pipes.length > 0,
      boardMin: minutesOf(runs), boardCalls: runs.length,
      otherCalls: unseen.length, otherMin: unseen.reduce((t, w) => t + w.minutes, 0),
      pipePeakF: ups.length ? Math.max(...ups.map(w => w.peakF)) : null,
      // Calls the board didn't make, while the board's own setpoint was met:
      // the mechanical backup is set above the board and runs the zone.
      backupRuns: !z.sensorsOnly && unseen.length >= 3 && runs.length === 0 };
  });
  const runs = join(boilerSpans);
  return { hours, zones: out, boiler: { runs: runs.length, minutes: minutesOf(runs) },
    kwh: Math.round(out.reduce((t, z) => t + (z.kwh || 0), 0) * 10) / 10, outdoor: heat?.outdoor || null,
    rooms: (heat?.rooms || []).filter(r => r.state?.tempF != null).map(r => ({ label: r.label, f: r.state.tempF })) };
}

export const hm = m => m < 60 ? `${m} min` : `${(m / 60).toFixed(1)} h`;

// One line per zone, for the summary card and for Ask.
export function zoneLine(z) {
  if (z.kind === "electric") return [
    `${z.heatingMin ? `heating ${hm(z.heatingMin)}` : "not heating"}`,
    z.kwh != null && `${z.kwh} kWh`, z.watts != null && `now ${z.watts} W`,
  ].filter(Boolean).join(" · ");
  const calls = [
    z.hasBoard && (z.boardCalls ? `board called ${z.boardCalls}× · ${hm(z.boardMin)}` : "board didn't call"),
    z.otherCalls > 0 && `${z.hasBoard ? "backup thermostat" : "its own thermostat"} ${z.otherCalls}× · ≈${hm(z.otherMin)}`,
    !z.hasBoard && !z.otherCalls && (z.hasPipe ? "no calls seen on its pipe" : "not monitored"),
  ].filter(Boolean);
  return calls.join(" · ");
}

// ─── WHAT THE OIL COSTS ───────────────────────────────────────────────────────
// Deliveries are fill-to-full (auto delivery), so a delivery's gallons are
// what burned since the one before. Divided by the boiler hours between
// them (GET /home/heat?boiler=, days from cdk/lambda/boiler.js) that's the
// burner's gallons an hour; times the latest price, each minute's cost.
// Until two deliveries bracket boiler readings, a typical 0.75 gal/h
// burner stands in. A day a zone had nothing reporting (the tenant's pipe
// probe went in Nov 28) borrows that zone's average from the days it did.
export const TYPICAL_GPH = 0.75;
export function oilFills(account) {
  return (account?.billHistory || []).filter(b => b.statementDate && b.usageAmount > 0 && b.totalAmount > 0)
    .map(b => ({ date: b.statementDate, gallons: Number(b.usageAmount), total: Number(b.totalAmount) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
// Boiler minutes over [from, to) from the day rows, with uncovered zone-days
// filled in. null when the rows don't reach back to `from`.
function boilerMinutes(days, from, to) {
  const span = days.filter(d => d.day >= from && d.day < to);
  if (!span.length || !days.some(d => d.day <= from)) return null;
  const ids = [...new Set(span.flatMap(d => Object.keys(d.zones || {})))];
  const zoneMin = z => (z.board || 0) + (z.other || 0);
  let filled = 0, estimated = false;
  for (const id of ids) {
    const cov = span.filter(d => d.zones?.[id]?.covered), miss = span.length - cov.length;
    if (miss && cov.length) { filled += miss * cov.reduce((t, d) => t + zoneMin(d.zones[id]), 0) / cov.length; estimated = true; }
    else if (miss) estimated = true;
  }
  return { minutes: span.reduce((t, d) => t + (d.minutes || 0), 0) + Math.round(filled), estimated, days: span.length };
}
export function oilCost(days, account, today = new Date().toISOString().slice(0, 10)) {
  const fills = oilFills(account);
  if (!fills.length) return null;
  const last = fills[fills.length - 1];
  const price = Math.round(last.total / last.gallons * 100) / 100;
  // The newest pair of deliveries with readings between them.
  let gph = null, from = null;
  for (let i = fills.length - 1; i > 0 && !gph; i--) {
    const m = boilerMinutes(days || [], fills[i - 1].date, fills[i].date);
    if (m && m.minutes >= 600) { gph = Math.round(fills[i].gallons / (m.minutes / 60) * 100) / 100; from = { ...m, a: fills[i - 1].date, b: fills[i].date, gallons: fills[i].gallons }; }
  }
  const rate = gph ?? TYPICAL_GPH;
  const since = boilerMinutes(days || [], last.date, today + "~");
  const perMin = rate / 60 * price;
  return { price, gph: rate, measured: !!gph, from, perMin, lastFill: last,
    since: since && { ...since, gallons: Math.round(since.minutes / 60 * rate * 10) / 10, cost: Math.round(since.minutes * perMin) } };
}
export const usd = n => n < 10 ? `$${n.toFixed(2)}` : `$${Math.round(n).toLocaleString("en-US")}`;
