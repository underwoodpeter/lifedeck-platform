// Changes the server refused as out of date (lib/conflicts.js): a bar under
// the header until you reload or discard them. Each row says which record
// and why; "Show my edit" decrypts what you typed, on this device only, so
// you can enter it again on the current record.
import { useEffect, useState } from "react";
import { T } from "../lib/theme";
import { currentSub } from "../auth";
import { listConflicts, revealConflict, discardConflict, CONFLICT_EVENT } from "../lib/conflicts";

const WHY = {
  changed: "changed on another device since you opened it",
  deleted: "was deleted on another device",
  erased: "was permanently erased",
  exists: "already exists (created elsewhere)",
  unversioned: "was saved by an older LifeDeck: reload first",
  masked: "held a protected value that can't be saved masked: reveal it or type it again",
};
const btn = { background: "none", border: `1px solid ${T.border}`, borderRadius: 6, padding: "3px 8px", fontFamily: "'DM Mono',monospace", fontSize: 10, cursor: "pointer", color: T.textMid };

export function ConflictsBanner({ events = [], onReload }) {
  const [list, setList] = useState(() => listConflicts(currentSub()));
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState({});
  useEffect(() => {
    const refresh = () => setList(listConflicts(currentSub()));
    window.addEventListener(CONFLICT_EVENT, refresh);
    return () => window.removeEventListener(CONFLICT_EVENT, refresh);
  }, []);
  if (!list.length) return null;
  const label = c => { const e = events.find(x => x.id === c.recordId); return e ? (e.title || e.venueName || e.provider || e.name || e.type) : c.kind; };
  const show = async c => {
    if (shown[c.id]) return setShown(s => ({ ...s, [c.id]: null }));
    try { const v = await revealConflict(c.id); setShown(s => ({ ...s, [c.id]: v ? JSON.stringify(v, null, 2) : "Not kept on this device." })); }
    catch { setShown(s => ({ ...s, [c.id]: "Couldn't be read on this device." })); }
  };
  return (
    <div role="status" style={{ margin: "8px 0 0", padding: "8px 10px", background: T.orangeBg || T.bgCardAlt, border: `1px solid ${T.orange}`, borderRadius: 8, fontSize: 11, color: T.text }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ flex: 1, minWidth: 180 }}>⚠ {list.length} change{list.length > 1 ? "s weren't" : " wasn't"} saved: the record changed or was deleted elsewhere. Reload, then enter it again.</span>
        <button style={btn} onClick={() => setOpen(o => !o)}>{open ? "Hide" : "Show"}</button>
        <button style={{ ...btn, color: T.accent, borderColor: T.accent }} onClick={onReload}>Reload</button>
      </div>
      {open && list.map(c => (
        <div key={c.id} style={{ marginTop: 8, paddingTop: 8, borderTop: `1px solid ${T.border}` }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ flex: 1, minWidth: 160 }}>{label(c)} {WHY[c.code] || "wasn't saved"} · {new Date(c.at).toLocaleString()}</span>
            {c.kept && <button style={btn} onClick={() => show(c)}>{shown[c.id] ? "Hide my edit" : "Show my edit"}</button>}
            <button style={btn} onClick={() => discardConflict(c.id)}>Discard</button>
          </div>
          {shown[c.id] && <pre style={{ whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: 10, maxHeight: 200, overflow: "auto", background: T.bgCardAlt, padding: 6, borderRadius: 6, marginTop: 6 }}>{shown[c.id]}</pre>}
        </div>
      ))}
    </div>
  );
}
