import { useState, useMemo, useRef, useEffect } from "react";
import { Protected } from "../components/protected";
import { isMasked } from "../lib/protected";
import { T } from "../lib/theme";
import { uid } from "../lib/format";
import { CopyBtn, Field } from "../components/shared";
import { importNotes, uploadImage, fillFromImages } from "../api";
import { NotesGraph } from "../components/NotesGraph";
import { NOTE_KINDS, kindOf, linksIn, noteByTitle, backlinks, renameLinks, linkableRecords, placesOf, placeOf, propertyCandidates, placeAccounts, lineTotals, searchNotes, thingsByPlace, newNote, trackMove } from "../lib/notes";
import { buildGraph } from "../lib/graph";

const mono = "'DM Mono',monospace";
const lbl = { fontSize: 10, color: T.textLight, fontFamily: mono, textTransform: "uppercase", letterSpacing: ".08em" };
const inp = { background: "#fff", border: `1px solid ${T.border}`, borderRadius: 8, padding: "8px 10px", color: T.text, fontFamily: mono, fontSize: 12, outline: "none", width: "100%", boxSizing: "border-box" };
const btn = (on = false) => ({ background: on ? T.accent : T.accentBg, color: on ? "#fff" : T.accent, border: `1px solid ${T.borderMid}`, borderRadius: 8, padding: "7px 12px", fontSize: 11, fontFamily: mono, cursor: "pointer", whiteSpace: "nowrap" });
const linkBtn = { background: "none", border: "none", padding: 0, color: T.accent, fontFamily: mono, fontSize: 11, cursor: "pointer" };
const card = { background: T.bgCard, border: `1px solid ${T.border}`, borderRadius: 12, padding: "10px 12px" };

