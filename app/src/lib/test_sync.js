// node --test app/src/lib/test_sync.js -- the app's side of record integrity
// (lib/sync.js, FUTURE_ARCHITECTURE.md §18.20) against a server that keeps
// the same rules as records.js: versions taken from /data and sent back,
// one save at a time per record, a lost response retried with the same
// create key, refusals handed to the conflict store and never queued.
import test from "node:test";
import assert from "node:assert/strict";
import { recordSync, isStale } from "./sync.js";

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
// The server: per id a version, a create key, a deletion marker.
function server() {
  const recs = new Map(), deleted = new Set(); let n = 0;
  const fail = (status, code) => Object.assign(new Error(`API ${status}`), { status, code });
  return { recs, deleted, async request(path, method, body) {
    const id = path.split("/")[2].split("?")[0];
    if (method === "DELETE") {
      const v = new URLSearchParams(path.split("?")[1]).get("v");
      if (!v) throw fail(428, "unversioned"); if (!recs.has(id)) throw fail(410, "deleted"); if (recs.get(id).v !== v) throw fail(409, "changed");
      recs.delete(id); deleted.add(id); return { ok: true };
    }
    if (deleted.has(id)) throw fail(410, "deleted");
    const cur = recs.get(id);
    if (body._v) { if (!cur || cur.v !== body._v) throw fail(409, "changed"); }
    else if (body._create) { if (cur) { if (cur.idem === body._create && cur.v === cur.createV) return { ok: true, v: cur.v }; throw fail(409, "exists"); } }
    else throw fail(428, "unversioned");
    const v = `r.${++n}`;
    const { _v, _create, ...data } = body;
    recs.set(id, { data, v, idem: body._create || cur?.idem, createV: body._create ? v : cur?.createV });
    return { ok: true, v };
  } };
}

test("versions come from /data, go back with each save, and are never stored in the records", async () => {
  const srv = server(); srv.recs.set("e_1", { data: { id: "e_1", title: "a" }, v: "r.0" });
  const sent = [];
  const s = recordSync({ storage: memory(), request: (p, m, b) => { sent.push(b); return srv.request(p, m, b); } });
  const d = s.take({ events: [{ id: "e_1", title: "a", _v: "r.0" }], travelers: [] });
  assert.deepEqual(d.events[0], { id: "e_1", title: "a" });
  await s.save("event", "/events", "e_1", { id: "e_1", title: "b" });
  assert.equal(sent[0]._v, "r.0");
  assert.equal(s.version("event", "e_1"), srv.recs.get("e_1").v);
});

test("two saves of one record at once go one after the other, the second from the first's version", async () => {
  const srv = server(); srv.recs.set("e_2", { data: {}, v: "r.0" });
  const s = recordSync({ storage: memory(), request: srv.request });
  s.take({ events: [{ id: "e_2", _v: "r.0" }] });
  await Promise.all([s.save("event", "/events", "e_2", { id: "e_2", t: 1 }), s.save("event", "/events", "e_2", { id: "e_2", t: 2 })]);
  assert.deepEqual(srv.recs.get("e_2").data, { id: "e_2", t: 2 });
});

test("a create whose response is lost is retried with the same key and gets the same record; the key is dropped after", async () => {
  const srv = server(), storage = memory();
  let lose = true;
  const request = async (p, m, b) => { const r = await srv.request(p, m, b); if (lose) { lose = false; throw new Error("network"); } return r; };
  const s = recordSync({ storage, request, uuid: () => "k-1" });
  await assert.rejects(s.save("event", "/events", "e_new", { id: "e_new" }), /network/);
  const created = srv.recs.get("e_new").v;
  const again = await recordSync({ storage, request: srv.request, uuid: () => "k-2" }).save("event", "/events", "e_new", { id: "e_new" });   // after a page reload
  assert.equal(again.v, created);
  assert.equal(JSON.parse(storage.getItem("tripdeck_create_keys_v1") || "{}")["event:e_new"], undefined);
});

test("out of date: handed to the conflict store, never queued; deletes carry their version; a deleted record stays deleted", async () => {
  const srv = server(); srv.recs.set("n_lamp", { data: { id: "n_lamp" }, v: "r.0" });
  const kept = [];
  const s = recordSync({ storage: memory(), request: srv.request, onRefused: async c => kept.push(c) });
  s.take({ events: [{ id: "n_lamp", _v: "r.0" }] });
  const other = recordSync({ storage: memory(), request: srv.request });
  other.take({ events: [{ id: "n_lamp", _v: "r.0" }] });
  await other.remove("event", "/events", "n_lamp");                              // deleted on another device
  await assert.rejects(s.save("event", "/events", "n_lamp", { id: "n_lamp", title: "stale" }), e => e.status === 410);
  assert.deepEqual(kept.map(k => [k.id, k.code, k.op]), [["n_lamp", "deleted", "patchEvent"]]);
  assert.equal(s.wasRefused("patchEvent", "n_lamp"), true, "the caller's catch sees it was refused, so it doesn't queue it");
  assert.equal(s.wasRefused("patchEvent", "n_lamp"), false);
  assert.ok(!srv.recs.has("n_lamp"));
  assert.equal(isStale({ status: 409, code: "masked" }), true, "a masked value that can't be traced: kept, never queued forever");
  assert.equal(isStale({ status: 500 }), false);
});
