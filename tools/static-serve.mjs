// A local stand-in for an isolated site's CloudFront distribution, for acceptance tests:
// serves <dir> with the response-headers policy and the request rules of a synthesized
// template (so the tests run under the exact CSP and headers that would be deployed).
//   node tools/static-serve.mjs <dir> <port> <stack template.json>
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const [dir, port, templateFile] = process.argv.slice(2);
const tpl = JSON.parse(fs.readFileSync(templateFile, "utf8"));
const res = Object.values(tpl.Resources);
const policy = res.find(r => r.Type === "AWS::CloudFront::ResponseHeadersPolicy").Properties.ResponseHeadersPolicyConfig;
const dist = res.find(r => r.Type === "AWS::CloudFront::Distribution").Properties.DistributionConfig;
const sec = policy.SecurityHeadersConfig;
const headers = {
  "Content-Security-Policy": sec.ContentSecurityPolicy.ContentSecurityPolicy,
  "Strict-Transport-Security": `max-age=${sec.StrictTransportSecurity.AccessControlMaxAgeSec}${sec.StrictTransportSecurity.IncludeSubdomains ? "; includeSubDomains" : ""}`,
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": sec.FrameOptions.FrameOption,
  "Referrer-Policy": sec.ReferrerPolicy.ReferrerPolicy,
  ...Object.fromEntries((policy.CustomHeadersConfig?.Items || []).map(h => [h.Header, h.Value])),
};
// OMIT_HEADERS=<name,...> leaves headers out, to isolate a test tool's own limitation.
for (const h of (process.env.OMIT_HEADERS || "").split(",").filter(Boolean)) delete headers[h];
const spa = (dist.CustomErrorResponses || []).some(e => e.ResponseCode === 200);
// The template's own CloudFront Function, run as CloudFront would run it on each request.
const fnCode = res.find(r => r.Type === "AWS::CloudFront::Function")?.Properties.FunctionCode;
const viewerRequest = fnCode ? new Function(fnCode + "\nreturn handler;")() : null;
const primary = (dist.Aliases || [])[0];
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".woff2": "font/woff2",
  ".txt": "text/plain", ".xml": "application/xml", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };
// HSTS only to the tests' own header checks: over plain local HTTP, WebKit and Firefox would
// otherwise upgrade every later navigation to HTTPS, which this server doesn't serve.
let hsts = false;
const send = (r, code, file) => { const h = { ...headers }; if (!hsts) delete h["Strict-Transport-Security"];
  r.writeHead(code, { ...h, "Content-Type": types[path.extname(file)] || "application/octet-stream" }); r.end(fs.readFileSync(file)); };

http.createServer((req, r) => {
  hsts = req.headers["x-expect-hsts"] === "1";
  let uri = req.url.split("?")[0];                         // the raw path, as CloudFront passes it (//x is a path, not a host)
  if (viewerRequest) {
    // Requests arrive as the primary name unless a test asks for another (x-test-host).
    const x = viewerRequest({ request: { uri, method: req.method, querystring: {}, headers: { host: { value: req.headers["x-test-host"] || primary } } } });
    if (x.statusCode) {
      // Locally, a redirect to https://<primary>/... is followed on this server; the
      // function's real Location is kept for the tests in X-Function-Location.
      const to = x.headers.location.value, local = to.startsWith(`https://${primary}/`) ? to.slice(`https://${primary}`.length) : to;
      r.writeHead(x.statusCode, { "X-Content-Type-Options": "nosniff", Location: local, "X-Function-Location": to }); return r.end();
    }
    uri = x.uri;
  } else if (uri === "/") uri = "/index.html";
  uri = decodeURIComponent(uri);
  const file = path.resolve(dir, "." + path.normalize(uri));
  if (file.startsWith(path.resolve(dir)) && fs.existsSync(file) && fs.statSync(file).isFile()) return send(r, 200, file);
  return spa ? send(r, 200, path.join(dir, "index.html")) : send(r, 404, path.join(dir, "404.html"));
}).listen(Number(port), "127.0.0.1", () => console.log(`serving ${dir} on http://127.0.0.1:${port}/ (${spa ? "app" : "website"}, CSP: ${headers["Content-Security-Policy"]})`));
