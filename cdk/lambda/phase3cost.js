// A lightweight monthly estimate of Phase 3's costs, beside the tagged
// budget (lifedeck-phase-3, $15): what the tag covers (the graph table's
// storage, recovery and requests) and what it can't (exports and their
// storage, Bedrock evaluation runs, Lambda time). Pure; pending.js feeds it
// counts it can read. Prices are approximate on-demand us-east-1 list prices,
// kept here so the estimate says what it assumed.
const PRICES = {
  writeUnitPerMillion: 0.625, readUnitPerMillion: 0.125, storageGbMonth: 0.25, pitrGbMonth: 0.20,
  exportGb: 0.10, s3GbMonth: 0.023, lambdaPerMillionInvocations: 0.20,
};
const GB = 1024 ** 3;
const INDEXES = 3;            // each graph write is also written to every index it carries
const EXPORTS_PER_MONTH = 4.35;
// Evaluation tasks that belong to Phase 3 (graph queries, Context API).
const PHASE3_TASKS = /^(graph|context)/;

// in: { tableBytes, writesThisMonth, readsThisMonth (estimate), evalRuns: [{ task, estimate, startedAt }],
//       directInvokes, month: "YYYY-MM" }
function estimate({ tableBytes = 0, writesThisMonth = 0, readsThisMonth = 0, evalRuns = [], directInvokes = 0, month }) {
  const r = n => Math.round(n * 10000) / 10000;
  const gb = tableBytes / GB;
  const tagged = {
    storage: r(gb * PRICES.storageGbMonth),
    pointInTimeRecovery: r(gb * PRICES.pitrGbMonth),
    writes: r(writesThisMonth * (1 + INDEXES) * PRICES.writeUnitPerMillion / 1e6),
    reads: r(readsThisMonth * PRICES.readUnitPerMillion / 1e6),
  };
  const evals = evalRuns.filter(x => PHASE3_TASKS.test(x.task || "") && String(x.startedAt || "").startsWith(month));
  const untagged = {
    exports: r(gb * EXPORTS_PER_MONTH * PRICES.exportGb),
    exportStorage: r(gb * EXPORTS_PER_MONTH * PRICES.s3GbMonth),
    bedrockEvaluation: r(evals.reduce((n, x) => n + (Number(x.estimate) || 0), 0)),
    lambda: r(directInvokes * PRICES.lambdaPerMillionInvocations / 1e6),
  };
  const sum = o => r(Object.values(o).reduce((n, x) => n + x, 0));
  return { month, tagged: { ...tagged, total: sum(tagged), budget: 15, note: "measured by the lifedeck-phase-3 budget once the cost allocation tag is active" },
    untagged: { ...untagged, total: sum(untagged), evaluationRuns: evals.length, note: "not in the budget: Bedrock calls, backup exports and Lambda aren't tagged" },
    total: r(sum(tagged) + sum(untagged)), prices: PRICES, approximate: true };
}

module.exports = { PRICES, PHASE3_TASKS, estimate };
