// Demo stand-in for ../auth.js: always signed in as the sample owner, no
// Cognito. "Sign out" resets the demo back to its sample data.
import { resetDemo } from "./api";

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
