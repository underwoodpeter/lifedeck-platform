import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { OfflineBoundary } from './components/OfflineBoundary.jsx'

// Offline app shell -- see public/sw.js for why. Registered after load so
// it never delays first paint. Not in the demo build (no offline use there).
if (import.meta.env.MODE !== 'demo' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {})
  })
}

// A deploy removes the last build's files, so a page opened before it can't
// load a tab it hadn't opened yet (the site answers with index.html). Reload
// once to pick up the new build; if it happens again within a minute, let
// the error show (OfflineBoundary) instead of looping.
window.addEventListener('vite:preloadError', e => {
  if (!navigator.onLine) return
  try {
    const last = Number(sessionStorage.getItem('ld_reloaded_at') || 0)
    if (Date.now() - last < 60e3) return
    sessionStorage.setItem('ld_reloaded_at', String(Date.now()))
  } catch { return }
  e.preventDefault()
  location.reload()
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <OfflineBoundary full>
      <App />
    </OfflineBoundary>
  </StrictMode>,
)
