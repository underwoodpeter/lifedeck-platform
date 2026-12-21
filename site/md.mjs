// A small Markdown renderer for the website's own pages: headings, paragraphs, lists,
// block quotes, fenced code, tables, emphasis, inline code, links and same-origin images. No dependencies.
// Everything is HTML-escaped first; only the constructs below produce markup, and only
// http(s), relative and same-page links are rendered as links.
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const safeHref = h => /^(https?:\/\/|\/|#)/.test(h) && !/["<>\s]/.test(h) ? h : null;

export function inline(text) {
  const codes = [];
  let s = esc(text).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  // Images: same-origin files only (/path/name.png|svg|jpg); anything else shows its alt text.
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, src) =>
    /^\/[A-Za-z0-9_][A-Za-z0-9/_.-]*\.(png|svg|jpe?g)$/.test(src) && !src.includes("..") ? `<img src="${src}" alt="${alt}" loading="lazy">` : alt);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, href) => {
    const h = safeHref(href.replace(/&amp;/g, "&"));
    if (!h) return label;
    const ext = /^https?:\/\//.test(h);
    return `<a href="${esc(h)}"${ext ? ' rel="noopener noreferrer"' : ""}>${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

export function render(md) {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out = []; let i = 0;
  const slug = t => t.toLowerCase().replace(/<[^>]+>/g, "").replace(/&[a-z]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    let m;
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) {
      const n = m[1].length, h = inline(m[2]);
      out.push(n === 1 ? `<h1>${h}</h1>` : `<h${n} id="${slug(h)}">${h}</h${n}>`); i++; continue;
    }
    if (l.startsWith("```")) {
      const code = []; i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++; out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`); continue;
    }
    if (/^\|.*\|\s*$/.test(l) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] || "")) {
      const cells = r => r.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()));
      const head = cells(l); i += 2; const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map(c => `<th>${c}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (/^>\s?/.test(l)) {
      const q = []; while (i < lines.length && /^>\s?/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${render(q.join("\n"))}</blockquote>`); continue;
    }
    if ((m = l.match(/^(\s*)([-*]|\d+\.)\s+/))) {
      const ordered = /\d/.test(m[2]); const items = [];
      while (i < lines.length && (lines[i].match(/^\s*([-*]|\d+\.)\s+/) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        if (/^\s*([-*]|\d+\.)\s+/.test(lines[i])) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ""));
        else items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map(t => `<li>${inline(t)}</li>`).join("")}</${tag}>`); continue;
    }
    const p = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|>|\s*([-*]|\d+\.)\s|\|)/.test(lines[i])) p.push(lines[i++].trim());
    if (p.length) out.push(`<p>${inline(p.join(" "))}</p>`);
    else out.push(`<p>${inline(lines[i++])}</p>`);
  }
  return out.join("\n");
}
