import { useEffect, useState } from "react";
import { packEnclose, packSiblings } from "d3-hierarchy";
import { METER_COLORS, NUM_FONT, T } from "../lib/theme";
import { getBoilerDays, getDoors, getHeat, getHomeStatus } from "../api";
import { heatSystem, oilCost, oilFills } from "../lib/heatsystem";
import { LEVEL, badgeFor, homeAreas } from "../lib/home";
import { Analyze } from "./Analyze";

// ─── HOME STATUS ──────────────────────────────────────────────────────────────
// The whole house at a glance, first thing in Homeowner: power, network,
// computers (GET /home/status -- cdk/lambda/homenet.js), doors and heat.
// Each area is red (needs action), amber (worth a look), ok, or none (not
// set up, shown grey and never counted). Tap one to open 🏠 Home.
// Loads everything the strip needs; refreshes every minute.
function useHomeStatus() {
  const [s, setS] = useState(null);
  useEffect(() => {
    const load = () => Promise.all([getHomeStatus().catch(() => null), getDoors().catch(() => null), getHeat().catch(() => null)])
      .then(([home, d, h]) => setS({ home, doors: d?.doors || [], zones: h?.zones || [], now: Date.now() }));
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, []);
  return s;
}

// 💲 What the house's energy costs an hour, as one pie: a slice per source
// sized by its dollars over the last hour, its icon inside. ⚡ electricity:
// the panel monitor's mains watts (power.circuits, every 5 min) at the
// electric bill's per-kWh rate (electricRate -- no fixed charge, no tax).
// 🔥 oil: not metered, so the boiler's running time (every zone's calls,
// lib/heatsystem) times the burner's gal/h (measured between two
// fill-to-full deliveries, else a typical 0.75) at the last delivery's
// price. A source that makes power (solar, later) would be one more slice.
const SLICE_COLOR = { electric: T.accent, oil: T.orange };
function Pie({ slices, size = 48 }) {
  const r = size / 2, total = slices.reduce((t, x) => t + x.usd, 0);
  if (!total) return <svg width={size} height={size} style={{ flexShrink: 0 }} aria-hidden="true"><circle cx={r} cy={r} r={r - 1} fill={T.border} /></svg>;
  const at = (f, k = r - 1) => [r + k * Math.sin(2 * Math.PI * f), r - k * Math.cos(2 * Math.PI * f)];
  let from = 0;
  return (
    <svg width={size} height={size} style={{ flexShrink: 0 }} aria-hidden="true">
      {slices.map(x => {
        const share = x.usd / total, to = from + share, mid = (from + to) / 2;
        const [x0, y0] = at(from), [x1, y1] = at(to), [ix, iy] = at(mid, share > 0.99 ? 0 : r * 0.52);
        const shape = share > 0.99 ? <circle cx={r} cy={r} r={r - 1} fill={SLICE_COLOR[x.id]} />
          : <path d={`M${r},${r} L${x0.toFixed(1)},${y0.toFixed(1)} A${r - 1},${r - 1} 0 ${share > 0.5 ? 1 : 0} 1 ${x1.toFixed(1)},${y1.toFixed(1)} Z`} fill={SLICE_COLOR[x.id]} stroke={T.bgCard} strokeWidth="1.5" />;
        from = to;
        return <g key={x.id}>{shape}{share >= 0.12 && <text x={ix} y={iy} fontSize="13" textAnchor="middle" dominantBaseline="central">{x.icon}</text>}</g>;
      })}
    </svg>
  );
}
function EnergyPie({ circuits, rate, zones, oil, now, onOpen }) {
  const fills = oilFills(oil);
  const fillFrom = fills.length ? fills[Math.max(0, fills.length - 2)].date : null;
  const [days, setDays] = useState(null);
  useEffect(() => { if (fillFrom) getBoilerDays(fillFrom).then(r => setDays(r.days || [])).catch(() => setDays([])); }, [fillFrom]);
  const slices = [];
  if (circuits && rate && !circuits.stale) {
    const hour = circuits.series.filter(p => Date.parse(p[0]) >= now - 36e5).map(p => p[1]);
    const w = hour.length ? hour.reduce((t, v) => t + v, 0) / hour.length : circuits.mainsW;
    slices.push({ id: "electric", icon: "⚡", usd: w / 1000 * rate.usd, note: `house ${kw(w)} avg, ${kw(circuits.mainsW)} now · ~${(rate.usd * 100).toFixed(1)}¢/kWh` });
  }
  const cost = oil && zones.some(z => z.boiler) ? oilCost(days || [], oil) : null;
  const firing = zones.some(z => !z.minisplit && z.state?.action === "heating");
  if (cost) {
    const min = Math.min(heatSystem({ zones }, 1, now).boiler.minutes, 60);
    slices.push({ id: "oil", icon: "🔥", usd: min * cost.perMin, note: `boiler ${min} min${firing ? ", firing now" : ""} · ${cost.gph} gal/h ${cost.measured ? "measured" : "assumed"} · $${cost.price.toFixed(2)}/gal` });
  }
  if (!slices.length) return null;
  const total = slices.reduce((t, x) => t + x.usd, 0);
  const big = slices.reduce((m, x) => x.usd > m.usd ? x : m);
  return (
    <button onClick={() => onOpen?.(big.id === "oil" ? "heat" : "power")} title={`Last hour -- ${slices.map(x => `${x.icon} ${perHour(x.usd)}: ${x.note}`).join(" · ")}`}
      style={{ flex: "1 1 150px", minWidth: 0, textAlign: "left", background: T.bgCard, border: `1px solid ${T.green}55`, borderRadius: 12, padding: "6px 10px", cursor: "pointer", fontFamily: "'DM Mono',monospace", display: "flex", gap: 10, alignItems: "center" }}>
      <Pie slices={slices} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 11, color: T.text }}><b>{perHour(total)}</b> <span style={{ color: T.textLight, fontSize: 10 }}>last hour</span></div>
        {slices.map(x => (
          <div key={x.id} style={{ fontSize: 10, color: x.id === "oil" && firing ? T.orange : T.textMid, marginTop: 2, whiteSpace: "nowrap" }}>
            <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: 2, background: SLICE_COLOR[x.id], marginRight: 4 }} />{x.icon} {perHour(x.usd)}{x.id === "oil" && firing ? " · firing" : ""}
          </div>
        ))}
      </div>
    </button>
  );
}

export function HomeStrip({ onOpen, electric = [], oil }) {
  const s = useHomeStatus();
  const areas = homeAreas(s);
  if (!areas.length) return null;
  const circuits = s?.home?.configured && s.home.power?.circuits;
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
      <EnergyPie circuits={circuits?.units?.length > 0 ? circuits : null} rate={electricRate(electric)} zones={s?.zones || []} oil={oil} now={s?.now} onOpen={onOpen} />
      {areas.map(a => {
        const L = badgeFor(a);
        return (
          <button key={a.id} onClick={() => onOpen?.(a.id)} title={a.status}
            style={{ flex: "1 1 120px", minWidth: 0, textAlign: "left", background: T.bgCard, border: `1px solid ${a.level === "none" ? T.border : L.color + "55"}`,
              borderRadius: 12, padding: "8px 10px", cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: T.text }}>
              <span>{a.icon} {a.label}</span>
              <span style={{ marginLeft: "auto", width: 16, height: 16, borderRadius: 8, background: a.level === "none" ? "transparent" : L.color, color: "#fff",
                fontSize: 10, lineHeight: "16px", textAlign: "center", border: a.level === "none" ? `1px solid ${T.border}` : "none" }}>{a.level === "none" ? "" : L.mark}</span>
            </div>
            <div style={{ fontSize: 10, color: a.level === "none" ? T.textLight : a.level === "ok" ? T.textMid : L.color, marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.status}</div>
          </button>
        );
      })}
    </div>
  );
}

// ─── 🏠 Home cards: power · network · compute ─────────────────────────────────
const when = t => t ? new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
const ago = (t, now) => { if (!t) return "never"; const m = Math.round((now - Date.parse(t)) / 6e4); return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };

