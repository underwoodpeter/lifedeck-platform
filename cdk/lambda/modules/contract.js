// The internal Module API between LifeDeck Core and its functional modules
// (FUTURE_ARCHITECTURE.md §19a), contract lifedeck.module/1.1: in process,
// no network endpoint. Personal Items is its first pilot.
//
// 1.1 (§18.20, record integrity) adds versions: every record a query returns
// carries an opaque `version`, and a live write goes only through Core's
// versioned writer -- an update or removal names the version it was based
// on, a create its idempotency key; anything else is refused. A 1.0
// implementation still works for reads, but can never write live: it has
// no versions, so its writes couldn't be checked.
//
// A module implements:
//   manifest()                 { id, domain, implementation: "<name>@<semver>",
//                                contract: "lifedeck.module/<major.minor>", capabilities, owns, authoritative }
//   health()                   { status: "ok" | "degraded" | "down", checks, records }
//   query(ctx, name, params)   a read, by a capability "query:<name>"
//   refs(localId)              the permanent reference a local record carries
//   export(ctx)                a portable bundle (records, no protected values)
//   command(ctx, name, params) only with capability "command:<name>"; in shadow
//                              it returns what it would do and must not write;
//                              live, only a 1.1 authoritative implementation,
//                              through ctx.writer (versioned)
//
// The contract version and the implementation version are separate: Core
// accepts any implementation of a contract major it supports; replacing an
// implementation (V1 → V2) never changes the contract. ctx comes from Core:
// { principal, purpose, mode: "live" | "shadow", writer }. A module never
// authorizes itself; in shadow, ctx.writer refuses every write, so a shadow
// command can't have a live side effect even if a module tried.
const CONTRACT = "lifedeck.module/1.1";
const SUPPORTED_MAJORS = [1];
const VERSIONED = Symbol("versionedWriter");
const REQUIRED = ["manifest", "health", "query", "refs", "export"];
const err = (status, message) => Object.assign(new Error(message), { status });

const majorOf = c => Number(String(c).match(/^lifedeck\.module\/(\d+)\.\d+$/)?.[1] ?? NaN);
const minorOf = c => Number(String(c).match(/^lifedeck\.module\/\d+\.(\d+)$/)?.[1] ?? NaN);
const versioned = m => majorOf(m.contract) > 1 || (majorOf(m.contract) === 1 && minorOf(m.contract) >= 1);
function checkManifest(m) {
  const problems = [];
  if (!m || typeof m !== "object") return ["no manifest"];
  if (!/^[a-z][a-z0-9-]+$/.test(m.id || "")) problems.push("id is a short lowercase name");
  if (!/^[a-z][a-z0-9-]+@\d+\.\d+\.\d+$/.test(m.implementation || "")) problems.push("implementation is <name>@<major.minor.patch>");
  if (!SUPPORTED_MAJORS.includes(majorOf(m.contract))) problems.push(`contract ${m.contract} isn't supported (lifedeck.module/${SUPPORTED_MAJORS.join(", ")}.x)`);
  if (!Array.isArray(m.capabilities)) problems.push("capabilities is a list");
  if (typeof m.authoritative !== "boolean") problems.push("authoritative is true or false");
  return problems;
}
// What Core checks before it uses a module.
function check(mod) {
  const missing = REQUIRED.filter(f => typeof mod?.[f] !== "function");
  return missing.length ? missing.map(f => `missing ${f}()`) : checkManifest(mod.manifest());
}

