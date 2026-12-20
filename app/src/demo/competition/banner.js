// The OpenClaw Challenge demo's banner: what this page is (and is not), the three
// findings recorded in the demonstration video with links to the records behind them,
// the owner/guest perspective switch, reset, and the dataset's provenance.
// Plain DOM, like the general demo's banner; every data value is inserted as text.
// Links open records through the app's own navigation (the "lifedeck-demo:open" event
// App.jsx listens for in this build only).
import { DATASET_VERSION, PROVENANCE, OWNER, GUEST } from "./dataset";

const INTEGRATION_URL = "https://github.com/underwoodpeter/lifedeck-openclaw";
const VIDEO_URL = "";            // set when the video is published; the link is hidden until then
const BUILD = import.meta.env.VITE_COMPETITION_BUILD || "local";

const FINDINGS = [
  { title: "Passport", severity: "Blocker",
    text: "Casey Moreno's passport expires on 12 January 2027, during the Japan trip (7–16 January 2027).",
    note: "Casey has two passport records, both expiring 2027-01-12. They are shown exactly as recovered, not merged.",
    links: [{ label: "Passport document (e_doc4)", id: "e_doc4" }, { label: "Passport record (pp_alex)", id: "pp_alex" },
      { label: "Outbound flight XX 101, 7 Jan", id: "e_fl1", tab: "dashboard" }] },
  { title: "Getting to the airport", severity: "Check",
    text: "Nothing records how the household gets from home to Portland airport (PDX) for the 7 January flight. It is not recorded, which is not the same as not arranged.",
    links: [{ label: "Timeline", tab: "dashboard" }, { label: "Outbound flight XX 101", id: "e_fl1", tab: "dashboard" }] },
  { title: "Dietary need", severity: "Warning",
    text: "Casey has a tree-nut allergy on file, and the outbound flight is booked with standard meals (no special meal requested). The airline has to confirm what it can provide; an allergen-free meal can't be promised.",
    links: [{ label: "Outbound flight XX 101", id: "e_fl1", tab: "dashboard" }, { label: "Allergist appointment", id: "e_allergist", tab: "medhistory" }],
    noteOf: "e_fl1", allergy: "al_casey_treenut" },
];

const css = (el, s) => { el.style.cssText = s; return el; };
const node = (tag, s, text) => { const el = css(document.createElement(tag), s || ""); if (text != null) el.textContent = text; return el; };
const BTN = "background:#fff;color:#0f2744;border:0;border-radius:6px;padding:4px 10px;font:600 12px -apple-system,system-ui,sans-serif;cursor:pointer;white-space:nowrap";
const LINK = "background:none;border:0;padding:0;color:#1a5fb4;text-decoration:underline;font:inherit;cursor:pointer;text-align:left";

function open(target, closeModal) {
  closeModal();
  window.dispatchEvent(new CustomEvent("lifedeck-demo:open", { detail: { tab: target.tab || null, id: target.id || null } }));
}

function modal(title, build) {
  const back = node("div", "position:fixed;inset:0;z-index:2000;background:rgba(10,20,35,.55);display:flex;align-items:flex-start;justify-content:center;padding:16px;overflow:auto");
  const box = node("div", "background:#fff;color:#1b2430;max-width:560px;width:100%;border-radius:12px;padding:18px 18px 14px;font:14px/1.5 -apple-system,system-ui,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.3)");
  box.setAttribute("role", "dialog"); box.setAttribute("aria-label", title);
  const head = node("div", "display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:8px");
  head.append(node("h2", "margin:0;font:700 17px/1.3 -apple-system,system-ui,sans-serif", title));
  const x = node("button", "background:#eef1f5;border:0;border-radius:8px;width:30px;height:30px;font-size:15px;cursor:pointer;flex-shrink:0", "✕");
  x.setAttribute("aria-label", "Close");
  const close = () => back.remove();
  x.onclick = close; back.onclick = e => { if (e.target === back) close(); };
  head.append(x); box.append(head); build(box, close); back.append(box); document.body.append(back);
}