// more: details that open from the header (the status stays in view).
function Card({ id, title, area, children, more }) {
  const L = badgeFor(area);
  const [open, setOpen] = useState(false);
  return (
    <div id={`home-${id}`} style={{ background: T.bgCard, border: `1px solid ${area.level === "red" || area.level === "amber" ? L.color + "66" : T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }}>
      <div onClick={more ? () => setOpen(!open) : undefined} style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", cursor: more ? "pointer" : undefined }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>{title}</div>
        <span style={{ fontSize: 10, color: area.level === "ok" ? T.textMid : L.color }}>{area.level === "none" ? "" : `${L.mark} `}{area.status}</span>
        {more && <span style={{ marginLeft: "auto", color: T.textLight, fontSize: 11 }}>{open ? "▾" : "▸"}</span>}
      </div>
      <div style={{ fontSize: 11, color: T.textMid, marginTop: 6 }}>{more && open && more}{children}</div>
    </div>
  );
}
const Row = ({ k, v }) => <div style={{ display: "flex", gap: 10, padding: "3px 0", borderTop: `1px solid ${T.border}` }}><span style={{ width: 110, flexShrink: 0, color: T.textLight }}>{k}</span><span style={{ ...NUM_FONT, color: T.text, minWidth: 0 }}>{v}</span></div>;

// 📶 Wi-Fi: each AiMesh AP (devices now, last-24h joins and failures), tap
// one for its devices; search finds a device by name, MAC, AP or network
// or vendor across all of them, and filters the recent problems the same way.
// A MAC whose second hex digit is 2/6/A/E is made up by the device (phones' private
// Wi-Fi address) -- no vendor to look up.
const isPrivate = mac => /^.[26AE]/i.test(mac || "");
const maker = c => c.vendor || (isPrivate(c.mac) ? "private address" : "");
const bars = r => r == null ? "" : r >= -60 ? "strong" : r >= -72 ? "fair" : "weak";
const failed = a => a.handshake + a.refused;
// Channel busy: share of the time the radio's channel carries anything -- this
// AP, other APs or neighbours' networks ("obss"). Over ~70% everything slows.
const BUSY = 70;
const busyColor = b => b >= BUSY ? T.orange : T.textMid;

// A tiny line chart, newest on the left; values may be null (gaps). `also`
// adds more lines on the same scale ({series, color} -- e.g. the neighbours' share).
// `hot` shades the stretches at or above that value (a band congested).
function Spark({ series, color, max, also = [], hot, w = 220, h = 26 }) {
  const all = [{ series, color }, ...also];
  const top = max || Math.max(1, ...all.flatMap(l => l.series.filter(v => v != null)));
  const x = i => series.length < 2 ? 0 : (i / (series.length - 1)) * w;
  const y = v => h - 2 - (Math.min(v, top) / top) * (h - 4);
  const pts = vals => vals.map((v, i) => v == null ? null : `${x(i).toFixed(1)},${y(v).toFixed(1)}`).filter(Boolean).join(" ");
  return (
    <svg width={w} height={h} style={{ display: "block", maxWidth: "100%" }}>
      {hot != null && series.length > 1 && series.map((v, i) => v >= hot &&
        <rect key={`h${i}`} x={Math.max(0, x(i) - w / (series.length - 1) / 2)} width={w / (series.length - 1)} y={0} height={h} fill={T.orange} opacity={0.2} />)}
      {all.map((l, i) => <polyline key={i} points={pts(l.series)} fill="none" stroke={l.color} strokeWidth="1.5" strokeDasharray={i ? "3 2" : undefined} />)}
    </svg>
  );
}
const SparkRow = ({ k, series, color, max, also, hot, now }) => (
  <div style={{ display: "flex", flexWrap: "wrap", gap: "0 10px", alignItems: "center", padding: "3px 0" }}>
    <span style={{ width: 96, flexShrink: 0, color: T.textLight }}>{k}</span>
    <Spark series={series} color={color} max={max} also={also} hot={hot} />
    {now != null && <span style={{ color: T.textMid, flexShrink: 0 }}>{now}</span>}
  </div>
);

// The house's traffic over 24 h, newest on the left: the internet (the
// router's WAN port, down solid / up dashed) and one line per wired LAN port
// (both directions added). Scaled to the traffic, not the 940 Mbps line, so
// the shape shows. Orange bands: a check flagged the internet. Tap a time
// for its numbers; tap a legend entry to hide or show that line. The values
// are each half hour's busiest 5-minute reading (router_syslog.py, net).
const NICE = [5, 10, 20, 50, 100, 200, 300, 500, 1000];
function TrafficChart({ net }) {
  const [hidden, setHidden] = useState({});
  const [pick, setPick] = useState(null);
  const W = 600, H = 170, L = 34, B = 20, span = 864e5;
  const s = net.series || [], ps = net.port_series || [];
  const end = Math.max(...s.map(r => Date.parse(r[0])), ...ps.map(r => Date.parse(r[0])), 0) + 18e5;
  const at = r => Date.parse(r[0]);
  const lines = [
    { id: "in", label: "Internet ↓", color: T.accent, pts: s.map(r => [at(r), r[6]]) },
    { id: "out", label: "Internet ↑", color: T.accent, dash: "5 3", pts: s.map(r => [at(r), r[7]]) },
    ...(net.ports || []).map((p, i) => ({ id: p.if, label: p.label, speed: p.speed, color: METER_COLORS[(i + 1) % METER_COLORS.length],
      pts: ps.map(r => { const v = r[1]?.[p.if]; return [at(r), v && (v[0] != null || v[1] != null) ? (v[0] || 0) + (v[1] || 0) : null]; }) })),
  ];
  const shown = lines.filter(l => !hidden[l.id]);
  const hi = Math.max(1, ...shown.flatMap(l => l.pts.map(p => p[1] ?? 0)));
  const top = NICE.find(n => n >= hi) || Math.ceil(hi / 500) * 500;
  const x = t => L + ((end - t) / span) * (W - L - 4);
  const y = v => 6 + (1 - Math.min(v, top) / top) * (H - B - 6);
  const path = pts => pts.filter(p => p[1] != null && end - p[0] <= span).sort((a, b) => b[0] - a[0])
    .map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const tap = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = end - ((((e.clientX - r.left) / r.width) * W - L) / (W - L - 4)) * span;
    const near = s.length ? s.reduce((a, b) => Math.abs(at(b) - t) < Math.abs(at(a) - t) ? b : a) : null;
    setPick(near && (!pick || pick[0] !== near[0]) ? near : null);
  };
  const valAt = (l, t) => { const p = l.pts.find(q => q[0] === t); return p?.[1]; };
  const hours = [0, 6, 12, 18, 24];
  const mono = { fontFamily: "'DM Mono',monospace" };
  return (
    <div style={{ padding: "4px 0 6px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", color: T.textLight, flexWrap: "wrap", gap: 6 }}>
        <span>Traffic, last 24 h (Mbps)</span>
        <span style={{ color: T.textMid }}>now ↓{net.wan_in ?? "--"} ↑{net.wan_out ?? "--"} of {net.line} · peak ↓{peak(s, 6)} ↑{peak(s, 7)}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} onClick={tap} style={{ width: "100%", height: "auto", display: "block", cursor: "pointer", marginTop: 4 }}>
        {s.filter(r => !r[9] && end - at(r) <= span).map(r => <rect key={r[0]} x={x(at(r)) - (W - L) / 96} width={(W - L) / 48} y={6} height={H - B - 6} fill={T.orange} opacity={0.15} />)}
        {[0, 0.5, 1].map(f => <g key={f}>
          <line x1={L} x2={W - 4} y1={y(top * f)} y2={y(top * f)} stroke={T.border} strokeWidth="1" />
          <text x={L - 4} y={y(top * f) + 4} textAnchor="end" fontSize="11" fill={T.textLight} style={mono}>{Math.round(top * f)}</text>
        </g>)}
        {hours.map(h => <text key={h} x={x(end - h * 36e5)} y={H - 5} textAnchor={h === 0 ? "start" : h === 24 ? "end" : "middle"} fontSize="11" fill={T.textLight} style={mono}>{h ? `-${h}h` : "now"}</text>)}
        {shown.map(l => <path key={l.id} d={path(l.pts)} fill="none" stroke={l.color} strokeWidth="2" strokeDasharray={l.dash} strokeLinejoin="round" />)}
        {pick && <line x1={x(at(pick))} x2={x(at(pick))} y1={6} y2={H - B} stroke={T.textMid} strokeWidth="1" strokeDasharray="2 2" />}
      </svg>
      {pick && (
        <div style={{ ...mono, fontSize: 10, color: T.textMid, background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 6, padding: "4px 8px", marginTop: 4 }}>
          <b>{new Date(at(pick)).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}</b> (busiest 5 min of the half hour){!pick[9] && <span style={{ color: T.orange }}> · internet flagged</span>}
          {lines.map(l => { const v = valAt(l, at(pick)); return v != null && <div key={l.id}><span style={{ color: l.color }}>■</span> {l.label}: {v < 10 ? Math.round(v * 10) / 10 : Math.round(v)} Mbps</div>; })}
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", marginTop: 4 }}>
        {lines.map(l => (
          <button key={l.id} onClick={() => setHidden({ ...hidden, [l.id]: !hidden[l.id] })} aria-pressed={!hidden[l.id]}
            style={{ ...mono, fontSize: 10, background: "none", border: "none", padding: 0, cursor: "pointer", color: hidden[l.id] ? T.textLight : T.textMid, textDecoration: hidden[l.id] ? "line-through" : "none" }}>
            <svg width="16" height="8" style={{ marginRight: 4 }}><line x1="0" x2="16" y1="4" y2="4" stroke={l.color} strokeWidth="2" strokeDasharray={l.dash} opacity={hidden[l.id] ? 0.3 : 1} /></svg>
            {l.label}{l.speed && l.speed < 1000 ? ` (${l.speed} Mbps link)` : ""}
          </button>
        ))}
      </div>
      {!(net.ports || []).length && <div style={{ color: T.textLight, fontSize: 10, marginTop: 2 }}>LAN ports appear after the Mini's next network check (every 5 min).</div>}
    </div>
  );
}

// The internet line as a pipe seen end-on, one for download and one for
// upload. Inside, one wire per wired LAN port: its sheath is the port's
// busiest 5-minute reading in the window, its solid core the average. Areas
// are to scale (radius ∝ √Mbps). The wires sit side by side as if every port
// peaked at once; when they don't fit, the pipe stretches (orange) and a
// dashed ring shows its real size. 24 h from net.port_24h; week / month /
// year-to-date from net.port_days, a per-day rollup (router_syslog.py).
// Now: each port's latest 5-minute reading (net.ports to/from), one solid wire.
// Pipe size can be shrunk as a what-if to see the stretch.
const PIPE_WINDOWS = [["now", "Now"], ["24h", "24 h"], ["week", "Week"], ["month", "Month"], ["ytd", "YTD"]];
const portShort = l => (l || "").replace(/\s*\(.*\)/, "").replace(/^Port \d+:\s*/, "");
function pipeData(net, win) {
  if (win === "now") return { by: Object.fromEntries((net.ports || []).map(p => [p.if, [p.to || 0, p.from || 0, p.to || 0, p.from || 0]])), since: null };
  if (win === "24h") return { by: net.port_24h || {}, since: null };
  const days = net.port_days || [];
  const today = new Date().toLocaleDateString("en-CA");
  const from = win === "ytd" ? `${today.slice(0, 4)}-01-01`
    : new Date(Date.now() - (win === "week" ? 6 : 29) * 864e5).toLocaleDateString("en-CA");
  const use = days.filter(([d]) => d >= from);
  const by = {};
  // Each day's average weighted by its number of readings: the true average
  // of every 5-minute reading in the window (a partial day counts for less).
  for (const [, ports] of use) for (const [i, v] of Object.entries(ports)) {
    const n = v[4] || 1, b = by[i] || (by[i] = [0, 0, 0, 0, 0]);
    by[i] = [Math.max(b[0], v[0]), Math.max(b[1], v[1]), b[2] + v[2] * n, b[3] + v[3] * n, b[4] + n];
  }
  for (const i in by) by[i] = [by[i][0], by[i][1], by[i][2] / by[i][4], by[i][3] / by[i][4]];
  const first = use.length ? use[use.length - 1][0] : null;
  return { by, since: first && first > from ? first : null };
}
function PipeChart({ net }) {
  const [win, setWin] = useState("24h");
  const [size, setSize] = useState(net.line || 940);
  const line = net.line || 940;
  const ports = (net.ports || []).map((p, i) => ({ id: p.if, name: portShort(p.label), color: METER_COLORS[(i + 1) % METER_COLORS.length] }));
  const { by, since } = pipeData(net, win);
  const now = win === "now";
  const mono = { fontFamily: "'DM Mono',monospace" };
  const fmt = v => v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  const seg = (opts, val, set) => (
    <div style={{ display: "inline-flex", border: `1px solid ${T.border}`, borderRadius: 7, overflow: "hidden" }}>
      {opts.map(([k, name]) => <button key={k} onClick={() => set(k)} aria-pressed={val === k}
        style={{ ...mono, fontSize: 10, padding: "3px 8px", border: "none", cursor: "pointer", background: val === k ? T.accentBg : "transparent", color: val === k ? T.accent : T.textLight, fontWeight: val === k ? 700 : 400 }}>{name}</button>)}
    </div>
  );
  const pipe = dir => {
    const j = dir === "in" ? 0 : 1;
    const ws = ports.map(p => ({ ...p, max: by[p.id]?.[j] || 0, avg: by[p.id]?.[j + 2] || 0 }));
    const pad = 0.6, r = v => Math.sqrt(Math.max(v, 0));
    const cs = ws.filter(w => w.max > 0).map(w => ({ w, r: r(w.max) + pad })).sort((a, b) => b.r - a.r);
    packSiblings(cs);
    const enc = cs.length ? packEnclose(cs) : { x: 0, y: 0, r: 0 };
    const pipeR = r(size), needR = enc.r + pad, over = needR > pipeR, outer = Math.max(pipeR, needR, 1e-6);
    const C = 110, k = 96 / outer, sum = ws.reduce((t, w) => t + w.max, 0);
    const pct = v => { const x = v / size * 100; return x < 1 ? "<1%" : `${Math.round(x)}%`; };
    return (
      <div key={dir} style={{ flex: "1 1 220px", minWidth: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 6, flexWrap: "wrap" }}>
          <b style={{ color: T.text }}>{dir === "in" ? "Coming in ↓" : "Going out ↑"}</b>
          <span style={{ color: over ? T.orange : T.textMid, fontWeight: over ? 700 : 400 }}>{over ? `stretched · ${now ? "ports" : "peaks"} add to ${fmt(sum)}` : `${now ? "using" : "busiest fill"} ${pct(sum)}`}</span>
        </div>
        <svg viewBox="0 0 220 220" style={{ width: "100%", maxWidth: 220, height: "auto", display: "block", margin: "4px auto" }}>
          <g transform={`translate(${C},${C})`}>
            <circle r={outer * k + 5} fill={T.border} />
            <circle r={outer * k} fill={T.bgCardAlt} stroke={over ? T.orange : T.textLight} strokeWidth={over ? 2 : 1} />
            {over && <circle r={pipeR * k} fill="none" stroke={T.orange} strokeWidth="1.5" strokeDasharray="5 4" />}
            <g transform={`translate(${-enc.x * k},${-enc.y * k})`}>
              {cs.map(c => { const R = Math.max((c.r - pad) * k, 1.5), rc = r(c.w.avg) * k; return (
                <g key={c.w.id} transform={`translate(${c.x * k},${c.y * k})`}>
                  <title>{now ? `${c.w.name}: ${fmt(c.w.max)} Mbps now` : `${c.w.name}: busiest ${fmt(c.w.max)} Mbps, average ${fmt(c.w.avg)} Mbps`}</title>
                  <circle r={R} fill={c.w.color} fillOpacity=".2" stroke={c.w.color} strokeWidth="1.2" />
                  {rc > 0 && <circle r={Math.max(rc, 1)} fill={c.w.color} />}
                </g>); })}
            </g>
            <text y={outer * k - 10} textAnchor="middle" fontSize="10" fill={T.textLight} style={mono}>{over ? `needs ${Math.round(needR * needR)} Mbps` : `${size} Mbps pipe`}</text>
          </g>
        </svg>
        {ws.map(w => (
          <div key={w.id} style={{ display: "flex", gap: 8, padding: "2px 0", borderTop: `1px solid ${T.border}` }}>
            <span style={{ flex: 1, minWidth: 0, color: T.text }}><span style={{ color: w.color }}>●</span> {w.name}</span>
            <span style={{ color: T.textMid, whiteSpace: "nowrap" }}>{w.max ? now ? `${fmt(w.max)} now · ${pct(w.max)}` : `${fmt(w.max)} busiest · ${fmt(w.avg)} avg · ${pct(w.max)}` : "–"}</span>
          </div>
        ))}
      </div>
    );
  };
  return (
    <div style={{ padding: "8px 0 6px", borderTop: `1px solid ${T.border}`, marginTop: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap", color: T.textLight }}>
        <span>Ports in the pipe (Mbps)</span>
        <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {seg(PIPE_WINDOWS, win, setWin)}
          {seg([line, 200, 100, 50].map(v => [v, v === line ? `${v}` : `${v}?`]), size, setSize)}
        </span>
      </div>
      <div style={{ color: T.textLight, fontSize: 10, margin: "3px 0 2px" }}>
        Pipe = the internet line. Each wire = a router port: {now ? "its latest 5-minute reading" : "outline its busiest 5 min, solid core its average"}; areas to scale.{now && net.wan_in != null ? ` Internet now ↓${fmt(net.wan_in)} ↑${fmt(net.wan_out)}.` : ""}{size !== line ? ` What-if: a ${size} Mbps line.` : ""}{since ? ` Data since ${new Date(`${since}T12:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}.` : ""}
      </div>
      {ports.length ? <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>{pipe("in")}{pipe("out")}</div>
        : <div style={{ color: T.textLight, fontSize: 10 }}>LAN ports appear after the Mini's next network check (every 5 min).</div>}
    </div>
  );
}

// A radio's bands in order (2.4 before 5 -- JS puts the key "5" first).
const bands = a => Object.entries(a.radios || {}).sort(([x], [y]) => parseFloat(x) - parseFloat(y));
const peak = (s, i) => Math.max(0, ...s.map(p => p[i] ?? 0));
const verdict = b => b >= BUSY ? "congested -- devices here will feel slow" : b >= 40 ? "getting busy" : "quiet -- plenty of room";
// Congested only when it lasts: two 30-minute buckets in a row at BUSY or
// more. A lone bucket is a spike -- named, and shaded on its chart. Each
// says whose it was: the neighbours' share of busy against the rest (our
// own devices and nodes, or non-Wi-Fi interference). Buckets keep the worst
// of each separately, so the split is approximate.
const hourOf = iso => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const whose = (busy, obss) => obss == null ? "whose unknown" : obss >= busy * 0.6 ? `mostly neighbours (${obss}%)` : obss <= busy * 0.3 ? `mostly yours (neighbours ${obss}%)` : `mixed (neighbours ${obss}%)`;
function busyStory(s) {
  const runs = [], spikes = [];
  [["2.4", 1, 5], ["5", 2, 6]].forEach(([b, i, o]) => {
    const hot = s.filter((p, j) => p[i] >= BUSY && (s[j - 1]?.[i] >= BUSY || s[j + 1]?.[i] >= BUSY));
    if (hot.length) {
      const avg = k => Math.round(hot.reduce((t, p) => t + (p[k] ?? 0), 0) / hot.length);
      runs.push(`${b} GHz, ${whose(avg(i), avg(o))}`);
    }
    s.forEach((p, j) => {
      if (p[i] >= BUSY && !(s[j - 1]?.[i] >= BUSY || s[j + 1]?.[i] >= BUSY))
        spikes.push(`${b} GHz ${p[i]}% around ${hourOf(p[0])}, ${whose(p[i], p[o])}`);
    });
  });
  return { runs, spikes };
}

// One AP's last 24h, 30-minute buckets (worst of each), newest on the left,
// each chart with its now and worst-of-day in words, and a one-line verdict.
function ApTrend({ a }) {
  const s = a.series || [];
  if (s.length < 2) return null;
  const r = Object.fromEntries(bands(a));
  const worst = Math.max(peak(s, 1), peak(s, 2));
  const { runs, spikes } = busyStory(s);
  // Without a lasting stretch, judge the day on everything but the spikes.
  const typical = Math.max(...[1, 2].map(i => Math.max(0, ...s.map(p => p[i] >= BUSY ? 0 : p[i] ?? 0))));
  return (
    <div style={{ padding: "4px 0 6px", borderTop: `1px solid ${T.border}` }}>
      <div style={{ color: runs.length ? T.orange : T.text, marginBottom: 4 }}>
        Last 24 h: {runs.length ? `${verdict(BUSY)} (shaded: ${runs.join("; ")})` : verdict(typical)}
        {!runs.length && spikes.length > 0 && <>, apart from {spikes.length === 1 ? "a brief spike" : "brief spikes"} (shaded): {spikes.join(", ")}</>}.
        {" "}Busiest channel hit {worst}%; ping peaked at {peak(s, 4)} ms.
      </div>
      <SparkRow k="2.4 GHz busy" series={s.map(p => p[1])} color={T.accent} max={100} hot={BUSY} also={[{ series: s.map(p => p[5] ?? null), color: T.textLight }]}
        now={r["2.4"] && `${r["2.4"].busy}% now (${r["2.4"].obss}% neighbours), peak ${peak(s, 1)}%`} />
      <SparkRow k="5 GHz busy" series={s.map(p => p[2])} color={T.green} max={100} hot={BUSY} also={[{ series: s.map(p => p[6] ?? null), color: T.textLight }]}
        now={r["5"] && `${r["5"].busy}% now (${r["5"].obss}% neighbours), peak ${peak(s, 2)}%`} />
      <SparkRow k="Traffic" series={s.map(p => p[3])} color={T.textMid} now={`${a.mbps ?? "?"} Mbps now, peak ${peak(s, 3)}`} />
      <SparkRow k="Ping" series={s.map(p => p[4])} color={T.orange} now={`${a.ping ?? "?"} ms now, worst ${peak(s, 4)}`} />
      <div style={{ color: T.textLight, fontSize: 10, marginTop: 2 }}>
        Left is now, right is 24 h ago. Dashed grey: the part of busy that is neighbours' networks. Shaded: {BUSY}% busy or more. "Busy" is the share of time the channel is carrying anything, including neighbours' Wi-Fi
        {bands(a).map(([b, x]) => ` · ${b} GHz (channel ${x.ch.split("/")[0]}): ${x.obss}% of it is neighbours`).join("")}.
      </div>
    </div>
  );
}

// The whole mesh at a glance, phone first: four tiles (2.4/5 GHz busy,
// traffic, ping), then one full-width chart with a tab per metric and a line
// per AP -- tap an AP to bring its line forward. Every AP's 30-minute buckets
// are lined up by time, newest on the left: busy is the worst AP in each
// bucket, traffic the sum, ping the average.
const AP_COLORS = [T.accent, T.green, T.orange, "#7b3f9e", "#0e7490", T.textMid];
function meshSeries(aps) {
  const keys = [...new Set(aps.flatMap(a => (a.series || []).map(p => p[0])))].sort().reverse().slice(0, 48);
  const at = Object.fromEntries(aps.map(a => [a.ap, Object.fromEntries((a.series || []).map(p => [p[0], p]))]));
  const col = (a, i) => keys.map(k => at[a.ap][k]?.[i] ?? null);
  const fold = (i, f) => keys.map(k => { const v = aps.map(a => at[a.ap][k]?.[i]).filter(x => x != null); return v.length ? f(v) : null; });
  const sum = v => Math.round(v.reduce((t, x) => t + x, 0) * 10) / 10;
  return { keys, col, 1: fold(1, v => Math.max(...v)), 2: fold(2, v => Math.max(...v)), 3: fold(3, sum), 4: fold(4, v => Math.round(sum(v) / v.length * 10) / 10) };
}
const top = vals => Math.max(0, ...vals.filter(v => v != null));

// A line chart that fills its width (lines keep their thickness); `hot`
// shades the buckets where `hotSeries` is at or above it.
function Chart({ lines, max, hot, hotSeries, h = 24 }) {
  const n = Math.max(0, ...lines.map(l => l.series.length));
  const x = i => n < 2 ? 0 : (i / (n - 1)) * 100;
  const y = v => h - 1 - (Math.min(v, max) / max) * (h - 2);
  const pts = s => s.map((v, i) => v == null ? null : `${x(i).toFixed(2)},${y(v).toFixed(2)}`).filter(Boolean).join(" ");
  return (
    <svg viewBox={`0 0 100 ${h}`} preserveAspectRatio="none" style={{ display: "block", width: "100%", height: h }}>
      {hot != null && n > 1 && (hotSeries || []).map((v, i) => v >= hot &&
        <rect key={`h${i}`} x={Math.max(0, x(i) - 50 / (n - 1))} width={100 / (n - 1)} y={0} height={h} fill={T.orange} opacity={0.2} />)}
      {lines.map((l, i) => <polyline key={i} points={pts(l.series)} fill="none" stroke={l.color} strokeWidth={l.width || 1.5}
        strokeOpacity={l.opacity ?? 1} strokeDasharray={l.dash} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

const Tile = ({ value, label, sub, series, color, busy }) => (
  <div style={{ minWidth: 0, background: T.bgCardAlt, borderRadius: 10, padding: "8px 10px" }}>
    <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
      <span style={{ ...NUM_FONT, fontSize: 20, lineHeight: 1.1, color: busy && parseFloat(value) >= BUSY ? T.orange : T.text }}>{value}</span>
      <span style={{ color: T.textMid, fontSize: 10 }}>{label}</span>
    </div>
    <div style={{ color: T.textLight, fontSize: 10, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", margin: "1px 0 4px" }}>{sub}</div>
    <Chart lines={[{ series, color }]} max={busy ? 100 : Math.max(1, top(series))} hot={busy ? BUSY : null} hotSeries={series} h={22} />
  </div>
);

const METRICS = [["2.4 GHz", 1, "%"], ["5 GHz", 2, "%"], ["Traffic", 3, " Mbps"], ["Ping", 4, " ms"]];
const nowOf = (a, i) => i === 1 ? a.radios?.["2.4"]?.busy : i === 2 ? a.radios?.["5"]?.busy : i === 3 ? a.mbps : a.ping;

function MeshSummary({ aps }) {
  const [tab, setTab] = useState(0);
  const [pick, setPick] = useState(null);
  const m = meshSeries(aps);
  if (m.keys.length < 2) return null;
  const [, i, unit] = METRICS[tab];
  const busy = i <= 2;
  const worstNow = b => aps.reduce((w, a) => (a.radios?.[b]?.busy ?? -1) > (w?.radios?.[b]?.busy ?? -1) ? a : w, null);
  const tileBusy = (b, k) => { const w = worstNow(b); const r = w?.radios?.[b];
    return <Tile value={r ? `${r.busy}%` : "—"} label={`${b} GHz busy`} sub={r ? `worst: ${w.ap} · ${r.obss}% neighbours` : ""} series={m[k]} color={k === 1 ? T.accent : T.green} busy />; };
  const vals = aps.map(a => nowOf(a, 3)).filter(v => v != null), pings = aps.map(a => nowOf(a, 4)).filter(v => v != null);
  const lines = aps.map((a, k) => ({ ap: a.ap, series: m.col(a, i), color: AP_COLORS[k % AP_COLORS.length], width: pick === a.ap ? 2.5 : 1.5, opacity: pick && pick !== a.ap ? 0.2 : 1 }));
  const max = busy ? 100 : Math.max(1, ...lines.map(l => top(l.series)));
  const tabBtn = (t, k) => (
    <button key={t} onClick={() => setTab(k)} style={{ flex: 1, padding: "4px 0", fontSize: 11, fontFamily: "'DM Mono',monospace", cursor: "pointer", border: "none", borderRadius: 6,
      background: tab === k ? T.accent : "transparent", color: tab === k ? "#fff" : T.textMid }}>{t}</button>
  );
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        {tileBusy("2.4", 1)}
        {tileBusy("5", 2)}
        <Tile value={vals.length ? `${Math.round(vals.reduce((t, v) => t + v, 0) * 10) / 10}` : "—"} label="Mbps traffic" sub={`peak ${top(m[3])} Mbps today`} series={m[3]} color={T.textMid} />
        <Tile value={pings.length ? `${Math.round(pings.reduce((t, v) => t + v, 0) / pings.length * 10) / 10}` : "—"} label="ms ping (avg)" sub={`worst ${top(aps.flatMap(a => m.col(a, 4)))} ms today`} series={m[4]} color={T.orange} />
      </div>
      <div style={{ background: T.bgCardAlt, borderRadius: 10, padding: "8px 10px", marginTop: 8 }}>
        <div style={{ display: "flex", gap: 4, background: T.bgCard, borderRadius: 8, padding: 2, marginBottom: 8 }}>{METRICS.map(([t], k) => tabBtn(t, k))}</div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9, color: T.textLight }}><span>{max}{unit}</span>{busy && <span>shaded: {BUSY}%+</span>}</div>
        <Chart lines={[...lines.filter(l => l.ap !== pick), ...lines.filter(l => l.ap === pick)]} max={max} hot={busy ? BUSY : null} hotSeries={busy ? m[i] : null} h={110} />
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9, color: T.textLight, marginTop: 2 }}><span>now</span><span>12 h ago</span><span>24 h ago</span></div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
          {lines.map(l => {
            const a = aps.find(x => x.ap === l.ap), v = nowOf(a, i);
            return (
              <button key={l.ap} onClick={() => setPick(pick === l.ap ? null : l.ap)} style={{ display: "flex", alignItems: "center", gap: 5, padding: "3px 8px", fontSize: 11, fontFamily: "'DM Mono',monospace",
                cursor: "pointer", borderRadius: 12, border: `1px solid ${pick === l.ap ? l.color : T.border}`, background: T.bgCard, color: T.text, opacity: pick && pick !== l.ap ? 0.5 : 1 }}>
                <span style={{ width: 8, height: 8, borderRadius: 4, background: l.color }} />{l.ap}
                <span style={{ color: busy && v >= BUSY ? T.orange : T.textMid }}>{v ?? "—"}{unit}</span>
                <span style={{ color: T.textLight }}>· peak {top(l.series)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function WifiCard({ wifi, now }) {
  const [open, setOpen] = useState(null);
  const [q, setQ] = useState("");
  const term = q.trim().toLowerCase();
  const hit = c => [c.name, c.mac, c.ap, c.ssid, maker(c)].some(v => (v || "").toLowerCase().includes(term));
  const shown = term ? wifi.clients.filter(hit) : open ? wifi.clients.filter(c => c.ap === open) : [];
  const problems = term ? wifi.problems.filter(hit) : wifi.problems;
  const Device = ({ c }) => (
    <div style={{ display: "flex", gap: 10, padding: "3px 0", borderTop: `1px solid ${T.border}` }}>
      <span style={{ flex: 1, minWidth: 0, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={`${c.mac}${maker(c) ? ` · ${maker(c)}` : ""}`}>
        {c.name || c.mac}{maker(c) && <span style={{ color: T.textLight }}> · {maker(c)}</span>}
      </span>
      <span style={{ ...NUM_FONT, flexShrink: 0, color: T.textMid }}>
        {term ? `${c.ap} · ` : ""}{c.ssid} · {c.rssi} {bars(c.rssi)}{c.rate ? ` · ${c.rate} Mbps` : ""}
        {c.retry != null && <span style={{ color: c.retry >= 50 && c.rssi < -70 ? T.orange : T.textMid }}> · {c.retry}% retry</span>}
      </span>
    </div>
  );
  return (
    <Card id="wifi" title="📶 Wi-Fi" area={wifi}>
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a device -- name, vendor, MAC, AP, network"
        style={{ width: "100%", boxSizing: "border-box", padding: "6px 10px", margin: "2px 0 8px", border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 12, fontFamily: "'DM Mono',monospace", background: T.bgCard, color: T.text }} />
      {!term && <MeshSummary aps={wifi.aps} />}
      {!term && wifi.aps.map(a => {
        const hot = a.failing_1h >= 20;
        return (
          <div key={a.ap}>
            <div onClick={() => setOpen(open === a.ap ? null : a.ap)} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 10px", padding: "5px 0", borderTop: `1px solid ${T.border}`, cursor: "pointer" }}>
              <span style={{ flex: "1 0 100px", minWidth: 0, color: hot ? T.orange : T.text }}>{open === a.ap ? "▾" : "▸"} {a.ap}
                <span style={{ ...NUM_FONT, color: T.textLight }}> · {a.clients}</span>
                {failed(a) >= 20 && <span style={{ color: T.orange }}> · {failed(a)} failed</span>}
              </span>
              {bands(a).map(([b, r]) => (
                <span key={b} style={{ ...NUM_FONT, display: "flex", alignItems: "center", gap: 4, color: busyColor(r.busy), flexShrink: 0 }}>
                  {b} {r.busy}%
                  <span style={{ width: 44 }}><Chart lines={[{ series: (a.series || []).map(p => p[b === "2.4" ? 1 : 2]), color: b === "2.4" ? T.accent : T.green }]} max={100} hot={BUSY} hotSeries={(a.series || []).map(p => p[b === "2.4" ? 1 : 2])} h={14} /></span>
                </span>
              ))}
            </div>
            {open === a.ap && <div style={{ paddingLeft: 14 }}>
              <div style={{ ...NUM_FONT, color: T.textMid, padding: "2px 0 4px" }}>
                {a.clients} on now · 24h {a.join} joins{failed(a) ? <span style={{ color: failed(a) >= 20 ? T.orange : T.textMid }}> · {failed(a)} failed</span> : ""}{a.weak ? ` · ${a.weak} weak` : ""}{a.idle ? ` · ${a.idle} idle drops` : ""}
                {a.mbps != null ? ` · ${a.mbps} Mbps traffic` : ""}{a.ping != null ? ` · ${a.ping} ms ping` : ""}
                {a.loss ? <span style={{ color: a.loss >= 40 ? T.orange : T.textMid }}> · {a.loss}% lost</span> : ""}
              </div>
              <ApTrend a={a} />{shown.length ? shown.map(c => <Device key={c.mac} c={c} />) : <div style={{ color: T.textLight }}>No devices on it now</div>}
            </div>}
          </div>
        );
      })}
      {wifi.down.map(d => <Row key={d} k="Not reached" v={d} />)}
      {term && (shown.length ? shown.map(c => <Device key={c.mac} c={c} />) : <div style={{ color: T.textLight }}>No device on Wi-Fi now matches</div>)}
      {problems.length > 0 && <div style={{ marginTop: 8, color: T.textLight }}>Recent problems (24h)</div>}
      {problems.slice(0, 8).map(p => (
        <div key={p.ap + p.mac + p.what} style={{ display: "flex", gap: 10, padding: "3px 0", borderTop: `1px solid ${T.border}` }}>
          <span style={{ ...NUM_FONT, width: 104, flexShrink: 0 }}>{when(p.last)}</span>
          <span style={{ minWidth: 0, color: p.n >= 20 ? T.orange : T.text }} title={`${p.mac}${maker(p) ? ` · ${maker(p)}` : ""}`}>{p.name || `${p.mac}${maker(p) ? ` (${maker(p)})` : ""}`} {p.what} on {p.ap}{p.n > 1 ? ` ×${p.n}` : ""}</span>
        </div>
      ))}
      {!term && wifi.neighbours && <Neighbours scan={wifi.neighbours} now={now} />}
      <div style={{ marginTop: 6, color: T.textLight }}>
        APs polled {ago(wifi.lastSeen, now)}
        {wifi.wifiAt && wifi.wifiAt !== wifi.lastSeen && ` · last good data ${ago(wifi.wifiAt, now)}`}
      </div>
    </Card>
  );
}

// Other people's networks each node hears (Sundays 3am scan), strongest
// first. A 2.4 GHz one on or overlapping our channel (within 4) at -70 or
// stronger is what makes the channel busy -- shown orange.
function Neighbours({ scan, now }) {
  const [open, setOpen] = useState(false);
  const last = (scan.history || [])[1]?.[1] || {};
  const clash = (n, ch) => n.rssi >= -70 && (n.band === "2.4" ? Math.abs(n.ch - ch["2.4"]) < 5 : Math.abs(n.ch - ch["5"]) < 8);
  return (
    <div style={{ marginTop: 8 }}>
      <div onClick={() => setOpen(!open)} style={{ color: T.textLight, cursor: "pointer" }}>
        {open ? "▾" : "▸"} Neighbouring networks · weekly scan {ago(scan.at, now)}
      </div>
      {open && <>
        {Object.entries(scan.advice || {}).map(([b, a]) => <Row key={b} k={`${b} GHz`} v={a} />)}
        {scan.aps.map(a => (
          <div key={a.ap} style={{ marginTop: 6 }}>
            <div style={{ color: T.text }}>
              {a.ap} <span style={{ ...NUM_FONT, color: T.textMid }}>· {a.count} heard{last[a.ap] ? ` (${last[a.ap][0]} last week)` : ""} · ours on ch {a.ch["2.4"]} / {a.ch["5"]}</span>
            </div>
            {a.nets.map((n, i) => (
              <div key={i} style={{ display: "flex", gap: 10, padding: "2px 0 2px 14px", borderTop: `1px solid ${T.border}` }}>
                <span style={{ ...NUM_FONT, width: 92, flexShrink: 0, color: clash(n, a.ch) ? T.orange : T.textMid }}>{n.rssi} {bars(n.rssi)}</span>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: T.text }}>{n.ssid}</span>
                <span style={{ ...NUM_FONT, flexShrink: 0, color: T.textMid }}>{n.band} GHz ch {n.ch}</span>
              </div>
            ))}
          </div>
        ))}
        <div style={{ marginTop: 4, color: T.textLight }}>Orange: strong enough, and close enough to our channel, to slow it down. Walls can't usefully block them -- they'd block our own APs too; a quieter channel is the fix.</div>
      </>}
    </div>
  );
}

// 🌍 Internet: every 5 minutes the always-on Mac times each leg of the path --
// itself to the router, the router to the ISP's first hop, to big public
// servers, a DNS lookup, real websites -- plus how much of the line the house
// is using, and hourly a normal 25 MB download. The verdict names the first
// bad leg, nearest first, so "the internet is slow" comes with where.
// Tap it for each leg's 24h chart (worst of each half hour, newest on the left).
const LEGS = [
  { i: 1, k: "Mac → router", unit: "ms", bad: 20, color: T.accent, note: "your LAN" },
  { i: 2, k: "Router → ISP", unit: "ms", bad: 30, color: T.green, note: "your line" },
  { i: 3, k: "→ big servers", unit: "ms", bad: 60, color: T.textMid, note: "the ISP's network (1.1.1.1 / 8.8.8.8)" },
  { i: 4, k: "DNS lookup", unit: "ms", bad: 500, color: T.orange, note: "finding a site's address" },
  { i: 5, k: "Websites", unit: "ms", bad: 800, color: T.accent, note: "typical time to first byte" },
];
function InternetPanel({ net, speed, now }) {
  const [open, setOpen] = useState(false);
  const s = net.series || [];
  const ok = net.level === "ok";
  const cur = { 1: net.lan?.[0], 2: net.isp?.[0], 3: net.pub?.[0], 4: net.dns, 5: s[0]?.[5] };
  const okShare = s.length ? Math.round(100 * s.filter(p => p[9]).length / s.length) : null;
  return (
    <div style={{ borderTop: `1px solid ${T.border}`, padding: "4px 0" }}>
      <div onClick={() => setOpen(!open)} style={{ display: "flex", gap: 8, alignItems: "baseline", cursor: "pointer" }}>
        <span style={{ width: 16, height: 16, borderRadius: 8, flexShrink: 0, background: ok ? T.green : T.orange, color: "#fff", fontSize: 10, lineHeight: "16px", textAlign: "center" }}>{ok ? "✓" : "!"}</span>
        <span style={{ flex: 1, minWidth: 0, color: ok ? T.text : T.orange }}>{net.verdict}</span>
        <span style={{ color: T.textLight, flexShrink: 0 }}>{open ? "▾" : "▸"}</span>
      </div>
      {/overloaded/i.test(net.verdict || "") && <div style={{ paddingLeft: 24 }}><Analyze request={{ topic: "mac", alert: net.verdict }} label="🔍 Why so busy?" /></div>}
      {open && (
        <div style={{ paddingLeft: 24, marginTop: 4 }}>
          {okShare != null && <div style={{ color: T.textMid, marginBottom: 4 }}>Last 24 h: all legs fine {okShare}% of the time. Checked {ago(net.at, now)}.</div>}
          {LEGS.map(l => (
            <SparkRow key={l.i} k={l.k} series={s.map(p => p[l.i])} color={l.color}
              now={<span style={{ color: cur[l.i] == null || cur[l.i] > l.bad ? T.orange : T.textMid }}>{cur[l.i] ?? "--"} {l.unit} now, worst {peak(s, l.i)} · {l.note}</span>} />
          ))}
          <TrafficChart net={net} />
          <PipeChart net={net} />
          <SparkRow k="25 MB download" series={s.map(p => p[8])} color={T.textMid} now={`${net.download ?? "--"} Mbps last hour -- a normal download, not the line's top speed`} />
          <div style={{ marginTop: 6, color: T.textLight }}>Websites now (first byte · of which connect / secure handshake)</div>
          {(net.sites || []).map(x => (
            <div key={x.name} style={{ display: "flex", gap: 10, padding: "2px 0", borderTop: `1px solid ${T.border}` }}>
              <span style={{ width: 130, flexShrink: 0, color: T.text }}>{x.name}</span>
              <span style={{ ...NUM_FONT, color: x.ms == null ? T.orange : T.textMid }}>{x.ms == null ? "didn't answer" : `${x.ms} ms · ${x.connect} / ${x.tls}`}</span>
            </div>
          ))}
          <div style={{ marginTop: 6, color: T.textLight, fontSize: 10 }}>
            Reading it: the first leg that rises is where the trouble is. Only Mac → router high: the router or LAN. Router → ISP high: your line or the ISP's local gear.
            Big servers high but ISP fine: inside the ISP. All legs fine but the line near {net.line} Mbps: the house is using it all. Only one website slow: that site.
            DNS {net.dns ?? "--"} ms through the router, {net.dns_direct ?? "--"} ms asking 1.1.1.1 directly.
          </div>
          {speed && <div style={{ marginTop: 6 }}><SpeedRows speed={speed} now={now} /></div>}
        </div>
      )}
    </div>
  );
}

// Every 6 h from the always-on Mac: the internet line (macOS networkQuality --
// responsiveness is round trips a minute while the line is loaded; low means
// calls stutter when someone downloads) and each AP's backhaul to the router.
const rpmWord = r => r == null ? "" : r < 300 ? "low" : r < 1000 ? "medium" : "high";
function SpeedRows({ speed, now }) {
  const { internet, last_good_internet: lastGood, backhaul = [], history = [] } = speed;
  const shown = internet || lastGood;
  return (
    <>
      {shown && <Row k="Under load" v={<>{shown.rpm ? <span style={{ color: shown.rpm < 300 ? T.orange : T.text }}>responsiveness {shown.rpm} RPM ({rpmWord(shown.rpm)}, about {Math.round(60000 / shown.rpm)} ms a round trip while the line is busy)</span> : ""} · Apple's test ↓{shown.down} ↑{shown.up} Mbps (its server is farther than the router's Ookla, so it reads low) · {!internet && lastGood ? `last good ${ago(lastGood.at, now)}` : ago(speed.at, now)}</>} />}
      {history.length > 1 && <SparkRow k="Apple test, week" series={history.map(h => h[1])} color={T.accent} now={`${Math.min(...history.map(h => h[1]))}–${Math.max(...history.map(h => h[1]))}`} />}
      {backhaul.map((b, i) => <Row key={b.ap} k={i ? "" : "AP backhaul"} v={<span style={{ color: b.down != null && b.down < 300 ? T.orange : T.text }}>{b.ap} ↓{b.down ?? "?"} ↑{b.up ?? "?"} Mbps</span>} />)}
    </>
  );
}

// ⚡ Circuits: each panel's energy monitor (devices/power/power_poll.py).
// Busiest breaker first, with watts now, kWh today and this month; the
// mains clamps give the panel's total, and what the clamped circuits don't
// account for shows as "not clamped". Idle circuits fold into one line.
// Tapping the column heads flips them to dollars at the electric bill's
// per-kWh rate (see electricRate) -- approximate: no fixed charge, no tax.
const kw = w => w >= 1000 ? `${(w / 1000).toFixed(1)} kW` : `${Math.round(w)} W`;
const kwh = v => v == null ? "—" : v >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(1);
const usd = v => v == null ? "—" : v >= 100 ? `$${Math.round(v).toLocaleString("en-US")}` : `$${v.toFixed(2)}`;
const perHour = d => d >= 1 ? `$${d.toFixed(2)}/h` : `${Math.round(d * 100)}¢/h`;
const sum = (cs, k) => cs.reduce((s, c) => s + (c[k] || 0), 0);
// The cost of one more kWh: the per-kWh lines (supply, distribution,
// transmission, adjustments) of the newest electric bill that itemizes them.
function electricRate(accounts) {
  let best = null;
  for (const a of accounts) for (const b of a.billHistory || []) {
    const lines = (b.rateComponents || []).filter(r => r.unit === "kWh" && typeof r.ratePerUnit === "number");
    if (lines.length && (!best || (b.periodEnd || "") > best.end))
      best = { usd: lines.reduce((s, r) => s + r.ratePerUnit, 0), end: b.periodEnd || "", from: a.provider };
  }
  return best && best.usd > 0 ? best : null;
}
function PanelRows({ u, rate, dollars, onFlip, now }) {
  const [all, setAll] = useState(false);
  const fmtNow = w => dollars ? perHour(w / 1000 * rate.usd) : kw(w);
  const fmtKwh = v => dollars ? usd(v == null ? null : v * rate.usd) : kwh(v);
  const mains = u.ch.filter(c => c.mains), circuits = u.ch.filter(c => !c.mains).sort((a, b) => b.w - a.w || b.kwh_month - a.kwh_month);
  const total = sum(mains, "w"), { rest, restMonth } = u.rest ?? unclamped(u);
  const busy = circuits.filter(c => c.w >= 1), idle = circuits.filter(c => c.w < 1);
  // Orange marks one circuit at 1 kW or more; the total's bar is the 100% the others are measured against.
  const line = (k, label, w, today, month, color = T.text, bar = w >= 1000 ? T.orange : T.accent) => (
    <div key={k} style={{ display: "flex", gap: 8, padding: "3px 0", borderTop: `1px solid ${T.border}`, alignItems: "center" }}>
      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color }}>{label}</span>
      <span style={{ width: 44, height: 4, background: T.border, borderRadius: 2, flexShrink: 0 }}>
        <span style={{ display: "block", width: `${Math.min(100, total ? (w / total) * 100 : 0)}%`, height: 4, background: bar, borderRadius: 2 }} />
      </span>
      <span style={{ ...NUM_FONT, width: 56, textAlign: "right", flexShrink: 0, color }}>{fmtNow(w)}</span>
      <span style={{ ...NUM_FONT, width: 44, textAlign: "right", flexShrink: 0, color: T.textMid }}>{fmtKwh(today)}</span>
      <span style={{ ...NUM_FONT, width: 48, textAlign: "right", flexShrink: 0, color: T.textMid }}>{fmtKwh(month)}</span>
    </div>
  );
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: "flex", gap: 8, fontSize: 10, color: T.textLight }}>
        <span style={{ flex: 1, fontWeight: 600, color: T.text, fontSize: 11 }}>{u.unit}{!u.ok && <span style={{ color: T.orange }}> · {u.down ? `${u.down} ` : ""}not answering{u.lastGoodAt ? ` (last good ${ago(u.lastGoodAt, now)})` : ""}</span>}</span>
        <span onClick={rate ? onFlip : undefined} style={{ display: "flex", gap: 8, cursor: rate ? "pointer" : "default", color: dollars ? T.accent : T.textLight }}>
          <span style={{ width: 56, textAlign: "right" }}>now</span><span style={{ width: 44, textAlign: "right" }}>today</span><span style={{ width: 48, textAlign: "right" }}>{rate ? (dollars ? "month $" : "month kWh") : "month"}</span>
        </span>
      </div>
      {line("total", u.mainsLabel || "Panel total (mains)", total, mains.every(c => c.kwh_today != null) ? sum(mains, "kwh_today") : null, sum(mains, "kwh_month"), T.text, T.textLight)}
      {/* "not clamped" takes its place among the busy circuits by watts now. */}
      {[...busy, ...(rest >= 50 || restMonth >= 1 ? [{ n: "rest", w: rest, kwh_month: restMonth, rest: true }] : [])].sort((a, b) => b.w - a.w || b.kwh_month - a.kwh_month)
        .map(c => c.rest ? line("rest", "not clamped", c.w, null, c.kwh_month, T.textLight) : line(c.n, c.label, c.w, c.kwh_today, c.kwh_month))}
      {idle.length > 0 && <div onClick={() => setAll(!all)} style={{ padding: "3px 0", borderTop: `1px solid ${T.border}`, color: T.textLight, cursor: "pointer" }}>
        {all ? "▾" : "▸"} {idle.length} off now · {dollars ? fmtKwh(sum(idle, "kwh_month")) : `${kwh(sum(idle, "kwh_month"))} kWh`} this month</div>}
      {all && idle.map(c => line(c.n, c.label, c.w, c.kwh_today, c.kwh_month, T.textLight))}
    </div>
  );
}
// What a panel's mains carry that its clamped circuits don't: now and this
// month. Per panel and never below zero -- a cycling load (the dryer) can
// read more on its circuit than the mains caught in the same poll, and
// netting that against the other panel would hide the real remainder.
function unclamped(u) {
  const mains = u.ch.filter(c => c.mains), circuits = u.ch.filter(c => !c.mains);
  return { rest: Math.max(0, sum(mains, "w") - sum(circuits, "w")), restMonth: Math.max(0, sum(mains, "kwh_month") - sum(circuits, "kwh_month")) };
}
// Both panels as one list: the house total is every panel's mains, then
// every circuit, busiest first. A panel not answering is named in the head.
function combineUnits(units) {
  if (units.length === 1) return units[0];
  const down = units.filter(u => !u.ok);
  const per = units.map(unclamped);
  return {
    rest: { rest: sum(per, "rest"), restMonth: sum(per, "restMonth") },
    unit: "House", ok: !down.length,
    down: down.map(u => u.unit).join(", "),
    lastGoodAt: down.map(u => u.lastGoodAt).filter(Boolean).sort()[0],
    ch: units.flatMap(u => u.ch.map(c => ({ ...c, n: `${u.unit}:${c.n}` }))),
    mainsLabel: `House total (${units.map(u => u.unit.replace(/^.*\s/, "")).join(" + ")} mains)`,
  };
}
const UNITS_KEY = "ld_power_dollars";
function Circuits({ c, now, rate }) {
  const [dollars, setDollars] = useState(() => { try { return localStorage.getItem(UNITS_KEY) === "1"; } catch { return false; } });
  const flip = () => setDollars(d => { try { localStorage.setItem(UNITS_KEY, d ? "0" : "1"); } catch { /* private mode */ } return !d; });
  const shown = dollars && !!rate;
  return (
    <div style={{ marginTop: 6 }}>
      {c.series.length > 1 && <SparkRow k="House, 24 h" series={c.series.map(p => p[1])} color={T.accent} now={`${kw(Math.min(...c.series.map(p => p[1])))}–${kw(Math.max(...c.series.map(p => p[1])))}`} />}
      <Row k="Meters" v={<span style={{ color: c.stale ? T.orange : T.text }}>{ago(c.at, now)}{c.dayStart && new Date(c.dayStart).getHours() > 1 ? ` · today since ${new Date(c.dayStart).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""}</span>} />
      {shown && <Row k="Rate" v={`~${(rate.usd * 100).toFixed(1)}¢/kWh · ${rate.from}${rate.end ? ` bill to ${new Date(rate.end + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}`} />}
      <PanelRows u={combineUnits(c.units)} rate={rate} dollars={shown} onFlip={flip} now={now} />

    </div>
  );
}

// The UPS battery: what the UPS says (good, or replace), its age from the
// manufacture date it reports, and when the next one is due -- APC rates
// these batteries 3-5 years, so 3 years is when to start planning. The
// self-test is the UPS's own: the last real result and the day it ran
// (kept by the mini -- the UPS itself forgets it); "never" until one runs.
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function BatteryRows({ h, now }) {
  const [y, m] = String(h.battery_date || "").split(/[/-]/).map(Number);
  const months = y && m ? (new Date(now).getFullYear() - y) * 12 + new Date(now).getMonth() + 1 - m : null;
  const age = months == null ? "" : months < 12 ? `${months} mo` : `${Math.floor(months / 12)} yr${months % 12 ? ` ${months % 12} mo` : ""}`;
  const due = y && m && `${MON[m - 1]} ${y + 3}–${y + 5}`;
  const [ty, tm, td] = String(h.test_at || "").split("-").map(Number);
  const test = /no test/i.test(h.test || "") || !h.test ? "never run" : `${h.test.toLowerCase()}${tm ? ` · ${MON[tm - 1]} ${td}${ty !== new Date(now).getFullYear() ? `, ${ty}` : ""}` : ""}`;
  return (
    <>
      <Row k="Battery" v={<span style={{ color: h.replace ? T.orange : T.text }}>{h.replace ? "replace now" : "good"}{age ? ` · ${age} old (made ${MON[m - 1]} ${y})` : ""}</span>} />
      {due && !h.replace && <Row k="Next battery" v={due} />}
      <Row k="Self-test" v={test} />
    </>
  );
}

const UpsRow = ({ h, thing, onOpenNote }) => {
  const battery = thing?.fields?.specs?.match(/\b(?:APC)?RBC\w+/)?.[0];
  const text = `${h.model}${battery ? ` · battery ${battery}` : ""}`;
  return <Row k="UPS" v={thing && onOpenNote
    ? <span onClick={() => onOpenNote(thing.id)} style={{ color: T.accent, cursor: "pointer" }}>{text} ↗</span> : text} />;
};

// things: the inventory's items -- the UPS row links to the one with the UPS's serial (its battery part is in specs).
// electric: the electric utility accounts, for the circuits' $ view.
export function HomeCards({ home, now, things = [], electric = [], onOpenNote }) {
  if (!home?.configured) return null;
  const { power, network, wifi, compute, events = [] } = home;
  return (
    <>
      <Card id="power" title="🔌 Power" area={power}>
        <Row k="UPS reported" v={ago(power.lastSeen, now)} />
        {power.state !== "ok" && power.lastGoodStatus && <Row k="Last known" v={`${power.lastGoodStatus}${power.lastGoodAt ? ` · ${ago(power.lastGoodAt, now)}` : ""}`} />}
        {power.health?.model && <UpsRow h={power.health} thing={things.find(t => power.health.serial && t.fields?.serial?.trim() === power.health.serial)} onOpenNote={onOpenNote} />}
        {power.health?.runtime_min != null && <Row k="Runtime" v={`${power.health.runtime_min} min${power.health.load_w != null ? ` at ${power.health.load_w} W` : ""}${power.healthAt && power.healthAt !== power.lastSeen ? ` (as of ${ago(power.healthAt, now)})` : ""}`} />}
        {power.health?.test && <BatteryRows h={power.health} now={now} />}
        {power.events.slice(0, 4).map((e, i) => <Row key={i} k={i ? "" : "Recent"} v={e} />)}
        {power.circuits && <Circuits c={power.circuits} now={now} rate={electricRate(electric)} />}
      </Card>
      <Card id="network" title="🌐 Network" area={network} more={<>
        <Row k="Router log" v={ago(network.lastSeen, now)} />
        <Row k="Last reboot" v={when(network.lastReboot)} />
        <Row k="Last firmware" v={when(network.lastFirmware)} />
        {network.errors.slice(0, 3).map((e, i) => <Row key={i} k={i ? "" : "Recent errors"} v={e} />)}
      </>}>
        {network.internet?.verdict && <InternetPanel net={network.internet} speed={network.speed} now={now} />}
        {!network.internet?.verdict && network.speed && <SpeedRows speed={network.speed} now={now} />}
      </Card>
      {wifi && wifi.level !== "none" && <WifiCard wifi={wifi} now={now} />}
      <Card id="compute" title="💻 Compute" area={compute}>
        {compute.machines.map(c => {
          const stateText = c.state === "overloaded"
            ? `overloaded${c.load != null && c.cpus ? ` (load ${c.load.toFixed(1)}/${c.cpus})` : ""}`
            : c.state === "stale" ? `telemetry stale · last seen ${ago(c.lastSeen, now)}`
            : c.state === "unknown" ? "status unknown"
            : "online";
          const diskNote = c.disk != null ? ` · disk ${c.disk}%${c.diskError ? ` (as of ${ago(c.diskAt, now)}; check ${c.diskError})` : ""}` : c.diskError ? ` · disk ${c.diskError}` : "";
          const memNote = c.mem != null ? ` · mem ${c.mem}%${c.memError ? ` (as of ${ago(c.memAt, now)}; check ${c.memError})` : ""}` : c.memError ? ` · mem ${c.memError}` : "";
          const cpuNote = c.cpu != null ? ` · cpu ${c.cpu}%${c.cpuError ? ` (as of ${ago(c.cpuAt, now)}; check ${c.cpuError})` : ""}` : c.cpuError ? ` · cpu ${c.cpuError}` : "";
          return <Row key={c.id} k={c.id} v={`${stateText}${cpuNote}${memNote}${diskNote}${c.alwaysOn ? " · always on" : ""}`} />;
        })}
        {/* The always-on Mac overloaded or busy: what's doing it, and what to do. */}
        {compute.machines.some(c => c.alwaysOn && (c.state === "overloaded" || c.cpu >= 70)) &&
          <Analyze request={{ topic: "mac", alert: compute.status }} label="🔍 Why so busy?" />}
      </Card>
      {events.length > 0 && (
        <div style={{ fontSize: 10, color: T.textMid, margin: "0 0 14px" }}>
          {events.slice(0, 8).map((e, i) => (
            <div key={i} style={{ display: "flex", gap: 10, padding: "3px 0", borderTop: `1px solid ${T.border}` }}>
              <span style={{ ...NUM_FONT, width: 104, flexShrink: 0 }}>{when(e.t)}</span>
              <span style={{ color: e.level === "red" ? T.red : e.level === "amber" ? T.orange : e.level === "ok" ? T.green : T.text }}>{e.title}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
