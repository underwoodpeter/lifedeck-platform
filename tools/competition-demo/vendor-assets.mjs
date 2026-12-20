// Vendors the third-party assets the competition build serves from its own origin
// (the shared app loads them from Google Fonts and cdnjs):
//   node tools/competition-demo/vendor-assets.mjs <dir with the unpacked npm packages>
// The directory holds fontsource-syne-5.3.0/, fontsource-dm-mono-5.3.0/,
// fontsource-inter-5.3.0/ and jspdf-2.5.1/ (each from `npm pack`, unpacked). Writes
// app/src/demo/competition/vendor/: the WOFF2 files and fonts.css for exactly the
// families and weights the shared app requests (Latin and Latin Extended), jsPDF 2.5.1
// (the version the shared app loads), every licence, and SOURCES.json with hashes.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const src = process.argv[2];
if (!src) { console.error("usage: vendor-assets.mjs <packages-dir>"); process.exit(2); }
const out = new URL("../../app/src/demo/competition/vendor/", import.meta.url).pathname;
fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
const sha = f => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

// What lib/theme.js and LoginScreen.jsx ask Google Fonts for.
const FAMILIES = [
  { pkg: "fontsource-syne-5.3.0", family: "Syne", weights: [400, 600, 700, 800] },
  { pkg: "fontsource-dm-mono-5.3.0", family: "DM Mono", weights: [300, 400, 500] },
  { pkg: "fontsource-inter-5.3.0", family: "Inter", weights: [600, 700] },
];
const SUBSETS = ["latin", "latin-ext"];
let css = "/* Self-hosted for the OpenClaw Challenge demo build (vendor-assets.mjs). SIL Open Font License 1.1: see LICENSE-*.txt. */\n";
const sources = { fonts: [], jspdf: null };
for (const f of FAMILIES) {
  const dir = path.join(src, f.pkg, "package");
  const version = JSON.parse(fs.readFileSync(path.join(dir, "package.json"))).version;
  for (const w of f.weights) {
    const all = fs.readFileSync(path.join(dir, `${w}.css`), "utf8");
    for (const block of all.split(/(?=\/\* )/)) {
      const name = block.match(/^\/\* ([a-z-]+)-(latin(?:-ext)?)-\d+-normal \*\//);
      if (!name || !SUBSETS.includes(name[2])) continue;
      const file = `${name[1]}-${name[2]}-${w}-normal.woff2`;
      fs.copyFileSync(path.join(dir, "files", file), path.join(out, "fonts", file));
      css += block.replace(/src: [^;]+;/, `src: url(/assets/fonts/${file}) format('woff2');`).trim() + "\n";
      sources.fonts.push({ package: `@fontsource/${f.pkg.replace(/^fontsource-|-\d.*$/g, "")}@${version}`, file, sha256: sha(path.join(out, "fonts", file)) });
    }
  }
  fs.copyFileSync(path.join(dir, "LICENSE"), path.join(out, `LICENSE-${f.family.replace(/ /g, "-")}.txt`));
}
fs.writeFileSync(path.join(out, "fonts.css"), css);
const js = path.join(src, "jspdf-2.5.1", "package");
fs.copyFileSync(path.join(js, "dist", "jspdf.umd.min.js"), path.join(out, "jspdf.umd.min.js"));
fs.copyFileSync(path.join(js, "LICENSE"), path.join(out, "LICENSE-jsPDF.txt"));
sources.jspdf = { package: "jspdf@2.5.1", file: "jspdf.umd.min.js", sha256: sha(path.join(out, "jspdf.umd.min.js")) };
fs.writeFileSync(path.join(out, "SOURCES.json"), JSON.stringify(sources, null, 1) + "\n");
console.log(`${sources.fonts.length} font files, fonts.css, jsPDF 2.5.1, ${FAMILIES.length + 1} licences -> ${out}`);
