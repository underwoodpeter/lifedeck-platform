// node --test cdk/lambda/test_masking.js -- protected values in ordinary
// responses (masking.js, FUTURE_ARCHITECTURE.md §18.17): hardware
// identifiers masked to their last four, authentication secrets masked
// entirely, and restore(): unchanged fields keep their originals, partial
// edits keep the masked parts, explicit replacements are taken, and a masked
// value can never overwrite an original. Synthetic values only.
const test = require("node:test");
const assert = require("node:assert/strict");
const mk = require("./masking");

const THING = { id: "n_1", type: "note", kind: "thing", title: "Synthetic router", body: "Bought 2024. S/N: SYN123456 — MAC aa:bb:cc:dd:ee:ff on the label.",
  fields: { system: "Network & smart home", where: "Main · Office", serial: "C02SYNTH0001", specs: "IMEI 490154203237518, Wi-Fi password: hunter22", model: "RT-1" }, images: ["img/k1.jpg"], recordIds: ["e_x"] };
const ACCESS = { id: "n_2", type: "note", kind: "access", title: "Synthetic gate", body: "Code is 4321; turn left", fields: { where: "Main · Gate", code: "4321", system: "Structure & outside" } };
const HOTEL = { id: "e_h", type: "hotel", title: "Synthetic Inn", wifi_password: "guest2026", confirmationNumber: "ABC123", startDate: "2026-12-20" };
const leaks = (obj, values) => values.filter(v => JSON.stringify(obj).includes(v));

test("ordinary responses: identifiers show their last four, secrets nothing; ids, media and dates untouched", () => {
  const m = mk.maskRecord(THING);
  assert.deepEqual(leaks(m, ["C02SYNTH0001", "SYN123456", "aa:bb:cc:dd:ee:ff", "490154203237518", "hunter22"]), []);
  assert.equal(m.fields.serial, "••••0001");
  assert.match(m.body, /S\/N: ••••3456 — MAC ••••eeff on the label/);
  assert.match(m.fields.specs, /IMEI ••••7518, Wi-Fi password: ••••••$/);
  assert.deepEqual([m.id, m.images, m.recordIds, m.fields.model, m.fields.where], [THING.id, THING.images, THING.recordIds, "RT-1", "Main · Office"]);
  assert.deepEqual(m._masked.map(x => x.path).sort(), ["body", "fields.serial", "fields.specs"]);
  // an access record: everything but where it is, entirely
  const a = mk.maskRecord(ACCESS);
  assert.deepEqual(leaks(a, ["4321", "turn left"]), []);
  assert.deepEqual([a.body, a.fields.code, a.fields.where, a.fields.system, a.title], ["••••••", "••••••", "Main · Gate", "Structure & outside", "Synthetic gate"]);
  // a secret field on any record; a booking reference is not an identifier
  const h = mk.maskRecord(HOTEL);
  assert.deepEqual([h.wifi_password, h.confirmationNumber, h.startDate], ["••••••", "ABC123", "2026-12-20"]);
  assert.deepEqual(mk.maskRecord({ id: "e_1", type: "flight", title: "Synthetic flight" }), { id: "e_1", type: "flight", title: "Synthetic flight" }, "nothing protected, nothing added");
  assert.deepEqual(THING.fields.serial, "C02SYNTH0001", "the stored record object isn't changed");
  // not every long number is an identifier: Luhn and shape decide
  assert.equal(mk.maskText("order 490154203237519").text, "order 490154203237519");
});

test("restore: an unchanged record, or unchanged fields in an edited one, keep every original", () => {
  const sent = mk.maskRecord(THING);
  assert.deepEqual(mk.restore(sent, THING), THING, "saved back untouched: identical to what's stored");
  const edited = { ...sent, title: "Synthetic router (office)", fields: { ...sent.fields, model: "RT-2" } };
  const out = mk.restore(edited, THING);
  assert.deepEqual([out.title, out.fields.model, out.fields.serial, out.body, out.fields.specs], ["Synthetic router (office)", "RT-2", THING.fields.serial, THING.body, THING.fields.specs]);
  assert.ok(!("_masked" in out));
  // partial edit of a text holding masked parts: the edit is kept, the masked parts restored in place
  const partial = { ...sent, body: sent.body.replace("Bought 2024.", "Bought 2024, office.") };
  assert.equal(mk.restore(partial, THING).body, THING.body.replace("Bought 2024.", "Bought 2024, office."));
  const a = mk.maskRecord(ACCESS);
  assert.deepEqual(mk.restore(a, ACCESS), ACCESS, "access records too");
  assert.deepEqual(mk.restore(mk.maskRecord(HOTEL), HOTEL), HOTEL);
});

test("restore: an explicit replacement is taken; a masked value that can't be traced is refused", () => {
  const sent = mk.maskRecord(THING);
  const replaced = mk.restore({ ...sent, fields: { ...sent.fields, serial: "NEWSERIAL9" } }, THING);
  assert.equal(replaced.fields.serial, "NEWSERIAL9");
  assert.equal(mk.restore({ ...sent, fields: { ...sent.fields, serial: "" } }, THING).fields.serial, "", "clearing a value is a change you made");
  // a masked token where the stored value differs (someone changed it meanwhile), or nothing is stored
  assert.throws(() => mk.restore(sent, { ...THING, fields: { ...THING.fields, serial: "OTHER0009" } }), e => e.status === 409 && /fields\.serial/.test(e.message));
  assert.throws(() => mk.restore({ id: "n_new", type: "note", kind: "thing", fields: { serial: "••••0001" } }, null), mk.MaskedWrite, "a new record can't carry a masked value");
  assert.throws(() => mk.restore({ ...sent, body: sent.body + " ••••9999" }, THING), mk.MaskedWrite, "a token that was never there");
  // arrays and nested records
  const acct = { id: "e_a", type: "utility_account", billHistory: [{ id: "b1", notes: "device IMEI 490154203237518" }, { id: "b2", notes: "none" }] };
  const back = mk.restore(mk.maskRecord(acct), acct);
  assert.deepEqual(back, acct);
});

