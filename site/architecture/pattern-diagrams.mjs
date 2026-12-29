// Architectural pattern diagrams (website 0.1.15): rendered by diagrams.mjs's renderSVG like the others.
// The top layer is the proposed pattern itself (concepts: "context", no implementation status); the
// lower layer is LifeDeck Admin's reference implementation, each part with its status in words.

const W = 960;

const humanAuthorization = {
  id: "pattern-human-authorization", width: W, height: 690,
  title: "Human authorization of AI agents",
  desc: "The proposed architectural pattern, and how far the reference implementation goes today. The pattern separates three responsibilities. Intelligence: an AI agent determines what operation is needed and requests it. Authorization: a human, or an explicitly delegated policy, decides whether that exact operation is permitted, and the authorization is bound to the operation, the target system and execution identity, the context, the scope and duration, and a unique request identifier. Execution: a controlled execution boundary independently verifies the authorization before performing the operation, and a material change needs renewed authorization. Accountability spans all three: requests, authorization decisions, execution attempts and outcomes are recorded, including rejected requests, expired approvals and failed executions. The target invariant: no authorized execution path may bypass independent authorization, and material changes to an approved operation require renewed authorization. This is a target of the architecture, not something the experimental implementation below guarantees. The lower part shows LifeDeck Admin's Remote Operations, in development with its source not yet public. Its experimental first phase has agent requests, approvals signed on the owner's phone after Face ID and bound to the exact operation, and unprivileged execution on the agent's own computer, where approval is consent and visibility rather than an enforced boundary, because the agent runs as the same user; its audit log is evidence, not proof, for the same reason. Independently enforced execution of explicitly registered privileged operations is planned.",
  groups: [
    { x: 20, y: 40, w: 920, h: 300, label: "The pattern (proposed reference architecture)" },
    { x: 20, y: 360, w: 920, h: 250, label: "LifeDeck Admin Remote Operations: in development; source not yet public" },
  ],
  boxes: [
    { id: "intel", x: 40, y: 80, w: 260, h: 110, label: "Intelligence", lines: ["the AI agent determines", "what operation is needed"], status: "context" },
    { id: "auth", x: 350, y: 80, w: 260, h: 110, label: "Authorization", lines: ["a human or delegated policy", "permits this exact operation"], status: "context" },
    { id: "exec", x: 660, y: 80, w: 260, h: 110, label: "Execution", lines: ["a controlled boundary verifies", "the authorization, then acts"], status: "context" },
    { id: "acct", x: 40, y: 240, w: 880, h: 80, label: "Accountability, across all three", lines: ["requests, authorization decisions, execution attempts and outcomes are recorded,", "including rejected requests, expired approvals and failed executions"], status: "context" },
    { id: "req", x: 40, y: 400, w: 260, h: 100, label: "Agent request", lines: ["exact command, reason,", "working directory, expiry"], status: "experimental" },
    { id: "appr", x: 350, y: 400, w: 260, h: 100, label: "Signed approval", lines: ["on the owner's phone, Face ID;", "bound to the exact operation"], status: "experimental" },
    { id: "run", x: 660, y: 400, w: 260, h: 100, label: "Unprivileged execution", lines: ["consent and visibility, not", "an enforced boundary"], status: "experimental" },
    { id: "priv", x: 660, y: 520, w: 260, h: 80, label: "Enforced privileged execution", lines: ["registered operations only"], status: "planned" },
    { id: "audit", x: 40, y: 520, w: 570, h: 80, label: "Audit log", lines: ["evidence, not proof: same user as the agent"], status: "experimental" },
  ],
  arrows: [
    { from: [300, 135], to: [350, 135], label: "request", labelAt: [325, 125] },
    { from: [610, 135], to: [660, 135], label: "bound", labelAt: [635, 125] },
    { from: [170, 190], to: [170, 240] }, { from: [480, 190], to: [480, 240] }, { from: [790, 190], to: [790, 240] },
    { from: [300, 450], to: [350, 450] }, { from: [610, 450], to: [660, 450] },
  ],
  notes: [{ x: 480, y: 634, text: "Target invariant: no authorized execution path may bypass independent authorization.", anchor: "middle" },
    { x: 480, y: 652, text: "Material changes to an approved operation require renewed authorization.", anchor: "middle" }],
};

// Contextual Reconciliation (website 0.1.17): conceptual, so every part is "context" and has no status.
const reconciliation = {
  id: "pattern-reconciliation", width: W, height: 580,
  title: "Contextual reconciliation",
  desc: "A conceptual illustration of contextual reconciliation. Four kinds of evidence, a statement, a receipt, a booking and the owner's explanation, are each kept as they arrived, together with the relationships between them. They resolve to one reconciled economic event. Spending, cash flow and the balance sheet are separate views, each derived from that event and never from the documents directly. The owner reviews the views, and a correction changes the relationships, not the original evidence.",
  groups: [],
  boxes: [
    { id: "stmt", x: 20, y: 40, w: 215, h: 70, label: "Statement", lines: ["what was paid"], status: "context" },
    { id: "rcpt", x: 255, y: 40, w: 215, h: 70, label: "Receipt", lines: ["what was bought"], status: "context" },
    { id: "book", x: 490, y: 40, w: 215, h: 70, label: "Booking", lines: ["what was agreed"], status: "context" },
    { id: "own", x: 725, y: 40, w: 215, h: 70, label: "Owner's explanation", lines: ["why, and for whom"], status: "context" },
    { id: "evid", x: 20, y: 150, w: 920, h: 70, label: "Evidence and relationships", lines: ["every source kept; links proposed, confirmed or unresolved"], status: "context" },
    { id: "event", x: 255, y: 260, w: 450, h: 70, label: "One reconciled economic event", lines: ["counted once"], status: "context" },
    { id: "spend", x: 20, y: 370, w: 290, h: 70, label: "Spending", lines: ["the owner's own cost"], status: "context" },
    { id: "cash", x: 335, y: 370, w: 290, h: 70, label: "Cash flow", lines: ["money needed, and when"], status: "context" },
    { id: "bal", x: 650, y: 370, w: 290, h: 70, label: "Balance sheet", lines: ["assets and liabilities"], status: "context" },
    { id: "review", x: 20, y: 480, w: 920, h: 60, label: "Owner review", lines: ["corrections change relationships, never the original evidence"], status: "context" },
  ],
  arrows: [
    { from: [127, 110], to: [127, 150] }, { from: [362, 110], to: [362, 150] }, { from: [597, 110], to: [597, 150] }, { from: [832, 110], to: [832, 150] },
    { from: [480, 220], to: [480, 260] },
    { from: [330, 330], to: [165, 370] }, { from: [480, 330], to: [480, 370] }, { from: [630, 330], to: [795, 370] },
    { from: [165, 440], to: [165, 480] }, { from: [480, 440], to: [480, 480] }, { from: [795, 440], to: [795, 480] },
  ],
};

export const patternDiagrams = [humanAuthorization, reconciliation];
