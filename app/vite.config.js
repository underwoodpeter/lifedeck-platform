import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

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
  plugins: mode === 'demo' ? [demoSwap, react()] : [react(), precacheList],
  define: {
    global: 'globalThis',
    // The demo never carries a LifeDeck deployment's address or sign-in ids,
    // whatever app/.env holds: nothing in it can reach a real API or user pool.
    ...(mode === 'demo' ? {
      'import.meta.env.VITE_API_URL': '""',
      'import.meta.env.VITE_USER_POOL_ID': '""',
      'import.meta.env.VITE_USER_POOL_CLIENT_ID': '""',
      'import.meta.env.VITE_CITY_STATES': '""',
    } : {}),
  },
  build: mode === 'demo' ? { outDir: 'dist-demo' } : undefined,

}))
