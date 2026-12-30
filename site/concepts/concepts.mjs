// The conceptual illustrations (two on the homepage, the second also in an article; the third in an article): why LifeDeck exists,
// for a reader with no technical knowledge. They show the enduring idea, not the implementation: no
// provider, product, storage or release is named, and they carry no status (site/architecture has
// the technical diagrams). Each is drawn in two layouts (wide, and phone at a readable size without
// scrolling) and two colour schemes. The SVGs are inert: no script, style or external reference.
export const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, Roboto, 'Helvetica Neue', Arial, sans-serif";
export const THEMES = {
  light: { bg: "#ffffff", line: "#dfe5ea", card: "#ffffff", soft: "#f2f5f7", ink: "#1b2430", muted: "#52606d", arrow: "#71808d", icon: "#2f5058",
    deep: "#223c43", mid: "#2f5058", tile: "#2f5058", onDeep: "#ffffff", onDeepMuted: "#d3e0e3" },
  dark: { bg: "#121922", line: "#2b3745", card: "#18212c", soft: "#1c2632", ink: "#e6ebf1", muted: "#a3b0bd", arrow: "#8796a5", icon: "#9cc5cc",
    deep: "#1d4a52", mid: "#2a5a63", tile: "#2a5c65", onDeep: "#ffffff", onDeepMuted: "#d3e4e7" },
};
const x = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Icons on a 24 x 24 grid, drawn as strokes.
const ICONS = {
  model: '<rect x="5" y="5" width="14" height="14" rx="3.5"/><path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/><path d="M12 8.4c.5 2.2 1.4 3.1 3.6 3.6-2.2.5-3.1 1.4-3.6 3.6-.5-2.2-1.4-3.1-3.6-3.6 2.2-.5 3.1-1.4 3.6-3.6z"/>',
  records: '<rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/>',
  relationships: '<circle cx="12" cy="5" r="2.5"/><circle cx="5" cy="18.5" r="2.5"/><circle cx="19" cy="18.5" r="2.5"/><path d="M10.8 7.2 6.2 16.3M13.2 7.2l4.6 9.1M7.5 18.5h9"/>',
  knowledge: '<path d="M12 6.5C10 5 7 4.5 3 4.8v13.4c4-.3 7 .2 9 1.8 2-1.6 5-2.1 9-1.8V4.8c-4-.3-7 .2-9 1.7zM12 6.5V20"/>',
  decisions: '<path d="M3 6.5l1.6 1.6L7.6 5M3 16.5l1.6 1.6 3-3.1M11.5 7H21M11.5 17H21"/>',
  shield: '<path d="M12 2.8 4.5 5.6v5.6c0 4.7 3 8 7.5 10 4.5-2 7.5-5.3 7.5-10V5.6zM8.7 11.9l2.3 2.3 4.3-4.5"/>',
  person: '<circle cx="12" cy="7.5" r="4"/><path d="M4 21c.4-4.6 3.5-7 8-7s7.6 2.4 8 7"/>',
  confirm: '<circle cx="9.5" cy="7.5" r="3.8"/><path d="M2.5 20.5c.3-4.3 3-6.5 7-6.5 2 0 3.7.6 4.9 1.7M14.8 18.7l2.3 2.3 4.4-4.7"/>',
  email: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M3.3 6.8 12 13l8.7-6.2"/>',
  document: '<path d="M14 2.8H7A2 2 0 0 0 5 4.8v14.4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.8zM14 2.8v5h5M8.5 12.5h7M8.5 16.5h4.5"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.8h19M6 15h4"/>',
  speech: '<path d="M12 3.5c5 0 9 3.5 9 8s-4 8-9 8c-1.2 0-2.3-.2-3.4-.6L4 20.5l1.2-3.9C3.8 15.2 3 13.4 3 11.5c0-4.5 4-8 9-8z"/>',
};

