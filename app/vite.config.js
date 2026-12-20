import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import { createHash } from 'node:crypto'

// `vite build --mode demo` builds the public demo: the same app, with api.js
// and auth.js swapped for src/demo/ versions that run on sample data in the
// browser (no Cognito, no API). Output goes to dist-demo/.
const DEMO_SWAPS = { './api': 'src/demo/api.js', './auth': 'src/demo/auth.js', '../api': 'src/demo/api.js', '../auth': 'src/demo/auth.js' }
const demoSwap = {
  name: 'lifedeck-demo-swap',
  enforce: 'pre',
  resolveId(source, importer) {
    if (!DEMO_SWAPS[source] || !importer || importer.includes('/src/demo/')) return null
    return fileURLToPath(new URL(DEMO_SWAPS[source], import.meta.url))
  },
  // Title + link-preview text for when the demo URL is shared.
  transformIndexHtml(html) {
    const desc = 'A personal AI life organizer: trips, bills, documents and an approval inbox, running in your own AWS account. Sample data.'
    return html.replace(/<title>[^<]*<\/title>/, `<title>LifeDeck · Demo</title>
    <meta name="description" content="${desc}">
    <meta property="og:title" content="LifeDeck · Demo">
    <meta property="og:description" content="${desc}">`)
  },
}

// `vite build --mode competition` builds the OpenClaw Challenge demo the same way, from
// src/demo/competition/ (the recovered competition household, storage keys of its own).
// Output goes to dist-competition/. The general demo (--mode demo) is unchanged.
const COMPETITION_SWAPS = { './api': 'src/demo/competition/api.js', './auth': 'src/demo/competition/auth.js', '../api': 'src/demo/competition/api.js', '../auth': 'src/demo/competition/auth.js' }
const competitionSwap = {
  name: 'lifedeck-competition-swap',
  enforce: 'pre',
  resolveId(source, importer) {
    if (!COMPETITION_SWAPS[source] || !importer || importer.includes('/src/demo/')) return null
    return fileURLToPath(new URL(COMPETITION_SWAPS[source], import.meta.url))
  },
  // The findings panel opens records with the app's own navigation: this build adds
  // one listener to App.jsx (the search jump to the record's day, then the record).
  // App.jsx itself is unchanged, so no other build contains it.
  transform(code, id) {
    // Nothing third-party: the fonts and jsPDF the shared app loads from Google Fonts
    // and cdnjs are served from this site (src/demo/competition/vendor/, licences included).
    const rewrite = (pattern, to) => {
      if (!pattern.test(code)) throw new Error(`competition demo: no third-party URL to rewrite in ${id}`)
      return code.replace(pattern, to)
    }
    if (id.endsWith('/src/lib/theme.js') || id.endsWith('/src/LoginScreen.jsx'))
      return rewrite(/@import url\('https:\/\/fonts\.googleapis\.com\/css2\?[^']*'\);/g, "@import url('/assets/fonts.css');")
    if (id.endsWith('/src/lib/pdf.js'))
      return rewrite(/https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/jspdf\/2\.5\.1\/jspdf\.umd\.min\.js/g, '/assets/vendor/jspdf.umd.min.js')
    if (!id.endsWith('/src/App.jsx')) return null
    const anchor = 'const openFlag=(obj,m)=>{setEditing(obj);setFocusField(m.field);};'
    if (!code.includes(anchor)) throw new Error('competition demo: App.jsx navigation anchor not found')
    return code.replace(anchor, `${anchor}
  useEffect(()=>{
    const onOpen=e=>{
      const {tab:t,id}=e.detail||{}; const ev=id&&data?.events?.find(x=>x.id===id);
      if(ev&&t==="dashboard") handleSearchJump(ev); else if(t) setTab(t);
      if(ev) openEdit(ev);
    };
    window.addEventListener("lifedeck-demo:open",onOpen);
    return ()=>window.removeEventListener("lifedeck-demo:open",onOpen);
  });`)
  },
  generateBundle() {
    const vendor = fileURLToPath(new URL('src/demo/competition/vendor/', import.meta.url))
    const emit = (fileName, file) => this.emitFile({ type: 'asset', fileName, source: fs.readFileSync(path.join(vendor, file)) })
    emit('assets/fonts.css', 'fonts.css')
    for (const f of fs.readdirSync(path.join(vendor, 'fonts'))) emit(`assets/fonts/${f}`, `fonts/${f}`)
    // jsPDF isn't committed: tools/competition-demo/fetch-jspdf.sh puts the pinned file in place.
    const want = JSON.parse(fs.readFileSync(path.join(vendor, 'SOURCES.json'), 'utf8')).jspdf.sha256
    const jspdf = path.join(vendor, 'jspdf.umd.min.js')
    if (!fs.existsSync(jspdf)) throw new Error('competition demo: jsPDF missing; run tools/competition-demo/fetch-jspdf.sh')
    if (createHash('sha256').update(fs.readFileSync(jspdf)).digest('hex') !== want) throw new Error('competition demo: jsPDF is not the pinned file')
    emit('assets/vendor/jspdf.umd.min.js', 'jspdf.umd.min.js')
    for (const f of fs.readdirSync(vendor).filter(f => f.startsWith('LICENSE-') || f === 'SOURCES.json')) emit(`assets/licenses/${f}`, f)
  },
  transformIndexHtml(html) {
    const desc = 'The synthetic household from the OpenClaw Challenge video, in LifeDeck\'s real interface. Browser only: no sign-in, backend or AI call.'
    return html.replace(/<title>[^<]*<\/title>/, `<title>LifeDeck · OpenClaw Challenge Demo</title>
    <meta name="description" content="${desc}">
    <meta property="og:title" content="LifeDeck · OpenClaw Challenge Demo">
    <meta property="og:description" content="${desc}">`)
  },
}
// The commit the competition page was built from (shown in its banner), and whether
// the checkout had changes: dirty builds say so.
const competitionBuild = () => {
  try {
    const rev = execSync('git rev-parse --short=12 HEAD', { encoding: 'utf8' }).trim()
    return execSync('git status --porcelain', { encoding: 'utf8' }).trim() ? `${rev}-dirty` : rev
  } catch { return 'unknown' }
}

// precache.json: every file the build wrote (the lazy tabs' chunks too), so
// the service worker (public/sw.js) can save the whole app for offline use,
// not just the files this phone happened to load since the last deploy.
const precacheList = {
  name: 'lifedeck-precache-list',
  generateBundle(_, bundle) {
    const files = ['/', ...Object.keys(bundle).map(f => `/${f}`)]
    this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) })
  },
}

