// Thin Cognito auth wrapper using amazon-cognito-identity-js
// npm install amazon-cognito-identity-js
import {
  CognitoUserPool,
  CognitoUser,
  AuthenticationDetails,
  CognitoRefreshToken,
  CognitoUserAttribute,
} from "amazon-cognito-identity-js";

const POOL_ID   = import.meta.env.VITE_USER_POOL_ID;
const CLIENT_ID = import.meta.env.VITE_USER_POOL_CLIENT_ID;

const pool = new CognitoUserPool({ UserPoolId: POOL_ID, ClientId: CLIENT_ID });

// ── Session cache ─────────────────────────────────────────────────────────────
let _session = null; // { idToken, accessToken, expiry, user }

export function getSession() { return _session; }
// The signed-in account's Cognito sub -- offline too, from the last-known
// identity (cleared on sign-out).
export function currentSub() { return _session?.sub || readIdentity()?.sub || null; }

// Last-known identity (email/sub only, never tokens) — lets restoreSession()
// let the user back into their cached data when the 1hr token refresh can't
// reach Cognito because the device is offline, rather than bouncing them to
// the login screen despite a perfectly good local cache being available.
const IDENTITY_KEY = "tripdeck_last_identity";
function saveIdentity(session) {
  try { localStorage.setItem(IDENTITY_KEY, JSON.stringify({ email: session.email, sub: session.sub })); } catch {}
}
function readIdentity() {
  try { return JSON.parse(localStorage.getItem(IDENTITY_KEY) || "null"); } catch { return null; }
}

// Returns a valid idToken, auto-refreshing if within 5 min of expiry
export async function getIdToken() {
  if (!_session) throw new Error("Not signed in");
  const fiveMin = 5 * 60 * 1000;
  if (Date.now() < _session.expiry - fiveMin) return _session.idToken;
  return refreshSession();
}

async function refreshSession() {
  return new Promise((resolve, reject) => {
    const user = pool.getCurrentUser();
    if (!user) { _session = null; reject(new Error("No current user")); return; }

    user.getSession((err, session) => {
      if (err || !session.isValid()) { _session = null; reject(err || new Error("Invalid session")); return; }
      _session = buildSession(session, user);
      resolve(_session.idToken);
    });
  });
}

function buildSession(session, user) {
  const s = {
    idToken:     session.getIdToken().getJwtToken(),
    accessToken: session.getAccessToken().getJwtToken(),
    expiry:      session.getIdToken().getExpiration() * 1000,
    email:       session.getIdToken().payload.email,
    sub:         session.getIdToken().payload.sub,
    user,
  };
  saveIdentity(s);
  return s;
}

// ── Sign in ───────────────────────────────────────────────────────────────────
export function signIn(email, password) {
  return new Promise((resolve, reject) => {
    const user    = new CognitoUser({ Username: email, Pool: pool });
    const details = new AuthenticationDetails({ Username: email, Password: password });

    user.authenticateUser(details, {
      onSuccess(session) {
        _session = buildSession(session, user);
        resolve(_session);
      },
      onFailure(err) { reject(err); },

      // First login after admin-created account — must set a new password
      newPasswordRequired(userAttrs) {
        delete userAttrs.email_verified;
        resolve({ requiresNewPassword: true, user, userAttrs });
      },
    });
  });
}

export function completeNewPassword(user, newPassword, userAttrs) {
  return new Promise((resolve, reject) => {
    user.completeNewPasswordChallenge(newPassword, userAttrs, {
      onSuccess(session) {
        _session = buildSession(session, user);
        resolve(_session);
      },
      onFailure(err) { reject(err); },
    });
  });
}

// ── Restore session on page load ──────────────────────────────────────────────
// How long to wait for Cognito before opening the cached data anyway. A
// captive or shared network (ship/hotel Wi-Fi with one paid device) looks
// online but never answers, which used to leave the app on "loading…" forever.
const RESTORE_TIMEOUT_MS = 6000;

export function restoreSession() {
  return new Promise((resolve) => {
    const user = pool.getCurrentUser();
    if (!user) { resolve(null); return; }

    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    // getSession() refreshes expired (1hr) tokens over the network. When that
    // can't reach Cognito — offline, a captive portal, a network that hangs —
    // fall back to the last-known identity so the app renders from its local
    // cache instead of hanging or bouncing to the login screen. No idToken is
    // set, so real API calls still fail normally (handled by the existing
    // offline/queue paths) until a later restoreSession() succeeds.
    const offlineFallback = () => {
      const identity = readIdentity();
      finish(identity ? { ...identity, offline: true } : null);
    };
    const timer = setTimeout(offlineFallback, RESTORE_TIMEOUT_MS);

    user.getSession((err, session) => {
      clearTimeout(timer);
      if (err || !session?.isValid()) {
        // Only a real rejection (signed out elsewhere, refresh token revoked or
        // expired) goes to the login screen; anything else is the network.
        if (err?.code === "NotAuthorizedException" || err?.code === "UserNotFoundException" || (!err && session && !session.isValid())) {
          _session = null;
          finish(null);
        } else offlineFallback();
        return;
      }
      _session = buildSession(session, user);
      finish(_session);
    });
  });
}

// ── Sign out ──────────────────────────────────────────────────────────────────
export function signOut() {
  const user = pool.getCurrentUser();
  if (user) user.signOut();
  _session = null;
  try { localStorage.removeItem(IDENTITY_KEY); } catch {}
}

// ── Forgot password ───────────────────────────────────────────────────────────
export function forgotPassword(email) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: pool });
    user.forgotPassword({ onSuccess: resolve, onFailure: reject });
  });
}

export function confirmForgotPassword(email, code, newPassword) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: pool });
    user.confirmPassword(code, newPassword, { onSuccess: resolve, onFailure: reject });
  });
}

// ── Sign up ───────────────────────────────────────────────────────────────────
export function signUp(email, password) {
  return new Promise((resolve, reject) => {
    pool.signUp(email, password, [
      new CognitoUserAttribute({ Name: "email", Value: email }),
    ], null, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}

export function confirmSignUp(email, code) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: email, Pool: pool });
    user.confirmRegistration(code, true, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
}
