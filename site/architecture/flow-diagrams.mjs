// The two input-processing diagrams (website 0.1.20), in the style of the conceptual illustrations
// (site/concepts/concepts.mjs): each has a wide and a phone layout, light and dark, so neither ever
// scrolls sideways. Shown with ![title](/architecture/flows/<id>.svg) on a page or in an article.
// They name no product, host, credential or storage. "status" is drawn in the diagram, in words.
import { FONT, THEMES, VARIANTS, canvas } from "../concepts/concepts.mjs";
export { VARIANTS };
const EXTRA = { light: { warn: "#a15c07", warnSoft: "#fdf6ec", accent: "#1a5fb4", zone: "#f2f5f7" }, dark: { warn: "#f0a94b", warnSoft: "#2a2115", accent: "#8ab4f8", zone: "#1c2632" } };
const x = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// What both drawings share on top of the illustrations' canvas.
function kit(t) {
  const c = canvas(t);
  const path = (d, color = t.arrow, width = 1.8, dash = "") => c.out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`);
  return { ...c, path,
    // A box with a centred title and lines; an icon above them when there is one.
    card(X, y, w, h, title, lines, o = {}) {
      c.box(X, y, w, h, o.r ?? 12, o.fill ?? t.card, o.stroke === undefined ? t.line : o.stroke, o.dash);
      const size = o.size ?? 17, sub = o.sub ?? 15, lh = sub + 5, titles = [].concat(title), th = size + 3;
      const block = (o.icon ? 34 : 0) + titles.length * th + lines.length * lh; let Y = y + (h - block) / 2;
      if (o.icon) { c.icon(o.icon, X + w / 2, Y + 13, 26, o.iconInk ?? o.ink ?? t.icon); Y += 34; }
      titles.forEach((l, i) => c.text(l, X + w / 2, Y + size - 1 + i * th, size, o.ink ?? t.ink, 700)); Y += titles.length * th;
      lines.forEach((l, i) => l && c.text(l, X + w / 2, Y + sub + 1 + i * lh, sub, o.muted ?? t.muted));
    },
    side(text, X, y, size, color, down) { c.out.push(`<text transform="translate(${X} ${y}) rotate(${down ? 90 : -90})" text-anchor="middle" font-size="${size}" font-weight="600" fill="${color}">${x(text)}</text>`); },
    pill(text, cx, y, w, h, size, fill, ink, stroke) { c.box(cx - w / 2, y, w, h, h / 2, fill, stroke); c.text(text, cx, y + h / 2 + size * .36, size, ink, 700); },
    // Several lines from xs at y1 meeting in one arrow at X that ends at y2.
    join(xs, y1, y2, X) { const b = y1 + 14, r = 8, a = Math.min(...xs), z = Math.max(...xs);
      path(`M${a} ${y1}V${b - r}Q${a} ${b} ${a + r} ${b}H${z - r}Q${z} ${b} ${z} ${b - r}V${y1}` + xs.filter(v => v !== a && v !== z).map(v => `M${v} ${y1}V${b}`).join("")); c.arrow(X, b, y2); },
    // One line parting to arrows at xs.
    part(X, y1, y2, xs) { const b = y1 + 12, a = Math.min(...xs), z = Math.max(...xs);
      path(`M${X} ${y1}V${b}M${a} ${b + 8}Q${a} ${b} ${a + 8} ${b}H${z - 8}Q${z} ${b} ${z} ${b + 8}`); xs.forEach(v => c.arrow(v, v === a || v === z ? b + 8 : b, y2)); },
  };
}

// A. From external information to trusted personal knowledge.
function trusted(t, phone) {
  const c = kit(t), W = phone ? 360 : 720, mid = W / 2, S = phone ? { size: 15, sub: 13.5 } : { size: 18, sub: 15 };
  const px = phone ? 32 : 62, pw = W - 2 * px, ip = phone ? 10 : 18, ix = px + ip, iw = pw - 2 * ip, left = phone ? 17 : 40, right = W - left;
  let y;
  if (phone) { c.text("From external information", mid, 38, 19.5, t.ink, 700); c.text("to trusted personal knowledge", mid, 62, 19.5, t.ink, 700); y = 80; }
  else { c.text("From external information to trusted personal knowledge", mid, 50, 23, t.ink, 700); y = 74; }
  const sw = (W - 28) / 5, cs = [0, 1, 2, 3, 4].map(i => 14 + sw * (i + .5));
  [["confirm", "Manual entry", "Manual"], ["email", "Email", "Email"], ["document", "Documents", "Files"], ["model", "APIs", "APIs"], ["sensor", "Sensors", "Sensors"]].forEach(([icon, wide, small], i) => {
    if (icon === "sensor") c.out.push(`<g transform="translate(${cs[i] - 14} ${y}) scale(1.1667)" fill="none" stroke="${t.icon}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2.4"/><path d="M7.3 16.7a6.6 6.6 0 0 1 0-9.4M16.7 7.3a6.6 6.6 0 0 1 0 9.4M4 20a11.3 11.3 0 0 1 0-16M20 4a11.3 11.3 0 0 1 0 16"/></g>`);
    else c.icon(icon, cs[i], y + 14, 28, t.icon);
    c.text(phone ? small : wide, cs[i], y + 48, phone ? 13 : 16, t.ink, 500);
  });
  const manualY = y + 58; y += 58;
  // Processing: a light zone.
  const zone = y + 42, at = c.out.length;                    // the zone's background goes in here, under what follows
  c.join(cs.slice(1), y, zone - 5, phone ? mid : cs[2]);
  y = zone + 8;
  y += phone ? 44 : 30;
  const dark = { fill: t.mid, stroke: null, ink: t.onDeep, muted: t.onDeepMuted, ...S };
  const gh = phone ? 112 : 108; c.card(ix, y, iw, gh, "Privacy and security gateway", phone ? ["identify · decode · classify", "filter, before any AI"] : ["identify the source · decode · classify · filter, before any AI"], { ...dark, icon: "shield" }); y += gh;
  const warn = { fill: t.warnSoft, stroke: t.warn, dash: true, ...S }; let quarantine;
  if (!phone) {
    const g = 12, w = (iw - 2 * g) / 3, X = [0, 1, 2].map(i => ix + i * (w + g)), cx = X.map(v => v + w / 2), h = 96;
    c.part(mid, y + 4, y + 38, cx); y += 44;
    c.card(X[0], y, w, h, "Fixed rules", ["ordinary code,", "wherever practical"], S);
    c.card(X[1], y, w, h, "AI model", ["only when needed,", "only what it needs"], S);
    c.card(X[2], y, w, h, "Quarantine", ["unreadable or sensitive:", "no AI reads it"], warn);
    y += h; quarantine = [cx[2], y + 6];
    const vw = 2 * w + g; c.join([cx[0], cx[1]], y + 6, y + 40, ix + vw / 2); y += 46;
    c.card(ix, y, vw, 74, "Validation and reconciliation", ["check · match · link · recognize duplicates"], S); y += 74;
    c.arrow(ix + vw / 2, y + 6, y + 30); c.arrow(quarantine[0], quarantine[1], y + 30); y += 36;
  } else {
    const g = 8, qw = 90, vw = iw - qw - g, X2 = ix + vw + g, vc = ix + vw / 2, q = X2 + qw / 2;
    c.part(mid, y + 4, y + 34, [vc, q]); y += 40; const top = y;
    c.card(ix, y, vw, 72, "Fixed rules", ["ordinary code,", "wherever practical"], S); y += 72;
    c.text("or", vc, y + 18, 14, t.muted, 600); y += 26;
    c.card(ix, y, vw, 72, "AI model", ["only when needed,", "only what it needs"], S); y += 72;
    c.arrow(vc, y + 5, y + 25); y += 30;
    c.card(ix, y, vw, 96, ["Validation and", "reconciliation"], ["check · match · link", "spot duplicates"], S); y += 96;
    c.card(X2, top, qw, y - top, "Quarantine", ["unreadable", "or possibly", "sensitive", "", "no AI", "reads it", "", "shown to", "you"], { ...warn, size: 14 });
    c.arrow(vc, y + 5, y + 25); c.arrow(q, y + 5, y + 25); y += 30;
  }
  const ih = phone ? 64 : 70, inboxY = y; c.card(ix, y, iw, ih, "Proposal Inbox", ["a proposal changes nothing"], { ...S, stroke: t.icon }); y += ih + ip;
  const zoneBox = `<rect x="${px}" y="${zone}" width="${pw}" height="${y - zone}" rx="16" fill="${t.zone}" stroke="${t.line}" stroke-width="1.5"/>`;
  c.out.splice(at, 0, zoneBox);
  // its label: beside the incoming arrow
  const small = phone ? 13 : 14.5;
  c.text("PROCESSING", px + ip, zone + 22, small, t.icon, 700, "start");
  if (phone) c.text("informs,", px + pw - ip, zone + 22, small, t.muted, 500, "end"), c.text("never authorizes", px + pw - ip, zone + 39, small, t.muted, 500, "end");
  else c.text("informs, never authorizes", px + pw - ip, zone + 22, small, t.muted, 500, "end");
  // The boundary.
  c.arrow(mid, y + 5, y + 25); y += 44;
  c.path(`M10 ${y}H${W - 10}`, t.accent, 3); c.pill(phone ? "AUTHORITY BOUNDARY" : "AUTHORITY BOUNDARY: only a decision crosses", mid, y - 15, phone ? 190 : 390, 30, phone ? 14 : 15.5, t.bg, t.accent, t.accent);
  c.arrow(mid, y + 20, y + 40); y += 46;
  // Authorization: a dark zone.
  const auth = y, tile = { fill: t.tile, stroke: null, ink: t.onDeep, muted: t.onDeepMuted, ...S }, under = c.out.length;
  c.text("AUTHORIZATION", px + ip, y + 24, small, t.onDeep, 700, "start"); c.text("yours", px + pw - ip, y + 24, small, t.onDeepMuted, 500, "end"); y += 36;
  const dh = phone ? 128 : 108, decideY = y; c.card(ix, y, iw, dh, "You decide", phone ? ["accept · correct · reject ·", "or switch on a routine kind"] : ["accept · correct · reject · or switch on a routine kind"], { ...tile, icon: "person" }); y += dh;
  const light = (cx, a, b) => c.path(`M${cx} ${a}V${b}M${cx - 5} ${b - 5.5}L${cx} ${b}L${cx + 5} ${b - 5.5}`, t.onDeepMuted);
  light(mid, y + 5, y + 23); y += 28;
  const kh = phone ? 84 : 72; c.card(ix, y, iw, kh, "Guarded persistence", phone ? ["one writer · provenance ·", "journal · Undo"] : ["one writer · provenance · journal · Undo"], tile); y += kh;
  const g2 = phone ? 8 : 12, w2 = (iw - g2) / 2, k1 = ix + w2 / 2, k2 = ix + w2 + g2 + w2 / 2; light(k1, y + 5, y + 23); light(k2, y + 5, y + 23); y += 28;
  const eh = phone ? 116 : 92, evidenceY = y + eh / 2;
  c.card(ix, y, w2, eh, phone ? ["Trusted", "personal", "knowledge"] : ["Trusted personal", "knowledge"], [], { ...tile, fill: t.bg, stroke: null, ink: t.ink });
  c.card(ix + w2 + g2, y, w2, eh, phone ? ["Evidence", "Firewall"] : "Evidence Firewall", phone ? ["learns only from", "your decisions"] : ["learns only from your", "explicit decisions"], phone ? { ...tile, sub: 13.5 } : tile); y += eh + ip;
  c.out.splice(under, 0, `<rect x="${px}" y="${auth}" width="${pw}" height="${y - auth}" rx="16" fill="${t.deep}"/>`);
  // Manual entry is the owner's own act; learning comes back only as suggestions.
  const dy = decideY + dh / 2, iy = inboxY + ih / 2;
  c.path(`M${cs[0]} ${manualY}V${manualY + 8}Q${cs[0]} ${manualY + 16} ${cs[0] - 8} ${manualY + 16}H${left + 8}Q${left} ${manualY + 16} ${left} ${manualY + 24}V${dy - 8}Q${left} ${dy} ${left + 8} ${dy}H${ix - 4}M${ix - 9.5} ${dy - 5}L${ix - 4} ${dy}L${ix - 9.5} ${dy + 5}`, t.arrow);
  c.path(`M${px + pw} ${evidenceY}H${right - 8}Q${right} ${evidenceY} ${right} ${evidenceY - 8}V${iy + 8}Q${right} ${iy} ${right - 8} ${iy}H${ix + iw + 4}M${ix + iw + 9.5} ${iy - 5}L${ix + iw + 4} ${iy}L${ix + iw + 9.5} ${iy + 5}`, t.accent, 1.8, "6 5");
  const mark = (text, X, Y, color, down) => { const w = text.length * (phone ? 7 : 8) + 10; c.out.push(`<rect x="${X - 11}" y="${Y - w / 2}" width="22" height="${w}" fill="${t.bg}"/>`); c.side(text, down ? X - 5 : X + 5, Y, phone ? 13 : 15, color, down); };
  mark("your own act already", left, zone + (inboxY - zone) / 2, t.muted);
  mark("suggestions only", right, (auth + dy) / 2 + (phone ? 40 : 50), t.accent, true);
  y += 26; c.text(phone ? "Conceptual: see the status table" : "Conceptual: the page's status table says what is deployed today", mid, y, phone ? 13 : 14.5, t.muted);
  return { W, H: y + 18, body: c.out };
}

// B. Stable infrastructure, replaceable intelligence.
function driver(t, phone) {
  const c = kit(t), W = phone ? 360 : 720, mid = W / 2, pad = phone ? 14 : 28, iw = W - 2 * pad, S = phone ? { size: 14.5, sub: 13 } : { size: 17, sub: 15 };
  let y;
  if (phone) { c.text("Stable infrastructure,", mid, 38, 20, t.ink, 700); c.text("replaceable intelligence", mid, 62, 20, t.ink, 700); y = 78; }
  else { c.text("Stable infrastructure, replaceable intelligence", mid, 50, 24, t.ink, 700); y = 68; }
  c.pill("TESTED, NOT DEPLOYED", mid, y, phone ? 200 : 230, 28, phone ? 13.5 : 15, t.warnSoft, t.warn, t.warn); y += 44;
  const g = phone ? 8 : 16, w3 = (iw - 2 * g) / 3, th = phone ? 104 : 100;
  [["email", "Mailbox", phone ? ["opened", "read-only"] : ["opened read-only"], 0], ["model", "AI model", phone ? ["checked", "requests"] : ["only checked requests"], 1], ["decisions", phone ? "Inbox" : "Proposal Inbox", phone ? ["each item", "once"] : ["each item stored once"], 2]].forEach(([icon, label, lines, i]) => {
    const X = pad + i * (w3 + g), cx = X + w3 / 2; c.card(X, y, w3, th, label, lines, { ...S, icon });
    if (i === 1) c.arrow(cx, y + th + 6, y + th + 34, true); else if (i === 0) c.arrow(cx, y + th + 6, y + th + 34); else c.path(`M${cx} ${y + th + 34}V${y + th + 6}M${cx - 5} ${y + th + 11.5}L${cx} ${y + th + 6}L${cx + 5} ${y + th + 11.5}`);
  });
  y += th + 40;
  // The driver.
  const ip = phone ? 10 : 16, ix = pad + ip, inner = iw - 2 * ip, top = y, under = c.out.length;
  const tile = { fill: t.tile, stroke: null, ink: t.onDeep, muted: t.onDeepMuted, ...S };
  c.text("Permanent driver", mid, y + 32, phone ? 20 : 23, t.onDeep, 700); c.text("changes rarely, and keeps what must last", mid, y + 54, phone ? 14 : 16, t.onDeepMuted); y += 68;
  const w2 = (inner - 10) / 2, h2 = phone ? 78 : 70;
  [["Source access", ["credentials stay here"], ["credentials", "stay here"]], ["Shared checkpoints", ["one position, saved plans"], ["one position,", "saved plans"]], ["Duplicate protection", ["one key for every item"], ["one key for", "every item"]], ["Release control", ["runs only approved builds"], ["only approved", "builds run"]]].forEach(([label, wide, small], i) =>
    c.card(ix + (i % 2) * (w2 + 10), y + (i >> 1) * (h2 + 10), w2, h2, phone && label === "Shared checkpoints" ? "Checkpoints" : phone && label === "Duplicate protection" ? "No duplicates" : label, phone ? small : wide, tile));
  y += 2 * h2 + 20;
  const gh = phone ? 108 : 100; c.card(ix, y, inner, gh, "Independent privacy enforcement", phone ? ["checks every email first, then", "every request to a model"] : ["checks every email first, then every request to a model"], { ...S, icon: "shield", fill: t.bg, stroke: null }); y += gh + ip;
  c.out.splice(under, 0, `<rect x="${pad}" y="${top}" width="${iw}" height="${y - top}" rx="18" fill="${t.deep}"/>`);
  // Down: checked content. Up: proposals.
  const a = phone ? 40 : 250, b = W - a; c.arrow(a, y + 8, y + 46); c.path(`M${b} ${y + 46}V${y + 8}M${b - 5} ${y + 13.5}L${b} ${y + 8}L${b + 5} ${y + 13.5}`);
  c.text("checked content", a + (phone ? 10 : -12), y + 32, phone ? 13.5 : 15.5, t.muted, 600, phone ? "start" : "end"); c.text("proposals only", b + (phone ? -10 : 12), y + 32, phone ? 13.5 : 15.5, t.muted, 600, phone ? "end" : "start"); y += 54;
  // The workers.
  const wz = y, wh = phone ? 190 : 176; c.box(pad, y, iw, wh, 18, t.zone, t.line);
  c.text("Replaceable workers", mid, y + 30, phone ? 18 : 20, t.ink, 700);
  c.card(ix, y + 44, w2, 84, "Active release", phone ? ["interprets", "the mail"] : ["interprets the mail"], { ...S, stroke: t.icon });
  c.card(ix + w2 + 10, y + 44, w2, 84, "Standby release", phone ? ["tested, reads", "no mail"] : ["tested, reads no mail"], { ...S, stroke: t.arrow, dash: true });
  if (phone) { c.text("no network · no credentials", mid, y + 152, 13.5, t.muted, 600); c.text("no right to write", mid, y + 172, 13.5, t.muted, 600); } else c.text("no network · no credentials · no right to write", mid, y + 154, 15.5, t.muted, 600);
  y += wh + (phone ? 34 : 38);
  // How a new worker takes over.
  c.text("How a new worker takes over", mid, y, phone ? 18 : 20, t.ink, 700); y += 16;
  const steps = [["New release", ["built and", "versioned"], "built and versioned"], ["Acceptance tests", ["run from outside", "the release"], "run from outside the release"], ["Standby", ["ready, but", "not reading"], "ready, but not reading mail"], ["You approve", ["exactly", "this build"], "exactly this build"]];
  if (phone) steps.forEach(([label, , line], i) => { const mine = i === 3; c.card(pad, y, iw, 54, label, [line], { ...S, ...(mine ? { fill: t.deep, stroke: null, ink: t.onDeep, muted: t.onDeepMuted } : {}) }); y += 54; if (i < 3) { c.arrow(mid, y + 4, y + 20); y += 24; } });
  else { const sg = 22, w = (iw - 3 * sg) / 4; steps.forEach(([label, lines], i) => { const X = pad + i * (w + sg), mine = i === 3; c.card(X, y, w, 92, label, lines, { ...S, size: 16, ...(mine ? { fill: t.deep, stroke: null, ink: t.onDeep, muted: t.onDeepMuted } : {}) });
    if (i < 3) c.path(`M${X + w + 5} ${y + 46}H${X + w + sg - 5}M${X + w + sg - 10.5} ${y + 41}L${X + w + sg - 5} ${y + 46}L${X + w + sg - 10.5} ${y + 51}`); }); y += 92; }
  const r = [pad + (iw - 12) / 4, pad + iw - (iw - 12) / 4], rw = (iw - 12) / 2; c.part(mid, y + 6, y + 40, r); y += 46;
  const rh = phone ? 122 : 98;
  c.card(pad, y, rw, rh, phone ? ["It works:", "it takes over"] : "It works: it takes over", phone ? ["same position,", "nothing read twice"] : ["from the same position,", "with nothing read twice"], { ...S, stroke: t.icon });
  c.card(pad + rw + 12, y, rw, rh, phone ? ["It fails: back,", "or suspended"] : "It fails: back, or suspended", phone ? ["never to a known", "vulnerable release"] : ["never to a release known", "to be vulnerable"], { ...S, fill: t.warnSoft, stroke: t.warn, dash: true });
  return { W, H: y + rh + pad, body: c.out };
}

export const flows = [
  { id: "external-to-trusted", draw: trusted, title: "From external information to trusted personal knowledge",
    desc: "A flow in two zones, separated by a line marked authority boundary. In the first zone, processing, which informs and never authorizes, email, documents, APIs and sensors arrive at a privacy and security gateway that identifies the source, decodes, classifies and filters before any AI. Three paths leave it: fixed rules in ordinary code, wherever practical; an AI model, only when needed and only with what it needs; and quarantine, for anything unreadable or possibly sensitive, which no AI reads. The first two meet in validation and reconciliation, which checks, matches, links and recognizes duplicates. Its result, and a notice of anything quarantined, reach the Proposal Inbox, where a proposal changes nothing. Only a decision crosses the boundary into the second zone, authorization, which is the owner's. There you accept, correct or reject, or switch on a routine kind. Guarded persistence then records the result with one writer, provenance, a journal and Undo, and it becomes trusted personal knowledge. The Evidence Firewall lets learning use only your explicit decisions, and what is learned returns to the Inbox as suggestions only. What you enter by hand is already your own act and goes straight to the second zone. The drawing is conceptual; the page's status table says what is deployed today." },
  { id: "stable-driver", draw: driver, title: "Stable infrastructure, replaceable intelligence",
    desc: "The mail driver architecture, marked tested, not deployed. A permanent driver, which changes rarely, stands between three things and the workers: the mailbox, opened read-only; an AI model, which gets only checked requests; and the Proposal Inbox, where each item is stored once. The driver keeps source access and its credentials, shared checkpoints with one position and saved plans, duplicate protection with one key for every item, and release control that runs only approved builds. Its independent privacy enforcement checks every email first, then every request to a model. Below it are replaceable workers: an active release that interprets the mail and a standby release that is tested but reads no mail. Workers receive checked content and return proposals only; they have no network, no credentials and no right to write. A new worker takes over in four steps: a new release is built and versioned; acceptance tests run from outside the release; it stands by without reading mail; and you approve exactly that build. If it works, it takes over from the same position with nothing read twice. If it fails, the driver goes back to a safe earlier release, never to one known to be vulnerable, or suspends processing while mail waits." },
];

export function renderFlow(d, theme, phone) {
  const t = { ...THEMES[theme], ...EXTRA[theme] }, { W, H, body } = d.draw(t, phone);
  return { width: W, height: H, svg: [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${FONT}" role="img" aria-labelledby="t d">`,
    `<title id="t">${x(d.title)}</title>`, `<desc id="d">${x(d.desc)}</desc>`,
    `<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="18" fill="${t.bg}" stroke="${t.line}" stroke-width="1.5"/>`, ...body, "</svg>"].join("\n") + "\n" };
}
