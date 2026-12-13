// Phase 1 step 1f, dry run: what the historical backfill would write to the
// decision journal. Reads two exports made with the AWS CLI (read-only) and
// writes nothing anywhere:
//
//   aws dynamodb scan --table-name <pending table> --output json > pending.json
//   aws dynamodb scan --table-name tripdeck-intel --output json > intel.json
//   node cdk/lambda/backfill.js pending.json intel.json
//
// pending.js is loaded only for its planner (planBackfill); its AWS clients
// are stand-ins that refuse every call.
const fs = require("fs");
const Module = require("module");

const refuse = name => class { constructor() { this.name = name; } };
const client = class { async send() { throw new Error("backfill dry run: no AWS calls"); } };
const fakes = {
  "@aws-sdk/client-dynamodb": new Proxy({ DynamoDBClient: client }, { get: (t, k) => t[k] || refuse(String(k)) }),
  "@aws-sdk/lib-dynamodb": new Proxy({ DynamoDBDocumentClient: { from: () => new client() } }, { get: (t, k) => t[k] || refuse(String(k)) }),
  "@aws-sdk/client-s3": { S3Client: client, GetObjectCommand: refuse("Get"), PutObjectCommand: refuse("Put") },
  "@aws-sdk/client-lambda": { LambdaClient: client, InvokeCommand: refuse("Invoke") },
  "@aws-sdk/s3-request-presigner": { getSignedUrl: async () => { throw new Error("no AWS calls"); } },
  "@aws-sdk/client-bedrock-runtime": { BedrockRuntimeClient: client, ConverseCommand: refuse("Converse") },
};
const load = Module._load;
Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };

const plain = a => a == null ? null : "S" in a ? a.S : "N" in a ? Number(a.N) : "BOOL" in a ? a.BOOL : "SS" in a ? a.SS : a;
const rows = file => JSON.parse(fs.readFileSync(file, "utf8")).Items.map(it => Object.fromEntries(Object.entries(it).map(([k, v]) => [k, plain(v)])));

function main([pendingFile, intelFile]) {
  if (!pendingFile || !intelFile) { console.error("usage: node backfill.js pending.json intel.json"); process.exit(2); }
  const { planBackfill } = require("./pending");
  const items = rows(pendingFile);
  const journal = rows(intelFile);
  const journaled = new Set(journal.filter(r => String(r.SK).startsWith("DECISION#") && r.itemId).map(r => r.itemId));
  const { decisions, skipped } = planBackfill(items, journaled);

  const count = f => decisions.reduce((m, d) => (m[f(d)] = (m[f(d)] || 0) + 1, m), {});
  const ids = decisions.map(d => d.commandId);
  const dates = decisions.map(d => d.decidedAt).filter(Boolean).sort();
  const checks = {
    "no decision attributed to the owner": decisions.every(d => d.actor !== "owner"),
    "none trusted": decisions.every(d => d.trusted === false),
    "every id deterministic and unique": new Set(ids).size === ids.length && ids.every(i => i.startsWith("legacy-")),
    "a second run plans the same ids": JSON.stringify(planBackfill(items, journaled).decisions.map(d => d.commandId)) === JSON.stringify(ids),
    "every decision has a date": decisions.every(d => d.decidedAt),
    "no email body in evidence": decisions.every(d => !("email_body_preview" in d.evidence) && JSON.stringify(d.evidence).length < 1000),
  };
  console.log(JSON.stringify({
    inboxRows: items.length,
    journalDecisionsAlready: journaled.size,
    wouldWrite: decisions.length,
    byOutcomeAndActor: count(d => `${d.outcome} / ${d.actor}`),
    byCategory: count(d => d.category),
    skipped,
    decidedBetween: dates.length ? [dates[0], dates[dates.length - 1]] : null,
    approxBytes: decisions.reduce((n, d) => n + JSON.stringify(d).length, 0),
    checks,
  }, null, 2));
  if (!Object.values(checks).every(Boolean)) process.exit(1);
}

main(process.argv.slice(2));