test("reveal: only a protected value, with its kind; nothing else is a reveal", () => {
  assert.deepEqual(mk.revealAt(THING, "fields.serial"), { value: "C02SYNTH0001", kind: "identifier" });
  assert.deepEqual(mk.revealAt(ACCESS, "fields.code"), { value: "4321", kind: "secret" });
  assert.deepEqual(mk.revealAt(HOTEL, "wifi_password"), { value: "guest2026", kind: "secret" });
  assert.equal(mk.revealAt(THING, "fields.model"), null, "an ordinary field isn't revealed through this path");
  assert.equal(mk.revealAt(THING, "fields.nothing"), null);
  assert.equal(mk.revealAt(THING, "id"), null);
});

test("the detector: kinds and counts only, shared by the plan and the exposure assessment", () => {
  assert.deepEqual(mk.identifiersIn("S/N: C02XK1ABC 00:1A:2B:3C:4D:5E 490154203237518 1HGCM82633A004352 89014103211118510720"), { serialLabel: 1, mac: 1, imei: 1, vin: 1, iccid: 1 });
  assert.deepEqual(mk.identifiersIn("door code: 4321"), {}, "a secret isn't an identifier");
});

test("restoreTokens: a model's answer that becomes your record gets your values back; unknown tokens stay masked", () => {
  const m = mk.maskText("S/N: AAA11111 and S/N: BBB22222");
  const answer = `{"a":"${m.found[0].token}","b":"${m.found[1].token}","c":"••••9999"}`;
  assert.equal(mk.restoreTokens(answer, m.found), '{"a":"AAA11111","b":"BBB22222","c":"••••9999"}');
  assert.equal(mk.restoreTokens("nothing masked", m.found), "nothing masked");
});

test("stale edits never restore an outdated value: a changed identifier refuses the stale token; a secret restores only the current one", () => {
  const v1 = { id: "n_s", type: "note", kind: "thing", title: "t", fields: { serial: "AAAA1111", specs: "door code: 1111" } };
  const stale = mk.maskRecord(v1);                                  // what an old tab still holds
  const v2 = { ...v1, fields: { serial: "BBBB2222", specs: "door code: 2222" } };  // changed meanwhile
  assert.throws(() => mk.restore(stale, v2), mk.MaskedWrite, "the stale ••••1111 can't be traced to the current serial");
  const sameLast4 = { ...v1, fields: { ...v1.fields, serial: "CCCC1111" } };
  assert.equal(mk.restore({ ...stale, fields: { ...stale.fields, specs: mk.maskRecord(sameLast4).fields.specs } }, sameLast4).fields.serial, "CCCC1111", "only ever the current value, never the old one");
  const out = mk.restore({ ...mk.maskRecord(v2) }, v2);
  assert.deepEqual(out.fields, v2.fields);
  assert.ok(!JSON.stringify(out).includes("1111"), "nothing of the outdated version comes back");
  // whether a write needs to be conditional on the record being unchanged
  assert.equal(mk.restoredAny(stale, mk.restore(mk.maskRecord(v2), v2)), true);
  assert.equal(mk.restoredAny({ title: "plain" }, { title: "plain" }), false);
});

test("no transfer between records or fields: a token is only ever its own field's own value", () => {
  const x = { id: "n_x", type: "note", kind: "thing", fields: { serial: "XXXX1234", specs: "" } };
  const y = { id: "n_y", type: "note", kind: "thing", fields: { serial: "YYYY5678" } };
  const fromY = mk.maskRecord(y).fields.serial;                    // ••••5678
  assert.throws(() => mk.restore({ ...mk.maskRecord(x), fields: { serial: fromY } }, x), mk.MaskedWrite, "another record's token is refused");
  const mx = mk.maskRecord(x);
  assert.throws(() => mk.restore({ ...mx, fields: { serial: "", specs: mx.fields.serial } }, x), mk.MaskedWrite, "a token moved to another field is refused");
  // an Inbox decision: values only from that email, each once
  const emailA = { email_body_preview: "S/N: AAAA9001 and S/N: AAAA9002" }, emailB = { email_body_preview: "S/N: BBBB9003" };
  const tA = mk.maskText(emailA.email_body_preview).found, tB = mk.maskText(emailB.email_body_preview).found;
  assert.deepEqual(mk.restoreFromSource({ notes: `${tA[0].token} / ${tA[1].token}` }, emailA), { notes: "AAAA9001 / AAAA9002" });
  assert.throws(() => mk.restoreFromSource({ notes: tB[0].token }, emailA), mk.MaskedWrite, "another email's value is never taken");
  assert.throws(() => mk.restoreFromSource({ a: tA[0].token, b: tA[0].token, c: tA[0].token }, emailA), mk.MaskedWrite, "each original at most once");
});