function showFindings(perspective) {
  const data = perspective === "guest" ? GUEST : OWNER.data;
  const has = id => !id || data.events.some(e => e.id === id);
  modal("Recorded findings", (box, close) => {
    box.append(node("p", "margin:0 0 12px;padding:8px 10px;background:#fff6dd;border-radius:8px;font-size:13px",
      "Recorded findings from the demonstration video, not a live AI-generated assessment. Nothing on this page calls an AI model."));
    for (const f of FINDINGS) {
      const sec = node("section", "border-top:1px solid #e3e7ee;padding:10px 0");
      const h = node("h3", "margin:0 0 4px;font:700 15px -apple-system,system-ui,sans-serif");
      h.append(node("span", "display:inline-block;font:700 11px -apple-system,system-ui,sans-serif;text-transform:uppercase;letter-spacing:.04em;padding:2px 6px;border-radius:5px;margin-right:8px;background:" +
        (f.severity === "Blocker" ? "#fde2df;color:#8a1c12" : f.severity === "Warning" ? "#fff0d6;color:#7a4a00" : "#e5eefc;color:#173f7a"), f.severity), document.createTextNode(f.title));
      sec.append(h, node("p", "margin:0 0 6px", f.text));
      if (f.note) sec.append(node("p", "margin:0 0 6px;font-size:13px;color:#52606d", f.note));
      const noted = f.noteOf && data.events.find(e => e.id === f.noteOf);
      if (noted?.notes) sec.append(node("p", "margin:0 0 6px;font-size:13px;background:#f6f8fb;border-radius:8px;padding:8px 10px;white-space:pre-wrap",
        `The flight record's note, as recorded (this version of LifeDeck doesn't show flight notes): “${noted.notes}”`));
      if (f.allergy && perspective === "owner") {
        const a = OWNER.data.events.find(e => e.id === f.allergy);
        if (a) {
          const dl = node("div", "font-size:13px;background:#f6f8fb;border-radius:8px;padding:8px 10px;margin:0 0 6px");
          dl.append(node("div", "font-weight:600;margin-bottom:2px", "The allergy record, as recorded (this version of LifeDeck has no allergy screen):"));
          for (const [k, label] of [["allergen", "Allergen"], ["severity", "Severity"], ["reaction", "Reaction"], ["emergencyMedication", "Emergency medication"], ["precautions", "Precautions"], ["status", "Status"], ["lastReviewed", "Last reviewed"]])
            if (a[k]) dl.append(node("div", "", `${label}: ${a[k]}`));
          if (a.dietaryDisclosure?.text) dl.append(node("div", "margin-top:4px", `Approved for travel sharing: “${a.dietaryDisclosure.text}”`));
          sec.append(dl);
        }
      }
      if (f.allergy && perspective === "guest") {
        const line = GUEST.travelers.flatMap(t => t.dietary || []).map(d => d.text).join("; ");
        sec.append(node("p", "margin:0 0 6px;font-size:13px;background:#f6f8fb;border-radius:8px;padding:8px 10px", `What the guest view holds: “${line}”. No severity, reaction, medication or history.`));
      }
      const links = node("div", "display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13px");
      for (const l of f.links) {
        if (has(l.id) && !(l.tab === "medhistory" && perspective === "guest")) {
          const b = node("button", LINK, l.label); b.onclick = () => open(l, close); links.append(b);
        } else links.append(node("span", "color:#7b8794", `${l.label} (owner only)`));
      }
      sec.append(links); box.append(sec);
    }
  });
}

