// Owner-specific finance rules, from the deployment's private configuration
// (cdk/config.json → finance, passed to the pending and ingest Lambdas as
// FINANCE_RULES). The code holds none: what one owner's charges mean is theirs.
//
// subscriptionCharges: a charge whose merchant name alone can't place it,
// placed by its amount and where it comes from:
//   { fromDomain: "<sender domain>" | vendor: "<merchant name>", amount,
//     provider: "<utility account>", segment: "<line on it>", payment? }
// fromDomain matches the sender's address domain (any time of month);
// vendor matches the merchant on a charge near the 1st. payment: true means
// a payment notice of exactly that amount from that sender is that charge
// (ingest.js turns it into a bill; any other amount stays a payment notice).
const escape = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function parse(json) {
  let cfg = {};
  try { cfg = JSON.parse(json || "{}") || {}; } catch { cfg = {}; }
  const subscriptionCharges = (Array.isArray(cfg.subscriptionCharges) ? cfg.subscriptionCharges : []).flatMap(r => {
    const amount = Number(r?.amount);
    if (!(amount > 0) || !r.provider || (!r.fromDomain && !r.vendor)) return [];
    return [{
      from: r.fromDomain ? new RegExp(`@${escape(String(r.fromDomain).toLowerCase())}$`, "i") : null,
      vendor: r.vendor ? new RegExp(`\\b${escape(r.vendor)}\\b`, "i") : null,
      amount, provider: String(r.provider), segment: String(r.segment || ""), payment: r.payment === true,
    }];
  });
  return { subscriptionCharges };
}

let cached = null;
const rules = () => (cached ||= parse(process.env.FINANCE_RULES));

module.exports = { parse, rules };
