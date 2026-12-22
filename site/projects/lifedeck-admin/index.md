---
title: LifeDeck Admin
htmlTitle: LifeDeck Admin: an iPhone and iPad companion · LifeDeck
description: An iPhone and iPad app for signing in to MFA-protected AWS sessions on your own Mac while you travel, with Face ID, Secure Enclave keys and Apple Passwords AutoFill.
version: 1.0.0
status: released
repository: https://github.com/underwoodpeter/lifedeck-admin
license: MIT
summary: Sign in to MFA-protected AWS CLI sessions on your own Mac from an iPhone or iPad, with Face ID and Apple Passwords AutoFill. Credentials never leave the Mac.
---
# LifeDeck Admin

{{byline}}

LifeDeck Admin is a small native app for iPhone and iPad. It signs you in to the MFA-protected AWS command-line sessions on your own Mac while you're away from it, with no SSH and no terminal. Open the app, choose a session, let iOS fill in the verification code from Apple Passwords, and confirm with Face ID. The Mac does the work and reports the real result.

It is a personal administration utility for people who run LifeDeck (or any AWS setup with MFA-protected CLI roles) from their own Mac. It is not a product or a service.

## What it does

- **Sessions.** Each AWS CLI profile you configure is shown with its account and environment, its state as the Mac reports it (active, expired, not signed in, rejected by AWS, or unconfirmed), and its real expiry and time remaining. Each has **Sign in** or **Renew**, and **Sign out**.
- **Release window (optional).** For a LifeDeck deployment, open the production release window for 1 to 12 hours, or close it early. Its state comes from LifeDeck's root-owned publisher.
- **Errors you can act on.** "Can't reach the Mac" (VPN off, Mac asleep) is never shown as an expired session. A failed renewal keeps the session you had.

## Screenshots

These use synthetic accounts and sessions. They were rendered from the app's SwiftUI views. The sign-in screen is assembled from the app's components, because a live text field can't be rendered to an image.

![The dashboard: a production session active for nearly 12 more hours, an expired sandbox session, and the production release window open](/projects/lifedeck-admin/screenshots/dashboard.png) ![Signing in: the verification code filled in from Apple Passwords, and the result with the session's real expiry](/projects/lifedeck-admin/screenshots/sign-in.png)

## Architecture

![Architecture: the iPhone or iPad, with Face ID and Secure Enclave keys, reaches the Mac over a WireGuard VPN. On the Mac, the authentication backend runs as the owner's macOS user alongside the AWS CLI and the AWS guard. The root-owned production publisher is a separate boundary whose status the app only reads. AWS holds the MFA-protected roles and the deployment identity.](/projects/lifedeck-admin/architecture.svg)

- **The phone holds no AWS credentials.** It has no TOTP secrets and no session tokens. It keeps two signing keys in its Secure Enclave, created at pairing and never exported.
- **The VPN.** The phone reaches the Mac over a VPN such as WireGuard. The backend listens only on the Mac's home-network address: no port forwarding, no public endpoint, no cloud relay.
- **The Mac does the AWS work.** It uses the AWS CLI's own MFA prompt and session cache, so credentials stay on the Mac. The backend returns only states, times and messages.
- **The production publisher stays separate.** In a LifeDeck deployment it is root-owned and holds the deployment credential. LifeDeck Admin only reads its status and never touches that credential.

## Security and trust boundaries

**What it protects against:**
- **Other devices on the network.** Every request must be signed by a paired device's Secure Enclave key. Pairing needs a one-time code printed on the Mac: valid for 10 minutes, used once, and invalid after 5 wrong tries.
- **A lost or stolen phone.** The app needs Face ID or the passcode to open, and Face ID again for every sign-in, sign-out and window change. The signing key for those operations is bound to the device's current Face ID enrolment.
- **Recorded or altered requests.** Each signature covers the method, path, time, a single-use nonce and the body. Requests older than 60 seconds, replayed, or changed after signing are refused.
- **A server pretending to be your Mac.** The certificate's SHA-256 is pinned at pairing.
- **Leaked secrets.** Verification codes go only to the AWS CLI's own prompt and are never stored or logged. The audit log records outcomes without secrets.
- **Production and sandbox mixing.** Each session has its own profile and account check. Only the production session can change the release window.

**Limits, stated plainly:**
- **Processes running as your macOS user are inside the trust boundary.**
  - **What can bypass the app:** the backend runs as you, and so its files, its list of paired devices and the AWS CLI's session cache are yours. Any process running as you, a coding agent or other automation included, could enroll its own device key, change the backend, or use a cached session directly.
  - **Face ID can't stop it:** Face ID is enforced on the phone, and the Mac can't tell whether a signed request was confirmed with it.
  - **Not new exposure:** such a process could already use a cached session without the app. What it can't do without you is start a *new* MFA session: that still needs a code.
  - **What to do:** keep automation away from the backend's files and commands. For a hard boundary, run the backend as a separate macOS user.
- **Sign out removes a session from the Mac only.** AWS keeps it valid until it expires.
- **The self-signed certificate is trusted only through its pin,** which arrives in the pairing link. Send the link over a channel you trust.

The [repository's security notes](https://github.com/underwoodpeter/lifedeck-admin/blob/main/SECURITY.md) give the full list.

## Apple Passwords

- **Verification code AutoFill.** The code field is the standard one-time-code field. On an iPhone, iOS offers the verification code stored in the Passwords app, so filling it takes one tap. This was confirmed on a device.
- **Paste as a fallback.** **Paste code** remains available.
- **No authenticator in the app.** It stores no TOTP secrets, duplicates nothing from Passwords and has no access to Passwords. It holds a code only while you're entering it.

## Install and configure

**On the Mac** (macOS, the AWS CLI v2 with MFA-protected profiles, Homebrew `python3`):
1. Copy `backend/config.example.json` and list your AWS CLI profiles and AWS-guard targets. Keep the release-window entries only if you run LifeDeck.
2. Run `backend/install.sh --config <your config.json>`. It creates the certificate and a LaunchAgent, starts the backend and prints a one-time pairing link.

**The app** (Xcode 16 or later, iOS 17 or later):
1. Open `ios/LifeDeckAdmin.xcodeproj`, choose your development team and change the bundle identifier.
2. Run it on your iPhone or iPad from Xcode.
3. With the phone able to reach the Mac (home Wi-Fi or the VPN), paste the pairing link and tap **Pair this device**.

The [repository README](https://github.com/underwoodpeter/lifedeck-admin) has the details and the tests.

## Source and download

- **Source:** [github.com/underwoodpeter/lifedeck-admin](https://github.com/underwoodpeter/lifedeck-admin)
- **Version 1.0.0:** [lifedeck-admin-1.0.0.zip](/projects/lifedeck-admin/downloads/lifedeck-admin-1.0.0.zip), the source archive of tag `v1.0.0`. SHA-256: `58988bb0bd884f2ebec5873f6862571810cccc551109810d80cafa0ec147cde0`

## Licence

MIT. Copyright © 2026 Peter Underwood, Founder and Architect of LifeDeck.
