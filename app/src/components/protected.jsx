import { useEffect, useState } from "react";
import { T } from "../lib/theme";
import { revealProtected } from "../api";

// A protected value as LifeDeck shows it (masked by the server: ••••1234 for
// a hardware identifier, •••••• for a secret). "Show" asks for the original:
// the owner only, journaled without the value, shown here for 30 seconds and
// kept nowhere else.
export function Protected({ eventId, path, value, pre = false }) {
  const [shown, setShown] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (shown == null) return; const t = setTimeout(() => setShown(null), 30000); return () => clearTimeout(t); }, [shown]);
  const show = async () => {
    setBusy(true); setError("");
    try { setShown((await revealProtected(eventId, path)).value); } catch (e) { setError(e.message || "Couldn't show it"); } finally { setBusy(false); }
  };
  const mono = { fontSize: 12, fontFamily: "'DM Mono',monospace", color: T.text, whiteSpace: pre ? "pre-wrap" : "normal", wordBreak: "break-word" };
  return (
    <span style={mono}>
      {shown ?? value}{" "}
      {shown == null
        ? <button onClick={show} disabled={busy} title="Show the full value (owner only; journaled without the value)" style={{ border: "none", background: "none", color: T.accent, cursor: "pointer", fontSize: 10, fontFamily: "'DM Mono',monospace", padding: 0 }}>{busy ? "…" : "Show"}</button>
        : <button onClick={() => setShown(null)} style={{ border: "none", background: "none", color: T.textLight, cursor: "pointer", fontSize: 10, fontFamily: "'DM Mono',monospace", padding: 0 }}>Hide</button>}
      {error && <span style={{ color: T.red, fontSize: 10 }}> {error}</span>}
    </span>
  );
}
