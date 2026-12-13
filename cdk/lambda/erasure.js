// The erasure ledger and what an erasure has, and has not yet, achieved
// (Phase 3 Stage 3.0b). Pure apart from the sink it is given.
//
// The ledger lives outside every restorable table: in production, the
// backups bucket's erasures/ prefix (versioned; only the account root can
// delete; each entry written only if absent). Restoring any table to an
// earlier checkpoint therefore cannot roll it back. Entries are
// hash-chained, so a missing or altered entry shows.
//
// Two states, never confused:
//   access denied        the data keys are deleted from the live key table,
//                        the content and aliases removed from the live graph,
//                        and every loader refuses the units. Copies of the
//                        keys still exist in point-in-time recovery and in
//                        the key escrow until the window passes, so this is
//                        not yet irreversible.
//   permanently erased   recorded only when the window has passed AND no
//                        escrow object (current or noncurrent version) from
//                        before the denial remains: no copy of the key can
//                        exist, and every copy of the content is ciphertext
//                        under a key that no longer exists anywhere.
const crypto = require("crypto");

const WINDOW_DAYS = 36;      // point-in-time recovery (35) + a day for noncurrent escrow versions to expire
const DAY = 864e5;
const canon = v => Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object"
  ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v ?? null);
const hashOf = e => { const { hash: _h, ...rest } = e; return crypto.createHash("sha256").update(canon(rest)).digest("hex"); };

// sink: { list() -> [entry] (any order), put(name, entry) (refuses an existing name) }
function ledger({ sink, now = () => new Date().toISOString() }) {
  async function entries() {
    const xs = (await sink.list()).sort((a, b) => a.seq - b.seq);
    const problems = [];
    xs.forEach((e, i) => {
      if (e.seq !== i + 1) problems.push(`entry ${i + 1} missing`);
      if (hashOf(e) !== e.hash) problems.push(`entry ${e.seq}: hash mismatch`);
      if ((i ? xs[i - 1].hash : null) !== e.prevHash) problems.push(`entry ${e.seq}: chain broken`);
    });
    return { entries: xs, problems };
  }
  async function append(body) {
    const { entries: xs, problems } = await entries();
    if (problems.length) throw Object.assign(new Error(`the erasure ledger doesn't verify: ${problems.join("; ")}`), { status: 409 });
    const last = xs[xs.length - 1];
    const e = { ...body, seq: (last?.seq || 0) + 1, at: now(), prevHash: last?.hash || null };
    e.hash = hashOf(e);
    await sink.put(`${String(e.seq).padStart(8, "0")}-${e.erasureId || e.kind}.json`, e);
    return e;
  }
  // Everything a loader must refuse: every unit and lookup version ever denied.
  async function refused() {
    const s = new Set();
    for (const e of (await entries()).entries) if (e.kind === "denial") for (const u of e.units) s.add(u);
    return s;
  }
  async function status() {
    const { entries: xs, problems } = await entries();
    const done = new Map(xs.filter(e => e.kind === "completion").map(e => [e.erasureId, e]));
    return { problems, erasures: xs.filter(e => e.kind === "denial").map(e => ({ erasureId: e.erasureId, scope: e.scope, units: e.units.length, deniedAt: e.at,
      state: done.has(e.erasureId) ? "permanently erased" : "access denied", completedAt: done.get(e.erasureId)?.at || null,
      permanentNoEarlierThan: new Date(Date.parse(e.at) + WINDOW_DAYS * DAY).toISOString() })) };
  }
  // escrow: [{ key, lastModified }] every escrow object version that exists.
  async function completeDue({ escrow }) {
    const st = await status();
    const out = [];
    for (const e of st.erasures.filter(x => x.state === "access denied")) {
      if (Date.parse(now()) < Date.parse(e.permanentNoEarlierThan)) continue;
      const older = escrow.filter(o => o.lastModified <= e.deniedAt);
      if (older.length) continue;   // a copy of the key may still exist
      out.push(await append({ kind: "completion", erasureId: e.erasureId, verified: { windowDays: WINDOW_DAYS, escrowObjectsBeforeDenial: 0 } }));
    }
    return out;
  }
  return { entries, append, refused, status, completeDue };
}

// Where an erasure must reach beyond the graph, and how. Only the graph and
// its keys are cryptographic; the rest are operational steps the owner
// authorizes, carried out by their own tools.
function coordinate({ scope, evalCaseIds = [], inboxItemIds = [], archiveTerms = [] }) {
  return [
    { store: "graph content, history and exports", how: "cryptographic: data keys destroyed; ciphertext everywhere else", automated: true },
    { store: "graph aliases and identifier indexes", how: "live index entries deleted; old index entries in exports unlinkable once the lookup key version they used is destroyed", automated: true },
    { store: "graph envelopes (ids, type, dates)", how: "kept as minimum audit, sealed with an erased version", automated: true },
    { store: "derived graph facts and caches", how: "relationships and observations of the units sealed or deleted; caches keyed by unit are dropped", automated: true },
    { store: "evaluation datasets", how: `evalset.erase for ${evalCaseIds.length} case(s) named in the request`, automated: evalCaseIds.length > 0 },
    { store: "Inbox rows and main-table records", how: `owner-reviewed removal of ${inboxItemIds.length} item(s); their long-term exports need a break-glass purge`, automated: false },
    { store: "mail extraction archive", how: `archive_backup.py redact for ${archiveTerms.length} term(s), then a break-glass purge of the archive bucket's earlier versions`, automated: false },
  ].map(s => ({ scope, ...s }));
}

module.exports = { WINDOW_DAYS, ledger, coordinate, hashOf };