// Core's versioned writer over a record store (records.js, or the graph's
// own versioned writes): create(ref, data, { idem }), update(ref, data,
// { expect }), remove(ref, { expect }). Without an idempotency key or the
// expected version, nothing is written (428).
function writer(target) {
  const need = (v, what) => { if (v == null || v === "") throw err(428, `a module write must name ${what}`); };
  return Object.freeze({
    [VERSIONED]: true,
    create: (ref, data, { idem } = {}) => { need(idem, "its idempotency key"); return target.create(ref, data, { idem }); },
    update: (ref, data, { expect } = {}) => { need(expect, "the version it was based on"); return target.update(ref, data, { expect }); },
    remove: (ref, { expect } = {}) => { need(expect, "the version it was based on"); return target.remove(ref, { expect }); },
    put: () => { throw err(428, "an unversioned put isn't a module write: create or update"); },
  });
}
// Core's context for a call. In shadow every write is refused; live, only
// through a versioned writer.
function context({ principal = { kind: "system", id: "core" }, purpose, mode = "live", writer: w = null } = {}) {
  if (!["live", "shadow"].includes(mode)) throw err(400, "mode is live or shadow");
  if (mode === "live" && w && !w[VERSIONED]) throw err(400, "live writes go through Core's versioned writer");
  const refuse = () => { throw err(409, "shadow: a module can't write"); };
  return Object.freeze({ principal, purpose: purpose || null, mode,
    writer: mode === "shadow" ? Object.freeze({ put: refuse, create: refuse, update: refuse, remove: refuse }) : w });
}
// A query, only for a capability the module declares. A 1.1 module's
// records each carry their version.
async function query(mod, ctx, name, params = {}) {
  const m = mod.manifest();
  if (!m.capabilities.includes(`query:${name}`)) throw err(404, `${m.id} has no query ${name}`);
  const out = await mod.query(ctx, name, params);
  if (versioned(m) && Array.isArray(out) && out.some(r => r && typeof r === "object" && r.ref && (typeof r.version !== "string" || !r.version)))
    throw err(500, `${m.implementation} returned a record without its version`);
  return out;
}
async function command(mod, ctx, name, params = {}) {
  const m = mod.manifest();
  if (!m.capabilities.includes(`command:${name}`) || typeof mod.command !== "function") throw err(404, `${m.id} has no command ${name}`);
  if (ctx.mode === "live" && !m.authoritative) throw err(409, `${m.implementation} isn't the authoritative writer for ${m.domain}`);
  if (ctx.mode === "live" && !versioned(m)) throw err(409, `${m.implementation} implements ${m.contract}: read-only, its writes can't be version-checked (1.1 needed)`);
  if (ctx.mode === "live" && !ctx.writer?.[VERSIONED]) throw err(400, "live writes go through Core's versioned writer");
  return mod.command(ctx, name, params);
}

// One authoritative writer per domain, always.
function registry(mods = []) {
  const by = new Map();
  for (const mod of mods) {
    const problems = check(mod);
    if (problems.length) throw err(400, `${mod?.manifest?.()?.implementation || "a module"}: ${problems.join("; ")}`);
    const m = mod.manifest();
    by.set(m.domain, [...(by.get(m.domain) || []), mod]);
  }
  for (const [domain, list] of by) if (list.filter(x => x.manifest().authoritative).length !== 1) throw err(409, `${domain} needs exactly one authoritative implementation`);
  return {
    authoritative: domain => (by.get(domain) || []).find(x => x.manifest().authoritative) || null,
    shadow: domain => (by.get(domain) || []).filter(x => !x.manifest().authoritative),
    list: () => [...by.values()].flat().map(x => x.manifest()),
  };
}

// Semantic equivalence of two answers to one query: the same records by
// permanent reference, with the same values for the fields that matter.
// { equivalent, onlyIn: { a, b }, differ: [{ ref, fields }] }.
function compare(a, b, { key = "ref", fields = [] } = {}) {
  const ma = new Map(a.map(x => [x[key], x])), mb = new Map(b.map(x => [x[key], x]));
  const onlyA = [...ma.keys()].filter(k => !mb.has(k)), onlyB = [...mb.keys()].filter(k => !ma.has(k));
  const differ = [];
  for (const [k, x] of ma) if (mb.has(k)) { const d = fields.filter(f => JSON.stringify(x[f] ?? null) !== JSON.stringify(mb.get(k)[f] ?? null)); if (d.length) differ.push({ ref: k, fields: d }); }
  return { equivalent: !onlyA.length && !onlyB.length && !differ.length, compared: ma.size, onlyIn: { a: onlyA.length, b: onlyB.length }, differ };
}

// Whether authority may move from one implementation to another: same
// contract major, the candidate passed the contract tests, every shadow
// comparison equivalent, a rollback proven, and your decision (separate).
function cutoverGate({ from, to, contractTests, comparisons = [], rollbackProven }) {
  const a = from.manifest(), b = to.manifest();
  const reasons = [];
  if (a.domain !== b.domain) reasons.push("different domains");
  if (majorOf(a.contract) !== majorOf(b.contract)) reasons.push("different contract majors: needs an adapter");
  if (!versioned(b)) reasons.push(`the candidate implements ${b.contract}: an authoritative writer needs version-checked writes (1.1)`);
  if (contractTests !== true) reasons.push("the candidate hasn't passed the contract tests");
  if (!comparisons.length) reasons.push("no shadow comparison yet");
  if (comparisons.some(c => !c.equivalent)) reasons.push(`${comparisons.filter(c => !c.equivalent).length} shadow comparisons differ`);
  if (rollbackProven !== true) reasons.push("rollback not proven");
  return { ready: !reasons.length, reasons, needs: "your separate decision" };
}

module.exports = { CONTRACT, SUPPORTED_MAJORS, REQUIRED, majorOf, minorOf, versioned, writer, check, context, query, command, registry, compare, cutoverGate };
