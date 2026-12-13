// An in-memory DynamoDB stand-in for the record-integrity tests (records.js
// and the handlers that write through it). Low-level client shapes (typed
// attributes), the condition expressions records.js sends, transactions that
// apply all or nothing with CancellationReasons, and an await before every
// call so overlapping calls interleave between a read and its write the way
// they do against DynamoDB. Not deployed behaviour: tests only.
const cmd = name => class { constructor(input) { this.input = input; this.name = name; } };
const sdk = Object.fromEntries(["GetItemCommand", "PutItemCommand", "DeleteItemCommand", "UpdateItemCommand", "QueryCommand", "ScanCommand",
  "TransactWriteItemsCommand", "BatchWriteItemCommand", "DynamoDBClient"].map(n => [n, cmd(n)]));

// Conditions (the grammar test_decisions.js evaluates: functions, comparisons,
// IN, NOT, AND, OR, parentheses) and SET/REMOVE/ADD updates, nested names too.
function tokenize(src) { return src.match(/\(|\)|,|<>|<=|>=|=|<|>|[#:]?[A-Za-z_][\w.#]*/g); }
const scalar = v => v == null ? undefined : v.S ?? (v.N != null ? Number(v.N) : v.BOOL ?? (v.NULL ? null : v));
function evaluate(expr, item = {}, names = {}, values = {}) {
  if (!expr) return true;
  item = item || {};
  const t = tokenize(expr); let i = 0;
  const peek = () => t[i], next = () => t[i++];
  const expect = tok => { const got = next(); if (got !== tok) throw new Error(`expected ${tok}, got ${got} in ${expr}`); };
  const operand = () => {
    const tok = next();
    if (tok.startsWith(":")) return values[tok];
    const path = tok.split(".").map(p => p.startsWith("#") ? names[p] : p);
    let v = item[path[0]];
    for (const p of path.slice(1)) v = v?.M?.[p];
    return v;
  };
  const primary = () => {
    if (peek() === "(") { next(); const v = or(); expect(")"); return v; }
    if (["attribute_exists", "attribute_not_exists", "contains", "begins_with"].includes(peek())) {
      const fn = next(); expect("(");
      const a = operand();
      if (fn === "contains") { expect(","); const b = operand(); expect(")"); return !!a && (a.SS ? a.SS.includes(b.S) : String(a.S ?? "").includes(b.S)); }
      if (fn === "begins_with") { expect(","); const b = operand(); expect(")"); return !!a && String(a.S).startsWith(b.S); }
      expect(")");
      return fn === "attribute_exists" ? a !== undefined : a === undefined;
    }
    const a = scalar(operand());
    const op = next();
    if (op === "BETWEEN") { const lo = scalar(operand()); expect("AND"); const hi = scalar(operand()); return a !== undefined && a >= lo && a <= hi; }
    if (op === "IN") {
      expect("("); const opts = [scalar(operand())];
      while (peek() === ",") { next(); opts.push(scalar(operand())); }
      expect(")"); return opts.includes(a);
    }
    const b = scalar(operand());
    if (a === undefined || b === undefined) return op === "<>";
    return { "=": a === b, "<>": a !== b, "<": a < b, "<=": a <= b, ">": a > b, ">=": a >= b }[op];
  };
  const not = () => { if (peek() === "NOT") { next(); return !not(); } return primary(); };
  const and = () => { let v = not(); while (peek() === "AND") { next(); const r = not(); v = v && r; } return v; };
  const or = () => { let v = and(); while (peek() === "OR") { next(); const r = and(); v = v || r; } return v; };
  const v = or();
  if (i !== t.length) throw new Error(`unparsed tail in ${expr}`);
  return v;
}
const ck = k => `${k.PK.S}|${k.SK.S}`;
const err = (name, extra = {}) => Object.assign(new Error(name), { name, ...extra });

function applyUpdate(item, expr, names = {}, values = {}) {
  const out = structuredClone(item);
  const name = n => n.startsWith("#") ? names[n] : n;
  const slot = k => { const path = k.split(".").map(name); let tgt = out; for (const p of path.slice(0, -1)) tgt = tgt[p].M; return [tgt, path.at(-1)]; };
  for (const [, kw, body] of expr.matchAll(/(SET|REMOVE|ADD)\s+(.*?)(?=\s+(?:SET|REMOVE|ADD)\s|$)/g)) {
    for (const part of body.split(",").map(x => x.trim()).filter(Boolean)) {
      if (kw === "SET") { const [k, v] = part.split("=").map(x => x.trim()); const [tgt, f] = slot(k); tgt[f] = structuredClone(values[v]); }
      if (kw === "REMOVE") { const [tgt, f] = slot(part); delete tgt[f]; }
      if (kw === "ADD") {
        const [k, v] = part.split(/\s+/); const add = values[v]; const [tgt, f] = slot(k);
        tgt[f] = add.SS ? { SS: [...new Set([...(tgt[f]?.SS || []), ...add.SS])] } : { N: String(Number(tgt[f]?.N || 0) + Number(add.N)) };
      }
    }
  }
  return out;
}

class FakeDynamo {
  constructor() { this.tables = new Map(); this.calls = []; this.before = null; }
  t(name) { if (!this.tables.has(name)) this.tables.set(name, new Map()); return this.tables.get(name); }
  items(name) { return [...this.t(name).values()]; }
  async send(c) {
    await new Promise(r => setImmediate(r));
    if (this.before) await this.before(c);
    const i = c.input, n = c.name;
    this.calls.push(n);
    if (n === "GetItemCommand") { const it = this.t(i.TableName).get(ck(i.Key)); return { Item: it ? structuredClone(it) : undefined }; }
    if (n === "PutItemCommand") return this.put(i);
    if (n === "DeleteItemCommand") return this.del(i);
    if (n === "UpdateItemCommand") return this.upd(i);
    if (n === "QueryCommand") {
      return { Items: this.items(i.TableName).filter(x => evaluate(i.KeyConditionExpression, x, i.ExpressionAttributeNames, i.ExpressionAttributeValues)
        && evaluate(i.FilterExpression, x, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).sort((a, b) => a.SK.S.localeCompare(b.SK.S)).map(x => structuredClone(x)) };
    }
    if (n === "ScanCommand") return { Items: this.items(i.TableName).filter(x => evaluate(i.FilterExpression, x, i.ExpressionAttributeNames, i.ExpressionAttributeValues)).map(x => structuredClone(x)) };
    if (n === "TransactWriteItemsCommand") {
      const reasons = i.TransactItems.map(op => {
        const [kind, x] = Object.entries(op)[0];
        const cur = this.t(x.TableName).get(ck(x.Key || x.Item));
        return evaluate(x.ConditionExpression, cur, x.ExpressionAttributeNames, x.ExpressionAttributeValues) ? { Code: "None" } : { Code: "ConditionalCheckFailed" };
      });
      if (reasons.some(r => r.Code !== "None")) throw err("TransactionCanceledException", { CancellationReasons: reasons });
      for (const op of i.TransactItems) {
        const [kind, x] = Object.entries(op)[0];
        if (kind === "Put") this.t(x.TableName).set(ck(x.Item), structuredClone(x.Item));
        if (kind === "Delete") this.t(x.TableName).delete(ck(x.Key));
        if (kind === "Update") { const k = ck(x.Key); this.t(x.TableName).set(k, applyUpdate(this.t(x.TableName).get(k) || { ...x.Key }, x.UpdateExpression, x.ExpressionAttributeNames, x.ExpressionAttributeValues)); }
      }
      return {};
    }
    throw new Error(`fakedynamo: ${n} not supported`);
  }
  put(i) {
    const tb = this.t(i.TableName), cur = tb.get(ck(i.Item));
    if (!evaluate(i.ConditionExpression, cur, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw err("ConditionalCheckFailedException");
    tb.set(ck(i.Item), structuredClone(i.Item)); return {};
  }
  del(i) {
    const tb = this.t(i.TableName), cur = tb.get(ck(i.Key));
    if (!evaluate(i.ConditionExpression, cur, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw err("ConditionalCheckFailedException");
    tb.delete(ck(i.Key)); return {};
  }
  upd(i) {
    const tb = this.t(i.TableName), cur = tb.get(ck(i.Key));
    if (!evaluate(i.ConditionExpression, cur, i.ExpressionAttributeNames, i.ExpressionAttributeValues)) throw err("ConditionalCheckFailedException");
    tb.set(ck(i.Key), applyUpdate(cur || { ...i.Key }, i.UpdateExpression, i.ExpressionAttributeNames, i.ExpressionAttributeValues)); return {};
  }
}

// Route require("@aws-sdk/client-dynamodb") to the stand-in's commands.
function install(extra = {}) {
  const Module = require("node:module");
  const load = Module._load;
  const fakes = { "@aws-sdk/client-dynamodb": sdk, ...extra };
  Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
  return () => { Module._load = load; };
}

// The real handlers (index.js for the app, pending.js for the Inbox) over a
// stand-in: the low-level client and a DocumentClient on the same tables,
// every other AWS client quiet. Returns { db, api, pending, toAttr, fromAttr }.
function loadHandlers(env = {}) {
  const db = new FakeDynamo();
  const docCmd = n => class { constructor(input) { this.input = input; this.name = n; } };
  Object.assign(process.env, { TABLE_NAME: "main", PENDING_TABLE_NAME: "pending", INTEL_TABLE_NAME: "intel", OWNER_SUB: "owner", IMAGES_BUCKET: "b", ...env });
  const fakes = { "@aws-sdk/client-dynamodb": { ...sdk, DynamoDBClient: class { send(c) { return db.send(c); } } } };
  const quiet = () => new Proxy({}, { get: (_, k) => k === "__esModule" ? false : typeof k === "string" && /Client$/.test(k) ? class { async send() { return {}; } } : docCmd(String(k)) });
  for (const m of ["@aws-sdk/client-s3", "@aws-sdk/client-bedrock", "@aws-sdk/client-cognito-identity-provider", "@aws-sdk/client-sns", "@aws-sdk/client-ec2",
    "@aws-sdk/client-lambda", "@aws-sdk/client-cloudwatch", "@aws-sdk/client-cost-explorer", "@aws-sdk/client-athena", "@aws-sdk/client-kms"]) fakes[m] = quiet();
  fakes["@aws-sdk/s3-request-presigner"] = { getSignedUrl: async () => "https://example.invalid/signed" };
  fakes["@aws-sdk/client-bedrock-runtime"] = { BedrockRuntimeClient: class { async send() { throw new Error("no Bedrock in tests"); } }, ConverseCommand: docCmd("Converse") };
  const Module = require("node:module");
  const load = Module._load;
  Module._load = function (request, ...rest) { return fakes[request] || load.call(this, request, ...rest); };
  const { toAttr, fromAttr } = require("./journal");
  const marshal = o => o && toAttr(o).M, unmarshal = it => it && fromAttr({ M: it });
  const plainKeys = k => Object.fromEntries(Object.entries(k).map(([a, v]) => [a, toAttr(v)]));
  const doc = { async send(c) {
    const i = c.input, vals = i.ExpressionAttributeValues && marshal(i.ExpressionAttributeValues);
    const base = { TableName: i.TableName, ExpressionAttributeNames: i.ExpressionAttributeNames, ExpressionAttributeValues: vals, ConditionExpression: i.ConditionExpression, FilterExpression: i.FilterExpression };
    if (c.name === "Get") { const r = await db.send(new sdk.GetItemCommand({ TableName: i.TableName, Key: plainKeys(i.Key) })); return { Item: unmarshal(r.Item) }; }
    if (c.name === "Put") return db.send(new sdk.PutItemCommand({ ...base, Item: marshal(i.Item) }));
    if (c.name === "Delete") return db.send(new sdk.DeleteItemCommand({ ...base, Key: plainKeys(i.Key) }));
    if (c.name === "Update") return db.send(new sdk.UpdateItemCommand({ ...base, Key: plainKeys(i.Key), UpdateExpression: i.UpdateExpression }));
    if (c.name === "Query") return { Items: (await db.send(new sdk.QueryCommand({ ...base, KeyConditionExpression: i.KeyConditionExpression }))).Items.map(unmarshal) };
    if (c.name === "Scan") return { Items: (await db.send(new sdk.ScanCommand({ ...base }))).Items.map(unmarshal) };
    throw new Error(`doc ${c.name} not supported`);
  } };
  fakes["@aws-sdk/lib-dynamodb"] = { DynamoDBDocumentClient: { from: () => doc }, GetCommand: docCmd("Get"), PutCommand: docCmd("Put"), DeleteCommand: docCmd("Delete"),
    UpdateCommand: docCmd("Update"), QueryCommand: docCmd("Query"), ScanCommand: docCmd("Scan") };
  return { db, api: require("./index"), pending: require("./pending"), toAttr, fromAttr };
}

module.exports = { FakeDynamo, sdk, install, evaluate, loadHandlers };
