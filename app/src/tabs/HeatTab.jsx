import { createContext, useContext, useEffect, useRef, useState } from "react";
import { METER_COLORS, NUM_FONT, T } from "../lib/theme";
import { getBoilerDays, getDoors, getHeat, getHeatHistory, getHomeStatus, openDoor, setHeat, setHeatFan, setHeatMode } from "../api";
import { HomeCards } from "../components/home";
import { heatSystem, hm, oilCost, oilFills, usd, zoneLine } from "../lib/heatsystem";

// ─── HOME: DOORS + HEAT ───────────────────────────────────────────────────────
// Doors (an ESP32 door controller per door -- cdk/lambda/doors.js): online
// or not, a two-tap Open that shows ✓ once the board says the relay
// closed, and recent activity (newest first).
// Each heat zone (an ESP32 thermostat on AWS IoT -- devices/heat): the
// temperature now, its setpoint with − / +, whether it's calling for heat,
// and the last 24 hours (newest on the left; scroll right for older). The board runs the
// thermostat; a setpoint sent from here is clamped to the zone's limits
// and picked up when the board next connects if it's offline.
// YoLink sensors (cdk/lambda/yolink.js) show on their zone's card -- the
// air near the board, other rooms on the zone, and a probe on the baseboard
// pipe that shows whether hot water is reaching the zone -- or as a room
// card of their own. Zones follow the boiler's numbering ("Zone 2 · Living
// room"); a zone with no unit (sensorsOnly) is just its sensors.
const ago = (iso, now) => {
  const m = Math.round((now - Date.parse(iso)) / 6e4);
  return m < 2 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

// Each sensor on a card gets its own color: rooms green, blue, violet;
// pipe probes orange, magenta.
const SENSOR_COLORS = { room: [T.green, METER_COLORS[0], METER_COLORS[5]], baseboard: [T.orange, METER_COLORS[4]] };
const colorOf = (x, list) => { const c = SENSOR_COLORS[x.kind]; return c[list.filter(y => y.kind === x.kind).indexOf(x) % c.length]; };

// Older readings, for scrolling a chart back past the last 24 h: HeatTab
// loads 7 days at a time (15-minute steps) once a chart opens, and more as
// one is scrolled near its oldest end. Newest stays on the left.
const MoreCtx = createContext(null);
const DAY = 864e5;
const tOf = t => Date.parse(t + ":00Z");
const dayLabel = ms => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function Chart({ history, color, warnF, now, extra = [], power }) {
  const more = useContext(MoreCtx);
  useEffect(() => { more?.first(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  if (history.length < 2 && !extra.some(e => e.history.length)) return <div style={{ fontSize: 10, color: T.textLight, padding: "8px 0" }}>The chart fills in as readings come in.</div>;
  // One screen width is a day; the chart is as many as the readings go back.
  const firsts = [history, ...extra.map(e => e.history), power?.history || []].filter(h => h.length).map(h => tOf(h[0].t));
  const days = Math.max(1, Math.ceil((now - Math.min(...firsts)) / DAY - 0.02));
  const W = 600, H = 120, TW = W * days;
  const x = t => ((now - tOf(t)) / DAY) * W;   // newest on the left
  const temps = history.flatMap(r => [r.tempF, r.setpointF]).concat(extra.flatMap(e => e.history.map(r => r.tempF))).filter(v => v != null).concat(warnF ?? []);
  const lo = Math.floor(Math.min(...temps) - 2), hi = Math.ceil(Math.max(...temps) + 2);
  const y = v => H - ((v - lo) / (hi - lo)) * H;
  const path = (key, rows = history) => rows.filter(r => r[key] != null).map((r, i) => `${i ? "L" : "M"}${x(r.t).toFixed(1)},${y(r[key]).toFixed(1)}`).join("");
  const onScroll = e => { const el = e.currentTarget; if (more && el.scrollLeft + 2 * el.clientWidth >= el.scrollWidth) more.load(); };
  const ticks = [[0, "now"], ...(days === 1 ? [[0.5, "12 h ago"]] : []), [1, "24 h ago"], ...Array.from({ length: days - 1 }, (_, i) => [i + 2, dayLabel(now - (i + 2) * DAY)])];
  const showPower = power?.history?.length > 1;
  return (
    <div>
      <div onScroll={onScroll} style={{ overflowX: days > 1 ? "auto" : "hidden", overscrollBehaviorX: "contain" }}>
        <div style={{ width: `${days * 100}%` }}>
          <svg viewBox={`0 0 ${TW} ${H}`} style={{ width: "100%", height: 120, display: "block" }} preserveAspectRatio="none">
            {Array.from({ length: days - 1 }, (_, i) => <line key={i} x1={(i + 1) * W} x2={(i + 1) * W} y1={0} y2={H} stroke={T.border} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
            {history.filter(r => r.heating).map(r => <rect key={r.t} x={x(r.t) - Math.max(3, (r.m || 1) / 1440 * W)} y={0} width={Math.max(3, (r.m || 1) / 1440 * W)} height={H} fill={color} opacity={0.12} />)}
            {warnF != null && <line x1={0} x2={TW} y1={y(warnF)} y2={y(warnF)} stroke={T.red} strokeWidth={1} strokeDasharray="2 4" opacity={0.6} vectorEffect="non-scaling-stroke" />}
            <path d={path("setpointF")} fill="none" stroke={T.textLight} strokeWidth={1.5} strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
            {extra.map(e => <path key={e.label} d={path("tempF", e.history)} fill="none" stroke={e.color} strokeWidth={1.5} strokeDasharray={e.dash} vectorEffect="non-scaling-stroke" />)}
            {extra.flatMap(e => e.history.filter(r => r.tempF != null && !r.m).map(r =>
              <line key={e.label + r.t} x1={x(r.t)} x2={x(r.t)} y1={y(r.tempF)} y2={y(r.tempF)} stroke={e.color} strokeWidth={6} strokeLinecap="round" vectorEffect="non-scaling-stroke" />))}
            <path d={path("tempF")} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
          {showPower && <PowerBars power={power} color={color} now={now} W={W} TW={TW} />}
          <div style={{ position: "relative", height: 12, fontSize: 9, color: T.textLight, marginTop: 2 }}>
            {ticks.map(([d, label]) => <span key={d} style={{ position: "absolute", left: `${(d / days) * 100}%`, transform: d === 0 ? "none" : d === days ? "translateX(-100%)" : "translateX(-50%)", whiteSpace: "nowrap" }}>{label}</span>)}
          </div>
        </div>
      </div>
      {showPower && <PowerLegend power={power} color={color} now={now} />}
      <div style={{ display: "flex", gap: 12, fontSize: 9, color: T.textMid, marginTop: 4, flexWrap: "wrap" }}>
        {history.length > 1 && <><span><b style={{ color }}>—</b> temperature</span><span>- - setpoint</span></>}
        {extra.map(e => <span key={e.label}><b style={{ color: e.color }}>{e.dash ? "- -" : "—"}</b> {e.label.toLowerCase()}</span>)}{warnF != null && <span style={{ color: T.red }}>··· alert {warnF}°F</span>}
        {history.length > 1 && <span><span style={{ background: `${color}22`, padding: "0 6px" }}>&nbsp;</span> heating</span>}<span>{lo}–{hi}°F</span>
        {more && (more.busy || days > 1) && <span style={{ marginLeft: "auto", color: T.textLight }}>{more.busy ? "loading older…" : more.done ? `${days} days -- all there is` : `${days} days · scroll → for older`}</span>}
      </div>
    </div>
  );
}

const DOOR_OFFLINE_MS = 5 * 6e4;
const when = t => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const ROW = {
  open: r => r.by === "lifedeck" ? `Opened from LifeDeck${r.result === "sent" ? " · no reply" : " ✓"}` : "Opened from another app",
  offline: () => "Went offline", online: () => "Back online",
  restart: r => `Restarted${r.detail ? ` (${r.detail.toLowerCase().replace(/_/g, " ")})` : ""}`,
};
const signal = rssi => rssi == null ? "" : rssi >= -60 ? "strong Wi-Fi" : rssi >= -72 ? "fair Wi-Fi" : "weak Wi-Fi";

function Door({ d, color, now, reload }) {
  const s = d.state;
  const [step, setStep] = useState("idle");   // idle · confirm · sending · waiting · done · noreply
  const [err, setErr] = useState("");
  const timer = useRef(null);
  useEffect(() => () => clearTimeout(timer.current), []);
  const online = s?.lastSeen && now - Date.parse(s.lastSeen) < DOOR_OFFLINE_MS;
  const later = (fn, ms) => { clearTimeout(timer.current); timer.current = setTimeout(fn, ms); };
  // Poll until the board's reply confirms our request (about 10 s).
  const watch = (requestId, tries) => later(async () => {
    const r = await reload();
    const row = r?.doors?.find(x => x.id === d.id)?.history.find(h => h.requestId === requestId);
    if (row && row.result !== "sent") { setStep("done"); later(() => setStep("idle"), 4000); }
    else if (tries > 0) watch(requestId, tries - 1);
    else { setStep("noreply"); later(() => setStep("idle"), 6000); }
  }, 1500);
  const tap = () => {
    setErr("");
    if (step === "idle" || step === "done" || step === "noreply") { setStep("confirm"); later(() => setStep("idle"), 4000); return; }
    if (step !== "confirm") return;
    setStep("sending");
    openDoor(d.id).then(r => { setStep("waiting"); watch(r.requestId, 6); })
      .catch(e => { setErr(e.message || "Couldn't send"); setStep("idle"); });
  };
  const label = { idle: "Open", confirm: "Tap again to open", sending: "Sending…", waiting: "Opening…", done: "Opened ✓", noreply: "Sent · no reply" }[step];
  const hot = step === "confirm";
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${s && !online ? T.red + "66" : T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>🚪 {d.label}</div>
          <div style={{ fontSize: 10, color: s && !online ? T.red : T.textMid, marginTop: 2 }}>
            {!s ? "Waiting for the first heartbeat" : `${online ? "● online" : "● offline -- use the key"}${s.lastSeen ? ` · ${ago(s.lastSeen, now)}` : ""}${online && s.rssi != null ? ` · ${signal(s.rssi)}` : ""}${online && d.via?.ap ? ` · via ${d.via.ap} AP` : ""}`}
          </div>
        </div>
        <button onClick={tap} disabled={step === "sending" || step === "waiting"}
          style={{ minWidth: 132, padding: "10px 16px", borderRadius: 22, border: `1px solid ${hot ? T.red : color}`, background: hot ? T.red : step === "done" ? `${color}18` : "#fff",
            color: hot ? "#fff" : color, fontFamily: "'DM Mono',monospace", fontSize: 12, cursor: "pointer", opacity: s && !online && !hot ? .6 : 1 }}>{label}</button>
      </div>
      {err && <div style={{ fontSize: 11, color: T.red, marginTop: 6 }}>{err}</div>}
      {d.history.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {d.history.slice(0, 6).map(r => (
            <div key={r.id} style={{ display: "flex", gap: 10, fontSize: 10, padding: "4px 0", borderTop: `1px solid ${T.border}`, color: r.kind === "offline" ? T.red : T.textMid }}>
              <span style={{ ...NUM_FONT, width: 104, flexShrink: 0 }}>{when(r.t)}</span><span style={{ color: r.kind === "offline" ? T.red : T.text }}>{(ROW[r.kind] || (() => r.kind))(r)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// One line per YoLink sensor: reading, how old, and any trouble.
function Sensors({ list, now }) {
  return list.map(x => {
    const st = x.state;
    const off = st && !st.online;
    return (
      <div key={x.id} style={{ display: "flex", gap: 8, fontSize: 11, color: T.textMid, padding: "3px 0", alignItems: "baseline", flexWrap: "wrap" }}>
        <span style={{ color: colorOf(x, list) }}>●</span>
        <span style={{ color: T.text }}>{x.label}</span>
        <span style={{ ...NUM_FONT, color: T.text }}>{st?.tempF != null ? `${st.tempF.toFixed(1)}°` : "—"}{st?.humidity != null ? ` · ${st.humidity}%` : ""}</span>
        <span style={{ fontSize: 10, color: off ? T.red : T.textLight }}>
          {!st ? "waiting for the first reading" : `${off ? "offline · " : ""}${st.reportAt ? ago(st.reportAt, now) : ""}${st.battery != null && st.battery <= 1 ? " · battery low" : ""}`}
        </span>
      </div>
    );
  });
}
// Each room shows its temperature (and setpoint); the rest opens from its header.
const Chevron = ({ open }) => <span style={{ marginLeft: "auto", color: T.textLight, fontSize: 11 }}>{open ? "▾" : "▸"}</span>;
const title = z => z.boiler ? `Zone ${z.boiler} · ${z.title || z.label}` : z.title || z.label;
const extraOf = list => list.filter(x => x.history?.length).map(x => ({ label: x.label, history: x.history, color: colorOf(x, list), dash: x.kind === "baseboard" ? "3 3" : undefined }));

function Room({ r, now }) {
  const st = r.state;
  const cold = r.warnF != null && st?.tempF != null && st.tempF < r.warnF;
  const [open, setOpen] = useState(false);
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${cold ? T.red + "66" : T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }}>
      <div onClick={() => setOpen(!open)} style={{ display: "flex", alignItems: "baseline", cursor: "pointer" }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>{r.label}</div>
        <Chevron open={open} />
      </div>
      <div style={{ margin: "10px 0 0" }}>
        <div style={{ ...NUM_FONT, fontSize: 34, color: cold ? T.red : T.text, lineHeight: 1 }}>{st?.tempF != null ? `${st.tempF.toFixed(1)}°` : "—"}</div>
        <div style={{ fontSize: 10, color: st && !st.online ? T.red : T.textMid, marginTop: 4 }}>
          {!st ? "Waiting for the first reading" : `${st.humidity != null ? `${st.humidity}% humidity · ` : ""}${st.online ? "" : "offline · "}${st.reportAt ? ago(st.reportAt, now) : ""}${st.battery != null && st.battery <= 1 ? " · battery low" : ""}`}
        </div>
      </div>
      {open && <div style={{ marginTop: 10 }}>
        <Chart history={[]} color={colorOf(r, [r])} warnF={r.warnF ?? 40} now={now} extra={extraOf([r])} />
        <div style={{ fontSize: 10, color: T.textLight, marginTop: 8 }}>YoLink sensor{r.warnF != null ? ` · alerts below ${r.warnF}°F` : ""}</div>
      </div>}
    </div>
  );
}

// A zone with no unit: its room sensor's reading (else its pipe probe's),
// every sensor as a line.
function SensorZone({ z, now, units = [], color, onSet, onMode }) {
  const sensors = z.sensors || [];
  const air = sensors.find(x => x.kind === "room" && x.state?.tempF != null) || sensors.find(x => x.state?.tempF != null);
  const st = air?.state;
  const cold = air?.kind === "room" && st.tempF < z.warnF;
  const [open, setOpen] = useState(false);
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${cold ? T.red + "66" : T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }}>
      <div onClick={() => setOpen(!open)} style={{ display: "flex", alignItems: "baseline", cursor: "pointer" }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>{title(z)}</div>
        <Chevron open={open} />
      </div>
      {!sensors.length ? <div style={{ fontSize: 11, color: T.textMid, marginTop: 8 }}>No sensor yet -- add its YoLink sensor to "heat"."yolink" in cdk/config.json with this zone's id.</div> : <>
        {st && <div style={{ margin: "10px 0 0" }}>
          <div style={{ ...NUM_FONT, fontSize: 34, color: cold ? T.red : T.text, lineHeight: 1 }}>{st.tempF.toFixed(1)}°</div>
          <div style={{ fontSize: 10, color: T.textMid, marginTop: 4 }}>{air.label}{st.humidity != null ? ` · ${st.humidity}% humidity` : ""}</div>
        </div>}
        <div style={{ marginTop: 8 }}><Sensors list={sensors} now={now} /></div>
        {open && <div style={{ marginTop: 10 }}><Chart history={[]} color={T.green} warnF={z.warnF} now={now} extra={extraOf(sensors)} /></div>}
      </>}
      {units.map(u => <MiniSplitRow key={u.id} z={u} color={color} onSet={onSet} onMode={onMode} now={now} />)}
      {open && <div style={{ fontSize: 10, color: T.textLight, marginTop: 8 }}>No LifeDeck unit on this zone -- its own thermostat runs it{sensors.some(x => x.warnF != null) ? ` · alerts below ${Math.max(...sensors.filter(x => x.warnF != null).map(x => x.warnF))}°F` : ""}</div>}
    </div>
  );
}

const FAN_CHOICES = [["auto", "auto"], ["low", "low"], ["medium", "med"], ["high", "high"]];
const MODE_LABEL = { off: "off", heat: "🔥 heat", cool: "❄️ cool", heat_cool: "auto", dry: "dry", fan_only: "fan" };

// A mini-split that heats part of a boiler zone (the same "boiler" number in
// cdk/config.json) is a row inside that zone's card; one on no boiler zone
// (the gym) is a card of its own (`card`). Either way: its room reading,
// Off · Heat · Cool and setpoint. Its remote works too: the row shows what
// the unit reports, so whichever was used last wins.
function MiniSplitRow({ z, color, onSet, onMode, now, card = false }) {
  const s = z.state;
  const [target, setTarget] = useState(null);
  const [open, setOpen] = useState(false);
  const [power, setPower] = useState(null);   // {mode, at}: the mode just sent
  const [fanSent, setFanSent] = useState(null);   // {fan, at}: the fan setting just sent
  const timer = useRef(null);
  // The app's last setpoint only stands in for the unit's while it's on its
  // way (a minute); after that the unit's own -- maybe set from the remote.
  const sentRecently = s?.requestedAt && now - Date.parse(s.requestedAt) < 6e4;
  const shown = target ?? (sentRecently ? s.requestedF : null) ?? s?.setpointF;
  const bump = d => {
    const next = Math.min(z.maxF, Math.max(z.minF, (shown ?? z.minF) + d));
    setTarget(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onSet(z.id, next).finally(() => setTarget(null)), 800);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const waiting = sentRecently && s.setpointF != null && Math.abs(s.requestedF - s.setpointF) >= 0.5;
  const stale = s?.tempF != null && s.lastSeen && now - Date.parse(s.lastSeen) > 10 * 6e4;
  const offline = s && (s.online === false || stale);
  const cold = s?.tempF != null && s.tempF < z.warnF;
  // Still on its way: the unit hasn't reported the mode just sent (gives up after 45 s).
  const pending = power && s?.mode !== power.mode && now - power.at < 45e3 ? power.mode : null;
  const pick = mode => e => {
    e.stopPropagation();
    if (mode === s.mode || pending || offline) return;
    setPower({ mode, at: Date.now() });
    onMode(z.id, mode).catch(() => setPower(null));
  };
  // The fan setting, like the remote's fan button (the setting, not the
  // speed it's turning at -- on auto the unit doesn't say).
  const fanPending = fanSent && s?.fan !== fanSent.fan && now - fanSent.at < 45e3 ? fanSent.fan : null;
  const pickFan = fan => e => {
    e.stopPropagation();
    if (fan === s.fan || fanPending || offline) return;
    setFanSent({ fan, at: Date.now() });
    onMode(z.id, fan, "fan").catch(() => setFanSent(null));
  };
  // Off · Heat · Cool like the remote; a mode only the remote offers (auto,
  // dry, fan) shows as a fourth choice while the unit is in it.
  // Running or idle. The Midea firmware doesn't report what the unit is
  // doing (no climate action). Its circuit's watts on the panel monitor
  // (z.power, heat.js circuitPower) say it best: under 60 W is standby or
  // the fan alone, 60-300 W the inverter compressor at low speed (about
  // 195 W holding a room overnight), 300 W+ working hard. (The crawlspace
  // dehumidifier shares the kitchen circuit but is off for winter.) Without a fresh power
  // reading, fall back to the temperature -- loosely, since in heat the unit
  // aims about 4°F above the setpoint at its own sensor.
  const pw = z.power && z.power.w != null && now - Date.parse(z.power.at) < 15 * 6e4 ? Math.round(z.power.w) : null;
  const gap = s?.tempF != null && s.setpointF != null ? s.tempF - s.setpointF : null;
  const run = s?.mode === "cool" ? ["❄️ cooling", METER_COLORS[0]] : ["🔥 heating", color];
  const doing = offline || pending || !["heat", "cool"].includes(s?.mode) ? null
    : pw != null ? (pw >= 300 ? [`${run[0]} · ${pw} W`, run[1]] : pw >= 60 ? [`${run[0]} gently · ${pw} W`, run[1]] : [`idle · ${pw} W`, T.textMid])
    : gap == null ? null
    : s.mode === "heat" ? (gap < 4 ? run : ["idle · room above setpoint", T.textMid])
    : (gap > 0.5 ? run : ["idle · room below setpoint", T.textMid]);
  const choices = ["off", "heat", "cool", ...(s?.mode && !["off", "heat", "cool"].includes(s.mode) ? [s.mode] : [])];
  const btn = { width: 30, height: 30, borderRadius: 15, border: `1px solid ${color}66`, background: "#fff", color, fontSize: 16, cursor: "pointer", lineHeight: 1 };
  const frame = card
    ? { background: T.bgCard, border: `1px solid ${cold ? T.red + "66" : T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }
    : { borderTop: `1px solid ${T.border}`, marginTop: 12, paddingTop: 10 };
  return (
    <div style={frame}>
      <div onClick={() => setOpen(!open)} style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", cursor: "pointer" }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: card ? 15 : 13, color: T.text }}>{card ? title(z) : z.title || z.label}</div>
        {s && <span style={{ fontSize: 10, color: offline ? T.red : T.textMid }}>{offline ? "● offline" : "● online"}{s.lastSeen ? ` · ${ago(s.lastSeen, now)}` : ""}</span>}
        {s?.mode && <div role="group" aria-label={`${z.label} mode`} title={offline ? "The unit is offline -- use its remote" : ""}
          style={{ display: "inline-flex", border: `1px solid ${T.border}`, borderRadius: 20, overflow: "hidden", opacity: offline ? .45 : 1 }}>
          {choices.map(m => {
            const active = (pending || s.mode) === m;
            const tint = m === "cool" ? METER_COLORS[0] : m === "off" ? T.textMid : color;
            return <button key={m} onClick={pick(m)} disabled={offline || !!pending} aria-pressed={active}
              style={{ fontSize: 10, padding: "3px 10px", border: "none", cursor: offline || pending || active ? "default" : "pointer",
                background: active ? (m === "off" ? T.border : `${tint}22`) : "#fff", color: active ? tint : T.textLight, fontWeight: active ? 700 : 400 }}>
              {pending === m ? "…" : MODE_LABEL[m] || m}</button>;
          })}
        </div>}
        {doing && <span style={{ fontSize: 10, padding: "1px 8px", borderRadius: 20, background: `${doing[1]}18`, color: doing[1] }}>{doing[0]}</span>}
        <Chevron open={open} />
      </div>
      {!s ? <div style={{ fontSize: 11, color: T.textMid, marginTop: 6 }}>Waiting for the mini-split to report.</div> : (
        <div style={{ display: "flex", alignItems: "center", gap: 16, marginTop: 8, flexWrap: "wrap" }}>
          <div>
            <div style={{ ...NUM_FONT, fontSize: 26, color: cold ? T.red : T.text, lineHeight: 1 }}>{s.tempF != null ? `${s.tempF.toFixed(1)}°` : "—"}</div>
            <div style={{ fontSize: 10, color: T.textMid, marginTop: 4 }}>{z.label}{s.outdoorF != null ? ` · outdoor unit ${s.outdoorF}°F` : ""}</div>
            {s.fan && <div role="group" aria-label={`${z.label} fan`} onClick={e => e.stopPropagation()}
              style={{ display: "inline-flex", alignItems: "center", marginTop: 6, border: `1px solid ${T.border}`, borderRadius: 20, overflow: "hidden", opacity: offline ? .45 : 1 }}>
              <span style={{ fontSize: 10, color: T.textLight, padding: "3px 4px 3px 9px" }}>fan</span>
              {FAN_CHOICES.map(([f, name]) => {
                const active = (fanPending || s.fan) === f;
                return <button key={f} onClick={pickFan(f)} disabled={offline || !!fanPending} aria-pressed={active}
                  style={{ fontSize: 10, padding: "3px 8px", border: "none", cursor: offline || fanPending || active ? "default" : "pointer",
                    background: active ? `${color}22` : "#fff", color: active ? color : T.textLight, fontWeight: active ? 700 : 400 }}>
                  {fanPending === f ? "…" : name}</button>;
              })}
              {!FAN_CHOICES.some(([f]) => f === s.fan) && <span style={{ fontSize: 10, color, fontWeight: 700, padding: "3px 8px" }}>{s.fan}</span>}
            </div>}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
            <button onClick={() => bump(-1)} disabled={shown <= z.minF} aria-label={`Lower ${z.label} setpoint`} style={{ ...btn, opacity: shown <= z.minF ? .4 : 1 }}>−</button>
            <div style={{ textAlign: "center", minWidth: 58 }}>
              <div style={{ ...NUM_FONT, fontSize: 19, color }}>{shown != null ? `${shown}°` : "—"}</div>
              <div style={{ fontSize: 9, color: T.textMid }}>{target != null ? "sending…" : waiting ? "waiting for the unit" : "setpoint"}</div>
            </div>
            <button onClick={() => bump(1)} disabled={shown >= z.maxF} aria-label={`Raise ${z.label} setpoint`} style={{ ...btn, opacity: shown >= z.maxF ? .4 : 1 }}>+</button>
          </div>
        </div>
      )}
      {s && open && <div style={{ marginTop: 10 }}>
        <Chart history={z.history || []} color={color} warnF={z.warnF} now={now} power={z.power} />
        <div style={{ fontSize: 10, color: T.textLight, marginTop: 8 }}>Setpoint {z.minF}–{z.maxF}°F · its remote works too -- the last change wins · alerts below {z.warnF}°F</div>
      </div>}
    </div>
  );
}

// A mini-split circuit's watts under its chart, on the same scale (one bar
// per 5-minute reading, or 15-minute step further back): tall = the
// compressor working. The legend counts the last 24 h.
function PowerBars({ power, color, now, W, TW }) {
  const H = 34, top = Math.max(1000, ...power.history.map(r => r.w));
  return (
    <svg viewBox={`0 0 ${TW} ${H}`} style={{ width: "100%", height: H, display: "block", marginTop: 8 }} preserveAspectRatio="none">
      <line x1={0} x2={TW} y1={H - (300 / top) * H} y2={H - (300 / top) * H} stroke={T.border} strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      {power.history.map(r => { const w = Math.max(2, (r.m || 5) / 1440 * W), x = ((now - tOf(r.t)) / DAY) * W, h = Math.max(0.5, (r.w / top) * H);
        return <rect key={r.t} x={x - w} y={H - h} width={w} height={h} fill={r.w >= 300 ? color : T.textLight} opacity={r.w >= 300 ? 0.85 : 0.5} />; })}
    </svg>
  );
}
function PowerLegend({ power, color, now }) {
  const pts = power.history.filter(r => !r.m && now - tOf(r.t) <= DAY);
  const kwh = pts.reduce((t, r) => t + r.w, 0) * 5 / 60 / 1000;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", fontSize: 9, color: T.textMid, marginTop: 2 }}>
      <span><b style={{ color }}>▮</b> power, 24 h · now {Math.round(power.w)} W{pts.length ? ` · peak ${Math.round(Math.max(...pts.map(r => r.w)))} W` : ""} · {kwh.toFixed(1)} kWh</span>
      <span style={{ color: T.textLight }}>{power.label} · - - 300 W = compressor on</span>
    </div>
  );
}

function Zone({ z, color, onSet, onMode, now, units = [] }) {
  const s = z.state;
  const [target, setTarget] = useState(null);
  const [open, setOpen] = useState(false);
  const timer = useRef(null);
  const shown = target ?? s?.requestedF ?? s?.setpointF;
  const bump = d => {
    const next = Math.min(z.maxF, Math.max(z.minF, (shown ?? z.minF) + d));
    setTarget(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onSet(z.id, next).finally(() => setTarget(null)), 800);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const waiting = s?.requestedF != null && s.setpointF != null && Math.abs(s.requestedF - s.setpointF) >= 0.5 && Date.parse(s.requestedAt) > Date.parse(s.lastSeen || 0) - 6e4;
  // Silence only counts against a unit whose sensor reports every 30 s; one
  // with a dead sensor sends nothing, and IoT Core's "offline" covers a drop.
  const stale = s?.tempF != null && s.lastSeen && now - Date.parse(s.lastSeen) > 10 * 6e4;
  const offline = s && (s.online === false || stale);
  const sensors = z.sensors || [];
  // With the board's own sensor not reading, show the zone's YoLink air sensor.
  const air = s?.tempF == null ? sensors.find(x => x.kind === "room" && x.state?.tempF != null) : null;
  const tempF = s?.tempF ?? air?.state.tempF, humidity = s?.tempF != null ? s.humidity : air?.state.humidity;
  const cold = tempF != null && tempF < z.warnF;
  // The board keeps the burner off 5 minutes after it stops (no short
  // cycling; min_heating_off_time in devices/heat) -- say so rather than look stuck.
  const restLeft = s && !s.relay && s.relayAt && s.tempF != null && s.setpointF - s.tempF >= 0.7 ? 5 - (now - Date.parse(s.relayAt)) / 6e4 : 0;
  const btn = { width: 34, height: 34, borderRadius: 17, border: `1px solid ${color}66`, background: "#fff", color, fontSize: 18, cursor: "pointer", lineHeight: 1 };
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${cold ? T.red + "66" : T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }}>
      <div onClick={() => setOpen(!open)} style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", cursor: "pointer" }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>{title(z)}</div>
        {s && <span style={{ fontSize: 10, color: offline ? T.red : T.textMid }}>{offline ? "● offline" : "● online"}{s.lastSeen ? ` · ${ago(s.lastSeen, now)}` : ""}</span>}
        {s?.relay && <span style={{ fontSize: 10, padding: "1px 8px", borderRadius: 20, background: `${color}18`, color }}>🔥 calling for heat</span>}
        <Chevron open={open} />
      </div>
      {!s ? (
        <div style={{ fontSize: 11, color: T.textMid, marginTop: 8 }}>Waiting for this zone's unit to report. Setup: devices/heat in the repo.</div>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 16, margin: "10px 0 0", flexWrap: "wrap" }}>
            <div>
              <div style={{ ...NUM_FONT, fontSize: 34, color: cold ? T.red : T.text, lineHeight: 1 }}>{tempF != null ? `${tempF.toFixed(1)}°` : "—"}</div>
              <div style={{ fontSize: 10, color: s.tempF == null ? T.orange : T.textMid, marginTop: 4 }}>{s.tempF == null ? (air ? "unit's sensor not reading · YoLink" : "unit's sensor not reading") : "now"}{humidity != null ? ` · ${humidity}% humidity` : ""}</div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginLeft: "auto" }}>
              <button onClick={() => bump(-1)} disabled={shown <= z.minF} aria-label="Lower setpoint" style={{ ...btn, opacity: shown <= z.minF ? .4 : 1 }}>−</button>
              <div style={{ textAlign: "center", minWidth: 64 }}>
                <div style={{ ...NUM_FONT, fontSize: 22, color }}>{shown != null ? `${shown}°` : "—"}</div>
                <div style={{ fontSize: 9, color: T.textMid }}>{target != null ? "sending…" : waiting ? "waiting for the unit" : restLeft > 0 ? `⏳ heat in ${Math.ceil(restLeft)} min · burner resting` : "setpoint"}</div>
              </div>
              <button onClick={() => bump(1)} disabled={shown >= z.maxF} aria-label="Raise setpoint" style={{ ...btn, opacity: shown >= z.maxF ? .4 : 1 }}>+</button>
            </div>
          </div>
          {z.rideAlong && s.rideAlongF != null && <div style={{ fontSize: 10, color: s.rideAlongF === z.rideAlong.highF ? T.orange : T.textMid, marginTop: 6 }}>
            🔁 Ride-along: {s.rideAlongF === z.rideAlong.highF ? `heating to ${z.rideAlong.highF}°` : `holding ${z.rideAlong.lowF}°`} · {s.rideAlongWhy}{s.rideAlongAt ? ` · since ${new Date(s.rideAlongAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""}
          </div>}
          {sensors.length > 0 && <div style={{ marginTop: 8 }}><Sensors list={sensors} now={now} /></div>}
          {open && <div style={{ marginTop: 10 }}>
            <Chart history={z.history || []} color={color} warnF={z.warnF} now={now} extra={extraOf(sensors)} />
          </div>}
        </>
      )}
      {units.map(u => <MiniSplitRow key={u.id} z={u} color={color} onSet={onSet} onMode={onMode} now={now} />)}
      {open && <div style={{ fontSize: 10, color: T.textLight, marginTop: 8 }}>
        Setpoint {z.minF}–{z.maxF}°F{z.rideAlong ? ` · ride-along: ${z.rideAlong.highF}°F while another zone heats and ${z.rideAlong.afterMin ?? 15} min after, ${z.rideAlong.lowF}°F otherwise` : ""} · backup thermostat {z.backupF}°F · alerts below {z.warnF}°F{z.humidityWarn ? `, above ${z.humidityWarn}% humidity` : ""}
      </div>}
    </div>
  );
}

const H = { fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 16, color: T.text, marginBottom: 10 };

// The whole system over the last 24 h (lib/heatsystem): the boiler's
// running time, which thermostat called in each zone -- the board, the
// mechanical backup, or (no board) the zone's own -- and the mini-splits'
// kWh. A zone its backup is running gets a note on how to hand it back.
// With the oil account's deliveries (oil), each zone's and each firing's
// cost, and what's burned since the last fill (lib/heatsystem oilCost).
function SystemCard({ zones, rooms, outdoor, now, oil }) {
  if (!now || !zones?.length) return null;
  const sys = heatSystem({ zones, rooms, outdoor }, 24, now);
  const cost = m => oil ? usd(m * oil.perMin) : null;
  const name = z => `${z.kind === "oil" && z.boiler != null ? `Zone ${z.boiler} · ` : ""}${z.label}`;
  const row = { display: "flex", gap: 8, alignItems: "baseline", fontSize: 11, padding: "4px 0", borderTop: `1px solid ${T.border}` };
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12, fontFamily: "'DM Mono',monospace" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>System · last 24 h</div>
        <span style={{ fontSize: 10, color: T.textMid }}>{[`🛢 boiler ran ${sys.boiler.runs}× · ${hm(sys.boiler.minutes)}${oil ? ` · ≈${cost(sys.boiler.minutes)}` : ""}`, sys.kwh > 0 && `⚡ ${sys.kwh} kWh`].filter(Boolean).join(" · ")}</span>
      </div>
      {sys.zones.map(z => (
        <div key={z.id}>
          <div style={row}>
            <span style={{ color: T.text, minWidth: 0, flex: "0 1 auto" }}>{z.kind === "electric" ? "⚡" : "🛢"} {name(z)}</span>
            <span style={{ marginLeft: "auto", color: T.textMid, textAlign: "right" }}>{zoneLine(z)}{oil && z.kind === "oil" && (z.boardMin + z.otherMin) > 0 && <b style={{ fontWeight: 500, color: T.text }}>{` · ≈${cost(z.boardMin + z.otherMin)}${z.boardCalls + z.otherCalls > 1 ? ` (${cost((z.boardMin + z.otherMin) / (z.boardCalls + z.otherCalls))} a call)` : ""}`}</b>}</span>
          </div>
          {z.backupRuns && <div style={{ fontSize: 10, color: T.orange, padding: "0 0 4px" }}>The board isn't calling but the pipe keeps warming: the mechanical backup thermostat is set above the board's {z.setF ?? ""}°F and is running this zone. Turn it down to its backup setting so the board controls the zone.</div>}
        </div>
      ))}
      {oil?.since && <div style={{ ...row, color: T.text }}>
        <span>🛢 Since the {new Date(oil.lastFill.date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })} fill</span>
        <span style={{ marginLeft: "auto", textAlign: "right" }}>{`${hm(oil.since.minutes)} · ≈${oil.since.gallons} gal · ≈${usd(oil.since.cost)}${oil.since.estimated ? " (some days estimated)" : ""}`}</span>
      </div>}
      {oil && <div style={{ fontSize: 10, color: T.textMid, marginTop: 4 }}>{`Oil ${usd(oil.price)}/gal (last delivery) · burner ${oil.gph} gal/h `}{oil.measured
        ? `measured: ${oil.from.gallons} gal over ${hm(oil.from.minutes)} of boiler time, ${oil.from.a} → ${oil.from.b}${oil.from.estimated ? " (some days estimated)" : ""}`
        : "assumed (a typical burner) -- measured from your fills once the next delivery is logged with its gallons"}</div>}
      <div style={{ fontSize: 10, color: T.textLight, marginTop: 6 }}>Oil isn't metered: boiler time is every zone's calls joined up, from the boards and the baseboard pipe probes (a call the board didn't make shows as the zone's other thermostat; ≈ times are from the pipe).</div>
    </div>
  );
}

// Every oil zone on one time axis, to see which calls line up: each zone's
// baseboard pipe probe (a call shows as the pipe jumping), or its air -- the
// board's own sensor, else the zone's YoLink room sensor.
const ZONE_COLORS = [METER_COLORS[0], T.orange, METER_COLORS[4], METER_COLORS[2]];
function AllZones({ zones, now }) {
  const [what, setWhat] = useState("pipe");
  const oil = zones.filter(z => !z.minisplit);
  const lines = oil.map((z, i) => {
    const pipe = (z.sensors || []).find(x => x.kind === "baseboard");
    const room = (z.sensors || []).find(x => x.kind === "room");
    const board = (z.history || []).filter(r => r.tempF != null);
    const history = what === "pipe" ? pipe?.history || [] : board.length > 1 ? board : room?.history || [];
    return { label: title(z), color: ZONE_COLORS[i % ZONE_COLORS.length], history };
  }).filter(l => l.history.length > 1);
  const tab = on => ({ fontFamily: "'DM Mono',monospace", fontSize: 10, padding: "2px 9px", borderRadius: 8, cursor: "pointer", border: `1px solid ${on ? T.accent : T.border}`, background: on ? T.accentBg : T.bgCard, color: on ? T.accent : T.textMid });
  if (oil.length < 2) return null;
  return (
    <div style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 14, padding: "12px 14px", marginBottom: 12 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 15, color: T.text }}>All zones</div>
        <span style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
          <button onClick={() => setWhat("pipe")} style={tab(what === "pipe")}>pipes</button>
          <button onClick={() => setWhat("air")} style={tab(what === "air")}>air</button>
        </span>
      </div>
      {lines.length ? <Chart history={[]} color={T.accent} now={now} extra={lines} />
        : <div style={{ fontSize: 10, color: T.textLight, padding: "8px 0" }}>No {what === "pipe" ? "pipe probe" : "air"} readings yet.</div>}
    </div>
  );
}

export function HeatTab({ color = T.accent, things, electric, oil, onOpenNote }) {
  // Boiler minutes by day from the next-to-last delivery on, for the oil cost.
  const fills = oilFills(oil);
  const fillFrom = fills.length ? fills[Math.max(0, fills.length - 2)].date : null;
  const [boilerDays, setBoilerDays] = useState(null);
  useEffect(() => { if (fillFrom) getBoilerDays(fillFrom).then(r => setBoilerDays(r.days || [])).catch(() => {}); }, [fillFrom]);
  const [zones, setZones] = useState(null);
  const [rooms, setRooms] = useState([]);
  const [outdoor, setOutdoor] = useState(null);
  const [doors, setDoors] = useState(null);
  const [home, setHome] = useState(null);
  const [err, setErr] = useState("");
  const [now, setNow] = useState(0);   // when the last load came back
  const [heatOffline, setHeatOffline] = useState(null);
  // The charts' older readings (MoreCtx). `edge` is where they end; the live
  // load covers from there to now, and after two days starts over.
  const EMPTY_OLDER = { zones: {}, sensors: {}, power: {}, edge: null, from: null, busy: false, done: false };
  const [older, setOlderState] = useState(EMPTY_OLDER);
  const olderRef = useRef(older);
  const setOlder = o => { olderRef.current = o; setOlderState(o); };
  const loadOlder = () => {
    const o = olderRef.current;
    if (o.busy || o.done) return;
    const edge = o.edge || Date.now() - DAY, before = o.from || edge;
    setOlder({ ...o, edge, busy: true });
    getHeatHistory(new Date(before).toISOString(), 7).then(r => {
      const cur = olderRef.current;
      if (cur.edge !== edge) return;   // started over meanwhile
      const join = (a, b = {}) => { const out = { ...a }; for (const k in b) if (b[k]?.length) out[k] = [...b[k], ...(a[k] || [])]; return out; };
      const any = [r.zones, r.sensors, r.power].some(m => Object.values(m || {}).some(a => a?.length));
      setOlder({ ...cur, zones: join(cur.zones, r.zones), sensors: join(cur.sensors, r.sensors), power: join(cur.power, r.power),
        from: before - 7 * DAY, busy: false, done: !any || Date.now() - (before - 7 * DAY) > 400 * DAY });
    }).catch(() => { if (olderRef.current.edge === edge) setOlder({ ...olderRef.current, busy: false, done: true }); });
  };
  const more = { busy: older.busy, done: older.done, load: loadOlder, first: () => { if (!olderRef.current.edge) loadOlder(); } };
  const liveHours = () => { const edge = olderRef.current.edge; return edge ? (Date.now() - edge) / 36e5 + 0.1 : 24; };
  const load = () => { const hours = liveHours(), stale = hours > 47; return getHeat(stale ? 24 : hours).then(r => { if (stale) { setOlder(EMPTY_OLDER); loadOlder(); } return r; }).then(r => { setHeatOffline(r.offlineAt || null); setZones(r.zones || []); setRooms(r.rooms || []); setOutdoor(r.outdoor || null); setNow(Date.now()); setErr(""); }).catch(e => setErr(e.message || "Couldn't load the heat zones")) };
  const loadDoors = () => getDoors().then(r => { setDoors(r.doors || []); setNow(Date.now()); return r; }).catch(() => { setDoors(d => d || []); });
  const loadHome = () => getHomeStatus().then(setHome).catch(() => {});
  const [busy, setBusy] = useState(false);
  const loadAll = () => Promise.all([load(), loadDoors(), loadHome()]);
  const refresh = () => { setBusy(true); loadAll().finally(() => setBusy(false)); };
  useEffect(() => { loadAll(); const t = setInterval(loadAll, 60000); return () => clearInterval(t); }, []);
  const onSet = (device, setpointF) => setHeat(device, setpointF).then(load).catch(e => setErr(e.message || "Couldn't send the setpoint"));
  // Reload twice: the unit takes a few seconds to act and report back.
  // kind "fan": the mini-split's fan setting instead of its mode.
  const onMode = (device, value, kind = "mode") => (kind === "fan" ? setHeatFan : setHeatMode)(device, value).then(() => { setTimeout(load, 4000); setTimeout(load, 12000); })
    .catch(e => { setErr(e.message || "Couldn't reach the mini-split"); throw e; });
  // Older readings in front of the live ones (they end where those start).
  const join = (h = [], add) => add?.length ? [...add, ...h.filter(r => r.t > add[add.length - 1].t)] : h;
  const withSensors = x => ({ ...x, history: join(x.history, older.sensors[x.id]) });
  const withOlder = z => ({ ...z, history: join(z.history, older.zones[z.id]), sensors: (z.sensors || []).map(withSensors),
    ...(z.power ? { power: { ...z.power, history: join(z.power.history, older.power[z.id]) } } : {}) });
  return (
    <div>
      <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, marginBottom: 8, fontFamily: "'DM Mono',monospace", fontSize: 10, color: T.textLight }}>
        {(heatOffline || home?.offlineAt) && <span style={{ color: T.orange, marginRight: "auto" }}>offline · showing what the house reported at {new Date(Math.min(heatOffline || Infinity, home?.offlineAt || Infinity)).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>}
        {now > 0 && <span>updated {new Date(now).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>}
        <button onClick={refresh} disabled={busy} style={{ fontFamily: "inherit", fontSize: 11, padding: "3px 10px", borderRadius: 8, border: `1px solid ${T.border}`, background: T.bgCard, color: T.text, cursor: busy ? "default" : "pointer", opacity: busy ? .6 : 1 }}>{busy ? "…" : "↻ refresh"}</button>
      </div>
      <HomeCards home={home} now={now} things={things} electric={electric} onOpenNote={onOpenNote} />
      {doors?.length > 0 && <>
        <div id="home-doors" style={H}>Doors</div>
        {doors.map(d => <Door key={d.id} d={d} color={color} now={now} reload={loadDoors} />)}
      </>}
      <div id="home-heat" style={H}>Heat{outdoor?.tempF != null && <span style={{ fontFamily: "'DM Mono',monospace", fontWeight: 400, fontSize: 12, color: T.textMid }}>
        {` · outside ${Math.round(outdoor.tempF)}°F`}{outdoor.source && outdoor.source !== "forecast" && <span style={{ fontSize: 10, color: T.textLight }}>{` (${outdoor.source.toLowerCase()} unit)`}</span>}{outdoor.lowF != null && outdoor.highF != null && ` (${Math.round(outdoor.lowF)}–${Math.round(outdoor.highF)} today)`}</span>}</div>
      {err && <div style={{ fontSize: 11, color: T.red, marginBottom: 8 }}>{err}</div>}
      {zones == null && !err && <div style={{ fontSize: 11, color: T.textMid }}>Loading…</div>}
      {zones?.length === 0 && <div style={{ fontSize: 11, color: T.textMid }}>No heat zones set up. Add "heat" to cdk/config.json and deploy (devices/heat).</div>}
      {zones?.length > 0 && <SystemCard zones={zones} rooms={rooms} outdoor={outdoor} now={now} oil={boilerDays && oilCost(boilerDays, oil)} />}
      <MoreCtx.Provider value={more}>
      {zones?.length > 0 && now > 0 && <AllZones zones={zones.map(withOlder)} now={now} />}
      {zones && (() => {
        // A mini-split sharing a boiler zone's number shows inside that zone's
        // card; one on no boiler zone (the gym) is a card of its own.
        const inside = u => u.minisplit && u.boiler != null && zones.some(o => o !== u && !o.minisplit && o.boiler === u.boiler);
        const zs = zones.map(withOlder);
        return zs.filter(z => !inside(z)).map(z => {
          const units = zs.filter(u => inside(u) && u.boiler === z.boiler);
          if (z.minisplit) return <MiniSplitRow key={z.id} z={z} color={color} onSet={onSet} onMode={onMode} now={now} card />;
          return z.sensorsOnly ? <SensorZone key={z.id} z={z} now={now} units={units} color={color} onSet={onSet} onMode={onMode} /> : <Zone key={z.id} z={z} color={color} onSet={onSet} onMode={onMode} now={now} units={units} />;
        });
      })()}
      {rooms.map(r => <Room key={r.id} r={withSensors(r)} now={now} />)}
      </MoreCtx.Provider>
    </div>
  );
}
