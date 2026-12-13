import { Component } from "react";

// Catches a render crash -- above all a lazy tab's code that couldn't load
// because the phone is offline and that tab's file was never saved -- so the
// app shows a message instead of going blank. `full` is the whole-app
// fallback (main.jsx); without it, one tab's area (App.jsx, keyed by tab).
export class OfflineBoundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { console.error("render failed", err); }
  render() {
    if (!this.state.err) return this.props.children;
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    const chunk = /dynamically imported module|Importing a module script failed|Failed to fetch|Load failed|MIME type|preload CSS/i.test(String(this.state.err?.message || this.state.err));
    // Online, a file that won't load is from before the last update.
    const updated = chunk && !offline;
    const msg = updated ? "LifeDeck was just updated -- reload to get the new version."
      : offline || chunk ? "This part of LifeDeck isn't saved on this phone for offline use yet -- open it once while online and it will be."
      : "Something went wrong showing this.";
    return (
      <div style={{ padding: this.props.full ? "40vh 24px 0" : "24px 8px", fontFamily: "'DM Mono',monospace", fontSize: 13, color: "#5b6472", textAlign: "center", minHeight: this.props.full ? "100vh" : undefined, background: this.props.full ? "#eef2ee" : undefined }}>
        <div>{msg}</div>
        <button onClick={() => this.props.full || updated ? location.reload() : this.setState({ err: null })}
          style={{ marginTop: 12, fontFamily: "inherit", fontSize: 12, padding: "6px 14px", borderRadius: 8, border: "1px solid #ccd3cc", background: "#fff", cursor: "pointer" }}>
          {this.props.full || updated ? "Reload" : "Try again"}
        </button>
      </div>
    );
  }
}
