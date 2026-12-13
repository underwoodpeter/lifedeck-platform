// One identity scheme (FUTURE_ARCHITECTURE §2.1): opaque, sortable,
// collision-safe ids with a type prefix, never reused. <prefix>_ + 10
// characters of millisecond time + 16 random characters, Crockford base32
// (26 characters, like a ULID). Rules use rul_; the graph will use ent_,
// rel_, agt_, tsk_ from the same generator.
const crypto = require("crypto");

const B32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID = /^[a-z]{3}_[0-9A-HJKMNP-TV-Z]{26}$/;

function newId(prefix, now = Date.now()) {
  if (!/^[a-z]{3}$/.test(prefix)) throw new Error(`bad id prefix: ${prefix}`);
  let t = "", n = now;
  for (let i = 0; i < 10; i++) { t = B32[n % 32] + t; n = Math.floor(n / 32); }
  // 256 is a multiple of 32, so b % 32 is unbiased.
  let r = "";
  for (const b of crypto.randomBytes(16)) r += B32[b % 32];
  return `${prefix}_${t}${r}`;
}

const isId = (s, prefix) => ID.test(String(s || "")) && (!prefix || String(s).startsWith(`${prefix}_`));

module.exports = { newId, isId };
