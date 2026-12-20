// The website's CloudFront Function (cdk/lib/site-viewer-request.js): only the canonical-domain
// redirect and directory indexes, and never a redirect to another site.
//   node --test site/test_viewer_request.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../cdk/lib/site-viewer-request.js", import.meta.url), "utf8");
const load = (redirect = true, indexes = true) => new Function(source.replace("__PRIMARY__", "example.org")
  .replace("__REDIRECT__", String(redirect)).replace("__INDEXES__", String(indexes)) + "\nreturn handler;")();
const handler = load();
const run = (uri, host = "example.org", h = handler) => h({ request: { uri, method: "GET", querystring: {}, headers: host === null ? {} : { host: { value: host } } } });
const location = x => x.headers?.location?.value;

test("other host names redirect to the same path on the primary name", () => {
  for (const host of ["www.example.org", "distribution-default-name.example.invalid", "evil.example", "", null]) {
    const x = run("/principles/", host);
    assert.equal(x.statusCode, 301, String(host));
    assert.equal(location(x), "https://example.org/principles/");
  }
});

test("directory indexes on the primary name", () => {
  assert.equal(run("/").uri, "/index.html");
  assert.equal(run("/principles/").uri, "/principles/index.html");
  assert.equal(location(run("/principles")), "https://example.org/principles/");
  assert.equal(run("/style.css").uri, "/style.css");
  assert.equal(run("/showcases/openclaw/index.html").uri, "/showcases/openclaw/index.html");
});

test("no path can redirect to another site", () => {
  for (const uri of ["//evil", "//evil.example", "///evil", "/\\evil", "/\\/evil", "//evil%2Eexample", "/%2F%2Fevil", "//evil:443", "//user@evil", "/.%2E/evil"]) {
    for (const host of ["example.org", "www.example.org"]) {
      const x = run(uri, host);
      if (x.statusCode === undefined) { assert.equal(x.uri.startsWith(uri), true); continue; }   // passed to the origin, unchanged
      assert.equal(x.statusCode, 301);
      const to = new URL(location(x));
      assert.equal(to.protocol, "https:", uri);
      assert.equal(to.host, "example.org", `${uri} via ${host} -> ${location(x)}`);
      assert.ok(location(x).startsWith("https://example.org/"), uri);
    }
  }
});

test("nothing but these two behaviours: no other status, header or rewrite", () => {
  for (const uri of ["/", "/a", "/a/", "/a.b", "/a/b.c/d", "/404.html"]) for (const host of ["example.org", "www.example.org"]) {
    const x = run(uri, host);
    if (x.statusCode !== undefined) { assert.equal(x.statusCode, 301); assert.deepEqual(Object.keys(x.headers), ["location"]); }
    else assert.ok(x.uri === uri || x.uri === uri + "index.html", `${uri} -> ${x.uri}`);
  }
});

test("each behaviour is off unless asked for", () => {
  const indexesOnly = load(false, true), redirectOnly = load(true, false);
  assert.equal(run("/a/", "www.example.org", indexesOnly).uri, "/a/index.html");
  assert.equal(run("/a", "example.org", redirectOnly).uri, "/a");
});