// ─── BODY RENDERING ───────────────────────────────────────────────────────────
// A small Markdown subset, built as React nodes (never raw HTML): ``` blocks,
// # headings, - bullets, `code`, **bold**, URLs and [[links]].
function inline(text, onLink, exists, key = "") {
  const out = [];
  const re = /(\[\[[^\]]+\]\]|`[^`]+`|\*\*[^*]+\*\*|https?:\/\/[^\s)]+)/g;
  let last = 0, m, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0], k = `${key}-${i++}`;
    if (t.startsWith("[[")) {
      const [title, shown] = t.slice(2, -2).split("|");
      const there = exists(title.trim());
      out.push(<button key={k} onClick={() => onLink(title.trim())} style={{ ...linkBtn, fontSize: "inherit", textDecoration: there ? "underline" : "underline dotted", color: there ? T.accent : T.textLight }}>{(shown || title).trim()}</button>);
    } else if (t.startsWith("`")) out.push(<code key={k} style={{ background: T.bgCardAlt, borderRadius: 4, padding: "1px 4px", fontSize: "0.95em" }}>{t.slice(1, -1)}</code>);
    else if (t.startsWith("**")) out.push(<b key={k}>{t.slice(2, -2)}</b>);
    else out.push(<a key={k} href={t} target="_blank" rel="noopener noreferrer" style={{ color: T.accent, wordBreak: "break-all" }}>{t}</a>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
function NoteBody({ body, onLink, exists }) {
  const blocks = [];
  const lines = String(body || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim().startsWith("```")) {
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith("```"); i++) code.push(lines[i]);
      const text = code.join("\n");
      blocks.push(<div key={i} style={{ position: "relative" }}>
        <pre style={{ background: T.bgCardAlt, border: `1px solid ${T.border}`, borderRadius: 8, padding: "8px 10px", fontSize: 11, overflowX: "auto", margin: "4px 0", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{text}</pre>
        <div style={{ position: "absolute", top: 6, right: 6 }}><CopyBtn text={text} /></div>
      </div>);
    } else if (/^#{1,3}\s/.test(l)) {
      blocks.push(<div key={i} style={{ fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 14, margin: "8px 0 2px" }}>{inline(l.replace(/^#+\s/, ""), onLink, exists, i)}</div>);
    } else if (/^\s*[-*•]\s/.test(l)) {
      blocks.push(<div key={i} style={{ display: "flex", gap: 6, paddingLeft: 4 }}><span>•</span><span>{inline(l.replace(/^\s*[-*•]\s/, ""), onLink, exists, i)}</span></div>);
    } else if (!l.trim()) blocks.push(<div key={i} style={{ height: 8 }} />);
    else blocks.push(<div key={i}>{inline(l, onLink, exists, i)}</div>);
  }
  return <div style={{ fontSize: 13, lineHeight: 1.5, color: T.text, wordBreak: "break-word" }}>{blocks}</div>;
}

// ─── PROPERTY PAGE ────────────────────────────────────────────────────────────
// Everything at a place, pulled from where it already lives: Things whose
// "where" is here, its Cash Flow accounts (each meter, latest bill, this
// year), tax & insurance, tenants from its rent account, and the notes
// that mention it. Nothing here is linked by hand.
const usd = n => `$${Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
function PropertySections({ note, notes, events, back, onLink, onOpenRecord }) {
  const year = new Date().getFullYear().toString();
  const things = notes.filter(n => n.kind === "thing" && placeOf(n).toLowerCase() === note.title.trim().toLowerCase());
  const { utilities, taxIns, rent, current, past } = placeAccounts(note.title, events, year);
  const row = l => {
    const a = l.account, { last, ytd } = lineTotals(l, year);
    return (
      <button key={a.id + l.label} onClick={() => onOpenRecord(a.id)} style={{ ...card, display: "flex", gap: 8, width: "100%", textAlign: "left", cursor: "pointer", marginBottom: 6, padding: "8px 12px" }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 12, fontFamily: mono, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.provider}{l.label ? ` · ${l.label}` : ""}</span>
        <span style={{ fontSize: 11, fontFamily: mono, color: T.textLight, whiteSpace: "nowrap" }}>{last ? `${usd(last.totalAmount)} ${String(last.statementDate || "").slice(5, 10)}` : "—"}{ytd ? ` · ${usd(ytd)} ${year}` : ""}</span>
      </button>
    );
  };
  const others = back.filter(n => n.kind !== "thing");
  const head = (t, n) => <div style={{ ...lbl, margin: "6px 0 6px" }}>{t}{n != null ? ` · ${n}` : ""}</div>;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      {things.length > 0 && <div>{head("📦 Things", things.length)}{things.map(n => <NoteRow key={n.id} note={n} onOpen={() => onLink(n.title)} />)}</div>}
      {utilities.length > 0 && <div>{head("Utilities & accounts")}{utilities.map(row)}</div>}
      {taxIns.length > 0 && <div>{head("Tax & insurance")}{taxIns.map(row)}</div>}
      {rent.length > 0 && <div>{head("Tenants", current.length)}
        {current.map(t => <button key={t.name} onClick={() => onOpenRecord(t.account.id)} style={{ ...card, display: "block", width: "100%", textAlign: "left", cursor: "pointer", marginBottom: 6, padding: "8px 12px", fontSize: 12, fontFamily: mono, color: T.text }}>
          👤 {t.name}<span style={{ color: T.textLight }}>{t.moveIn ? ` · since ${t.moveIn}` : ""}{t.depositAmount ? ` · deposit ${usd(t.depositAmount)}` : ""}</span></button>)}
        {past.length > 0 && <div style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>+ {past.length} past</div>}
      </div>}
      {others.length > 0 && <div>{head("Notes", others.length)}{others.map(n => <NoteRow key={n.id} note={n} onOpen={() => onLink(n.title)} />)}</div>}
    </div>
  );
}

// ─── ONE NOTE (read) ──────────────────────────────────────────────────────────
function NoteView({ note, notes, events, records, onLink, onEdit, onBack, onOpenRecord, onViewImage }) {
  const k = kindOf(note);
  const exists = t => !!noteByTitle(notes, t);
  const back = backlinks(notes, note);
  const recs = (note.recordIds || []).map(id => records.find(r => r.id === id)).filter(Boolean);
  const fields = k.fields.filter(f => note.fields?.[f.key]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <button onClick={onBack} style={linkBtn}>‹ Notes</button>
        <button onClick={onEdit} style={btn()}>Edit</button>
      </div>
      <div>
        <div style={lbl}>{k.icon} {k.label}</div>
        <div style={{ fontFamily: "'Syne',sans-serif", fontWeight: 800, fontSize: 19, color: T.text, marginTop: 2 }}>{note.title || "Untitled"}</div>
      </div>
      {fields.length > 0 && <div style={{ ...card, display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 12px", alignItems: "center" }}>
        {fields.map(f => {
          const v = note.fields[f.key];
          if (isMasked(note, `fields.${f.key}`)) return [<span key={f.key + "l"} style={lbl}>{f.label}</span>, <Protected key={f.key} eventId={note.id} path={`fields.${f.key}`} value={v} pre={f.type === "long"} />];
          return [<span key={f.key + "l"} style={lbl}>{f.label}</span>,
            <span key={f.key} style={{ fontSize: 12, fontFamily: mono, color: T.text, whiteSpace: f.type === "long" ? "pre-wrap" : "normal", wordBreak: "break-word" }}>
              {f.key === "where" && noteByTitle(notes, placeOf(note)) ? <><button onClick={() => onLink(placeOf(note))} style={{ ...linkBtn, fontSize: 12, textDecoration: "underline" }}>{placeOf(note)}</button>{v.slice(placeOf(note).length)}</>
                : f.type === "mono" ? <CopyBtn text={v} /> : f.type === "url" ? <a href={v} target="_blank" rel="noopener noreferrer" style={{ color: T.accent, wordBreak: "break-all" }}>{v}</a> : f.type === "money" ? `$${v}` : v}
            </span>];
        })}
      </div>}
      {note.body && (isMasked(note, "body") ? <div style={card}><Protected eventId={note.id} path="body" value={note.body} pre /></div> : <NoteBody body={note.body} onLink={onLink} exists={exists} />)}
      {(note.images || []).length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {note.images.map(img => <img key={img.s3Key} src={img.downloadUrl} alt="" onClick={() => onViewImage(img.downloadUrl, note.title)} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: `1px solid ${T.border}`, cursor: "pointer" }} />)}
      </div>}
      {(note.tags || []).length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {note.tags.map(t => <span key={t} style={{ fontSize: 10, fontFamily: mono, color: T.textMid, background: T.bgCardAlt, borderRadius: 20, padding: "2px 8px" }}>#{t}</span>)}
      </div>}
      {recs.length > 0 && <div>
        <div style={{ ...lbl, marginBottom: 6 }}>About</div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {recs.map(r => <button key={r.id} onClick={() => onOpenRecord(r.id)} style={btn()}>{r.icon} {r.label}</button>)}
        </div>
      </div>}
      {note.kind === "property"
        ? <PropertySections note={note} notes={notes} events={events} back={back} onLink={onLink} onOpenRecord={onOpenRecord} />
        : back.length > 0 && <div>
          <div style={{ ...lbl, marginBottom: 6 }}>Linked from</div>
          {back.map(n => <NoteRow key={n.id} note={n} onOpen={() => onLink(n.title)} />)}
        </div>}
    </div>
  );
}

// ─── ONE NOTE (edit) ──────────────────────────────────────────────────────────
// Text first: title and note. Kind, fields, tags, records and photos are
// filled in by Claude on Save (re-filed, then reviewed) and sit folded away
// under Details for when a correction is wanted.
function NoteEditor({ note, notes, records, onSave, onCancel, onDelete, onAddReminder }) {
  const [d, setD] = useState(note);
  const [details, setDetails] = useState(false);
  const [recPick, setRecPick] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [rem, setRem] = useState(null);
  const fileRef = useRef(null);
  const k = kindOf(d);
  const set = (f, v) => setD(x => ({ ...x, [f]: v }));
  const setField = (f, v) => setD(x => ({ ...x, fields: { ...(x.fields || {}), [f]: v } }));
  const dup = d.title.trim() && notes.some(n => n.id !== d.id && n.title.trim().toLowerCase() === d.title.trim().toLowerCase());
  const missing = linksIn(d.body).filter(l => !noteByTitle(notes, l.title) && l.title.toLowerCase() !== d.title.trim().toLowerCase());

  // Photos: any kind can carry them; a Thing's are read for brand, model,
  // serial, dates and sizes -- filling only fields still empty.
  const addPhotos = async (files, read) => {
    setBusy(read ? "Reading label…" : "Uploading…"); setErr("");
    try {
      const imgs = [];
      for (const f of files) { const { s3Key, downloadUrl } = await uploadImage(d.id, "images", f); imgs.push({ id: "img_" + uid(), s3Key, downloadUrl, name: f.name }); }
      setD(x => ({ ...x, images: [...(x.images || []), ...imgs] }));
      if (read) {
        const { fields } = await fillFromImages("thing", imgs.map(i => i.s3Key));
        setD(x => {
          const next = { ...(x.fields || {}) };
          for (const f of NOTE_KINDS.thing.fields) if (fields?.[f.key] && !next[f.key]) next[f.key] = String(fields[f.key]);
          return { ...x, title: x.title || fields?.title || "", fields: next };
        });
      }
    } catch (e) { setErr(e.message || "Upload failed"); }
    finally { setBusy(""); }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <button onClick={onCancel} style={linkBtn}>Cancel</button>
        <button onClick={() => onSave({ ...d, title: d.title.trim(), updatedAt: new Date().toISOString() })} disabled={!d.title.trim() && !d.body.trim()} style={btn(true)}>Preview</button>
      </div>
      <Field label="Title" value={d.title} onChange={v => set("title", v)} autoFocus={!d.title} />
      {dup && <div style={{ fontSize: 10, color: T.orange, fontFamily: mono }}>Another note already has this title — links will go to the first one.</div>}
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
        <textarea value={d.body} onChange={e => set("body", e.target.value)} rows={10} autoFocus={!!d.title} placeholder="Write anything — Preview shows how Claude files it and what it links, then you Save." style={{ ...inp, resize: "vertical", lineHeight: 1.5 }} />
        {missing.length > 0 && <div style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>New notes on open: {missing.map(l => l.title).join(", ")}</div>}
      </div>
      <button onClick={() => setDetails(o => !o)} style={{ ...linkBtn, alignSelf: "flex-start", color: T.textLight }}>{details ? "▾" : "▸"} Details (filled in automatically){d.kind ? ` · ${k.icon} ${k.label}` : ""}</button>
      {details && <>
      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}><label style={lbl}>Kind</label>
        <select value={d.kind || ""} onChange={e => set("kind", e.target.value)} style={inp}>{Object.entries(NOTE_KINDS).map(([key, v]) => <option key={key} value={key}>{v.icon} {v.label}</option>)}</select></div>
      {k.fields.map(f => f.type === "long"
        ? <div key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4 }}><label style={lbl}>{f.label}</label>
            <textarea value={d.fields?.[f.key] || ""} placeholder={f.placeholder || ""} onChange={e => setField(f.key, e.target.value)} rows={3} style={{ ...inp, resize: "vertical" }} /></div>
        : f.type === "select"
        ? <div key={f.key} style={{ display: "flex", flexDirection: "column", gap: 4 }}><label style={lbl}>{f.label}</label>
            <select value={d.fields?.[f.key] || ""} onChange={e => setField(f.key, e.target.value)} style={inp}><option value="">—</option>{f.options.map(o => <option key={o} value={o}>{o}</option>)}</select></div>
        : <Field key={f.key} label={f.label} value={d.fields?.[f.key]} onChange={v => setField(f.key, v)} type={f.type === "date" ? "date" : "text"} placeholder={f.placeholder} />)}
      <Field label="Tags (comma separated)" value={(d.tags || []).join(", ")} onChange={v => set("tags", v.split(",").map(t => t.trim().toLowerCase()).filter(Boolean))} />
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <label style={lbl}>About (LifeDeck records)</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {(d.recordIds || []).map(id => { const r = records.find(x => x.id === id); return r && <span key={id} style={{ ...btn(), display: "inline-flex", gap: 6 }}>{r.icon} {r.label}<button onClick={() => set("recordIds", d.recordIds.filter(x => x !== id))} style={{ ...linkBtn, color: T.red }}>✕</button></span>; })}
        </div>
        <select value={recPick} onChange={e => { const id = e.target.value; if (id) set("recordIds", [...new Set([...(d.recordIds || []), id])]); setRecPick(""); }} style={inp}>
          <option value="">+ Link a person, account, trip…</option>
          {records.filter(r => !(d.recordIds || []).includes(r.id)).map(r => <option key={r.id} value={r.id}>{r.icon} {r.label}</option>)}
        </select>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={e => { const files = [...e.target.files]; e.target.value = ""; if (files.length) addPhotos(files, fileRef.current.dataset.read === "1"); }} />
        {d.kind === "thing" && <button onClick={() => { fileRef.current.dataset.read = "1"; fileRef.current.click(); }} disabled={!!busy} style={btn()}>📷 Read label / receipt</button>}
        <button onClick={() => { fileRef.current.dataset.read = "0"; fileRef.current.click(); }} disabled={!!busy} style={btn()}>🖼 Add photo</button>
        {busy && <span style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>{busy}</span>}
        {err && <span style={{ fontSize: 10, color: T.red, fontFamily: mono }}>{err}</span>}
      </div>
      {(d.images || []).length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {d.images.map(img => <div key={img.s3Key} style={{ position: "relative" }}>
          <img src={img.downloadUrl} alt="" style={{ width: 60, height: 60, objectFit: "cover", borderRadius: 8, border: `1px solid ${T.border}` }} />
          <button onClick={() => set("images", d.images.filter(x => x.s3Key !== img.s3Key))} style={{ position: "absolute", top: -6, right: -6, background: T.red, color: "#fff", border: "none", borderRadius: "50%", width: 18, height: 18, fontSize: 10, cursor: "pointer" }}>✕</button>
        </div>)}
      </div>}
      {/* A reminder is an ordinary Timeline task that points back here. */}
      {note._saved && (rem
        ? <div style={{ ...card, display: "flex", flexDirection: "column", gap: 8 }}>
            <Field label="Remind me" value={rem.text} onChange={v => setRem(r => ({ ...r, text: v }))} />
            <Field label="On" type="date" value={rem.date} onChange={v => setRem(r => ({ ...r, date: v }))} />
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setRem(null)} style={linkBtn}>Cancel</button>
              <button disabled={!rem.text || !rem.date} onClick={() => { onAddReminder(rem.text, rem.date); setRem(null); }} style={btn(true)}>Add to Timeline</button>
            </div>
          </div>
        : <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {d.kind === "thing" && d.fields?.warrantyEnd && <button onClick={() => onAddReminder(`Warranty ends — ${d.title}`, d.fields.warrantyEnd)} style={btn()}>⏰ Warranty reminder</button>}
            <button onClick={() => setRem({ text: d.kind === "thing" ? `Service — ${d.title}` : d.title, date: "" })} style={btn()}>⏰ Add reminder</button>
          </div>)}
      {note._saved && <button onClick={() => { if (window.confirm(`Delete “${note.title}”?`)) onDelete(note.id); }} style={{ ...linkBtn, color: T.red, alignSelf: "flex-start", marginTop: 8 }}>Delete note</button>}
      </>}
    </div>
  );
}

function NoteRow({ note, onOpen }) {
  const k = kindOf(note);
  const sub = k.fields.map(f => note.fields?.[f.key]).filter(v => v && v.length < 40).slice(0, 2).join(" · ") || String(note.body || "").replace(/\s+/g, " ").slice(0, 70);
  return (
    <button onClick={onOpen} style={{ ...card, display: "flex", gap: 10, alignItems: "center", width: "100%", textAlign: "left", cursor: "pointer", marginBottom: 6 }}>
      <span style={{ fontSize: 18, width: 24, textAlign: "center", flexShrink: 0 }}>{k.icon}</span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ display: "block", fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{note.title || "Untitled"}</span>
        {sub && <span style={{ display: "block", fontSize: 11, fontFamily: mono, color: T.textLight, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{sub}</span>}
      </span>
    </button>
  );
}

// ─── CAPTURE & REVIEW ─────────────────────────────────────────────────────────
// The one way notes come in: write or paste (or a photo of a label), Save,
// Claude files it -- kind, fields, [[links]], records, new pages for what it
// mentions -- and you review the result before it's saved. `refile` is an
// existing note you just edited: it comes back first, as an update to
// itself. A proposal whose appendTo names an existing note is added to it
// (how a topic note grows). Passwords/IDs are shown, never saved.
// A partial date ("2026-03") can't sit in a date field: it goes in the text --
// unless the text already has it (often another event's year, a repair
// mistaken for the purchase).
function fixDates(p) {
  const defs = kindOf(p).fields;
  const bad = Object.entries(p.fields || {}).filter(([k, v]) => defs.find(f => f.key === k)?.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(v));
  if (!bad.length) return p;
  return { ...p, fields: Object.fromEntries(Object.entries(p.fields).filter(([k]) => !bad.some(([b]) => b === k))),
    body: [p.body, ...bad.filter(([, v]) => !String(p.body || "").includes(v)).map(([k, v]) => `${defs.find(f => f.key === k).label}: ${v}`)].filter(Boolean).join("\n") };
}

function Capture({ notes, records, places, properties, refile, onSaveMany, onCancel }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(refile ? "Filing…" : "");
  const [err, setErr] = useState("");
  const [props, setProps] = useState(null);
  const [images, setImages] = useState([]);
  const [draftId] = useState(() => newNote().id);
  const fileRef = useRef(null);

  const file = async src => {
    setBusy("Filing…"); setErr("");
    try {
      const { notes: got } = await importNotes(src, {
        kinds: Object.fromEntries(Object.entries(NOTE_KINDS).map(([k, v]) => [k, v.fields.map(f => f.options ? `${f.key} (${f.options.join("/")})` : f.key)])),
        noteTitles: notes.filter(n => !refile || n.id !== refile.id).map(n => n.title).filter(Boolean),
        records: records.map(r => ({ id: r.id, label: r.label })),
        places, refile: !!refile,
      });
      let first = !!refile;
      const mapped = got.map((p, i) => {
        if (first && !p.secret) {
          first = false;
          // Your edit wins where you set something; Claude fills the rest.
          const mine = Object.fromEntries(Object.entries(refile.fields || {}).filter(([, v]) => v));
          return { ...p, key: i, keep: true, refileOf: refile, title: refile.title || p.title, kind: refile.kind || p.kind,
            fields: { ...(p.fields || {}), ...mine }, tags: [...new Set([...(refile.tags || []), ...(p.tags || [])])],
            recordIds: [...new Set([...(refile.recordIds || []), ...(p.recordIds || [])])], appendTo: null };
        }
        // Filed inside an existing note only by default when it's the same
        // kind (or plain) -- a command stays its own note even if Claude
        // suggests the "Unix" note.
        const t = p.appendTo && noteByTitle(notes, p.appendTo);
        return { ...p, key: i, keep: !p.secret, append: !!t && (!p.kind || (t.kind || "") === p.kind) };
      });
      // A property named in a "where" with no page yet gets one, linked to
      // its page shows its Cash Flow accounts -- the hub everything there hangs off.
      const titled = new Set(mapped.map(p => (p.title || "").toLowerCase()));
      for (const c of properties) {
        if (titled.has(c.title.toLowerCase()) || !mapped.some(p => placeOf(p).toLowerCase() === c.title.toLowerCase())) continue;
        mapped.push({ key: mapped.length, keep: true, kind: "property", title: c.title, body: "", fields: {}, tags: [], recordIds: [] });
        titled.add(c.title.toLowerCase());
      }
      setProps(mapped.map(p => p.secret ? p : fixDates(p)));
    } catch (e) { setErr(e.message || "Couldn't file that"); }
    finally { setBusy(""); }
  };
  // A re-file starts on its own (the edit's Save was the request).
  useEffect(() => {
    if (!refile) return;
    let live = true;
    (async () => { await Promise.resolve(); if (live) await file(`${refile.title}\n\n${refile.body || ""}`); })();
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A label or receipt photo: read it and add what it says to the text.
  const addPhoto = async files => {
    setBusy("Reading photo…"); setErr("");
    try {
      const imgs = [];
      for (const f of files) { const { s3Key, downloadUrl } = await uploadImage(draftId, "images", f); imgs.push({ id: "img_" + uid(), s3Key, downloadUrl, name: f.name }); }
      setImages(x => [...x, ...imgs]);
      const { fields } = await fillFromImages("thing", imgs.map(i => i.s3Key));
      const said = [fields?.title, ...NOTE_KINDS.thing.fields.filter(f => fields?.[f.key]).map(f => `${f.label}: ${fields[f.key]}`)].filter(Boolean).join("\n");
      if (said) setText(t => [t.trim(), said].filter(Boolean).join("\n"));
    } catch (e) { setErr(e.message || "Couldn't read that photo"); }
    finally { setBusy(""); }
  };

  const upd = (key, f, v) => setProps(ps => ps.map(p => p.key === key ? { ...p, [f]: v } : p));
  const save = async plainOnly => {
    const now = new Date().toISOString();
    const out = new Map();
    const list = plainOnly
      ? [refile ? { ...refile, refileOf: refile, keep: true } : { title: text.split("\n").find(l => l.trim())?.trim().slice(0, 80) || "Note", body: text.trim(), kind: "", keep: true }]
      : props.filter(p => p.keep && !p.secret);
    let photosGiven = false;
    for (const p of list) {
      if (p.refileOf) {
        out.set(p.refileOf.id, { ...p.refileOf, kind: p.kind || "", title: p.title, body: p.body || "", fields: p.fields || {}, tags: p.tags || [], recordIds: p.recordIds || [], updatedAt: now });
        continue;
      }
      const target = p.append && noteByTitle(notes, p.appendTo);
      if (target) {
        // Filed inside another note: its fields come along as text (a
        // command as a code block), the target keeps its own fields.
        const base = out.get(target.id) || target;
        const sameKind = (base.kind || "") === (p.kind || "");
        const extra = sameKind ? [] : Object.entries(p.fields || {}).map(([k, v]) => {
          const f = kindOf(p).fields.find(x => x.key === k);
          return f?.type === "mono" ? "```\n" + v + "\n```" : `${f?.label || k}: ${v}`;
        });
        const section = [p.body, ...extra].filter(Boolean).join("\n");
        out.set(target.id, { ...base, body: [base.body, p.title !== target.title ? `### ${p.title}\n${section}` : section].filter(Boolean).join("\n\n"),
          fields: sameKind ? { ...(p.fields || {}), ...(base.fields || {}) } : base.fields,
          tags: [...new Set([...(base.tags || []), ...(p.tags || [])])], recordIds: [...new Set([...(base.recordIds || []), ...(p.recordIds || [])])], updatedAt: now });
      } else {
        // Photos taken here go with the first new note (the thing pictured).
        const n = newNote({ kind: p.kind || "", title: p.title, body: p.body || "", fields: p.fields || {}, tags: p.tags || [], recordIds: p.recordIds || [], source: "capture",
          images: photosGiven ? [] : images });
        photosGiven = true;
        out.set(n.id, n);
      }
    }
    await onSaveMany([...out.values()]);
  };
  const secrets = (props || []).filter(p => p.secret);
  const keepCount = (props || []).filter(p => p.keep && !p.secret).length;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {!props && <>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <button onClick={onCancel} style={linkBtn}>Cancel</button>
          {!refile && <button onClick={() => file(text)} disabled={!!busy || !text.trim()} style={btn(true)}>{busy || "Preview"}</button>}
        </div>
        {refile
          ? <div style={{ fontSize: 12, color: T.textMid, fontFamily: mono, textAlign: "center", padding: "30px 0" }}>{busy || ""}</div>
          : <>
            <textarea value={text} onChange={e => setText(e.target.value)} rows={12} autoFocus placeholder={"Write or paste anything — one note or a whole Apple Note full of them.\nPreview shows how Claude files it and what it links; nothing is saved until you Save."} style={{ ...inp, resize: "vertical", lineHeight: 1.5 }} />
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }} onChange={e => { const f = [...e.target.files]; e.target.value = ""; if (f.length) addPhoto(f); }} />
              <button onClick={() => fileRef.current.click()} disabled={!!busy} style={btn()}>📷 Photo of a label or receipt</button>
              {images.length > 0 && <span style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>{images.length} photo{images.length > 1 ? "s" : ""}</span>}
              <span style={{ flex: 1 }} />
              <span style={{ fontSize: 10, color: text.length > 8000 ? T.red : T.textLight, fontFamily: mono }}>{text.length > 2000 ? `${text.length.toLocaleString()} / 8,000` : ""}</span>
            </div>
          </>}
        {err && <div style={{ fontSize: 11, color: T.red, fontFamily: mono }}>{err} <button onClick={() => save(true)} style={linkBtn}>Save as typed instead</button></div>}
      </>}
      {props && <>
        <div style={{ fontSize: 11, color: T.textMid, fontFamily: mono }}>Here's how it'll be filed — change anything, untick what you don't want.</div>
        {secrets.length > 0 && <div style={{ ...card, borderColor: T.red, background: "#fff5f5" }}>
          <div style={{ fontSize: 12, fontFamily: "'Syne',sans-serif", fontWeight: 700, color: T.red, marginBottom: 4 }}>🔑 Put in Apple Passwords — not saved here</div>
          {secrets.map(s => <div key={s.key} style={{ fontSize: 11, fontFamily: mono, color: T.text }}>• {s.title}</div>)}
        </div>}
        {props.filter(p => !p.secret).map(p => {
          const target = !p.refileOf && p.appendTo && noteByTitle(notes, p.appendTo);
          const badge = p.refileOf ? "Updated" : target && p.append ? null : noteByTitle(notes, p.title) ? "Same title as an existing note" : "New";
          return (
            <div key={p.key} style={{ ...card, opacity: p.keep ? 1 : 0.5, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input type="checkbox" checked={p.keep} onChange={e => upd(p.key, "keep", e.target.checked)} style={{ width: 16, height: 16, accentColor: T.accent, flexShrink: 0 }} />
                <span style={{ fontSize: 16 }}>{kindOf(p).icon}</span>
                <input value={p.title} onChange={e => upd(p.key, "title", e.target.value)} style={{ ...inp, padding: "4px 8px", fontFamily: "'Syne',sans-serif", fontWeight: 700 }} />
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 10, fontFamily: mono, color: T.textLight }}>
                {badge && <span style={{ color: badge === "New" || badge === "Updated" ? T.green : T.orange }}>{badge}</span>}
                <select value={p.kind} onChange={e => upd(p.key, "kind", e.target.value)} style={{ background: "none", border: "none", color: T.textLight, fontFamily: mono, fontSize: 10, padding: 0, cursor: "pointer" }}>
                  {Object.entries(NOTE_KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                </select>
                {target && <label style={{ display: "flex", gap: 4, alignItems: "center" }}>
                  <input type="checkbox" checked={p.append} onChange={e => upd(p.key, "append", e.target.checked)} style={{ accentColor: T.accent }} />add to “{target.title}”
                </label>}
              </div>
              {Object.keys(p.fields || {}).length > 0 && <div style={{ fontSize: 11, fontFamily: mono, color: T.textMid }}>{Object.entries(p.fields).map(([k, v]) => `${kindOf(p).fields.find(f => f.key === k)?.label || k}: ${v}`).join(" · ")}</div>}
              {(p.body || !p.refileOf) && <textarea value={p.body} onChange={e => upd(p.key, "body", e.target.value)} rows={Math.min(8, Math.max(2, (p.body || "").split("\n").length))} style={{ ...inp, resize: "vertical", fontSize: 11, lineHeight: 1.45 }} />}
              {(p.tags?.length > 0 || p.recordIds?.length > 0) && <div style={{ fontSize: 10, fontFamily: mono, color: T.textLight }}>
                {p.recordIds?.length ? `about ${p.recordIds.map(id => records.find(r => r.id === id)?.label).filter(Boolean).join(", ")} · ` : ""}{(p.tags || []).map(t => `#${t}`).join(" ")}
              </div>}
            </div>
          );
        })}
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button onClick={() => refile ? onCancel() : setProps(null)} style={linkBtn}>Cancel</button>
          <div style={{ flex: 1 }} />
          <button onClick={() => save(false)} disabled={!keepCount} style={btn(true)}>Save{keepCount > 1 ? ` ${keepCount} notes` : ""}</button>
        </div>
      </>}
    </div>
  );
}