export function canvas(t) {
  const out = [];
  return { out,
    icon: (name, cx, cy, size, color) => { const k = size / 24;
      out.push(`<g transform="translate(${+(cx - size / 2).toFixed(2)} ${+(cy - size / 2).toFixed(2)}) scale(${+k.toFixed(4)})" fill="none" stroke="${color}" stroke-width="${+(1.9 / k).toFixed(3)}" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</g>`); },
    text: (s, cx, y, size, color, weight = 400, anchor = "middle") => out.push(`<text x="${cx}" y="${y}" text-anchor="${anchor}" font-size="${size}" font-weight="${weight}" fill="${color}">${x(s)}</text>`),
    box: (X, y, w, h, r, fill, stroke, dash) => out.push(`<rect x="${X}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="1.5"` : ""}${dash ? ' stroke-dasharray="6 5"' : ""}/>`),
    // Arrows are lines with drawn heads; both: a head at each end.
    arrow: (cx, y1, y2, both) => out.push(`<path d="M${cx} ${y1}V${y2}M${cx - 5} ${y2 - 5.5}L${cx} ${y2}L${cx + 5} ${y2 - 5.5}${both ? `M${cx - 5} ${y1 + 5.5}L${cx} ${y1}L${cx + 5} ${y1 + 5.5}` : ""}" fill="none" stroke="${t.arrow}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`),
    line: d => out.push(`<path d="${d}" fill="none" stroke="${t.arrow}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`),
  };
}

// 1. Ownership, continuity and model independence.
function endures(t, phone) {
  const c = canvas(t), W = phone ? 360 : 720, mid = W / 2;
  const pad = phone ? 14 : 28, gap = phone ? 8 : 16, cw = (W - 2 * pad - 2 * gap) / 3;
  let y;
  if (phone) { c.text("AI models change.", mid, 40, 21, t.ink, 700); c.text("Your personal intelligence endures.", mid, 66, 18.5, t.ink, 700); y = 88; }
  else { c.text("AI models change. Your personal intelligence endures.", mid, 52, 24, t.ink, 700); y = 80; }
  const ch = phone ? 122 : 116;
  [["AI model A", ["AI model", "A"]], ["AI model B", ["AI model", "B"]], ["Future AI model", ["Future", "AI model"]]].forEach(([label, two], i) => {
    const X = pad + i * (cw + gap), cx = X + cw / 2;
    c.box(X, y, cw, ch, 14, t.card, i === 2 ? t.arrow : t.line, i === 2);
    c.icon("model", cx, y + 30, phone ? 28 : 34, t.icon);
    if (phone) { two.forEach((l, n) => c.text(l, cx, y + 64 + n * 18, 15, t.ink, 600)); c.text("Replaceable", cx, y + 107, 14, t.muted); }
    else { c.text(label, cx, y + 73, 17, t.ink, 600); c.text("Replaceable", cx, y + 98, 16, t.muted); }
    c.arrow(cx, y + ch + 8, y + ch + 40, true);
  });
  y += ch + 48;
  const th = phone ? 84 : 86, ph = (phone ? 60 : 68) + 2 * th + 10 + (phone ? 50 : 56);
  c.box(pad, y, W - 2 * pad, ph, 18, t.deep);
  c.text("Your personal intelligence", mid, y + (phone ? 38 : 44), phone ? 22 : 27, t.onDeep, 700);
  const ip = phone ? 10 : 16, tw = (W - 2 * pad - 2 * ip - 10) / 2, ty = y + (phone ? 60 : 68);
  [["records", "Lifetime records"], ["relationships", "Relationships"], ["knowledge", "Personal knowledge"], ["decisions", "Validated decisions"]].forEach(([icon, label], i) => {
    const X = pad + ip + (i % 2) * (tw + 10), Y = ty + (i >> 1) * (th + 10), cx = X + tw / 2;
    c.box(X, Y, tw, th, 10, t.tile);
    c.icon(icon, cx, Y + 31, 28, t.onDeep);
    c.text(label, cx, Y + 68, phone ? 14 : 17, t.onDeep, 500);
  });
  const oy = y + ph - (phone ? 19 : 22), left = mid - (phone ? 134 : 149);
  c.icon("shield", left + 11, oy - 5.5, 22, t.onDeep);      // the text starts after the icon, whatever font is used
  c.text("Individually owned and controlled", left + 31, oy, phone ? 15 : 17, t.onDeep, 600, "start");
  y += ph;
  c.arrow(mid, y + 8, y + 38, true);
  c.icon("person", mid, y + 66, 40, t.ink);
  c.text("You", mid, y + 114, 21, t.ink, 700);
  c.text("The owner and ultimate authority", mid, y + 138, 16, t.muted);
  return { W, H: y + 162, body: c.out };
}