// A deployment's private settings can live outside the checkout:
// $LIFEDECK_CONFIG_DIR/app/.env (tools/deploy); otherwise app/.env as usual.
const envDir = process.env.LIFEDECK_CONFIG_DIR ? path.join(path.resolve(process.env.LIFEDECK_CONFIG_DIR), 'app') : undefined

export default defineConfig(({ mode }) => ({
  envDir,
  plugins: mode === 'demo' ? [demoSwap, react()] : mode === 'competition' ? [competitionSwap, react()] : [react(), precacheList],
  define: {
    global: 'globalThis',
    // The demo never carries a LifeDeck deployment's address or sign-in ids,
    // whatever app/.env holds: nothing in it can reach a real API or user pool.
    ...(mode === 'demo' || mode === 'competition' ? {
      'import.meta.env.VITE_API_URL': '""',
      'import.meta.env.VITE_USER_POOL_ID': '""',
      'import.meta.env.VITE_USER_POOL_CLIENT_ID': '""',
      'import.meta.env.VITE_CITY_STATES': '""',
    } : {}),
    ...(mode === 'competition' ? { 'import.meta.env.VITE_COMPETITION_BUILD': JSON.stringify(competitionBuild()) } : {}),
  },
  build: mode === 'demo' ? { outDir: 'dist-demo' } : mode === 'competition' ? { outDir: 'dist-competition' } : undefined,

}))
