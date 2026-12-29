// LifeDeck architecture diagrams: the editable source. Each diagram is a layout spec (groups,
// boxes, arrows, notes) rendered to SVG in a light and a dark variant by renderSVG(). The build
// (site/build.mjs) writes /architecture/diagrams/<id>.svg and <id>.dark.svg; pages show them with
// <picture> so the reader's colour scheme picks one. The SVGs are inert: no script, no style element
// or attribute, no external reference (the site's Content-Security-Policy applies to them too).
//
// Status of every box, shown by its outline AND a word in the box (never by colour alone):
//   implemented  in a public release (lifedeck-platform v0.1.0) and the owner's deployment
//   deployed     in the owner's deployment (v0.1.1–v0.1.2); source published in a later release
//   experimental implemented but limited: shadow mode, or synthetic data only
//   disabled     present in code, switched off
//   planned      designed or intended; not implemented
//   context      outside LifeDeck (people, devices, providers, companion projects)

import { dataDiagrams } from "./data-diagrams.mjs";
import { patternDiagrams } from "./pattern-diagrams.mjs";
export const SOURCE = { repository: "lifedeck-platform", release: "v0.1.0", commit: "5822b9f", date: "2026-12-13" };
export const REVIEWED = "2026-12-22";

const W = 960;
export const diagrams = [
  {
    id: "context", width: W, height: 560,
    title: "LifeDeck in context",
    desc: "The owner uses the web app and, optionally, LifeDeck Admin on an iPhone or iPad. The LifeDeck instance runs entirely in the owner's own AWS account: the app, its API, its data, its Inbox, its backups, and AI inference on Amazon Bedrock through the owner's own AWS account. An optional mail agent on the owner's computer sends proposals to the Inbox with a companion key, never the owner's authority; it doesn't decide on them or change records. LifeDeck Admin talks only to the owner's own computer over a private network, never to a public endpoint. The public website, the public demo and the OpenClaw showcase are built on synthetic data and have no connection to the owner's private instance. The OpenClaw showcase is a frozen competition submission that ran against its own separate demonstration instance.",
    groups: [
      { x: 20, y: 50, w: 230, h: 460, label: "The owner" },
      { x: 280, y: 50, w: 400, h: 460, label: "The owner's own AWS account" },
      { x: 710, y: 50, w: 230, h: 460, label: "Public, synthetic by design" },
    ],
    boxes: [
      { id: "web", x: 40, y: 90, w: 190, h: 70, label: "Web app", lines: ["any browser"], status: "context" },
      { id: "admin", x: 40, y: 185, w: 190, h: 95, label: "LifeDeck Admin", lines: ["iPhone / iPad companion", "Face ID, device keys"], status: "implemented" },
      { id: "computer", x: 40, y: 300, w: 190, h: 90, label: "Owner's computer", lines: ["Admin backend", "optional mail agent"], status: "context" },
      { id: "instance", x: 300, y: 90, w: 360, h: 150, label: "LifeDeck instance", lines: ["web app · API · records", "Inbox · decision journal", "rules and suggestions", "safety guard · masking"], status: "implemented" },
      { id: "models", x: 300, y: 270, w: 170, h: 90, label: "AI models", lines: ["Amazon Bedrock, through", "the owner's account"], status: "implemented" },
      { id: "backup", x: 490, y: 270, w: 170, h: 90, label: "Backups", lines: ["verified exports", "and recovery keys"], status: "implemented" },
      { id: "graph", x: 300, y: 390, w: 360, h: 90, label: "Knowledge graph", lines: ["sealed content, erasure ledger", "synthetic data only"], status: "experimental" },
      { id: "site", x: 730, y: 90, w: 190, h: 80, label: "lifedeckai.org", lines: ["static pages, no scripts"], status: "context" },
      { id: "demo", x: 730, y: 200, w: 190, h: 90, label: "Interactive demo", lines: ["synthetic data,", "runs in the browser"], status: "context" },
      { id: "openclaw", x: 730, y: 320, w: 190, h: 110, label: "OpenClaw showcase", lines: ["frozen submission;", "a separate demo instance"], status: "context" },
    ],
    arrows: [
      { from: [230, 125], to: [300, 140], label: "HTTPS", labelAt: [265, 116] },
      { from: [135, 280], to: [135, 300], label: "private network", labelAt: [140, 294], anchor: "start" },
      { from: [230, 345], to: [300, 210], label: "proposals", labelAt: [265, 262] },
      { from: [385, 240], to: [385, 270], label: "" },
      { from: [575, 240], to: [575, 270], label: "" },
    ],
    notes: [{ x: 825, y: 462, text: "no connection to the", anchor: "middle" }, { x: 825, y: 480, text: "owner's private instance", anchor: "middle" }],
  },
  {
    id: "runtime", width: W, height: 680,
    title: "Runtime architecture of an instance",
    desc: "A request from the web app reaches CloudFront, which serves the app from private storage, and API Gateway. There are two separate ways in. Owner routes need the owner's sign-in token, checked at the gateway before any code runs; then, in the API and Inbox functions, every route identifies the owner positively and refuses every other account before any lookup (deployed in the owner's instance, source not yet public). Companion routes need the companion's key instead: they reach only the ingest function, which submits proposals to the Inbox, reads their outcomes and the model setting, and reports model runs. The companion key never carries the owner's authority: it can't decide on proposals or reach owner routes. Data lives in DynamoDB tables for records, the Inbox and the decision journal, plus experimental knowledge-graph tables with synthetic data only. Images go directly between the browser and storage through short-lived signed links. AI calls go through the model layer to Amazon Bedrock. A scheduler runs the Inbox and backups, and alerts go to the owner by email.",
    groups: [{ x: 20, y: 40, w: 920, h: 600, label: "One owner's AWS account" }],
    boxes: [
      { id: "cf", x: 40, y: 70, w: 200, h: 80, label: "CloudFront", lines: ["web app from private storage"], status: "implemented" },
      { id: "apigw", x: 300, y: 70, w: 300, h: 80, label: "API Gateway", lines: ["owner routes: sign-in token;", "companion routes: companion key"], status: "implemented" },
      { id: "owner", x: 40, y: 200, w: 560, h: 70, label: "Owner-only check, in every owner route", lines: ["the owner identified positively; others refused before any lookup"], status: "deployed" },
      { id: "api", x: 40, y: 310, w: 260, h: 90, label: "API function", lines: ["records, settings,", "AI features"], status: "implemented" },
      { id: "inbox", x: 340, y: 310, w: 260, h: 90, label: "Inbox function", lines: ["proposals, the owner's", "decisions, scheduled run"], status: "implemented" },
      { id: "ingest", x: 650, y: 200, w: 270, h: 140, label: "Ingest function", lines: ["companion key only: submits", "proposals, reads outcomes,", "reports model runs;", "never decides"], status: "implemented" },
      { id: "records", x: 40, y: 440, w: 200, h: 70, label: "Records", lines: ["DynamoDB, versioned"], status: "implemented" },
      { id: "journal", x: 260, y: 440, w: 200, h: 70, label: "Decision journal", lines: ["retained, protected"], status: "implemented" },
      { id: "pending", x: 480, y: 440, w: 200, h: 70, label: "Inbox items", lines: ["DynamoDB"], status: "implemented" },
      { id: "graphdb", x: 700, y: 440, w: 220, h: 70, label: "Knowledge graph", lines: ["synthetic data only"], status: "experimental" },
      { id: "images", x: 40, y: 550, w: 200, h: 70, label: "Images", lines: ["signed links, direct"], status: "implemented" },
      { id: "bedrock", x: 260, y: 550, w: 200, h: 70, label: "Amazon Bedrock", lines: ["via the model layer"], status: "implemented" },
      { id: "sched", x: 480, y: 550, w: 200, h: 70, label: "Scheduler", lines: ["Inbox run, backups"], status: "implemented" },
      { id: "alerts", x: 700, y: 550, w: 220, h: 70, label: "Alerts", lines: ["email to the owner"], status: "implemented" },
    ],
    arrows: [
      { from: [240, 110], to: [300, 110] },
      { from: [400, 150], to: [400, 200], label: "owner sign-in", labelAt: [408, 180], anchor: "start" },
      { from: [600, 120], to: [700, 200], label: "companion key", labelAt: [690, 165], anchor: "start" },
      { from: [170, 270], to: [170, 310] },
      { from: [470, 270], to: [470, 310] },
      { from: [170, 400], to: [140, 440] },
      { from: [440, 400], to: [360, 440] },
      { from: [500, 400], to: [580, 440] },
      { from: [785, 340], to: [620, 440], label: "proposals", labelAt: [735, 400] },
    ],
  },

  {
    id: "records", width: W, height: 520,
    title: "Record integrity: one writer",
    desc: "Every change to a record, from the app, an Inbox approval, a rule, a tool or an import, goes through one module, records.js. It gives every write a unique revision, makes updates conditional on the revision they started from, makes creates idempotent so a lost response can be retried, and writes a deletion marker in the same transaction as a delete. A stale save can't bring a deleted record back; a restore happens only through a journaled owner decision, and an erasure always wins over a restore. A test audits the code base so that no writer goes around the module. The app keeps the revision it last saw and sends it back; a refusal is kept as a conflict, never retried blindly.",
    groups: [{ x: 300, y: 40, w: 360, h: 430, label: "The only writer" }],
    boxes: [
      { id: "app", x: 30, y: 70, w: 230, h: 70, label: "Web app", lines: ["sends the revision it saw"], status: "implemented" },
      { id: "approve", x: 30, y: 160, w: 230, h: 60, label: "Inbox approvals", status: "implemented" },
      { id: "rules", x: 30, y: 240, w: 230, h: 70, label: "Rules and automation", lines: ["shadow only"], status: "experimental" },
      { id: "tools", x: 30, y: 330, w: 230, h: 60, label: "Tools and imports", status: "implemented" },
      { id: "writer", x: 320, y: 80, w: 320, h: 290, label: "records.js", lines: ["a unique revision per write", "conditional updates (409 / 410)", "idempotent creates", "deletion markers, same transaction", "no resurrection by stale saves", "restore only by a journaled decision", "erasure wins over restore"], status: "implemented" },
      { id: "audit", x: 320, y: 390, w: 320, h: 60, label: "Audit test", lines: ["no writer bypasses the module"], status: "implemented" },
      { id: "table", x: 700, y: 120, w: 230, h: 80, label: "Records table", lines: ["DynamoDB"], status: "implemented" },
      { id: "journal", x: 700, y: 260, w: 230, h: 80, label: "Decision journal", lines: ["restores and owner decisions"], status: "implemented" },
    ],
    arrows: [
      { from: [260, 105], to: [320, 140] }, { from: [260, 190], to: [320, 190] }, { from: [260, 275], to: [320, 245] }, { from: [260, 360], to: [320, 300] },
      { from: [640, 160], to: [700, 160] }, { from: [640, 300], to: [700, 300] },
    ],
  },
  {
    id: "authority", width: W, height: 600,
    title: "Decisions, learning and automation",
    desc: "Information from companion sources becomes an Inbox proposal; it changes nothing until the owner decides, or until the owner has switched on automatic handling for that kind of routine item (master switch, journaled, undoable, never for safety, security, action-required or financial items, and never evidence). A deterministic safety guard keeps anything about safety, security, money or required action in front of the owner. The owner approves, rejects or undoes; each decision runs under a lock and is recorded permanently in the decision journal. Only those explicit owner decisions count as evidence for learning: the Evidence Firewall excludes automatic outcomes and model output. From that evidence a miner proposes rules, which are suggestions until the owner approves them. Governed execution of approved rules runs in shadow only: it records what it would have done and executes nothing. Live execution is planned and needs its own approval.",
    groups: [],
    boxes: [
      { id: "src", x: 30, y: 60, w: 200, h: 80, label: "Companion sources", lines: ["mail agent, imports"], status: "context" },
      { id: "prop", x: 270, y: 60, w: 200, h: 80, label: "Inbox proposal", lines: ["changes only by the", "owner's authority"], status: "implemented" },
      { id: "guard", x: 510, y: 60, w: 200, h: 80, label: "Safety guard", lines: ["safety, security, money,", "action required: always shown"], status: "implemented" },
      { id: "owner", x: 750, y: 60, w: 180, h: 80, label: "Owner decides", lines: ["approve, reject, undo;", "or kinds switched on"], status: "context" },
      { id: "journal", x: 690, y: 200, w: 240, h: 90, label: "Decision journal", lines: ["lock per item, retries,", "permanent completion record"], status: "implemented" },
      { id: "firewall", x: 400, y: 200, w: 250, h: 90, label: "Evidence Firewall", lines: ["only explicit owner decisions", "count as evidence"], status: "implemented" },
      { id: "evidence", x: 120, y: 200, w: 240, h: 90, label: "Evidence index", lines: ["derived, rebuildable"], status: "implemented" },
      { id: "miner", x: 120, y: 340, w: 240, h: 90, label: "Rule suggestions", lines: ["after repeated decisions;", "suggestion only"], status: "implemented" },
      { id: "rules", x: 400, y: 340, w: 250, h: 90, label: "Owner-approved rules", lines: ["versioned, reversible"], status: "implemented" },
      { id: "shadow", x: 690, y: 340, w: 240, h: 90, label: "Governed execution", lines: ["shadow only: records,", "executes nothing"], status: "experimental" },
      { id: "live", x: 690, y: 470, w: 240, h: 80, label: "Live execution", lines: ["separate approval"], status: "planned" },
    ],
    arrows: [
      { from: [230, 100], to: [270, 100] }, { from: [470, 100], to: [510, 100] }, { from: [710, 100], to: [750, 100] },
      { from: [840, 140], to: [810, 200] }, { from: [690, 245], to: [650, 245] }, { from: [400, 245], to: [360, 245] },
      { from: [240, 290], to: [240, 340] }, { from: [360, 385], to: [400, 385] },
      { from: [650, 385], to: [690, 385] }, { from: [810, 430], to: [810, 470], dashed: true },
    ],
    notes: [{ x: 30, y: 510, text: "Model output and automatic outcomes are never evidence and never authority.", anchor: "start" }, { x: 30, y: 530, text: "Automatic handling runs only for kinds the owner switched on; it is journaled and undoable.", anchor: "start" }],
  },
  {
    id: "models", width: W, height: 640,
    title: "Model independence and the AI boundary",
    desc: "Every AI task (review, extraction, questions, Inbox mapping) calls one model layer, which uses Amazon Bedrock's model-neutral Converse API through the owner's own AWS account, so any listed model can take any task. Inside the model layer, before any text is sent, protected values in it are masked: full hardware identifiers to their last four characters and authentication secrets entirely. Images and PDFs can't be masked yet, so they go to a model only with the owner's explicit authorization for that request. Which model runs each task is the owner's setting. A shadow model can answer the same requests for comparison, without its answers being used. Evaluation datasets with frozen versions and held-out cases measure models before a change. A model's answer is parsed as data, never followed as an instruction; masked values in it are put back only from that request's own originals.",
    groups: [{ x: 300, y: 40, w: 360, h: 560, label: "The model layer, in the owner's instance" }],
    boxes: [
      { id: "tasks", x: 30, y: 80, w: 230, h: 100, label: "AI tasks", lines: ["review, extraction,", "questions, Inbox mapping"], status: "implemented" },
      { id: "attach", x: 30, y: 220, w: 230, h: 110, label: "Images and PDFs", lines: ["can't be masked yet: sent", "only with the owner's", "authorization per request"], status: "implemented" },
      { id: "layer", x: 320, y: 80, w: 320, h: 100, label: "Model layer", lines: ["one call for every task,", "Converse API, model-neutral"], status: "implemented" },
      { id: "mask", x: 320, y: 210, w: 320, h: 100, label: "Masking of all text, before sending", lines: ["identifiers to last four, secrets", "removed; images and PDFs unmasked"], status: "implemented" },
      { id: "setting", x: 320, y: 340, w: 150, h: 90, label: "Owner's setting", lines: ["model per task"], status: "implemented" },
      { id: "shadowm", x: 490, y: 340, w: 150, h: 90, label: "Shadow model", lines: ["compared, not used"], status: "implemented" },
      { id: "eval", x: 320, y: 460, w: 320, h: 110, label: "Evaluation datasets", lines: ["frozen versions, held-out cases,", "reproducible rescoring"], status: "implemented" },
      { id: "bedrock", x: 700, y: 80, w: 230, h: 100, label: "Amazon Bedrock", lines: ["inference through the", "owner's AWS account"], status: "context" },
      { id: "out", x: 700, y: 220, w: 230, h: 110, label: "Answers", lines: ["parsed as data, never as", "instructions; masked values", "restored from this request"], status: "implemented" },
    ],
    arrows: [
      { from: [260, 130], to: [320, 130] }, { from: [480, 180], to: [480, 210] }, { from: [260, 240], to: [320, 170] },
      { from: [640, 240], to: [700, 140], label: "text masked", labelAt: [674, 204], anchor: "start" }, { from: [815, 180], to: [815, 220] },
    ],
  },

  {
    id: "access", width: W, height: 560,
    title: "Access and privacy boundaries",
    desc: "Each LifeDeck instance runs in its owner's own AWS account, with no LifeDeck service in between. The owner signs in; API Gateway checks the token before any code runs, and every route then identifies the owner positively and refuses every other account before any lookup. That owner-only check is deployed in the owner's instance and published in a later release; the public preview release still contains the original guest sharing, with its limitation documented. Guest sharing is disabled until a guest view built from allowlists passes independent review. Protected values are masked in what the API returns and, in the model layer, in the text models see; images and PDFs go to a model only with the owner's authorization for that request. AI inference runs on Amazon Bedrock through the owner's own AWS account, with no separate AI provider account or key. The public website and demo are separate stacks with their own restricted roles, are built on synthetic data and can't reach the owner's instance. LifeDeck Admin has no public endpoint: it reaches the owner's computer over a private network and signs every request with keys that never leave the device.",
    groups: [{ x: 20, y: 40, w: 600, h: 480, label: "One owner's account: one owner" }],
    boxes: [
      { id: "signin", x: 40, y: 80, w: 260, h: 80, label: "Sign-in", lines: ["token checked before any code"], status: "implemented" },
      { id: "only", x: 340, y: 80, w: 260, h: 80, label: "Owner-only access", lines: ["others refused before lookup"], status: "deployed" },
      { id: "guest", x: 40, y: 200, w: 260, h: 90, label: "Guest sharing", lines: ["off until an allowlist view", "passes independent review"], status: "disabled" },
      { id: "masking", x: 340, y: 200, w: 260, h: 90, label: "Protected values", lines: ["masked in what the API returns", "and in what models see"], status: "implemented" },
      { id: "images", x: 40, y: 330, w: 260, h: 80, label: "Images", lines: ["short-lived signed links"], status: "implemented" },
      { id: "ai", x: 340, y: 320, w: 260, h: 90, label: "AI through Amazon Bedrock", lines: ["inference through the owner's", "AWS account; no separate key"], status: "implemented" },
      { id: "share", x: 40, y: 430, w: 560, h: 70, label: "LifeDeck Share: an isolated sharing module", lines: ["typed, minimal projections; revocable grants"], status: "planned" },
      { id: "public", x: 650, y: 80, w: 290, h: 110, label: "Website and demo", lines: ["separate stacks, restricted roles,", "synthetic data by design,", "no scripts on the website"], status: "context" },
      { id: "adminapp", x: 650, y: 230, w: 290, h: 130, label: "LifeDeck Admin", lines: ["no public endpoint;", "private network to the owner's", "computer; device-signed requests,", "Face ID for every change"], status: "implemented" },
    ],
    arrows: [{ from: [300, 120], to: [340, 120] }],
  },
  {
    id: "delivery", width: W, height: 640,
    title: "From source to production",
    desc: "The workflow has five numbered stages. (1) Generic code is released from the public lifedeck-platform repository as a tag, with a manifest of the storage formats it reads and writes and the oldest release it can roll back to. Public code originates in the owner's private development repository and reaches the public repository only through the public export, as one new commit at a time with privacy, secret, identity and history scans. (2) A release is built from the tag and the deployment's private, encrypted configuration, without any cloud credentials, into a deterministic bundle. (3) The owner reviews the exact change set and signs an approval. (4) A separate publisher, which developers and agents can't change, backs up data, pauses writes, deploys exactly what was approved, verifies the deployed code and reopens writes. (5) The owner's instance runs the verified release. Routine releases can run inside a release window the owner opens. A rollback also goes through the publisher, which applies the rollback rules: storage compatibility, never just an older tag. An independent release verifier and app-only publication are planned.",
    groups: [{ x: 20, y: 40, w: 290, h: 280, label: "How public code is published" }],
    boxes: [
      { id: "private", x: 40, y: 70, w: 250, h: 70, label: "Private development", lines: ["the owner's private repository"], status: "context" },
      { id: "export", x: 40, y: 180, w: 250, h: 120, label: "Public export", lines: ["one new commit at a time;", "privacy, secret, identity", "and history scans"], status: "implemented" },
      { id: "repo", x: 40, y: 360, w: 250, h: 100, label: "1  Release tag", lines: ["lifedeck-platform; manifest", "of storage formats"], status: "implemented" },
      { id: "config", x: 40, y: 490, w: 250, h: 80, label: "Deployment configuration", lines: ["private, encrypted"], status: "implemented" },
      { id: "build", x: 350, y: 360, w: 250, h: 110, label: "2  Build", lines: ["no cloud credentials,", "deterministic bundle"], status: "deployed" },
      { id: "approve", x: 650, y: 60, w: 280, h: 100, label: "3  Owner review", lines: ["exact change set,", "signed approval"], status: "deployed" },
      { id: "publisher", x: 650, y: 200, w: 280, h: 150, label: "4  Publisher", lines: ["separate, owner-controlled;", "backup, pause writes, deploy", "exactly what was approved,", "verify, reopen"], status: "deployed" },
      { id: "instance", x: 350, y: 200, w: 250, h: 100, label: "5  The owner's instance", lines: ["runs the verified release"], status: "context" },
      { id: "window", x: 650, y: 390, w: 280, h: 90, label: "Release windows", lines: ["routine releases only"], status: "deployed" },
      { id: "rollback", x: 350, y: 510, w: 250, h: 90, label: "Rollback rules", lines: ["storage compatibility first"], status: "implemented" },
      { id: "gate", x: 650, y: 510, w: 280, h: 90, label: "Independent release verifier", lines: ["and app-only publication"], status: "planned" },
    ],
    arrows: [
      { from: [165, 140], to: [165, 180] },
      { from: [165, 300], to: [165, 360], label: "one new commit", labelAt: [173, 335], anchor: "start" },
      { from: [290, 410], to: [350, 410] },
      { from: [290, 530], to: [350, 450] },
      { from: [600, 380], to: [650, 130] },
      { from: [790, 160], to: [790, 200] },
      { from: [650, 275], to: [600, 255] },
      { from: [790, 390], to: [790, 350], dashed: true, label: "opens", labelAt: [820, 375] },
      { from: [600, 520], to: [660, 350], dashed: true, label: "applied by the publisher", labelAt: [475, 498] },
    ],
  },
  {
    id: "recovery", width: W, height: 560,
    title: "Backups, recovery and erasure",
    desc: "Tables are exported to long-term storage weekly, each export checked against a manifest of hashes, and an alarm fires if backups go stale; tables also keep point-in-time recovery. In the experimental knowledge graph, each record's content is sealed under its own data key, and those keys are wrapped by a cloud-managed key. Erasing a record destroys its key and is written to an append-only erasure ledger; the design requires that a backup restored later can't bring the content back. This is experimental: tested in drills on synthetic data, and not yet a guarantee for the owner's records, which the graph doesn't hold. Two independent recovery keys, each able to recover alone, are held outside the cloud account, and a recovery check verifies them. The graph currently holds synthetic data only.",
    groups: [{ x: 330, y: 40, w: 610, h: 480, label: "Knowledge graph (synthetic data only)" }],
    boxes: [
      { id: "tables", x: 30, y: 70, w: 260, h: 80, label: "Tables", lines: ["records, Inbox, journal"], status: "implemented" },
      { id: "exports", x: 30, y: 190, w: 260, h: 100, label: "Weekly exports", lines: ["manifest and hash checks,", "staleness alarm"], status: "implemented" },
      { id: "pitr", x: 30, y: 330, w: 260, h: 80, label: "Point-in-time recovery", status: "implemented" },
      { id: "sealed", x: 350, y: 80, w: 270, h: 90, label: "Sealed content", lines: ["a data key per record"], status: "experimental" },
      { id: "wrap", x: 650, y: 80, w: 270, h: 90, label: "Key wrapping", lines: ["by a cloud-managed key"], status: "experimental" },
      { id: "erase", x: 350, y: 210, w: 270, h: 100, label: "Erasure", lines: ["destroys the record's key;", "append-only ledger"], status: "experimental" },
      { id: "restore", x: 650, y: 210, w: 270, h: 100, label: "Restore", lines: ["designed never to resurrect", "erased content"], status: "experimental" },
      { id: "keys", x: 350, y: 350, w: 570, h: 90, label: "Two independent recovery keys", lines: ["each recovers alone; held outside the account; checked by a recovery tool"], status: "experimental" },
    ],
    arrows: [
      { from: [160, 150], to: [160, 190] }, { from: [620, 125], to: [650, 125] }, { from: [485, 170], to: [485, 210] }, { from: [620, 260], to: [650, 260] },
      { from: [785, 170], to: [785, 210] }, { from: [635, 310], to: [635, 350] },
    ],
    notes: [{ x: 635, y: 470, text: "Experimental: architectural requirements, tested in drills on synthetic data;", anchor: "middle" }, { x: 635, y: 488, text: "not yet guarantees for the owner's records, which the graph doesn't hold.", anchor: "middle" }],
  },
  {
    id: "evidence-firewall", width: W, height: 540,
    title: "The Evidence Firewall (conceptual)",
    desc: "A conceptual illustration of the evidence admission principle. Many things happen in LifeDeck: the owner approves, rejects or undoes Inbox items; models extract and suggest; automatic runs and rules act in shadow; agents and imports deliver data. Only one of these passes the Evidence Firewall into the evidence that learning uses: the owner's explicit decisions, as recorded in the decision journal with who made them and under what authority. Model output, automatic outcomes, shadow results, agent actions and imported data are kept and explained, but are never evidence and never authority. Learning produces only suggestions, which return to the owner as decisions. This prevents AI-generated assumptions from becoming self-reinforcing facts.",
    groups: [{ x: 360, y: 40, w: 240, h: 450, label: "The Evidence Firewall" }],
    boxes: [
      { id: "owner", x: 30, y: 70, w: 280, h: 90, label: "The owner's explicit decisions", lines: ["approve, reject, undo;", "journaled with authority"], status: "implemented" },
      { id: "model", x: 30, y: 190, w: 280, h: 60, label: "Model output", lines: ["extractions, suggestions"], status: "context" },
      { id: "auto", x: 30, y: 270, w: 280, h: 60, label: "Automatic outcomes", lines: ["auto-runs, shadow results"], status: "context" },
      { id: "agents", x: 30, y: 350, w: 280, h: 60, label: "Agent actions", lines: ["companions, integrations"], status: "context" },
      { id: "imports", x: 30, y: 430, w: 280, h: 50, label: "Imported data", status: "context" },
      { id: "admit", x: 380, y: 85, w: 200, h: 60, label: "Admitted", lines: ["as evidence"], status: "implemented" },
      { id: "refuse", x: 380, y: 270, w: 200, h: 120, label: "Not evidence", lines: ["kept and explained,", "never evidence,", "never authority"], status: "implemented" },
      { id: "evidence", x: 650, y: 70, w: 280, h: 90, label: "Evidence index", lines: ["derived from the journal,", "rebuildable"], status: "implemented" },
      { id: "learn", x: 650, y: 200, w: 280, h: 90, label: "Learning", lines: ["rule suggestions only"], status: "implemented" },
      { id: "back", x: 650, y: 330, w: 280, h: 90, label: "Back to the owner", lines: ["a suggestion becomes a rule", "only by the owner's decision"], status: "implemented" },
    ],
    arrows: [
      { from: [310, 115], to: [380, 115] }, { from: [310, 220], to: [380, 300] }, { from: [310, 300], to: [380, 320] },
      { from: [310, 380], to: [380, 345] }, { from: [310, 455], to: [380, 370] },
      { from: [580, 115], to: [650, 115] }, { from: [790, 160], to: [790, 200] }, { from: [790, 290], to: [790, 330] },
    ],
    notes: [{ x: 650, y: 470, text: "Conceptual: the parts shown are implemented;", anchor: "start" }, { x: 650, y: 488, text: "the drawing simplifies their flow.", anchor: "start" }],
  },
  ...dataDiagrams,
  ...patternDiagrams,
];