// 2. Purpose: from what happened, through meaning, to better decisions.
function becomes(t, phone) {
  const c = canvas(t), W = phone ? 360 : 720, mid = W / 2, pad = phone ? 14 : 28, iw = W - 2 * pad;
  let y;
  if (phone) { c.text("How personal information", mid, 40, 20, t.ink, 700); c.text("becomes personal intelligence", mid, 65, 20, t.ink, 700); y = 84; }
  else { c.text("How personal information becomes personal intelligence", mid, 52, 24, t.ink, 700); y = 76; }
  const sw = iw / 4, centres = [0, 1, 2, 3].map(i => pad + sw * (i + .5));
  [["email", ["Emails"]], ["document", ["Documents"]], ["card", ["Transactions"]], ["speech", ["Personal", "input"]]].forEach(([icon, label], i) => {
    c.icon(icon, centres[i], y + 24, phone ? 28 : 32, t.icon);
    if (phone) label.forEach((l, n) => c.text(l, centres[i], y + 58 + n * 16, 13, t.ink, 500));
    else c.text(label.join(" "), centres[i], y + 66, 17, t.ink, 500);
  });
  // Several sources joining into one arrow.
  const join = (xs, y1, depth) => { const b = y1 + depth, r = 8;
    c.line(`M${xs[0]} ${y1}V${b - r}Q${xs[0]} ${b} ${xs[0] + r} ${b}H${xs.at(-1) - r}Q${xs.at(-1)} ${b} ${xs.at(-1)} ${b - r}V${y1}` + xs.slice(1, -1).map(X => `M${X} ${y1}V${b}`).join(""));
    c.arrow(mid, b, b + 24); return b + 24; };
  y = join(centres, y + 82, 16) + 8;
  const band = (label, sub, h, size, fill, ink, muted, subSize = 16) => { c.box(pad, y, iw, h, 16, fill); c.text(label, mid, y + h / 2 - 3, size, ink, 700); c.text(sub, mid, y + h / 2 + 24, subSize, muted); y += h; };
  band("Personal information", "What happened", 92, phone ? 21 : 24, t.soft, t.ink, t.muted);
  // One arrow parting to the two cards.
  const gap = phone ? 10 : 16, w2 = (iw - gap) / 2, cx = [pad + w2 / 2, pad + w2 + gap + w2 / 2];
  const s = y + 8, b = s + 12; c.line(`M${mid} ${s}V${b}M${cx[0]} ${b + 8}Q${cx[0]} ${b} ${cx[0] + 8} ${b}H${cx[1] - 8}Q${cx[1]} ${b} ${cx[1]} ${b + 8}`);
  cx.forEach(X => c.arrow(X, b + 8, b + 26)); y = b + 34;
  const h2 = phone ? 164 : 146;
  [["relationships", ["AI-assisted", "understanding"], ["Discover relationships", "and propose", "interpretations"], ["Discover relationships", "and propose interpretations"]],
    ["confirm", ["Human", "confirmation"], ["Supply context,", "validate and correct"], ["Supply context,", "validate and correct"]]].forEach(([icon, label, small, wide], i) => {
    c.box(pad + i * (w2 + gap), y, w2, h2, 14, t.card, t.line);
    c.icon(icon, cx[i], y + 32, 32, t.icon);
    if (phone) { label.forEach((l, n) => c.text(l, cx[i], y + 70 + n * 19, 16, t.ink, 600)); small.forEach((l, n) => c.text(l, cx[i], y + 112 + n * 18, 14, t.muted)); }
    else { c.text(label.join(" "), cx[i], y + 76, 18, t.ink, 600); wide.forEach((l, n) => c.text(l, cx[i], y + 102 + n * 21, 16, t.muted)); }
  });
  y = join(cx, y + h2 + 8, 16) + 8;
  band("Persistent personal knowledge", "What it meant", 94, phone ? 20 : 25, t.mid, t.onDeep, t.onDeepMuted);
  c.arrow(mid, y + 8, y + 32); y += 40;
  band("Personal intelligence", "Understanding · Planning · Better decisions", 108, phone ? 24 : 30, t.deep, t.onDeep, t.onDeepMuted, phone ? 14.5 : 17);
  return { W, H: y + pad, body: c.out };
}