function showAbout() {
  modal("About this demo", box => {
    const p = t => box.append(node("p", "margin:0 0 8px", t));
    p("LifeDeck's real interface, running entirely in this browser on the synthetic household from the OpenClaw Challenge video. There is no sign-in, no backend and no AI call, and your changes stay in this browser.");
    p("It does not run OpenClaw or OpenShell and does not enforce authorization. The video and the lifedeck-openclaw repository show those.");
    p(`The guest view: ${PROVENANCE.guest}`);
    const pre = node("pre", "white-space:pre-wrap;word-break:break-all;font:12px/1.45 ui-monospace,Menlo,monospace;background:#f6f8fb;border-radius:8px;padding:8px 10px;margin:0");
    pre.textContent = [
      `Dataset version  ${DATASET_VERSION}`,
      `Recorded through ${PROVENANCE.recordedThrough}`,
      `Exported         ${PROVENANCE.exportedAt} (${PROVENANCE.export})`,
      `Source build     ${PROVENANCE.sourceCommit}`,
      `Records          ${PROVENANCE.counts.events} events, ${PROVENANCE.counts.travelers} travelers (guest view: ${PROVENANCE.counts.guestEvents} events)`,
      ...Object.entries(PROVENANCE.sanitizedSha256).map(([f, h]) => `sha256 ${f}  ${h}`),
      `Page build       ${BUILD}`,
    ].join("\n");
    box.append(pre);
  });
}

export function addCompetitionBanner({ perspective, setPerspective, resetDemo, datasetUpdateAvailable, storedVersion }) {
  const bar = node("div", "position:relative;background:#0f2744;color:#fff;font:13px/1.45 -apple-system,system-ui,sans-serif;padding:10px 16px");
  bar.setAttribute("data-competition-banner", "");
  const inner = node("div", "max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:6px");
  inner.append(node("div", "font:700 15px -apple-system,system-ui,sans-serif", "LifeDeck — OpenClaw Challenge Demo"));
  inner.append(node("div", "", "Explore the synthetic household from the video in LifeDeck's real interface. Before a family trip, LifeDeck holds the passport expiry, the flight's meal booking and the trip's transport."));
  inner.append(node("div", "opacity:.85;font-size:12px", "All data is synthetic, public browser sample data, and stays in your browser; there's no sign-in, backend or AI call. This page does not run OpenClaw or OpenShell and does not enforce authorization."));
  if (perspective === "guest") inner.append(node("div", "background:#fff6dd;color:#3d2c00;border-radius:8px;padding:6px 10px;font-size:12px",
    "Guest view (illustrative). The recorded agent saw this guest response. This browser shows it as sample data; authorization was enforced by the server in the recorded environment, not here. Recovered and independently reconstructed, not an original capture from the demonstration."));
  if (datasetUpdateAvailable) inner.append(node("div", "background:#e5eefc;color:#0f2744;border-radius:8px;padding:6px 10px;font-size:12px",
    `Dataset updated: this browser still holds your copy of ${storedVersion}. Reset to load ${DATASET_VERSION}.`));
  const row = node("div", "display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:2px");
  const b = (label, fn, title) => { const x = node("button", BTN, label); x.onclick = fn; if (title) x.title = title; row.append(x); return x; };
  b("Recorded findings", () => showFindings(perspective));
  const seg = node("span", "display:inline-flex;border-radius:6px;overflow:hidden;border:1px solid #fff");
  for (const p of ["owner", "guest"]) {
    const x = node("button", `border:0;padding:4px 10px;font:600 12px -apple-system,system-ui,sans-serif;cursor:pointer;${p === perspective ? "background:#fff;color:#0f2744" : "background:transparent;color:#fff"}`, p === "owner" ? "Owner view" : "Guest view");
    x.setAttribute("aria-pressed", String(p === perspective));
    x.onclick = () => { if (p !== perspective) { setPerspective(p); location.reload(); } };
    seg.append(x);
  }
  row.append(seg);
  b("Reset demo data", () => { resetDemo(); location.reload(); }, "Back to the recovered dataset (only this demo's data in this browser)");
  b("About this data", showAbout);
  const a = (label, href) => { const x = node("a", "color:#cfe0ff;font-size:12px", label); x.href = href; x.target = "_blank"; x.rel = "noopener"; row.append(x); };
  if (VIDEO_URL) a("Video", VIDEO_URL);
  a("OpenClaw integration", INTEGRATION_URL);
  row.append(node("span", "font:11px ui-monospace,Menlo,monospace;opacity:.7", `dataset ${DATASET_VERSION} · build ${BUILD}`));
  inner.append(row); bar.append(inner); document.body.prepend(bar);
}
