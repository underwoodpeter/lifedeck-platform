// node --test cdk/lambda/test_item_questions.js -- the Personal Items plan's
// open questions through the real handler (pending.js): each listed on its
// own with what it's about and a stable id; your answer (or "later") is
// journaled and kept against that question; nothing is imported and
// Inventory isn't touched. Synthetic Inventory only.
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadHandlers } = require("./fakedynamo");
const H = loadHandlers();
const OWNER = { authorizer: { claims: { sub: "owner" } } };
const call = (method, path, body, sub = "owner") => H.pending.handler({ httpMethod: method, path, body: body ? JSON.stringify(body) : null,
  requestContext: { authorizer: { claims: { sub } } } }).then(r => ({ status: r.statusCode, body: JSON.parse(r.body || "null") }));
const note = (id, kind, title, fields = {}) => H.db.t("main").set(`USER#owner|EVENT#${id}`, { PK: { S: "USER#owner" }, SK: { S: `EVENT#${id}` },
  data: H.toAttr({ id, type: "note", kind, title, fields, images: [] }), updatedAt: { S: "2026-12-01T00:00:00.000Z" } });

test("open questions: listed one by one, answered or left for later, journaled; nothing imported, Inventory untouched", async () => {
  note("n_office", "room", "Office");
  note("n_a", "thing", "Synthetic lamp", { where: "Nowhere room" });
  note("n_b", "thing", "Synthetic lamp");
  note("n_c", "thing", "Synthetic heater", { feeds: "Something not in inventory" });
  const before = JSON.stringify([...H.db.t("main").values()]);
  const plan = (await call("GET", "/pending/graph/items/plan")).body;
  assert.equal(plan.imported, false);
  assert.equal(plan.questions.length, plan.counts.conflicts, "every question of the plan is listed");
  const q = plan.questions.find(x => x.kind === "same name");
  assert.deepEqual(q.about.map(a => a.label), ["Synthetic lamp", "Synthetic lamp"]);
  assert.match(q.id, /^q_[0-9a-f]{12}$/);
  assert.ok(plan.groups.some(g => g.id === q.group));
  // An answer needs what you decided; "later" doesn't.
  assert.equal((await call("POST", `/pending/graph/items/question/${q.id}`, { status: "answered" })).status, 400);
  assert.equal((await call("POST", `/pending/graph/items/question/${q.id}`, { status: "answered", note: "two different lamps" })).status, 200);
  const other = plan.questions.find(x => x.id !== q.id);
  assert.equal((await call("POST", `/pending/graph/items/question/${other.id}`, { status: "later" })).status, 200);
  const after = (await call("GET", "/pending/graph/items/plan")).body;
  assert.deepEqual(after.questions.find(x => x.id === q.id).answer.status, "answered");
  assert.equal(after.questions.find(x => x.id === q.id).answer.note, "two different lamps");
  assert.equal(after.questions.find(x => x.id === other.id).answer.status, "later");
  assert.equal(after.questions.length, plan.questions.length, "answering doesn't change the plan");
  const decisions = H.db.items("intel").filter(x => x.action?.S === "item-question");
  assert.equal(decisions.length, 2); assert.ok(decisions.every(d => d.actor.S === "owner"));
  assert.equal(JSON.stringify([...H.db.t("main").values()]), before, "Inventory isn't touched");
  // Reopen; unknown question; not the owner.
  assert.equal((await call("POST", `/pending/graph/items/question/${q.id}`, { status: "open" })).status, 200);
  assert.equal((await call("POST", "/pending/graph/items/question/q_000000000000", { status: "later" })).status, 404);
  assert.equal((await call("POST", `/pending/graph/items/question/${q.id}`, { status: "later" }, "someone-else")).status, 403);
});

test("a question asked twice by the configuration (one device named twice) is one question", () => {
  const ip = require("./itemplan");
  const p = ip.plan({ notes: [], sources: { home: { computers: ["synthetic-mini"], alwaysOn: "synthetic-mini" } } });
  const qs = p.conflicts.filter(c => /synthetic-mini/.test(c.key || ""));
  assert.equal(qs.length, 1); assert.equal(p.counts.conflicts, p.conflicts.length);
});