// ─── TAB ──────────────────────────────────────────────────────────────────────
// openNoteId: a note to show first (from global search -- App remounts the
// tab with a new key for each jump).
// connections: your edits to the graph (settings.connections); homeArea: the
// home town, so trips' going-home legs aren't counted as visits.
export function NotesTab({ notes, events, travelers, onSave, onSaveMany, onDelete, onOpenRecord, onAddReminder, onViewImage, openNoteId, connections, onSaveConnections, onAddWish, homeArea }) {
  // Graph | Notes | Things, remembered (this browser only).
  const [view, setViewState] = useState(() => { try { const v = localStorage.getItem("notes_view"); return v === "all" || v === "things" ? v : "graph"; } catch { return "graph"; } });
  const setView = v => { setViewState(v); try { localStorage.setItem("notes_view", v); } catch { /* private mode */ } };
  // Where the graph is (see NotesGraph), kept here so it's still there after a note.
  const [nav, setNav] = useState({ center: null, trail: [], asOf: null, open: null });
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const [query, setQuery] = useState("");
  // Your last 5 searches, as buttons under the box (this browser only).
  const [recent, setRecent] = useState(() => { try { return JSON.parse(localStorage.getItem("notes_recent_searches") || "[]"); } catch { return []; } });
  const remember = q => {
    const t = q.trim();
    if (!t) return;
    const next = [t, ...recent.filter(r => r.toLowerCase() !== t.toLowerCase())].slice(0, 5);
    setRecent(next);
    try { localStorage.setItem("notes_recent_searches", JSON.stringify(next)); } catch { /* private mode */ }
  };
  const [openId, setOpenId] = useState(openNoteId || null);
  const [editing, setEditing] = useState(null);
  // capture: {refile?: note} -- the write/paste box, or an edit being re-filed.
  const [capture, setCapture] = useState(null);
  const records = useMemo(() => linkableRecords(events, travelers), [events, travelers]);
  const graph = useMemo(() => buildGraph(events, { travelers, overrides: connections || {}, today, homeArea }), [events, travelers, connections, today, homeArea]);

  const open = notes.find(n => n.id === openId);
  // A link opens its note, or starts it when there's none by that title yet.
  const followLink = title => {
    const n = noteByTitle(notes, title);
    if (n) { setOpenId(n.id); setEditing(null); }
    else setEditing(newNote({ title }));
  };
  // Saves what review kept; a renamed note rewrites [[links]] to it elsewhere.
  const saveAll = async raw => {
    const linkable = new Set(records.map(r => r.id));
    const list = raw.map(n => trackMove(notes.find(x => x.id === n.id), { ...n, recordIds: (n.recordIds || []).filter(id => linkable.has(id)) }));
    const ids = new Set(list.map(n => n.id));
    const renamed = list.flatMap(n => { const prev = notes.find(x => x.id === n.id); return prev ? renameLinks(notes.filter(x => !ids.has(x.id)), prev.title, n.title) : []; });
    await (list.length + renamed.length === 1 ? onSave(list[0]) : onSaveMany([...list, ...renamed]));
    setCapture(null); setEditing(null);
    setOpenId(list.length === 1 || capture?.refile ? list[0].id : null);
  };
  // Change… on a connection that comes from a note's field rewrites the field.
  const changeField = (noteId, key, value) => {
    const n = notes.find(x => x.id === noteId);
    if (n) onSave(trackMove(n, { ...n, fields: { ...(n.fields || {}), [key]: value }, updatedAt: new Date().toISOString() }));
  };
  const addReminder = (text, date) => onAddReminder({ id: "e_" + uid(), type: "task", date, venueName: text, notes: `From note: ${open?.title || editing?.title || ""}`, noteId: (editing || open)?.id, actions: [] });

  if (capture) return <Capture key={capture.refile?.updatedAt || "new"} notes={notes} records={records} places={placesOf(events)} properties={propertyCandidates(events)} refile={capture.refile} onSaveMany={saveAll} onCancel={() => setCapture(null)} />;
  if (editing) return <NoteEditor key={editing.id} note={editing} notes={notes} records={records} onSave={n => { setEditing(n); setCapture({ refile: n }); }} onCancel={() => setEditing(null)}
    onDelete={id => { onDelete(id); setEditing(null); setOpenId(null); }} onAddReminder={addReminder} />;
  if (open) return <NoteView note={open} notes={notes} events={events} records={records} onLink={followLink} onEdit={() => setEditing(open)} onBack={() => setOpenId(null)} onOpenRecord={onOpenRecord} onViewImage={onViewImage} />;

  const shown = query.trim() ? searchNotes(notes, query)
    : [...notes].sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  const openFromList = id => { remember(query); setOpenId(id); };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 6 }}>
        {[["graph", "🕸 Graph"], ["all", `📝 Notes${notes.length ? ` (${notes.length})` : ""}`], ["things", "📦 Things"]].map(([k, label]) => (
          <button key={k} onClick={() => setView(k)} style={{ flex: 1, background: view === k ? T.accentBg : T.bgCardAlt, border: `1px solid ${view === k ? T.accent : T.border}`, color: view === k ? T.accent : T.textMid, borderRadius: 8, padding: "7px 0", fontSize: 11, fontFamily: mono, cursor: "pointer" }}>{label}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <input value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === "Enter") remember(query); }} placeholder={view === "things" ? "Search things, models, sizes…" : view === "graph" ? "Search anything — a place, a thing, a person, a trip…" : "Search — a place, a person, “furnace”, “songs”…"} style={inp} />
        {query && <button onClick={() => setQuery("")} style={{ ...linkBtn, color: T.textLight, fontSize: 14 }}>✕</button>}
        <button onClick={() => setCapture({})} style={btn(true)}>{view === "things" ? "+ Thing" : "+ Note"}</button>
      </div>
      {recent.length > 0 && <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {recent.map(r => <button key={r} onClick={() => setQuery(r)} style={{ ...btn(query.trim().toLowerCase() === r.toLowerCase()), padding: "3px 10px", fontSize: 10 }}>{r}</button>)}
      </div>}
      {view === "graph" && <NotesGraph graph={graph} query={query} nav={nav} onNav={setNav} today={today} onPicked={() => { remember(query); setQuery(""); }}
        onOpenNote={id => setOpenId(id)} onOpenRecord={onOpenRecord} onStartPage={title => saveAll([newNote({ kind: "property", title })])}
        onNewPlaceNote={(title, status) => setEditing(newNote({ kind: "place", title, fields: { status } }))} onAddWish={onAddWish}
        onChangeField={changeField} overrides={connections || {}} onSaveConnections={onSaveConnections} />}
      {view === "all" && <>
        {!notes.length && <div style={{ fontSize: 12, color: T.textLight, fontFamily: mono, textAlign: "center", padding: "30px 10px", lineHeight: 1.6 }}>No notes yet. Tap + Note and write or paste anything — Claude files it and you review.</div>}
        {shown.map(n => <NoteRow key={n.id} note={n} onOpen={() => openFromList(n.id)} />)}
        {notes.length > 0 && !shown.length && <div style={{ fontSize: 11, color: T.textLight, fontFamily: mono }}>Nothing matches.</div>}
      </>}
      {view === "things" && <ThingsView notes={notes} query={query} onOpen={openFromList} />}
    </div>
  );
}

