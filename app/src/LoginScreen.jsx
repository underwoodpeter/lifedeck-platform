import { useState } from "react";
import { signIn, completeNewPassword, forgotPassword, confirmForgotPassword, signUp, confirmSignUp } from "./auth";
import { notifySignup } from "./api";

const FONTS = `@import url('https://fonts.googleapis.com/css2?family=Syne:wght@400;600;700;800&family=DM+Mono:wght@300;400;500&display=swap');`;

// Screen: "login" | "signup" | "signup_confirm" | "new_password" | "forgot" | "forgot_confirm"
export default function LoginScreen({ onSignedIn }) {
  const [screen,   setScreen]   = useState("login");
  const [email,    setEmail]    = useState("");
  const [password, setPassword] = useState("");
  const [newPass,  setNewPass]  = useState("");
  const [code,     setCode]     = useState("");
  const [error,    setError]    = useState("");
  const [loading,  setLoading]  = useState(false);
  const [pendingUser, setPendingUser] = useState(null);
  const [pendingAttrs, setPendingAttrs] = useState(null);

  const wrap = async (fn) => {
    setError(""); setLoading(true);
    try { await fn(); } catch (e) { setError(e.message || String(e)); }
    setLoading(false);
  };

  const handleSignIn = () => wrap(async () => {
    const result = await signIn(email, password);
    if (result.requiresNewPassword) {
      setPendingUser(result.user);
      setPendingAttrs(result.userAttrs);
      setScreen("new_password");
    } else {
      onSignedIn(result);
    }
  });

  const handleNewPassword = () => wrap(async () => {
    const result = await completeNewPassword(pendingUser, newPass, pendingAttrs);
    onSignedIn(result);
  });

  const handleForgot = () => wrap(async () => {
    await forgotPassword(email);
    setScreen("forgot_confirm");
  });

  const handleForgotConfirm = () => wrap(async () => {
    await confirmForgotPassword(email, code, newPass);
    setScreen("login");
    setError("");
    setPassword("");
  });

  const handleSignUp = () => wrap(async () => {
    await signUp(email, password);
    setScreen("signup_confirm");
  });

  const handleSignUpConfirm = () => wrap(async () => {
    await confirmSignUp(email, code);
    // Notify owner that someone signed up
    await notifySignup(email);
    // Auto sign in after confirmation
    const result = await signIn(email, password);
    onSignedIn(result);
  });

  const inp = (label, value, onChange, type="text", placeholder="") => (
    <div style={{ display:"flex", flexDirection:"column", gap:5 }}>
      <label style={{ fontSize:10, opacity:.45, fontFamily:"'DM Mono',monospace", textTransform:"uppercase", letterSpacing:".08em" }}>{label}</label>
      <input
        type={type} value={value} placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter" && screen === "login") handleSignIn(); }}
        style={{ background:"rgba(255,255,255,.06)", border:"1px solid rgba(255,255,255,.14)", borderRadius:10, padding:"11px 14px", color:"#f0f0f0", fontFamily:"'DM Mono',monospace", fontSize:14, outline:"none", width:"100%", boxSizing:"border-box" }}
      />
    </div>
  );

  const btn = (label, onClick) => (
    <button onClick={onClick} disabled={loading}
      style={{ width:"100%", background: loading ? "rgba(232,197,71,.5)" : "#E8C547", color:"#0a0a0a", border:"none", borderRadius:10, padding:"13px 0", fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:15, cursor: loading ? "default" : "pointer", marginTop:8, transition:"opacity .2s" }}>
      {loading ? "…" : label}
    </button>
  );

  return (
    <>
      <style>{FONTS}</style>
      <div style={{ minHeight:"100vh", background:"#0c0c10", display:"flex", alignItems:"center", justifyContent:"center", padding:24 }}>
        <div style={{ width:"100%", maxWidth:380 }}>

          {/* Logo */}
          <div style={{ textAlign:"center", marginBottom:40 }}>
            <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:800, fontSize:32, letterSpacing:"-.02em", color:"#f0f0f0" }}>LIFEDECK</div>
            <div style={{ fontSize:11, opacity:.35, fontFamily:"'DM Mono',monospace", marginTop:4, letterSpacing:".08em" }}>YOUR LIFE. ORGANIZED.</div>
          </div>

          <div style={{ background:"rgba(255,255,255,.03)", border:"1px solid rgba(255,255,255,.09)", borderRadius:16, padding:"28px 24px" }}>

            {/* ── SIGN IN ── */}
            {screen === "login" && <>
              <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:700, fontSize:17, marginBottom:20 }}>Sign in</div>
              <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
                {inp("Email", email, setEmail, "email", "you@email.com")}
                {inp("Password", password, setPassword, "password")}
              </div>
              {btn("Sign in", handleSignIn)}
              <button onClick={() => { setScreen("forgot"); setError(""); }}
                style={{ background:"none", border:"none", color:"rgba(255,255,255,.3)", fontFamily:"'DM Mono',monospace", fontSize:11, cursor:"pointer", marginTop:14, display:"block", textAlign:"center", width:"100%" }}>
                Forgot password?
              </button>
              <button onClick={() => { setScreen("signup"); setError(""); }}
                style={{ background:"none", border:"none", color:"rgba(255,255,255,.45)", fontFamily:"'DM Mono',monospace", fontSize:11, cursor:"pointer", marginTop:6, display:"block", textAlign:"center", width:"100%" }}>
                No account? Sign up
              </button>
            </>}

            {/* ── SIGN UP ── */}
            {screen === "signup" && <>
              <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:700, fontSize:17, marginBottom:8 }}>Create account</div>
              <div style={{ fontSize:12, opacity:.45, fontFamily:"'DM Mono',monospace", marginBottom:20 }}>A verification code will be sent to your email.</div>
              <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
                {inp("Email", email, setEmail, "email", "you@email.com")}
                {inp("Password", password, setPassword, "password", "Min 12 chars, upper, lower, digit, symbol")}
              </div>
              {btn("Create account", handleSignUp)}
              <button onClick={() => { setScreen("login"); setError(""); }}
                style={{ background:"none", border:"none", color:"rgba(255,255,255,.3)", fontFamily:"'DM Mono',monospace", fontSize:11, cursor:"pointer", marginTop:14, display:"block", textAlign:"center", width:"100%" }}>
                Already have an account? Sign in
              </button>
            </>}

            {/* ── CONFIRM SIGN UP ── */}
            {screen === "signup_confirm" && <>
              <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:700, fontSize:17, marginBottom:8 }}>Verify your email</div>
              <div style={{ fontSize:12, opacity:.45, fontFamily:"'DM Mono',monospace", marginBottom:20 }}>Enter the 6-digit code sent to {email}.</div>
              {inp("Verification code", code, setCode, "text", "123456")}
              {btn("Verify & sign in", handleSignUpConfirm)}
              <button onClick={() => { setScreen("login"); setError(""); }}
                style={{ background:"none", border:"none", color:"rgba(255,255,255,.3)", fontFamily:"'DM Mono',monospace", fontSize:11, cursor:"pointer", marginTop:14, display:"block", textAlign:"center", width:"100%" }}>
                Back to sign in
              </button>
            </>}

            {/* ── NEW PASSWORD REQUIRED ── */}
            {screen === "new_password" && <>
              <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:700, fontSize:17, marginBottom:8 }}>Set your password</div>
              <div style={{ fontSize:12, opacity:.45, fontFamily:"'DM Mono',monospace", marginBottom:20 }}>First login — choose a permanent password.</div>
              <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
                {inp("New password", newPass, setNewPass, "password", "Min 12 chars, upper, lower, digit, symbol")}
              </div>
              {btn("Set password & sign in", handleNewPassword)}
            </>}

            {/* ── FORGOT PASSWORD ── */}
            {screen === "forgot" && <>
              <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:700, fontSize:17, marginBottom:8 }}>Reset password</div>
              <div style={{ fontSize:12, opacity:.45, fontFamily:"'DM Mono',monospace", marginBottom:20 }}>We'll email you a verification code.</div>
              {inp("Email", email, setEmail, "email")}
              {btn("Send code", handleForgot)}
              <button onClick={() => { setScreen("login"); setError(""); }}
                style={{ background:"none", border:"none", color:"rgba(255,255,255,.3)", fontFamily:"'DM Mono',monospace", fontSize:11, cursor:"pointer", marginTop:14, display:"block", textAlign:"center", width:"100%" }}>
                Back to sign in
              </button>
            </>}

            {/* ── CONFIRM NEW PASSWORD ── */}
            {screen === "forgot_confirm" && <>
              <div style={{ fontFamily:"'Syne',sans-serif", fontWeight:700, fontSize:17, marginBottom:8 }}>Enter code</div>
              <div style={{ fontSize:12, opacity:.45, fontFamily:"'DM Mono',monospace", marginBottom:20 }}>Check your email for the verification code.</div>
              <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
                {inp("Verification code", code, setCode, "text", "123456")}
                {inp("New password", newPass, setNewPass, "password", "Min 12 chars")}
              </div>
              {btn("Reset password", handleForgotConfirm)}
            </>}

            {/* Error */}
            {error && (
              <div style={{ marginTop:14, fontSize:12, color:"#FF9090", fontFamily:"'DM Mono',monospace", background:"rgba(255,107,107,.08)", border:"1px solid rgba(255,107,107,.2)", borderRadius:8, padding:"8px 12px" }}>
                {error}
              </div>
            )}
          </div>

          <div style={{ textAlign:"center", marginTop:20, fontSize:10, opacity:.2, fontFamily:"'DM Mono',monospace" }}>
            Protected by AWS Cognito
          </div>
        </div>
      </div>
    </>
  );
}
