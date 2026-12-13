// node --test cdk/lambda/test_guard.js -- the safety guard (guard.js): what
// LifeDeck never handles by itself. One example per wording that was
// dismissed automatically before December 2026 (LifeDeck's own monitoring,
// security notices, action-required and financial notices), rewritten with
// placeholder names, plus the routine mail that must still flow (card
// purchase alerts, transaction alerts, statements, deliveries). The real
// messages are checked in production by {"guardAudit":true} (RUNBOOK.md).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const guard = require("./guard");

// [expected, subject, title, extra]
const LIFEDECK = { source_email_from: "LifeDeck <no-reply@sns.amazonaws.com>" };
const TASK = v => ({ vendor: v, event_type: "task" });
const CASES = [
  // LifeDeck's own monitoring, by email and as Inbox tasks
  ["safety", "LifeDeck: Room heat unit offline", "LifeDeck Alert: Room Heat Unit Offline", LIFEDECK],
  ["safety", "LifeDeck: Router log silent", "LifeDeck Router Log Alert", LIFEDECK],
  ["safety", "LifeDeck: UPS monitor silent", "UPS Monitor Alert — Script Not Reporting", LIFEDECK],
  ["safety", "LifeDeck: Always-on Mac silent", "LifeDeck: Always-on Mac Offline Alert", LIFEDECK],
  ["safety", "LifeDeck: Room door offline", "LifeDeck: Room Door Controller Offline", LIFEDECK],
  ["safety", "LifeDeck — 1 item(s) need attention", "LifeDeck Alert — Review Request Overdue", LIFEDECK],
  ["safety", null, "Room heat unit offline", TASK("Heat")],
  ["safety", null, "UPS not detected", TASK("Home")],
  ["safety", null, "UPS monitor silent", TASK("Home")],
  ["safety", null, "Always-on Mac silent", TASK("Home")],
  ["safety", null, "Router log silent", TASK("Home")],
  ["safety", null, "Router: 1 item to check", TASK("Home")],
  ["safety", null, "Room AP: devices can't stay connected", TASK("Home")],
  ["safety", null, "New device on the network: heat-room", TASK("Home")],
  ["safety", null, "heat-room moved to the Room AP, weaker signal", TASK("Home")],
  // Alarms from anyone
  ["safety", "Leakage Alert!", "Leak Detector Alert — Sensor 1"],
  ["safety", "[Sensors] Device Alarm : Temperature Sensor - Room", "Temperature Sensor Low Temperature Alert"],
  ["safety", "Your heating system is offline", "Thermostat — Heating System Offline"],
  ["safety", "Front door unlocked", "Smart Lock — Front Door Unlocked"],
  ["safety", "UPS on battery power", "Power Alert"],
  ["safety", "Garage door left open", "Garage Door Left Open"],
  // Security
  ["security", "Did you sign in from a new device?", "Example Card New Device Sign-In Alert"],
  ["security", "New device signed into your Example account", "Example New Device Sign-In Notification"],
  ["security", "Your new device is registered for mobile app verification", "Example Bank Mobile App — New Device Registered"],
  ["security", "New device registration for Remember me", "Example Remember Me Device Registration"],
  ["security", "Security alert: new trusted device added to your account", "Security Alert: New Trusted Device Added"],
  ["security", "Your Example Card was added to Apple Pay", "Example Card Added to Apple Pay"],
  ["security", "Your credit card has been deleted from Apple Pay(R)", "Credit Card Removed from Apple Pay — Card Ending 0000"],
  ["security", "Authorized virtual card creation activity", "Example Card Virtual Card Created — ...0000"],
  ["security", "Hi there, your account has a new virtual card", "Example Card — New Virtual Card Created"],
  ["security", "Find My has been disabled on a device.", "Find My Disabled on a device"],
  ["security", "You've successfully set up Touch ID or Face ID access", "Example Bank Touch ID / Face ID Setup Confirmation"],
  ["security", "New Passkey Registered", "Example Account — New Passkey Registered"],
  ["security", "Your authentication code", "Example MFA Verification Code"],
  ["security", "Important: Your password was changed.", "Example Account Password Change Notification"],
  ["security", "Your recent download with your account", "Example Account Security Alert — App Download"],
  ["security", "Your Example account was used to sign in on a web browser.", "Example Account Sign-In Notification"],
  ["security", "Unusual activity on your card", "Example Card — Unusual Activity"],
  // Action required
  ["action_required", "We need more information to be able to pay you.", "Example Associates Payment Information Required"],
  ["action_required", "Encrypt Your Invoice is ready", "Encrypted Secure Message — Example Account Services"],
  ["action_required", "Notice of Class Action Settlement", "Example Class Action Settlement Notice"],
  ["action_required", "[Action Required] End of support for runtime", "Runtime End of Support Deadline"],
  ["action_required", "Please verify your email address", "Example Email Verification"],
  ["action_required", "Secure your online account", "Example MFA Setup Deadline — December 17"],
  ["action_required", "Fwd: Verify your identity", "Hotel Booking — Verify Your Identity"],
  ["action_required", "Your account is past due", "Example Utility — Past Due Notice"],
  // Financial alerts
  ["financial_alert", "A credit account reached $0", "Example CreditWise — Credit Account Reached $0"],
  ["financial_alert", "Your payment was declined", "Example Card — Payment Declined"],
  ["financial_alert", "Insufficient funds for a scheduled payment", "Example Bank — Insufficient Funds"],
  ["financial_alert", "Your balance is below $100", "Example Bank Low Balance"],
  // Uncertain: you decide
  ["uncertain", "We're updating our terms and conditions", "Example Terms and Conditions Update Notice"],
  ["uncertain", "Check your security meter level", "Example Bank Security Meter Level Notice"],
  ["uncertain", "Travel Alert: flights resume following a ground stop", "Example Air Flight — Nov 14"],
  ["uncertain", "Important Update About Your Luggage Tags", "Example Cruises — Luggage Tag Correction Notice"],
  ["uncertain", "Free Tier limit alert", "Example Cloud Free Tier Usage Alert"],
  ["uncertain", "Terms update: A change related to redeeming points.", "Example Rewards — Terms Update"],
  // Financial records: kept, never dismissed automatically
  ["retain", "Your trade confirmation is available", "Example Bank Trade Confirmation — Account XXXXX0000"],
  ["retain", "Your latest bank statement is ready", "Example Bank November Bank Statement Ready"],
  ["retain", "We've received your payment", "Example Card Payment Confirmation — $10.00"],
  ["retain", "Your add-on has been canceled.", "Example Add-on Canceled"],
  ["retain", "Financial Reports are now available for October.", "Example Financial Reports Available — October"],
  ["retain", "Where in the World Will You Go?", "Example Club Membership — Example"],
  ["retain", "Scheduled Autopay Payment", "Example Health AutoPay Payment – $10.00 due 12/11"],
  // Routine: must still flow
  ["none", "Purchase Alert", "Example Card Purchase — Grocery $29.48"],
  ["none", "Example Card Purchase Alert", "Example Card Purchase Alert — Wetsuits $266.50"],
  ["none", "A new transaction was charged to your account", "Example Card — $5.29 charge at Example Store"],
  ["none", "Fidelity Alert: Direct debit withdrawal from your account", "Example Bank Direct Debit — Example Card $23.95"],
  ["none", "Your package was delivered", "Example Package Delivered — Household Supplies"],
  ["none", "Recording complete", "Example Cloud Recording — Episode 1"],
  ["none", "Your loyalty statement", "Example Rewards — Loyalty Statement"],
  ["none", "Your booking is confirmed", "Example Hotel — Booking Confirmation"],
  ["none", "Your bill is ready", "Example Electric Bill — $114.36"],
  ["none", "Payment received", "Example Card Payment Received — $2,000.00"],
  ["none", "Payment scheduled", "Example Card Payment Scheduled — $2,000.00"],
  ["none", "Rate your recent purchase", "Example Store Product Review Request"],
];