// Inventory: things by where they are, with sizes/parts on the row so the
// hardware-store question is answered from the list.
function ThingsView({ notes, query, onOpen }) {
  const groups = thingsByPlace(searchNotes(notes, query));
  const total = groups.reduce((s, g) => s + g.items.reduce((t, n) => t + (parseFloat(n.fields?.price) || 0), 0), 0);
  const [[today, soon]] = useState(() => [new Date().toISOString().slice(0, 10), new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10)]);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {!groups.length && <div style={{ fontSize: 12, color: T.textLight, fontFamily: mono, textAlign: "center", padding: "30px 10px", lineHeight: 1.6 }}>No things yet. + Thing: describe it or snap its label or receipt.</div>}
      {total > 0 && <div style={{ fontSize: 10, color: T.textLight, fontFamily: mono }}>Recorded value ${total.toLocaleString("en-US", { maximumFractionDigits: 0 })}</div>}
      {groups.map(g => (
        <div key={g.place || "_"}>
          <div style={{ ...lbl, margin: "4px 0 6px" }}>{g.place || "Somewhere"} · {g.items.length}</div>
          {g.items.map(n => {
            const w = n.fields?.warrantyEnd;
            const flag = w && w >= today && w <= soon ? ` · ⚠ warranty ends ${w}` : "";
            return (
              <button key={n.id} onClick={() => onOpen(n.id)} style={{ ...card, display: "block", width: "100%", textAlign: "left", cursor: "pointer", marginBottom: 6 }}>
                <span style={{ display: "block", fontFamily: "'Syne',sans-serif", fontWeight: 700, fontSize: 13, color: T.text }}>📦 {n.title}</span>
                <span style={{ display: "block", fontSize: 11, fontFamily: mono, color: flag ? T.orange : T.textLight }}>{[n.fields?.brand, n.fields?.model].filter(Boolean).join(" ")}{flag}</span>
                {n.fields?.specs && <span style={{ display: "block", fontSize: 11, fontFamily: mono, color: T.textMid, whiteSpace: "pre-wrap", marginTop: 2 }}>{n.fields.specs}</span>}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
