// CloudFront Function (viewer request) for an isolated static website. demo-stack.ts fills in
// the three constants. It does exactly two things:
//   1. a request for any other host name (www., the distribution's own *.cloudfront.net name)
//      gets a 301 to the same path on the primary name;
//   2. directory indexes: /page/ is served from /page/index.html, and /page (no extension)
//      gets a 301 to /page/.
// Every redirect is absolute, to https://PRIMARY, so a path such as //other.example or
// /\other.example can never turn into a redirect to another site. Query strings are dropped
// (the website uses none). Anything else passes through unchanged.
var PRIMARY = "__PRIMARY__", REDIRECT_TO_PRIMARY = __REDIRECT__, DIRECTORY_INDEXES = __INDEXES__;
function handler(event) {
  var r = event.request, host = r.headers.host ? r.headers.host.value : "";
  var redirect = function (path) {
    return { statusCode: 301, statusDescription: "Moved Permanently", headers: { location: { value: "https://" + PRIMARY + path } } };
  };
  if (REDIRECT_TO_PRIMARY && host !== PRIMARY) return redirect(r.uri);
  if (DIRECTORY_INDEXES) {
    if (r.uri.endsWith("/")) r.uri += "index.html";
    else if (r.uri.lastIndexOf(".") < r.uri.lastIndexOf("/")) return redirect(r.uri + "/");
  }
  return r;
}