// ── Rendering ────────────────────────────────────────────────────────────────
const THEMES = {
  light: { bg: "#ffffff", ink: "#0f2744", muted: "#52606d", panel: "#f6f8fb", group: "#eef2f7", groupLine: "#c3cbd6", arrow: "#52606d", fill: "#ffffff",
    status: { implemented: "#1b7f4d", deployed: "#1f5fbf", experimental: "#a15c07", disabled: "#6b7280", planned: "#6d28d9", context: "#52606d" } },
  dark: { bg: "#0f1720", ink: "#e6edf5", muted: "#a3b1c2", panel: "#16202b", group: "#141d27", groupLine: "#3a4656", arrow: "#a3b1c2", fill: "#1a2531",
    status: { implemented: "#4cc38a", deployed: "#6ea8fe", experimental: "#f0a94b", disabled: "#9aa3af", planned: "#b794f6", context: "#a3b1c2" } },
};
const DASH = { implemented: null, deployed: null, experimental: "7 4", disabled: "3 4", planned: "2 4", context: null };
export const STATUS_WORD = { implemented: "Implemented", deployed: "Deployed, source not yet public", experimental: "Experimental", disabled: "Disabled", planned: "Planned", context: "Context: for orientation" };
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const x = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Crow's-foot notation at end p of a line towards q: "one" (exactly one), "zeroOrOne",
// "oneOrMany", "zeroOrMany". The symbol nearest the entity is the maximum (bar = one, foot = many);
// the outer one is the minimum (bar = one, circle = zero).
function crowsFoot(p, q, kind, t) {
  const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len, nx = -uy, ny = ux;
  const at = d => [p[0] + ux * d, p[1] + uy * d], f = n => n.toFixed(1), out = [];
  const bar = d => { const [x, y] = at(d); out.push(`<line x1="${f(x + nx * 7)}" y1="${f(y + ny * 7)}" x2="${f(x - nx * 7)}" y2="${f(y - ny * 7)}" stroke="${t.arrow}" stroke-width="1.6"/>`); };
  const foot = () => { const [x, y] = at(13); for (const s of [-1, 0, 1]) out.push(`<line x1="${f(x)}" y1="${f(y)}" x2="${f(p[0] + nx * 8 * s)}" y2="${f(p[1] + ny * 8 * s)}" stroke="${t.arrow}" stroke-width="1.6"/>`); };
  const ring = d => { const [x, y] = at(d); out.push(`<circle cx="${f(x)}" cy="${f(y)}" r="4.5" fill="${t.bg}" stroke="${t.arrow}" stroke-width="1.6"/>`); };
  if (kind === "one") { bar(6); bar(12); }
  else if (kind === "zeroOrOne") { bar(6); ring(17); }
  else if (kind === "oneOrMany") { foot(); bar(18); }
  else if (kind === "zeroOrMany") { foot(); ring(19); }
  else throw new Error(`unknown cardinality ${kind}`);
  return out.join("");
}