// 3. The order of reading: a model first, or the owner's own checks first (article).
function order(t, phone) {
  const c = canvas(t), W = phone ? 360 : 720, mid = W / 2, pad = phone ? 14 : 28, gap = 20, cw = phone ? W - 2 * pad : (W - 2 * pad - gap) / 2;
  if (phone) { c.text("Who reads your", mid, 40, 20, t.ink, 700); c.text("documents first?", mid, 65, 20, t.ink, 700); }
  else c.text("Who reads your documents first?", mid, 52, 24, t.ink, 700);
  const size = phone ? 15 : 17, sub = phone ? 14 : 16, bh = 70, step = bh + 34;
  const column = (X, y, title, steps, deep) => {
    const cx = X + cw / 2; c.text(title, cx, y + 18, phone ? 18 : 20, t.ink, 700);
    steps.forEach(([icon, label, line], i) => {
      const Y = y + 36 + i * step, on = deep && i === 1, last = deep && i === steps.length - 1;
      c.box(X, Y, cw, bh, 14, on || last ? t.deep : t.card, on || last ? null : t.line, !deep && i === steps.length - 1);
      c.icon(icon, X + 34, Y + bh / 2, 30, on || last ? t.onDeep : t.icon);
      c.text(label, X + 64, Y + 30, size, on || last ? t.onDeep : t.ink, 600, "start"); c.text(line, X + 64, Y + 52, sub, on || last ? t.onDeepMuted : t.muted, 400, "start");
      if (i < steps.length - 1) c.arrow(cx, Y + bh + 6, Y + step - 6);
    });
    return y + 36 + steps.length * step - 34;
  };
  const top = phone ? 88 : 78;
  const first = [["document", "Your document", "Everything in it"], ["model", "An AI model reads it all", "Needed or not"], ["shield", "Then privacy is checked", "Too late: it was already sent"]];
  const govern = [["document", "Your document", "The original is kept"], ["shield", "Your own checks read it", "Sensitive or unreadable: held"], ["model", "AI sees what it needs", "If it is needed at all"], ["person", "You decide", "A proposal is not a fact"]];
  if (phone) { const y = column(pad, top, "Intelligence first", first, false); return { W, H: column(pad, y + 34, "Governance first", govern, true) + pad, body: c.out }; }
  column(pad, top, "Intelligence first", first, false);
  return { W, H: column(pad + cw + gap, top, "Governance first", govern, true) + pad, body: c.out };
}

export const concepts = [
  { id: "intelligence-endures", draw: endures, title: "AI models change. Your personal intelligence endures.",
    desc: "Three AI models, model A, model B and a future AI model, are each marked replaceable. Each exchanges information with one lasting centre, your personal intelligence, which holds your lifetime records, relationships, personal knowledge and validated decisions, and is individually owned and controlled. Beneath it, also connected both ways, are you: the owner and ultimate authority." },
  { id: "information-to-intelligence", draw: becomes, title: "How personal information becomes personal intelligence",
    desc: "Emails, documents, transactions and personal input become personal information: what happened. AI-assisted understanding discovers relationships and proposes interpretations, while human confirmation supplies context, validates and corrects. Together they form persistent personal knowledge: what it meant. That becomes personal intelligence: understanding, planning and better decisions." },
  { id: "who-reads-first", draw: order, title: "Who reads your documents first?",
    desc: "Two orders compared. Intelligence first: your document, with everything in it, goes to an AI model that reads it all, needed or not; privacy is checked afterwards, too late, because it was already sent. Governance first: your document is kept as the original; your own checks read it before anything else and hold back what is sensitive or unreadable; an AI model sees only what it needs, if it is needed at all; and you decide, because a proposal is not a fact." },
];
export const VARIANTS = [["", "light", false], [".dark", "dark", false], [".phone", "light", true], [".phone.dark", "dark", true]];

export function renderConcept(d, theme, phone) {
  const t = THEMES[theme], { W, H, body } = d.draw(t, phone);
  return { width: W, height: H, svg: [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${FONT}" role="img" aria-labelledby="t d">`,
    `<title id="t">${x(d.title)}</title>`, `<desc id="d">${x(d.desc)}</desc>`,
    `<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" rx="18" fill="${t.bg}" stroke="${t.line}" stroke-width="1.5"/>`, ...body, "</svg>"].join("\n") + "\n" };
}