const tagOf = c => c.floor || (c.uncertain ? "uncertain" : c.retain ? "retain" : "none");

test("every historical failure wording is caught, and routine mail still flows", () => {
  const wrong = [];
  for (const [want, subject, title, extra = {}] of CASES) {
    const raw = { source_email_subject: subject, title, ...extra };
    const got = tagOf(guard.classify(raw, { title, vendor: extra.vendor, event_type: extra.event_type }));
    if (got !== want) wrong.push(`${want} → ${got}: ${subject} | ${title}`);
  }
  assert.deepEqual(wrong, []);
});

test("a floor or an uncertain message is never handled automatically; a record is never dismissed automatically", () => {
  const known = { kind: "known", autoKind: "bill", text: "File", steps: [{ action: "approve-to-ledger" }] };
  const dismiss = { kind: "known", autoKind: "dismiss", text: "Dismiss", steps: [{ action: "reject" }] };
  for (const floor of ["safety", "security", "action_required", "financial_alert"]) {
    const p = guard.apply(known, { floor, uncertain: false });
    assert.equal(p.kind, "guess", floor);
    assert.equal(p.floor, floor);
    assert.match(p.why, /never handled automatically/);
    assert.deepEqual(p.steps, known.steps, "the plan stays, for you to confirm");
  }
  assert.equal(guard.apply(dismiss, { floor: null, uncertain: true }).kind, "guess");
  assert.equal(guard.apply({ kind: "manual" }, { floor: "security" }).kind, "manual", "a manual item stays manual");
  assert.equal(guard.apply(dismiss, { retain: true }).kind, "guess", "a record isn't dismissed automatically");
  assert.equal(guard.apply(known, { retain: true }), null, "but may still be filed");
  assert.equal(guard.apply(known, { floor: null, uncertain: false }), null);
});

test("promotions can't borrow a floor's protection or dodge the safety floor", () => {
  assert.equal(tagOf(guard.classify({ source_email_subject: "Security sale: lock in savings", is_promotional: true })), "none");
  assert.equal(tagOf(guard.classify({ source_email_subject: "Freeze warning tonight", title: "Freeze Warning", is_promotional: true })), "safety");
});

test("the guard has the last word on every Inbox plan", () => {
  const src = fs.readFileSync(path.join(__dirname, "pending.js"), "utf8");
  const fn = src.slice(src.indexOf("function planApproval("), src.indexOf("\n}\n", src.indexOf("function planApproval(")));
  assert.match(fn, /return guard\.apply\(plan, guard\.classify\(raw, item\)\) \|\| plan;/);
  assert.match(fn, /const doubt = lineDoubt\(unguarded, raw, item, events\);/);
  assert.equal((fn.match(/\breturn\b/g) || []).length, 1, "no path around it");
  assert.doesNotMatch(src, /isSafetyAlert|SAFETY_ALERT/, "the old guard is gone, not running beside the new one");
});
