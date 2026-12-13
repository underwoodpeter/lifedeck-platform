import { useState } from "react";
import { T } from "../lib/theme";
import { isRentalThing } from "../lib/notes";

// ─── INVENTORY ────────────────────────────────────────────────────────────────
// Every Thing in Notes, by property then building / room, with what you need
// for parts (brand, model, serial). Homeowner sees all of it; Landlord only
// the renter's side (lib/notes isRentalThing). Tap a row to open its note.
export function InventoryTab({ notes, rentalOnly = false, color = T.accent, onOpen }) {
  const [q, setQ] = useState("");
  const things = notes.filter(n => n.kind === "thing" && (!rentalOnly || isRentalThing(n, notes)));
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = n => [n.title, ...Object.values(n.fields || {}), n.body].join(" ").toLowerCase();
  const shown = things.filter(n => words.every(w => hay(n).includes(w)));

  // property → "building · room" → things
  const groups = new Map();
  for (const n of shown) {
    const [place = "", ...rest] = (n.fields?.where || "").split("·").map(x => x.trim());
    const key = place || "No place";
    if (!groups.has(key)) groups.set(key, new Map());
    const spot = rest.join(" · ") || "—";
    const g = groups.get(key);
    if (!g.has(spot)) g.set(spot, []);
    g.get(spot).push(n);
  }
  const sorted = [...groups.entries()].sort(([a], [b]) => (a === "No place") - (b === "No place") || a.localeCompare(b));

  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 10 }}>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 16, color: T.text }}>{rentalOnly ? "Rental inventory" : "Inventory"}</div>
        <div style={{ fontSize: 11, color: T.textMid }}>{shown.length}{shown.length !== things.length ? ` of ${things.length}` : ""} item{things.length === 1 ? "" : "s"}</div>
      </div>
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search: brand, model, room…"
        style={{ width: "100%", boxSizing: "border-box", fontSize: 16, padding: "8px 12px", borderRadius: 20, border: `1px solid ${T.borderMid}`, fontFamily: "'DM Mono',monospace", marginBottom: 12, outline: "none" }} />
      {!things.length && <div style={{ fontSize: 12, color: T.textMid }}>{rentalOnly ? "No items on the renter's side yet: Things in a room whose Side is Renter, or named “Renter …”, show here." : "No Things in Notes yet."}</div>}
      {sorted.map(([place, spots]) => (
        <div key={place} style={{ marginBottom: 14 }}>
          <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color, margin: "0 0 6px" }}>{place}</div>
          {[...spots.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([spot, items]) => (
            <div key={spot} style={{ background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 12, padding: "6px 12px", marginBottom: 8 }}>
              <div style={{ fontSize: 10, color: T.textMid, padding: "4px 0" }}>{spot} · {items.length}</div>
              {items.sort((a, b) => a.title.localeCompare(b.title)).map(n => {
                const f = n.fields || {};
                const serial = f.serial || (f.specs || "").match(/serial\s+([\w-]+)/i)?.[1];
                return (
                  <button key={n.id} onClick={() => onOpen(n.id)} style={{ display: "block", width: "100%", textAlign: "left", background: "none", border: "none", borderTop: `1px solid ${T.border}`, padding: "7px 0", cursor: "pointer", fontFamily: "'DM Mono',monospace" }}>
                    <span style={{ display: "block", fontSize: 12, color: T.text }}>{n.title}</span>
                    {(f.brand || f.model || serial) && <span style={{ display: "block", fontSize: 10, color: T.textMid, marginTop: 2 }}>{[f.brand, f.model, serial && `S/N ${serial}`].filter(Boolean).join(" · ")}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
