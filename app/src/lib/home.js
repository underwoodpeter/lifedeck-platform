import { T } from "./theme";

// ─── HOME STATUS LEVELS & CLASSIFICATION ──────────────────────────────────────
// Each area of the house (components/home.jsx): red needs action, amber is
// worth a look, ok, or none (not set up -- grey, never counted).
// `state` distinguishes confirmed device failure ("failure"), stale telemetry
// ("stale"), collector overload ("overloaded"), unknown status ("unknown"),
// confirmed healthy ("ok") and unconfigured ("none").
export const LEVEL = {
  red:   { color: T.red,    mark: "✕" },
  amber: { color: T.orange, mark: "!" },
  ok:    { color: T.green,  mark: "✓" },
  none:  { color: T.textLight, mark: "—" },
};

export function badgeFor(area) {
  const base = LEVEL[area?.level] || LEVEL.none;
  if (!area?.state || area.state === "ok" || area.state === "none" || area.state === "failure") return base;
  if (area.state === "overloaded") return { color: base.color, mark: "⚡" };
  if (area.state === "stale") return { color: base.color, mark: "⏱" };
  if (area.state === "unknown") return { color: T.textLight, mark: "?" };
  return base;
}

const DOOR_OFFLINE_MS = 5 * 6e4, HEAT_STALE_MS = 10 * 6e4;

// Doors and heat summarised the same way as the other areas.
// Never reports healthy or confirmed offline without supporting evidence:
// explicit online === false is a confirmed offline failure; missing recent
// heartbeats without an explicit disconnect is stale telemetry.
export function doorsArea(doors, now) {
  if (!doors?.length) return { level: "none", state: "none", status: "None set up" };
  const waiting = doors.filter(d => !d.state);
  const confirmedOff = doors.filter(d => d.state && d.state.online === false);
  const stale = doors.filter(d => d.state && d.state.online !== false && !(d.state.lastSeen && now - Date.parse(d.state.lastSeen) < DOOR_OFFLINE_MS));
  if (confirmedOff.length) return { level: "red", state: "failure", status: `${confirmedOff.map(d => d.label).join(", ")} offline` };
  if (stale.length) return { level: "amber", state: "stale", status: `${stale.map(d => d.label).join(", ")} telemetry stale` };
  if (waiting.length === doors.length) return { level: "amber", state: "unknown", status: "Status unknown (waiting for heartbeat)" };
  if (waiting.length) return { level: "amber", state: "unknown", status: `${doors.length - waiting.length}/${doors.length} reporting` };
  return { level: "ok", state: "ok", status: `${doors.length} online` };
}

export function heatArea(zones, now) {
  const live = (zones || []).filter(z => z.state);
  if (!live.length) return { level: "none", state: "none", status: zones?.length ? "Waiting for the units" : "None set up" };
  const cold = live.filter(z => z.state.tempF != null && z.state.tempF < z.warnF);
  const confirmedOff = live.filter(z => z.state.online === false);
  const stale = live.filter(z => z.state.online !== false && (!z.state.lastSeen || now - Date.parse(z.state.lastSeen) > HEAT_STALE_MS));
  const unknownTemp = live.filter(z => z.state.tempF == null);
  if (cold.length) return { level: "red", state: "failure", status: cold.map(z => `${z.label} ${z.state.tempF.toFixed(0)}°`).join(", ") };
  if (confirmedOff.length) return { level: "red", state: "failure", status: `${confirmedOff.map(z => z.label).join(", ")} offline` };
  if (stale.length) return { level: "amber", state: "stale", status: `${stale.map(z => z.label).join(", ")} telemetry stale` };
  if (unknownTemp.length) return { level: "amber", state: "unknown", status: `${unknownTemp.map(z => z.label).join(", ")} temp unknown` };
  return { level: "ok", state: "ok", status: live.map(z => `${z.label} ${z.state.tempF?.toFixed(0) ?? "—"}°`).join(" · ") };
}

export function homeAreas(s) {
  if (!s) return [];
  const h = s.home?.configured ? s.home : null;
  return [
    { id: "power",   label: "Power",   icon: "🔌", ...(h?.power   || { level: "none", state: "none", status: "Not set up" }) },
    { id: "network", label: "Network", icon: "🌐", ...(h?.network || { level: "none", state: "none", status: "Not set up" }) },
    { id: "compute", label: "Compute", icon: "💻", ...(h?.compute || { level: "none", state: "none", status: "Not set up" }) },
    { id: "doors",   label: "Doors",   icon: "🚪", ...doorsArea(s.doors, s.now) },
    { id: "heat",    label: "Heat",    icon: "🌡", ...heatArea(s.zones, s.now) },
  ];
}