export function renderSVG(d, themeName = "light") {
  const t = THEMES[themeName], out = [];
  const legendH = 34, H = d.height + legendH;
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.width} ${H}" width="${d.width}" height="${H}" font-family="${FONT}" role="img" aria-labelledby="t d">`);
  out.push(`<title id="t">${x(d.title)}</title>`, `<desc id="d">${x(d.desc)}</desc>`);
  out.push(`<rect x="0" y="0" width="${d.width}" height="${H}" fill="${t.bg}"/>`);
  out.push(`<defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${t.arrow}"/></marker></defs>`);
  out.push(`<text x="20" y="26" font-size="17" font-weight="700" fill="${t.ink}">${x(d.title)}</text>`);
  for (const g of d.groups) {
    out.push(`<rect x="${g.x}" y="${g.y}" width="${g.w}" height="${g.h}" rx="14" fill="${t.group}" stroke="${t.groupLine}" stroke-width="1.2" stroke-dasharray="6 4"/>`);
    out.push(`<text x="${g.x + 14}" y="${g.y + 20}" font-size="12.5" font-weight="600" fill="${t.muted}">${x(g.label)}</text>`);
  }
  const labels = [];
  for (const a of d.arrows) {
    // A relationship (a.card = [at from, at to]) is drawn with crow's-foot ends, not an arrowhead.
    out.push(`<line x1="${a.from[0]}" y1="${a.from[1]}" x2="${a.to[0]}" y2="${a.to[1]}" stroke="${t.arrow}" stroke-width="1.6"${a.dashed ? ' stroke-dasharray="5 4"' : ""}${a.card ? "" : ' marker-end="url(#a)"'}/>`);
    if (a.card) { if (a.card[0]) out.push(crowsFoot(a.from, a.to, a.card[0], t)); if (a.card[1]) out.push(crowsFoot(a.to, a.from, a.card[1], t)); }
    if (a.label) labels.push(a);
  }
  for (const b of d.boxes) {
    const c = t.status[b.status], dash = DASH[b.status], word = STATUS_WORD[b.status];
    out.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="10" fill="${b.status === "context" ? t.panel : t.fill}" stroke="${c}" stroke-width="${b.status === "context" ? 1.2 : 2}"${dash ? ` stroke-dasharray="${dash}"` : ""}/>`);
    const lines = b.lines || [], tag = b.status !== "context" ? 1 : 0;
    const total = 1 + lines.length + tag, lh = 16, top = b.y + b.h / 2 - ((total - 1) * lh) / 2 + 5;
    const cx = b.x + b.w / 2;
    out.push(`<text x="${cx}" y="${top}" text-anchor="middle" font-size="14" font-weight="700" fill="${t.ink}">${x(b.label)}</text>`);
    lines.forEach((l, i) => out.push(`<text x="${cx}" y="${top + (i + 1) * lh}" text-anchor="middle" font-size="12" fill="${t.muted}">${x(l)}</text>`));
    if (tag) out.push(`<text x="${cx}" y="${top + (lines.length + 1) * lh}" text-anchor="middle" font-size="11" font-weight="700" fill="${c}">${x(word.toUpperCase())}</text>`);
  }
  // Arrow labels last, on the background colour, so no box or line hides them.
  for (const a of labels) {
    const [lx, ly] = a.labelAt || [(a.from[0] + a.to[0]) / 2, (a.from[1] + a.to[1]) / 2 - 6];
    const w = a.label.length * 6.3 + 10, anchor = a.anchor || "middle", left = anchor === "start" ? lx - 5 : lx - w / 2;
    out.push(`<rect x="${left}" y="${ly - 12}" width="${w}" height="17" rx="4" fill="${t.bg}"/>`);
    out.push(`<text x="${lx}" y="${ly}" font-size="11.5" text-anchor="${anchor}" fill="${t.muted}">${x(a.label)}</text>`);
  }
  for (const n of d.notes || []) out.push(`<text x="${n.x}" y="${n.y}" font-size="12" text-anchor="${n.anchor || "start"}" fill="${t.muted}">${x(n.text)}</text>`);
  // Legend: outline style and word for each status.
  let lx = 20; const ly = d.height + 12;
  for (const s of ["implemented", "deployed", "experimental", "disabled", "planned", "context"]) {
    out.push(`<rect x="${lx}" y="${ly}" width="22" height="14" rx="3" fill="${s === "context" ? t.panel : t.fill}" stroke="${t.status[s]}" stroke-width="${s === "context" ? 1.2 : 2}"${DASH[s] ? ` stroke-dasharray="${DASH[s]}"` : ""}/>`);
    out.push(`<text x="${lx + 28}" y="${ly + 11}" font-size="11.5" fill="${t.muted}">${x(STATUS_WORD[s])}</text>`);
    lx += 28 + STATUS_WORD[s].length * 6.0 + 18;
  }
  out.push("</svg>");
  return out.join("\n") + "\n";
}
