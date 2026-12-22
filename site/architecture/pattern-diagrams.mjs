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

export const patternDiagrams = [humanAuthorization];
