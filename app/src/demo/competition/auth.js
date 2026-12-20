// Competition demo stand-in for ../../auth.js (a copy of ../auth.js that resets the
// competition store, not the general demo's): always signed in, no
// Cognito. "Sign out" resets the demo back to its sample data.
import { resetDemo } from "./api";   // the competition store (./api.js here), never the general demo's

const SESSION = { idToken: "demo", accessToken: "demo", expiry: Date.now() + 365 * 86400000, email: "demo@example.com", sub: "demo-owner" };

export const getSession = () => SESSION;
export const getIdToken = async () => "demo";
export const currentSub = () => SESSION?.sub ?? null;
export const restoreSession = async () => SESSION;
export function signOut() { resetDemo(); setTimeout(() => location.reload(), 0); }

const noLogin = () => Promise.reject(new Error("The demo has no sign-in"));
export const signIn = noLogin;
export const completeNewPassword = noLogin;
export const forgotPassword = noLogin;
export const confirmForgotPassword = noLogin;
export const signUp = noLogin;
export const confirmSignUp = noLogin;
