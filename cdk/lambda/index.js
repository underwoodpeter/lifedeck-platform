// tripdeck-api Lambda v2
// Cognito JWT is already validated by API Gateway before this runs.
// We extract the Cognito `sub` (user ID) from the authorizer context.

const { DynamoDBClient }    = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, PutCommand, DeleteCommand, QueryCommand, GetCommand, ScanCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListBucketsCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl }      = require("@aws-sdk/s3-request-presigner");
const llm = require("./llm");
const { BedrockClient, ListFoundationModelsCommand } = require("@aws-sdk/client-bedrock"); // control plane -- model lifecycle, not inference
const { CognitoIdentityProviderClient, ListUsersCommand, AdminCreateUserCommand, AdminSetUserPasswordCommand } = require("@aws-sdk/client-cognito-identity-provider");
const { SNSClient, PublishCommand } = require("@aws-sdk/client-sns");
const { EC2Client, StartInstancesCommand, StopInstancesCommand, DescribeInstancesCommand } = require("@aws-sdk/client-ec2");
const { LambdaClient, ListFunctionsCommand } = require("@aws-sdk/client-lambda");
const { CloudWatchClient, GetMetricDataCommand } = require("@aws-sdk/client-cloudwatch");
const { CostExplorerClient, GetCostAndUsageCommand } = require("@aws-sdk/client-cost-explorer");
const { AthenaClient, StartQueryExecutionCommand, GetQueryExecutionCommand, GetQueryResultsCommand } = require("@aws-sdk/client-athena");
const { randomBytes } = require("crypto");
const { buildIcsFeed, computeActionTriggerDate } = require("./ical");
// Same deployment package as pending.js (both Lambdas bundle this whole
// directory, see cdk/lib stack) -- reusing its exports instead of a third
// copy of the travel-rules facts/logic, see pending.js's own comment above
// DEFAULT_TRAVEL_RULES for why that matters.
const { loadTravelRules, saveTravelRules, autoSuggestActions, DEFAULT_TRAVEL_RULES, LIFEDECK_SCHEMA } = require("./pending");

const ddbClient   = new DynamoDBClient({});
const ddb         = DynamoDBDocumentClient.from(ddbClient);

// Scan reads at most 1 MB per call -- the pending table outgrew that (300
// items / 1.4 MB, Oct 2026) and newer items silently vanished from the
// inbox, and approve/reject/add-to-utility 404'd on them. Follows
// LastEvaluatedKey to the end; returns the same {Items} shape as one Scan.
async function scanAll(params) {
  const Items = [];
  let ExclusiveStartKey;
  do {
    const page = await ddb.send(new ScanCommand({ ...params, ExclusiveStartKey }));
    Items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return { Items };
}

const s3          = new S3Client({});
const bedrockControl = new BedrockClient({ region: "us-east-1" });
const cognito     = new CognitoIdentityProviderClient({ region: "us-east-1" });
const snsClient   = new SNSClient({ region: "us-east-1" });
const ec2         = new EC2Client({ region: "us-east-1" });
const lambdaClient = new LambdaClient({ region: "us-east-1" });
const cloudwatch  = new CloudWatchClient({ region: "us-east-1" });
const athena      = new AthenaClient({ region: "us-east-1" });

const TABLE         = process.env.TABLE_NAME;
const PENDING_TABLE = process.env.PENDING_TABLE_NAME;
const IMAGES_BUCKET = process.env.IMAGES_BUCKET;
const BACKUP_BUCKET = process.env.BACKUP_BUCKET;  // long-term backups: Systems reads only latest.json
const USER_POOL_ID  = process.env.USER_POOL_ID;
const OWNER_SUB     = process.env.OWNER_SUB;      // Cognito sub of the owner account
const ALERT_TOPIC   = process.env.ALERT_TOPIC_ARN; // SNS topic for owner notifications
const UPLOAD_TTL    = parseInt(process.env.UPLOAD_URL_TTL   || "900",  10);
const DOWNLOAD_TTL  = parseInt(process.env.DOWNLOAD_URL_TTL || "3600", 10);
const OWNER_ONLY    = /^\/(settings\/aws|settings\/model-migration|watches|card-ledger)(\/|$)/;
const MAX_ATTACHMENT = 10 * 1024 * 1024;           // an image or PDF sent to Bedrock

// An attachment for Bedrock, read from the bucket by its key -- only under
// the data owner's own images/ prefix and up to MAX_ATTACHMENT -- never by
// fetching a URL the caller sent. {ct, b64}, or null if it isn't theirs or
// is too big.
async function readAttachment(key, ownerId) {
  if (typeof key !== "string" || !key.startsWith(`images/${ownerId}/`)) return null;
  const got = await s3.send(new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: key }));
  if ((got.ContentLength || 0) > MAX_ATTACHMENT) { got.Body.destroy?.(); return null; }
  return { ct: (got.ContentType || "image/jpeg").split(";")[0], b64: Buffer.from(await got.Body.transformToByteArray()).toString("base64") };
}
// Whose images a caller may attach: their own, or for a guest the owner's.
const dataOwner = async userId => userId === OWNER_SUB ? userId : (await getOwnerForGuest(userId)) || userId;
const BACKUP_INSTANCE_ID = process.env.BACKUP_INSTANCE_ID; // backup-workstation's EC2 instance, separate CDK app/stack, same account
const MINI_HEARTBEAT_TABLE = process.env.MINI_HEARTBEAT_TABLE; // backup-workstation's DynamoDB table, same account
const WANDERBOOKS_ATHENA_DATABASE  = process.env.WANDERBOOKS_ATHENA_DATABASE;  // wanderbooks-analytics CFT, cdk/analytics/
const WANDERBOOKS_ATHENA_WORKGROUP = process.env.WANDERBOOKS_ATHENA_WORKGROUP;
const DEMO_ATHENA_DATABASE  = process.env.DEMO_ATHENA_DATABASE;  // lifedeck-demo-analytics, same template
const DEMO_ATHENA_WORKGROUP = process.env.DEMO_ATHENA_WORKGROUP;
// The published site's owner in Wanderbooks' AdventureMetadata table --
// only used to put adventure and day names on the stats' page paths.
const WANDERBOOKS_META_TABLE = process.env.WANDERBOOKS_META_TABLE;
const WANDERBOOKS_SITE_HOST = process.env.WANDERBOOKS_SITE_HOST || "";
const WANDERBOOKS_META_USER  = process.env.WANDERBOOKS_META_USER;
const SEARCH_PROVIDER = process.env.SEARCH_PROVIDER || "tavily"; // "tavily" | "bedrock" (future — swap with no code change)
const TAVILY_API_KEY  = process.env.TAVILY_API_KEY  || "";

// ── Helpers ───────────────────────────────────────────────────────────────────

function resp(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type":                "application/json",
      "Access-Control-Allow-Origin":  "*",
      "Access-Control-Allow-Headers": "Content-Type,Authorization",
      "Access-Control-Allow-Methods": "GET,PUT,PATCH,DELETE,POST,OPTIONS",
    },
    body: JSON.stringify(body),
  };
}

function icsResp(icsString) {
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "text/calendar; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
    },
    body: icsString,
  };
}

// Runs one Athena query to completion and returns its rows as an array of
// plain objects keyed by column name (Athena's own GetQueryResults shape is
// {Rows: [{Data: [{VarCharValue}, ...]}, ...]} with the header as row 0 --
// every caller here wants the flattened form instead). Polls at a short
// interval since every query this route runs is against a few dozen KB of
// CloudFront logs -- these finish in a second or two, not the minutes a
// real data-warehouse query might take, so there's no reason to poll slowly
// and risk brushing up against API Gateway's 29s ceiling.
// Wanderbooks page views rolled up per adventure: /2200/index.html and
// /2200/210.html both count toward adventure 2200, named from the site
// owner's metadata ("2023 Bali", day 210's header). Pages outside an
// adventure folder (/, /finance.html, /about.html) stay as their own rows.
async function wanderbooksByAdventure(pages) {
  let adventures = {};
  if (WANDERBOOKS_META_TABLE && WANDERBOOKS_META_USER) {
    try {
      const r = await ddb.send(new GetCommand({
        TableName: WANDERBOOKS_META_TABLE,
        Key: { PK: `USER#${WANDERBOOKS_META_USER}`, SK: "META#ROOT" },
        ProjectionExpression: "adventures",
      }));
      adventures = r.Item?.adventures || {};
    } catch (err) {
      console.error("Wanderbooks metadata read failed (stats keep raw paths):", err.message);
    }
  }
  const groups = new Map();
  for (const { page, visits } of pages) {
    const n = Number(visits) || 0;
    const m = /^\/([^/]+)\/([^/]*)$/.exec(page || "");
    if (!m || !(adventures[m[1]] || /^\d+$/.test(m[1]))) {
      groups.set(page, { key: page, label: page, visits: n, pages: [] });
      continue;
    }
    const [, aid, file] = m;
    const adv = adventures[aid];
    if (!groups.has(aid)) groups.set(aid, { key: aid, label: adv?.description || `Adventure ${aid}`, visits: 0, pages: [] });
    const g = groups.get(aid);
    const day = file.replace(/\.html$/, "");
    const entry = (adv?.entries || []).find(e => e.day === day);
    g.visits += n;
    g.pages.push({ page, label: file === "" || file === "index.html" ? "Overview" : entry?.header || file, visits: n });
  }
  return [...groups.values()].sort((a, b) => b.visits - a.visits);
}

async function runAthenaQuery(sql, database, workgroup) {
  const { QueryExecutionId } = await athena.send(new StartQueryExecutionCommand({
    QueryString: sql,
    QueryExecutionContext: { Database: database },
    WorkGroup: workgroup,
  }));

  for (let i = 0; i < 40; i++) {
    const { QueryExecution } = await athena.send(new GetQueryExecutionCommand({ QueryExecutionId }));
    const state = QueryExecution.Status.State;
    if (state === "SUCCEEDED") break;
    if (state === "FAILED" || state === "CANCELLED") {
      throw new Error(`Athena query failed: ${QueryExecution.Status.StateChangeReason || state}`);
    }
    await new Promise(r => setTimeout(r, 400));
    if (i === 39) throw new Error("Athena query timed out");
  }

  const { ResultSet } = await athena.send(new GetQueryResultsCommand({ QueryExecutionId }));
  const [header, ...rows] = ResultSet.Rows;
  const columns = header.Data.map(c => c.VarCharValue);
  return rows.map(row => Object.fromEntries(columns.map((col, i) => [col, row.Data[i]?.VarCharValue ?? null])));
}

// Extract Cognito sub from API Gateway authorizer context
function getUserId(event) {
  const claims = event.requestContext?.authorizer?.claims;
  if (!claims?.sub) throw new Error("No sub in JWT claims");
  return claims.sub;
}

function pk(userId) { return `USER#${userId}`; }
function sk(entity, id) { return `${entity.toUpperCase()}#${id}`; }

// ── Archetype layer ──────────────────────────────────────────────────────────
// Step 1 of generalizing the backend toward a domain-general personal data
// store (see the Life Event Schema artifact): every EVENT# record's `type`
// maps to exactly one of four archetypes (Event/Account/Document/Rule).
// Previously this classification only existed in that doc and in a human's
// head -- it's now a real lookup table, and GET /archetype/{name} below is
// the first generic read path that doesn't require knowing Tripdeck has 17
// travel-specific event types. Deliberately additive: no existing route's
// behavior changes.
//
// "rule" is handled separately below, not through this map -- Watch
// records (the only real Rule instances on file) carry no `type` field at
// all (SK "WATCH#...", see runWatches), which is itself a finding from the
// schema work, not an oversight here.
const TYPE_ARCHETYPE = {
  flight: "event", hotel: "event", short_term_rental: "event", cruise: "event",
  car_rental: "event", train: "event", ferry: "event", bus: "event",
  call: "event", movie: "event", hike: "event", port_call: "event",
  task: "event", unknown: "event",
  document: "document", policy: "document", wishlist: "document",
  utility_account: "account", loyalty_account: "account",
};
function archetypeOf(type) { return TYPE_ARCHETYPE[type] || null; }

// Paged: a query stops at 1 MB. Past ~620 events the rest (ids sorting
// after the cut) never reached the app -- a mower and snowblower saved in
// Notes went missing from Inventory.
// The stored items themselves (data and updatedAt), for guarded writes.
async function queryAllItems(userId, prefix) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const result = await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":pk": pk(userId), ":prefix": prefix }, ExclusiveStartKey, ConsistentRead: true }));
    items.push(...(result.Items || []));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}
// Records with the version each was read at (_v), for the app to send back.
async function queryRecords(userId, prefix) {
  return (await queryAllItems(userId, prefix)).map(it => ({ ...it.data, _v: records.tokenOf(it) }));
}
async function queryAll(userId, prefix) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const result = await ddb.send(new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: { ":pk": pk(userId), ":prefix": prefix },
      ExclusiveStartKey,
    }));
    items.push(...(result.Items || []));
    ExclusiveStartKey = result.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items.map(item => item.data);
}

// Protected values (masking.js, FUTURE_ARCHITECTURE §18.17): every ordinary
// response masks hardware identifiers and authentication secrets; every
// write restores what came back masked, so a masked value never overwrites
// an original. Backups read the table directly and stay lossless.
const masking = require("./masking");
// Records (EVENT#, TRAVELER#, VISA#, CURRENCY#) are written only through
// records.js (FUTURE_ARCHITECTURE §18.20): a new revision per write, updates
// only from the version they were read at, explicit idempotent creation,
// deletions kept as markers. putItem/delItem below refuse a record key.
const records = require("./records");
const R = records.store({ dynamo: ddbClient, table: TABLE, log: m => console.log(m) });
const actorOf = userId => userId === OWNER_SUB ? "owner" : "user";
// A records.js refusal as the response the app understands: a code and the
// current version, never a value.
function recordError(e) {
  if (!e?.code || ![400, 403, 409, 410, 428].includes(e.status)) return null;
  return resp(e.status, { error: e.message, code: e.code, ...(e.current ? { v: e.current } : {}), ...(e.deletedAt ? { deletedAt: e.deletedAt } : {}) });
}
// One record saved from the app: an update names the version it was read at
// (_v), a new record says so with its idempotency key (_create). Restoring
// a deleted record is never a save (your decision: ⋯ → Restore).
async function saveRecord(userId, kind, id, body, data) {
  if (body._restore) throw Object.assign(new Error("restoring a deleted record is your decision, made through Restore"), { status: 403, code: "not-authorized" });
  const by = actorOf(userId);
  if (body._v) return R.update(userId, kind, id, data, String(body._v), { by, via: "app" });
  if (body._create) return R.create(userId, kind, id, data, { idem: String(body._create).slice(0, 80), by, via: "app" });
  throw Object.assign(new Error("a save must name the version it was based on, or say it creates a new record: reload and edit again"), { status: 428, code: "unversioned" });
}
// Your consent to send attachments unredacted (FUTURE_ARCHITECTURE §18.19):
// one consent per request, bound to you, the route and the exact bytes;
// single use (consumed by a conditional delete) within 10 minutes; never
// remembered. Without one the route answers 428 with a fresh consent id.
const CONSENT_MS = 10 * 60e3;
async function attachmentGate(userId, route, attachments, consentId) {
  const hash = llm.attachmentHash(attachments);
  if (!hash) return { proof: null };
  if (consentId) {
    try {
      await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { PK: pk(userId), SK: `CONSENT#${String(consentId).slice(0, 64)}` },
        ConditionExpression: "#d.#h = :h AND #d.#r = :r AND #d.#c > :min", ExpressionAttributeNames: { "#d": "data", "#h": "hash", "#r": "route", "#c": "createdAt" },
        ExpressionAttributeValues: { ":h": hash, ":r": route, ":min": new Date(Date.now() - CONSENT_MS).toISOString() } }));
      return { proof: { consentId, hash } };
    } catch (e) { if (e.name !== "ConditionalCheckFailedException") throw e; }   // used, expired, or for other attachments: ask again
  }
  const id = require("crypto").randomUUID();
  await putItem(userId, `CONSENT#${id}`, { id, route, hash, createdAt: new Date().toISOString(), attachments: attachments.length });
  // Consents never answered don't linger.
  for (const old of (await queryAll(userId, "CONSENT#")).filter(c => c.createdAt < new Date(Date.now() - CONSENT_MS).toISOString()))
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { PK: pk(userId), SK: `CONSENT#${old.id || ""}` } })).catch(() => {});
  return { refuse: resp(428, { needsAuthorization: "attachments", consentId: id, attachments: attachments.length,
    error: `${attachments.length === 1 ? "This attachment" : `These ${attachments.length} attachments`} would go to the AI model unredacted (they aren't masked). Send them anyway?` }) };
}
async function putItem(userId, skVal, data) {
  notRecord(skVal);
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { PK: pk(userId), SK: skVal, data, updatedAt: new Date().toISOString() },
  }));
}

// ── Passports: one source of truth ──────────────────────────────────────────
// Passports used to live ONLY embedded in the Traveler record (traveler.
// passports[]) -- the one identity-document type that didn't go through the
// same standalone Document-event path every other type (SSN, license,
// Medicare...) already used. Real risk, not just inconsistency: the
// identity-document email pipeline already creates a standalone Document
// for a forwarded passport photo, matched by travelerId -- completely
// disconnected from the embedded array the UI picker actually reads. One
// renewal forwarded by email would have silently created an invisible
// second passport record. Fix: standalone `document` Events (docType
// "Passport") are now the only place passports are WRITTEN. The embedded
// shape the client sends/expects (traveler.passports[], {id, country,
// number, expiry, imageKey, imageUrl}) is unchanged on the wire -- it's
// computed from Document records on read and synced to them on write, so
// no UI code needed to change. That's the "duplicated elsewhere, but one
// source of truth" the user asked for: a live-derived view, not a second
// independently-writable copy.
function passportToDocument(userId, travelerId, pp) {
  return {
    id: pp.id, type: "document", docType: "Passport", travelerId,
    confirmation: pp.number || null, checkOutDate: pp.expiry || null, visaCountry: pp.country || null,
    images: pp.imageKey ? [{ id: "img_" + pp.id, label: "Passport scan", s3Key: pp.imageKey, downloadUrl: pp.imageUrl || null }] : [],
    _saved: true, _source: "manual",
  };
}
function documentToPassport(doc) {
  const img = (doc.images || [])[0];
  return { id: doc.id, country: doc.visaCountry || "", number: doc.confirmation || "", expiry: doc.checkOutDate || "", imageKey: img?.s3Key || null, imageUrl: img?.downloadUrl || null };
}
async function loadPassportsForTraveler(userId, travelerId, allDocuments) {
  const docs = (allDocuments || await queryAll(userId, "EVENT#"))
    .filter(e => e.type === "document" && e.docType === "Passport" && e.travelerId === travelerId);
  return docs.map(documentToPassport);
}
// Called from PATCH /travelers/{id} with the incoming passports[] -- create/
// update a Document per passport, delete any existing passport Document for
// this traveler that's no longer in the list (removed via the UI).
// A passport whose Document was deleted isn't brought back by a traveler
// save (only by Restore).
async function syncPassportDocuments(userId, travelerId, passports) {
  const allEvents = await queryAll(userId, "EVENT#");
  const existing = allEvents.filter(e => e.type === "document" && e.docType === "Passport" && e.travelerId === travelerId);
  const incomingIds = new Set((passports || []).map(p => p.id));
  const by = actorOf(userId), via = "passports";
  const skipGone = e => { if (e.status === 410 || e.code === "exists") { console.log(`passport ${e.code}: not written`); return null; } throw e; };
  for (const pp of passports || []) {
    const doc = passportToDocument(userId, travelerId, pp);
    const out = await R.mutate(userId, "EVENT", pp.id, () => doc, { by, via }).catch(skipGone);
    if (out?.missing) await R.create(userId, "EVENT", pp.id, doc, { idem: `passport:${travelerId}:${pp.id}`, by, via }).catch(skipGone);
  }
  for (const e of existing.filter(e => !incomingIds.has(e.id)))
    await R.remove(userId, "EVENT", e.id, null, { by, via, reason: "removed from the traveler" }).catch(skipGone);
}

// Round-robin palette for the "year changed" title-color hint. Assignment
// order is persisted per-user (SK "YEARCOLORS") the first time a given year
// is seen, so every event dated in that year keeps reusing the same color.
const YEAR_COLOR_PALETTE = [
  "#dce8ff", "#ffe0dc", "#dcffe8", "#fff3cc", "#ecdcff",
  "#cff5ff", "#ffdcf0", "#e2ffd6", "#ffe8cc", "#dce0ff",
];

async function resolveYearColors(userId, years) {
  const uniqueYears = [...new Set(years.filter(y => y != null))].map(String);
  if (uniqueYears.length === 0) return {};

  let record = {};
  try {
    const result = await ddb.send(new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(userId), SK: "YEARCOLORS" },
    }));
    record = result.Item?.data || {};
  } catch (e) { /* no record yet -- start fresh */ }

  let changed = false;
  for (const y of uniqueYears) {
    if (!(y in record)) {
      record[y] = Object.keys(record).length;
      changed = true;
    }
  }
  if (changed) {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: { PK: pk(userId), SK: "YEARCOLORS", data: record, updatedAt: new Date().toISOString() },
    }));
  }

  const colorsByYear = {};
  for (const y of uniqueYears) colorsByYear[y] = YEAR_COLOR_PALETTE[record[y] % YEAR_COLOR_PALETTE.length];
  return colorsByYear;
}

function eventYear(e) {
  if (!e.date) return null;
  return new Date(e.date + "T12:00:00").getFullYear();
}

const notRecord = skVal => { if (records.RECORD_SK.test(skVal) || skVal.startsWith(records.MARKER)) throw new Error(`${skVal.split("#")[0]} records are written through records.js`); };
async function delItem(userId, skVal) {
  notRecord(skVal);
  await ddb.send(new DeleteCommand({
    TableName: TABLE,
    Key: { PK: pk(userId), SK: skVal },
  }));
}

// Image key pattern: images/<sub>/<itemId>/<field>
// Bedrock's vision API only accepts these four image types -- notably NOT
// HEIC, which is the default format an iPhone camera photo uploads as
// unless something along the way (Safari, the OS share sheet) happens to
// convert it. Passing an unsupported media_type straight through used to
// crash the whole request with an opaque 500 from Bedrock's own
// ValidationException; this normalizes common mislabels and otherwise
// signals the caller to skip that image rather than fail the whole batch.
const BEDROCK_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
function normalizeImageMediaType(contentType) {
  const ct = (contentType || "").toLowerCase();
  if (ct === "image/jpg") return "image/jpeg"; // common mislabel, same format Bedrock accepts under a different name
  if (BEDROCK_IMAGE_TYPES.has(ct)) return ct;
  return null; // unsupported (e.g. image/heic, application/octet-stream) -- caller should skip this image
}

function imageKey(userId, itemId, field) {
  return `images/${userId}/${itemId}/${field}`;
}

// ── Share helpers ─────────────────────────────────────────────────────────────

// Check if userId is a guest of any owner — returns ownerUserId or null
async function getOwnerForGuest(guestUserId) {
  // SHARE records are stored under owner's PK: USER#{owner} SK: SHARE#{guest}
  // We need a GSI or scan — use a dedicated GUEST record for O(1) lookup
  // GUEST record: PK: GUEST#{guestUserId}  SK: OWNER  data: { ownerUserId }
  try {
    const result = await ddb.send(new GetCommand({
      TableName: TABLE,
      Key: { PK: `GUEST#${guestUserId}`, SK: "OWNER" },
    }));
    return result.Item?.data?.ownerUserId || null;
  } catch { return null; }
}

// List all guests for an owner
async function getShares(ownerUserId) {
  const result = await ddb.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
    ExpressionAttributeValues: { ":pk": pk(ownerUserId), ":prefix": "SHARE#" },
  }));
  return (result.Items || []).map(item => item.data);
}

// Look up Cognito user by email
async function getCognitoUserByEmail(email) {
  const result = await cognito.send(new ListUsersCommand({
    UserPoolId: USER_POOL_ID,
    Filter: `email = "${email}"`,
    Limit: 1,
  }));
  return result.Users?.[0] || null;
}

async function makeUploadUrl(key, contentType) {
  return getSignedUrl(
    s3,
    new PutObjectCommand({
      Bucket: IMAGES_BUCKET,
      Key:    key,
      ContentType: contentType || "image/jpeg",
      // Note: do NOT include ServerSideEncryption here — it changes the
      // signature and causes a 403 when the browser PUT doesn't include it
    }),
    { expiresIn: UPLOAD_TTL }
  );
}

async function makeDownloadUrl(key) {
  return getSignedUrl(
    s3,
    new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: key }),
    { expiresIn: DOWNLOAD_TTL }
  );
}

// Matched case-insensitively as a substring against the cruiseLine field
// (e.g. "Celebrity Cruises" matches the "celebrity" key) -- used by
// /ai/find-itinerary to search the line's own domain directly for a
// sailing's day-by-day schedule, rather than relying solely on a generic
// query to happen to surface it via a third party.
const CRUISE_LINE_DOMAINS = {
  "royal caribbean": "royalcaribbean.com",
  "celebrity": "celebritycruises.com",
  "carnival": "carnival.com",
  "norwegian": "ncl.com",
  "princess": "princess.com",
  "holland america": "hollandamerica.com",
  "msc": "msccruisesusa.com",
  "viking": "vikingcruises.com",
  "cunard": "cunard.com",
  "azamara": "azamara.com",
  "oceania": "oceaniacruises.com",
  "regent": "rssc.com",
  "silversea": "silversea.com",
  "windstar": "windstarcruises.com",
  "seabourn": "seabourn.com",
  "disney": "disneycruise.disney.go.com",
};

// Bedrock is asked for "JSON only" everywhere in this file, but for a
// complex reasoning task (e.g. reconciling a port sequence's day-count
// against a known sailing length) it sometimes prefaces the answer with
// its own reasoning prose before the JSON block anyway. Stripping just the
// ```json fence markers -- the old approach -- leaves that leading prose
// in place and JSON.parse chokes on it, silently discarding an otherwise-
// correct answer. Slicing to the outermost {...} is robust to prose on
// either side, not just fenced code blocks.
function extractJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) throw new Error("No JSON object found in response");
  return JSON.parse(text.slice(start, end + 1));
}

// ── Web search abstraction ────────────────────────────────────────────────────
// Swap provider via SEARCH_PROVIDER env var — no code change needed
// Today: tavily | Future: bedrock (when AWS ships native web search)

async function webSearch(query, opts={}) {
  if (SEARCH_PROVIDER === "bedrock") {
    // Future: Bedrock native web search — not yet available
    // When AWS ships it, update params here only
    throw new Error("Bedrock web search not yet available — set SEARCH_PROVIDER=tavily");
  }
  // Tavily — simple REST call, no SDK, no open source deps
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: TAVILY_API_KEY,
      query,
      max_results: opts.maxResults || 5,
      search_depth: opts.depth || "basic",
      include_answer: true,
    }),
  });
  if (!res.ok) throw new Error(`Tavily error: ${res.status}`);
  const data = await res.json();
  // Return clean summary: answer + top result snippets
  const snippets = (data.results || []).map(r => `[${r.title}] ${r.content}`).join("\n");
  return { answer: data.answer || "", snippets, raw: data.results || [] };
}

// Ask Bedrock: did this watch trigger? Returns { triggered, confidence, evidence }
async function evaluateWatch(watch, searchResult) {
  const prompt = `You are evaluating whether a watch condition has been triggered.

Watch name: ${watch.name}
Trigger condition: "${watch.trigger}"

Web search results for "${watch.query}":
Answer: ${searchResult.answer}
${searchResult.snippets}

Today is ${new Date().toISOString().slice(0,10)}.

Extract any relevant dates from the results. For deadlines and submission windows, use the deadline date. For events with a start date, use the start date.

Respond ONLY with a JSON object — no other text:
{
  "triggered": true or false,
  "confidence": 0.0 to 1.0,
  "evidence": "one sentence explaining what you found including any specific dates",
  "suggestedDate": "YYYY-MM-DD or null — the most relevant date found (deadline, open date, or event start)",
  "eventTitle": "short specific title for the calendar event, e.g. Submit re:Invent CFP — deadline"
}`;

  const { text: answer } = await llm.ask("review", { content: prompt, maxTokens: 200 });
  const text = answer || "{}";
  try {
    return extractJson(text);
  } catch {
    return { triggered: false, confidence: 0, evidence: "Parse error", suggestedDate: null };
  }
}

// Run all active watches for owner — called by EventBridge scheduler
async function runWatches() {
  const watches = await queryAll(OWNER_SUB, "WATCH#");
  const active = watches.filter(w => w.active && !w.fired);
  console.log(`Running ${active.length} active watches`);

  for (const watch of active) {
    try {
      // Search the web
      const searchResult = await webSearch(watch.query);

      // Ask Claude if triggered
      const evaluation = await evaluateWatch(watch, searchResult);
      console.log(`Watch "${watch.name}": triggered=${evaluation.triggered} confidence=${evaluation.confidence}`);

      // Update lastChecked
      await putItem(OWNER_SUB, `WATCH#${watch.id}`, {
        ...watch,
        lastChecked: new Date().toISOString(),
        lastResult: evaluation.evidence,
      });

      // Only fire if high confidence
      if (evaluation.triggered && evaluation.confidence >= 0.85) {
        // Create the event from the template
        const newEvent = {
          ...watch.eventTemplate,
          id: `e_${Date.now().toString(36)}`,
          date: evaluation.suggestedDate || new Date().toISOString().slice(0,10),
          venueName: evaluation.eventTitle || watch.eventTemplate.venueName || watch.name,
          notes: `Auto-created by watch "${watch.name}"\nEvidence: ${evaluation.evidence}`,
          _autoCreated: true,
          // Without this, EditDrawer's isNew=!target._saved check treats every
          // watch-created event as a brand-new unsaved draft forever -- hiding
          // its delete button permanently, with no way to remove a bad one
          // from the UI at all.
          _saved: true,
        };
        await R.create(OWNER_SUB, "EVENT", newEvent.id, newEvent, { idem: `watch:${watch.id}`, via: "watch" });

        // Mark watch as fired
        await putItem(OWNER_SUB, `WATCH#${watch.id}`, {
          ...watch,
          fired: true,
          firedAt: new Date().toISOString(),
          firedEvidence: evaluation.evidence,
          createdEventId: newEvent.id,
        });

        // Notify owner
        if (ALERT_TOPIC) {
          await snsClient.send(new PublishCommand({
            TopicArn: ALERT_TOPIC,
            Subject: `LifeDeck Watch fired: ${watch.name}`,
            Message: `Your watch "${watch.name}" triggered!\n\nEvidence: ${evaluation.evidence}\n\nAn event has been created in your LifeDeck for ${newEvent.date}.\n\nOpen LifeDeck to review: ${process.env.APP_URL || ""}`,
          }));
        }
      }
    } catch (err) {
      console.error(`Watch "${watch.name}" error:`, err);
    }
  }
}

// ── Settings + iCal token ──────────────────────────────────────────────────────

const DEFAULT_SETTINGS = {
  pendingApprovalEscalationHours: 24,
  actionOverdueEscalationHours: 48,
};

async function getSettings(userId) {
  const result = await ddb.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: pk(userId), SK: "SETTINGS" },
  }));
  return { ...DEFAULT_SETTINGS, ...(result.Item?.data || {}) };
}

async function getIcalToken(userId) {
  const result = await ddb.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: pk(userId), SK: "ICAL_TOKEN" },
  }));
  return result.Item?.data?.token || null;
}

async function regenerateIcalToken(userId) {
  const oldToken = await getIcalToken(userId);
  if (oldToken) {
    await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { PK: `ICALTOKEN#${oldToken}`, SK: "OWNER" } }));
  }
  const token = randomBytes(24).toString("base64url");
  await putItem(userId, "ICAL_TOKEN", { token, createdAt: new Date().toISOString() });
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: { PK: `ICALTOKEN#${token}`, SK: "OWNER", data: { ownerUserId: userId }, updatedAt: new Date().toISOString() },
  }));
  return token;
}

async function resolveIcalToken(token) {
  const result = await ddb.send(new GetCommand({
    TableName: TABLE,
    Key: { PK: `ICALTOKEN#${token}`, SK: "OWNER" },
  }));
  return result.Item?.data?.ownerUserId || null;
}

// Same period-grouping logic as the frontend's groupBillsByPeriod (a bill
// can be split across multiple meters covering the exact same period), plus
// month-over-month and year-over-year deltas -- computed here rather than
// handed to the model as raw billHistory so the AI review reports numbers
// we've already verified arithmetically instead of re-deriving them itself.
function summarizeUtilityTrends(events) {
  const accounts = events.filter(e => e.type === "utility_account");
  const pctChange = (curr, base) => (curr != null && base) ? Math.round(((curr - base) / base) * 1000) / 10 : null;

  return accounts.map(a => {
    const groups = new Map();
    for (const b of (a.billHistory || [])) {
      const key = (b.periodStart && b.periodEnd) ? `${b.periodStart}_${b.periodEnd}` : (b.statementDate || b.id);
      let g = groups.get(key);
      if (!g) { g = { statementDate: b.statementDate, periodStart: b.periodStart, totalAmount: null, usageAmount: null, usageUnit: b.usageUnit }; groups.set(key, g); }
      if (b.totalAmount != null) g.totalAmount = (g.totalAmount || 0) + (Number(b.totalAmount) || 0);
      if (b.usageAmount != null) g.usageAmount = (g.usageAmount || 0) + b.usageAmount;
      if (!g.usageUnit && b.usageUnit) g.usageUnit = b.usageUnit;
      if (b.statementDate && (!g.statementDate || b.statementDate > g.statementDate)) g.statementDate = b.statementDate;
    }
    const periods = [...groups.values()].sort((x, y) => (y.statementDate || "").localeCompare(x.statementDate || ""));
    const latest = periods[0], prevMonth = periods[1];
    const yoy = latest && (latest.periodStart || latest.statementDate)
      ? periods.find(p => {
          const pRef = p.periodStart || p.statementDate;
          if (!pRef) return false;
          const ref = new Date((latest.periodStart || latest.statementDate) + "T12:00:00");
          const pd = new Date(pRef + "T12:00:00");
          return pd.getFullYear() === ref.getFullYear() - 1 && pd.getMonth() === ref.getMonth();
        }) || null
      : null;
    const effRate = p => (p?.usageAmount && p.totalAmount != null) ? p.totalAmount / p.usageAmount : null;

    if (!latest) return null;
    return {
      provider: a.provider, utilityType: a.utilityType,
      latestBillDate: latest.statementDate, latestTotalAmount: latest.totalAmount,
      latestUsageAmount: latest.usageAmount, usageUnit: latest.usageUnit,
      usageChangeVsPriorMonthPct: prevMonth ? pctChange(latest.usageAmount, prevMonth.usageAmount) : null,
      costChangeVsPriorMonthPct: prevMonth ? pctChange(latest.totalAmount, prevMonth.totalAmount) : null,
      effectiveRateChangeVsPriorMonthPct: prevMonth ? pctChange(effRate(latest), effRate(prevMonth)) : null,
      usageChangeVsYearAgoPct: yoy ? pctChange(latest.usageAmount, yoy.usageAmount) : null,
      costChangeVsYearAgoPct: yoy ? pctChange(latest.totalAmount, yoy.totalAmount) : null,
      effectiveRateChangeVsYearAgoPct: yoy ? pctChange(effRate(latest), effRate(yoy)) : null,
    };
  }).filter(Boolean);
}

async function queryPendingApproval() {
  const result = await scanAll({
    TableName: PENDING_TABLE,
    FilterExpression: "#s = :pending",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":pending": "pending_approval" },
  });
  return result.Items || [];
}

// ── GET /calendar/{token} — unauthenticated public feed ────────────────────────
async function handleCalendarFeed(token) {
  if (!token) return resp(404, { error: "Not found" });
  const ownerUserId = await resolveIcalToken(token);
  if (!ownerUserId) return resp(404, { error: "Not found" });

  const [events, watches, pendingItems] = await Promise.all([
    queryAll(ownerUserId, "EVENT#"),
    queryAll(ownerUserId, "WATCH#"),
    ownerUserId === OWNER_SUB ? queryPendingApproval() : Promise.resolve([]),
  ]);

  return icsResp(buildIcsFeed({ events: masking.maskRecords(events), watches, pendingItems: masking.maskRecords(pendingItems) }));
}

// AWS's ListFoundationModels response has NO "replaces"/"successor" field --
// confirmed by inspecting the real response (only modelId/modelName/
// modelLifecycle). So "next viable model" can only ever be a heuristic
// guess, never an AWS-certified answer -- this picks the newest ACTIVE
// model that shares the current one's tier name (sonnet/opus/haiku/fable),
// which is the best signal available without an authoritative source.
function modelTier(modelId, modelName) {
  const m = `${modelId} ${modelName || ""}`.toLowerCase().match(/sonnet|opus|haiku|fable/);
  return m ? m[0] : null;
}
function pickSuccessorCandidate(allModels, current) {
  const tier = modelTier(current.modelId, current.modelName);
  const candidates = allModels.filter(m =>
    m.modelId !== current.modelId &&
    (m.modelLifecycle?.status || "ACTIVE") === "ACTIVE" &&
    (!tier || modelTier(m.modelId, m.modelName) === tier)
  );
  if (!candidates.length) return null;
  candidates.sort((a, b) => new Date(b.modelLifecycle?.startOfLifeTime || 0) - new Date(a.modelLifecycle?.startOfLifeTime || 0));
  return candidates[0];
}
// Recommend switching 2 weeks before the point standard access actually
// narrows (publicExtendedAccessTime), falling back to 2 weeks before hard
// end-of-life if that date isn't set -- never earlier than today.
function suggestEffectiveDate(lifecycle) {
  const anchor = lifecycle.publicExtendedAccessTime || lifecycle.endOfLifeTime;
  if (!anchor) return new Date().toISOString().slice(0, 10);
  const d = new Date(anchor);
  d.setDate(d.getDate() - 14);
  const now = new Date();
  return (d > now ? d : now).toISOString().slice(0, 10);
}

// A pending model migration is "just another event to be tracked" -- rather
// than leave it as an email + a Settings-only card, it's mirrored onto the
// same dashboard/calendar stream as every other tracked item (type "task",
// generic/non-travel -- see App.jsx's ICONS/TYPE_COLORS), with real checkable
// actions for the two file edits still outstanding. One deterministic id
// (a singleton, like the MODELMIGRATION settings record itself) since
// there's only ever one live migration concern at a time.
const BEDROCK_MIGRATION_TASK_ID = "e_bedrock_model_migration";
async function upsertBedrockMigrationTaskEvent(migration) {
  const notes = `Bedrock model ${migration.currentModelName || migration.currentModelId} is ${migration.currentLifecycleStatus}.`
    + (migration.candidateModelName ? ` Suggested replacement: ${migration.candidateModelName} (${migration.candidateModelId}) -- AWS doesn't certify a successor, this is a same-tier/newest-ACTIVE guess.` : "")
    + ` See Settings > Bedrock model migration to approve/dismiss.`;
  const task = {
    id: BEDROCK_MIGRATION_TASK_ID,
    type: "task",
    date: migration.suggestedEffectiveDate,
    venueName: `Bedrock model migration: ${migration.currentModelName || migration.currentModelId}`,
    notes,
    actions: [
      { id: "act_test_replacement", text: "Settings > AI models: replay-test the replacement (and shadow it a few days)", daysBefore: 0, done: false },
      { id: "act_switch_model", text: "Settings > AI models: switch the tasks on the retiring model", daysBefore: 0, done: false },
    ],
    _saved: true,
    _source: "system",
  };
  // A system record: re-created for each migration, unless you deleted it
  // yourself (its marker stands, and it stays gone).
  const out = await R.mutate(OWNER_SUB, "EVENT", BEDROCK_MIGRATION_TASK_ID, () => task, { via: "model-migration" }).catch(e => { if (e.status === 410) return null; throw e; });
  if (out?.missing) await R.create(OWNER_SUB, "EVENT", BEDROCK_MIGRATION_TASK_ID, task, { idem: `migration:${migration.currentModelId}:${migration.suggestedEffectiveDate}`, via: "model-migration" })
    .catch(e => { if (e.status === 410 || e.status === 409) return null; throw e; });
}
async function clearBedrockMigrationTaskEvent() {
  await R.remove(OWNER_SUB, "EVENT", BEDROCK_MIGRATION_TASK_ID, null, { via: "model-migration", marker: false }).catch(e => { if (e.status === 410) return null; throw e; });
}

// ── Bedrock model lifecycle check — called daily alongside runWatches() ────────
// Answers "do we wait for Bedrock to fail, like WanderBooks did, or catch it
// before the model is retired" -- Bedrock's own ListFoundationModels API
// exposes a real modelLifecycle.status (ACTIVE/LEGACY/...) plus
// legacyTime/publicExtendedAccessTime/endOfLifeTime for the model actually
// the Inbox task runs on (Settings > AI models, see llm.js). This asks AWS directly
// instead of guessing or waiting for InvokeModel to start erroring.
//
// Deliberately stops short of auto-switching the model: AWS gives no
// certified successor, a swap can change extraction behavior/cost, and it
// touches two separate repos' deploys -- so this stages a reviewable
// MODELMIGRATION record (Settings > Bedrock model migration) with a named
// candidate + suggested date for the owner to approve or dismiss, rather than
// silently applying it.
async function checkBedrockModelLifecycle() {
  try {
    // The Inbox model (Settings > AI models), whoever makes it.
    const BEDROCK_MODEL = (await llm.modelFor("map")).id;
    const baseModelId = BEDROCK_MODEL.replace(/^(us|eu|apac)\./, "");
    const result = await bedrockControl.send(new ListFoundationModelsCommand({}));
    const allModels = result.modelSummaries || [];
    const match = allModels.find(m => m.modelId === baseModelId);
    if (!match) {
      console.error(`Bedrock lifecycle check: model "${baseModelId}" (from BEDROCK_MODEL="${BEDROCK_MODEL}") not found in ListFoundationModels -- it may already be fully removed.`);
      return;
    }
    const lifecycle = match.modelLifecycle || {};

    if (!lifecycle.status || lifecycle.status === "ACTIVE") {
      // Healthy. If a prior suggestion is sitting there for a model that's
      // no longer the configured one, the migration already happened
      // (manually, elsewhere) -- clear it rather than leave a stale card.
      let existing = null;
      try {
        const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(OWNER_SUB), SK: "MODELMIGRATION" } }));
        existing = r.Item?.data || null;
      } catch (_) {}
      if (existing && existing.currentModelId !== baseModelId) {
        await delItem(OWNER_SUB, "MODELMIGRATION");
        await clearBedrockMigrationTaskEvent();
      }
      return;
    }

    if (!ALERT_TOPIC) return;
    const fmt = d => d ? new Date(d).toISOString().slice(0, 10) : "not set";
    await snsClient.send(new PublishCommand({
      TopicArn: ALERT_TOPIC,
      Subject: `LifeDeck: Bedrock model ${baseModelId} is ${lifecycle.status}`,
      Message: `The Bedrock model currently configured (${BEDROCK_MODEL}, Settings > AI models) is no longer ACTIVE.\n\n`
        + `Status: ${lifecycle.status}\n`
        + `Legacy since: ${fmt(lifecycle.legacyTime)}\n`
        + `Public extended access until: ${fmt(lifecycle.publicExtendedAccessTime)}\n`
        + `End of life: ${fmt(lifecycle.endOfLifeTime)}\n\n`
        + `A candidate replacement + suggested switch date is staged in `
        + `Settings > Bedrock model migration for review -- this isn't `
        + `applied automatically.\n\n`
        + `This alert will repeat daily until the model id is updated.`,
    }));

    // Don't clobber a decision the owner already made (approved/dismissed) --
    // only (re)write the record while no decision has been recorded yet, or
    // refresh the computed facts (dates, candidate) on an existing pending
    // one so it stays current if checked again before being acted on.
    let existing = null;
    try {
      const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(OWNER_SUB), SK: "MODELMIGRATION" } }));
      existing = r.Item?.data || null;
    } catch (_) {}
    if (existing && existing.status !== "pending") return;

    const candidate = pickSuccessorCandidate(allModels, match);
    const migration = {
      status: "pending",
      currentModelId: baseModelId,
      currentModelName: match.modelName,
      currentLifecycleStatus: lifecycle.status,
      legacyTime: lifecycle.legacyTime || null,
      publicExtendedAccessTime: lifecycle.publicExtendedAccessTime || null,
      endOfLifeTime: lifecycle.endOfLifeTime || null,
      candidateModelId: candidate?.modelId || null,
      candidateModelName: candidate?.modelName || null,
      suggestedEffectiveDate: suggestEffectiveDate(lifecycle),
      computedAt: new Date().toISOString(),
    };
    await putItem(OWNER_SUB, "MODELMIGRATION", migration);
    await upsertBedrockMigrationTaskEvent(migration);
  } catch (err) {
    console.error("Bedrock lifecycle check failed:", err.message);
  }
}

// ── Escalation failsafe — called daily alongside runWatches() ──────────────────
async function runEscalations() {
  const settings = await getSettings(OWNER_SUB);
  const now = Date.now();
  const escalated = [];

  // Pending-approval items stuck past threshold
  const pendingItems = await queryPendingApproval();
  for (const item of pendingItems) {
    if (item.escalatedAt) continue;
    const extractedAt = new Date(item.extracted_at || item.created_at).getTime();
    const hoursWaiting = (now - extractedAt) / 36e5;
    if (hoursWaiting >= settings.pendingApprovalEscalationHours) {
      escalated.push(`Pending approval overdue: "${item.title || "Untitled"}" (waiting ${Math.floor(hoursWaiting)}h)`);
      await ddb.send(new UpdateCommand({
        TableName: PENDING_TABLE,
        Key: { PK: item.PK, SK: item.SK },
        UpdateExpression: "SET escalatedAt = :now",
        ExpressionAttributeValues: { ":now": new Date().toISOString() },
      }));
    }
  }

  // Overdue, un-done actions on events
  const events = await queryAll(OWNER_SUB, "EVENT#");
  for (const event of events) {
    if (event.draft) continue; // draft cruise: no reminder emails until booked
    const overdue = a => {
      if (a.done || a.escalatedAt) return null;
      const triggerDate = computeActionTriggerDate(event, a);
      if (!triggerDate) return null;
      const hoursOverdue = (now - new Date(triggerDate + "T12:00:00Z").getTime()) / 36e5;
      return hoursOverdue >= settings.actionOverdueEscalationHours ? hoursOverdue : null;
    };
    const due = (event.actions || []).filter(a => overdue(a) != null);
    if (!due.length) continue;
    // Marked on the record as it is now (an action done meanwhile isn't).
    const at = new Date().toISOString();
    const out = await R.mutate(OWNER_SUB, "EVENT", event.id, d => {
      const ids = new Set((d.actions || []).filter(a => overdue(a) != null).map(a => a.id));
      return ids.size ? { ...d, actions: d.actions.map(a => ids.has(a.id) ? { ...a, escalatedAt: at } : a) } : null;
    }, { via: "escalation" }).catch(e => { if (e.status === 410) return null; throw e; });
    if (out?.changed) for (const a of due) escalated.push(`Action overdue: "${a.text || "Reminder"}" on ${eventLabel(event)} (${Math.floor(overdue(a))}h overdue)`);
  }

  if (escalated.length && ALERT_TOPIC) {
    await snsClient.send(new PublishCommand({
      TopicArn: ALERT_TOPIC,
      Subject: `LifeDeck — ${escalated.length} item(s) need attention`,
      Message: `The following items are overdue in your LifeDeck:\n\n${escalated.join("\n")}\n\nOpen LifeDeck to review: ${process.env.APP_URL || ""}`,
    }));
  }
}

function eventLabel(event) {
  const route = [event.fromCity, event.toCity].filter(Boolean).join(" → ");
  return event.venueName || event.ship || (route && event.layoverCity ? `${route} via ${event.layoverCity}` : route) || event.type || "event";
}

// Bedrock spend, month to date, from Cost Explorer (Systems > Bedrock usage).
// Each Claude model bills as its own "... (Amazon Bedrock Edition)" service,
// so anything with "Bedrock" in the service name counts. Refreshed by the
// daily schedule on Sundays only (Cost Explorer charges per request) and
// kept as BEDROCKUSAGE with one snapshot per Sunday. Cost Explorer's End is
// exclusive and lags about a day, so a Sunday-the-1st snapshot reports the
// month that just ended.
const costExplorer = new CostExplorerClient({ region: "us-east-1" });
async function refreshBedrockUsage() {
  const now = new Date();
  const ymd = d => d.toISOString().slice(0, 10);
  const end = ymd(now);
  const ref = new Date(now.getTime() - 864e5);   // month the data through yesterday belongs to
  const monthStart = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1));
  const prevStart = new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() - 1, 1));
  const r = await costExplorer.send(new GetCostAndUsageCommand({
    TimePeriod: { Start: ymd(prevStart), End: end },
    Granularity: "MONTHLY",
    Metrics: ["UnblendedCost"],
    GroupBy: [{ Type: "DIMENSION", Key: "SERVICE" }],
  }));
  const months = (r.ResultsByTime || []).map(t => {
    const models = (t.Groups || [])
      .filter(g => /bedrock/i.test(g.Keys[0]))
      .map(g => ({ name: g.Keys[0].replace(/\s*\(Amazon Bedrock Edition\)/i, ""), amount: +(+g.Metrics.UnblendedCost.Amount).toFixed(2) }))
      .filter(m => m.amount > 0)
      .sort((a, b) => b.amount - a.amount);
    return { month: t.TimePeriod.Start.slice(0, 7), through: t.TimePeriod.End, total: +models.reduce((a, m) => a + m.amount, 0).toFixed(2), models };
  });
  const cur = months.find(m => m.month === ymd(monthStart).slice(0, 7)) || { month: ymd(monthStart).slice(0, 7), through: end, total: 0, models: [] };
  const prev = months.find(m => m.month === ymd(prevStart).slice(0, 7)) || null;
  let existing = null;
  try {
    const g = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(OWNER_SUB), SK: "BEDROCKUSAGE" } }));
    existing = g.Item?.data || null;
  } catch (_) {}
  const snapshots = [{ date: end, month: cur.month, total: cur.total }, ...(existing?.snapshots || []).filter(x => x.date !== end)].slice(0, 26);
  const data = { updatedAt: now.toISOString(), current: cur, previous: prev, snapshots };
  await putItem(OWNER_SUB, "BEDROCKUSAGE", data);
  return data;
}

// ── Handler ───────────────────────────────────────────────────────────────────

exports.handler = async (event) => {
  // Analyze runs here when the API Lambda invokes itself (analyze.js).
  if (event.analyzeJob) return require("./analyze").run(event.analyzeJob);

  // ── EventBridge Scheduler trigger ─────────────────────────────────────────
  // Fired on a schedule — not an API Gateway request
  if (event.source === "aws.scheduler" || event["detail-type"] === "LifeDeck Watch Runner") {
    await runWatches();
    await runEscalations();
    await checkBedrockModelLifecycle();
    if (new Date().getUTCDay() === 0) {
      try { await refreshBedrockUsage(); } catch (e) { console.error("Bedrock usage refresh failed:", e.message); }
    }
    return { statusCode: 200, body: "Watches + escalations + Bedrock lifecycle check complete" };
  }

  const method   = event.httpMethod;
  const resource = event.resource;
  const pathParams = event.pathParameters || {};
  let body = {};
  try { body = event.body ? JSON.parse(event.body) : {}; } catch (_) {}

  // ── GET /calendar/{token} — public, unauthenticated feed ──────────────────
  if (method === "GET" && resource === "/calendar/{token}") {
    return await handleCalendarFeed(pathParams.token);
  }

  let userId;
  try { userId = getUserId(event); }
  catch (e) { return resp(401, { error: "Unauthorized" }); }

  try {

    // Who may call what. Sign-up is open (a guest makes an account, then the
    // owner shares with it), so an account nobody has shared with gets only
    // the "access pending" screen: GET /data says so and /notify/signup tells
    // the owner. The AWS controls, watches, model migration and card ledger
    // are the owner's alone; heat, doors, home status, AI models and Ask
    // check for themselves below.
    if (userId !== OWNER_SUB) {
      if (OWNER_ONLY.test(resource || "")) return resp(403, { error: "Owner only" });
      const pendingOk = (method === "GET" && resource === "/data") || (method === "POST" && resource === "/notify/signup");
      if (!pendingOk && !(await getOwnerForGuest(userId))) return resp(403, { error: "Access pending" });
    }

    // Block writes for guests — guests can only read
    const WRITE_METHODS = ["PUT","PATCH","DELETE"];
    const isShareOrAiRoute = resource?.startsWith("/shares") || resource?.startsWith("/ai") || resource?.startsWith("/images");
    if(WRITE_METHODS.includes(method) && !isShareOrAiRoute) {
      const ownerCheck = await getOwnerForGuest(userId);
      if(ownerCheck) return resp(403, { error: "Read-only access" });
    }

    // ── GET /data ─────────────────────────────────────────────────────────────
    if (method === "GET" && resource === "/data") {
      const ownerUserId = await getOwnerForGuest(userId);
      const isGuest = !!ownerUserId;
      const isOwner = userId === OWNER_SUB;

      // Block unshared users — not owner and not a guest
      if (!isOwner && !isGuest) {
        return resp(200, { pendingAccess: true, events: [], travelers: [], visas: [], currencies: [] });
      }

      const targetUserId = ownerUserId || userId;
      const [events, travelers, visas, currencies] = await Promise.all([
        queryRecords(targetUserId, "EVENT#"),
        queryRecords(targetUserId, "TRAVELER#"),
        queryRecords(targetUserId, "VISA#"),
        queryRecords(targetUserId, "CURRENCY#"),
      ]);

      // Passports are computed from Document records, not read from the
      // traveler record itself -- see syncPassportDocuments above. Reuses
      // the `events` already fetched above rather than a second query.
      const passportDocs = events.filter(e => e.type === "document" && e.docType === "Passport");
      travelers.forEach(t => { t.passports = passportDocs.filter(d => d.travelerId === t.id).map(documentToPassport); });

      let ownerName = null;
      if(isGuest) {
        const shares = await getShares(targetUserId);
        const myShare = shares.find(s => s.guestUserId === userId);
        ownerName = myShare?.ownerName || "Shared";
      }

      return resp(200, { events: masking.maskRecords(events), travelers, visas, currencies, isGuest, ownerName });
    }

    // ── GET /archetype/{name} ────────────────────────────────────────────────
    // The generic read path: one of event|account|document|rule, returning
    // every record of that archetype regardless of which specific type it
    // is. Same owner/guest resolution as GET /data -- this is a read
    // shape, not a new permission model (that's a later step, see the
    // comment on TYPE_ARCHETYPE above).
    //
    // Query params, all optional and combinable:
    //   types=flight,hotel,cruise   -- narrow to specific types within the
    //                                  archetype ("a journey" is Event, but
    //                                  not every call/movie/hike is one)
    //   from=YYYY-MM-DD / to=YYYY-MM-DD -- inclusive range on `date`
    //   includeDrafts=1            -- also return draft cruises (being
    //                                  considered, not booked: draft:true +
    //                                  draftPlan). Left out by default so
    //                                  "events" means things happening.
    //   outcomeLabel=cholesterol   -- instead of returning records, search
    //                                  every item's outcomes[] for a
    //                                  case-insensitive label match and
    //                                  return a flat reading series (date,
    //                                  value, range, evaluation) across
    //                                  every matching event -- this is the
    //                                  same transform LabsTab's trend chart
    //                                  already does client-side, now a
    //                                  real backend capability instead of
    //                                  logic only the Tripdeck UI can do.
    if (method === "GET" && resource === "/archetype/{name}") {
      const name = pathParams.name;
      if (!["event", "account", "document", "rule"].includes(name)) {
        return resp(404, { error: `Unknown archetype "${name}" -- expected one of: event, account, document, rule` });
      }
      const ownerUserId = await getOwnerForGuest(userId);
      const isOwner = userId === OWNER_SUB;
      if (!isOwner && !ownerUserId) return resp(200, { archetype: name, count: 0, items: [] });
      const targetUserId = ownerUserId || userId;

      let items;
      if (name === "rule") {
        // Watch records carry no `type` field at all -- queried by SK
        // prefix directly, same as runWatches() does, rather than through
        // TYPE_ARCHETYPE.
        items = await queryAll(targetUserId, "WATCH#");
      } else {
        const events = await queryAll(targetUserId, "EVENT#");
        items = events.filter(e => archetypeOf(e.type) === name);
      }

      const qs = event.queryStringParameters || {};
      if (!["1", "true"].includes(String(qs.includeDrafts || "").toLowerCase())) {
        items = items.filter(i => !i.draft);
      }
      if (qs.types) {
        const wanted = new Set(qs.types.split(",").map(t => t.trim().toLowerCase()).filter(Boolean));
        items = items.filter(i => wanted.has((i.type || "").toLowerCase()));
      }
      if (qs.from) items = items.filter(i => i.date && i.date >= qs.from);
      if (qs.to)   items = items.filter(i => i.date && i.date <= qs.to);

      if (qs.outcomeLabel) {
        const needle = qs.outcomeLabel.trim().toLowerCase();
        const readings = [];
        for (const i of items) {
          for (const o of (i.outcomes || [])) {
            if ((o.label || "").toLowerCase().includes(needle)) {
              readings.push({ date: i.date, eventId: i.id, eventType: i.type, label: o.label, value: o.value, range: o.range, evaluation: o.evaluation });
            }
          }
        }
        readings.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
        return resp(200, { archetype: name, mode: "outcomes", query: qs.outcomeLabel, count: readings.length, readings });
      }

      return resp(200, { archetype: name, mode: "records", count: items.length, items: masking.maskRecords(items) });
    }

    // ── GET /person/{id} ─────────────────────────────────────────────────────
    // "User info spread across Travelers, Identity, Membership, Loyalty" --
    // consolidated the same way /archetype does for types: every Document
    // and Account whose travelerId matches, pulled together by the one
    // link that already exists (travelerId), not a new storage shape.
    // Passports are included in `documents` like any other identity
    // document now (see syncPassportDocuments) -- no special-cased shape
    // here the way GET /data still carries for UI backward-compatibility.
    //
    // {id} = "me" resolves to the owner's own traveler -- Settings' "This
    // is me" (settings.selfTravelerId); 404 if that isn't set yet. isSelf
    // marks that traveler on any /person read.
    if (method === "GET" && resource === "/person/{id}") {
      const ownerUserId = await getOwnerForGuest(userId);
      const isOwner = userId === OWNER_SUB;
      if (!isOwner && !ownerUserId) return resp(200, { person: null });
      const targetUserId = ownerUserId || userId;

      const [travelers, events, settings] = await Promise.all([
        queryAll(targetUserId, "TRAVELER#"),
        queryAll(targetUserId, "EVENT#"),
        getSettings(targetUserId),
      ]);
      const selfId = settings?.selfTravelerId || null;
      // A shared guest's "me" isn't the owner -- guests have no traveler.
      if (pathParams.id === "me" && !isOwner) return resp(404, { error: `"me" is only defined for the owner` });
      const travelerId = pathParams.id === "me" ? selfId : pathParams.id;
      if (!travelerId) return resp(404, { error: `"me" isn't set -- pick your traveler under Settings -> This is me` });
      const traveler = travelers.find(t => t.id === travelerId);
      if (!traveler) return resp(404, { error: `No traveler "${travelerId}"` });

      const documents = events.filter(e => archetypeOf(e.type) === "document" && e.travelerId === travelerId);
      const accounts  = events.filter(e => archetypeOf(e.type) === "account"  && e.travelerId === travelerId);

      return resp(200, {
        person: { id: traveler.id, name: traveler.name, dob: traveler.dob || null, isSelf: traveler.id === selfId },
        documents: masking.maskRecords(documents), accounts: masking.maskRecords(accounts),
      });
    }

    // ── POST /notify/signup ───────────────────────────────────────────────────
    // Called after a new user signs up — notifies owner via SNS
    if (method === "POST" && resource === "/notify/signup") {
      const { email } = body;
      if (ALERT_TOPIC && email) {
        await snsClient.send(new PublishCommand({
          TopicArn: ALERT_TOPIC,
          Subject: "LifeDeck — New signup request",
          Message: `Someone signed up at your LifeDeck:\n\nEmail: ${email}\n\nIf you know this person, open LifeDeck and tap 👥 to share access.\nIf not, no action needed — they cannot see any data.`,
        }));
      }
      return resp(200, { ok: true });
    }
    if (method === "GET" && resource === "/shares") {
      const shares = await getShares(userId);
      return resp(200, { shares });
    }

    // ── POST /shares ──────────────────────────────────────────────────────────
    // Invite a guest by email. If they have a Cognito account, link immediately.
    // Body: { email, name }
    if (method === "POST" && resource === "/shares") {
      const { email, name } = body;
      if (!email) return resp(400, { error: "email required" });

      // Look up guest's Cognito sub
      const cognitoUser = await getCognitoUserByEmail(email.toLowerCase().trim());
      if (!cognitoUser) {
        return resp(404, { error: "No account found for that email. Ask them to sign up first." });
      }

      const guestUserId = cognitoUser.Username; // Cognito sub
      const guestEmail  = cognitoUser.Attributes?.find(a=>a.Name==="email")?.Value || email;

      if (guestUserId === userId) {
        return resp(400, { error: "Cannot share with yourself" });
      }

      const shareData = {
        guestUserId,
        guestEmail,
        guestName: name || guestEmail,
        ownerUserId: userId,
        // The sharer's name as Cognito has it (else the part of their email before @).
        ownerName: (c => c?.given_name || c?.name || String(c?.email || "").split("@")[0] || "Owner")(event.requestContext?.authorizer?.claims),
        addedAt: new Date().toISOString(),
        role: "readonly",
      };

      // Write SHARE# record under owner
      await ddb.send(new PutCommand({
        TableName: TABLE,
        Item: { PK: pk(userId), SK: `SHARE#${guestUserId}`, data: shareData, updatedAt: new Date().toISOString() },
      }));

      // Write GUEST# record under guest for O(1) lookup on their login
      await ddb.send(new PutCommand({
        TableName: TABLE,
        Item: { PK: `GUEST#${guestUserId}`, SK: "OWNER", data: { ownerUserId: userId, ownerName: "LifeDeck" }, updatedAt: new Date().toISOString() },
      }));

      return resp(200, { ok: true, share: shareData });
    }

    // ── DELETE /shares/{guestId} ──────────────────────────────────────────────
    if (method === "DELETE" && resource === "/shares/{guestId}") {
      const guestUserId = pathParams.guestId;

      // Remove SHARE# under owner
      await delItem(userId, `SHARE#${guestUserId}`);

      // Remove GUEST# lookup record
      await ddb.send(new DeleteCommand({
        TableName: TABLE,
        Key: { PK: `GUEST#${guestUserId}`, SK: "OWNER" },
      }));

      return resp(200, { ok: true });
    }

    // ── PUT /data ─────────────────────────────────────────────────────────────
    // The whole-list save is retired: it wrote every record it was sent, so
    // an old copy could overwrite newer edits or bring deleted records back.
    // Records are saved one at a time, each from the version it was read at.
    if (method === "PUT" && resource === "/data") {
      return resp(410, { error: "this app version saves the whole list, which is retired: reload LifeDeck", code: "retired" });
    }

    // ── PATCH /events/{id} ────────────────────────────────────────────────────
    if (method === "PATCH" && resource === "/events/{id}") {
      try {
        // What came back masked keeps the stored original (never overwritten);
        // the write is conditional on the version, so the original restored
        // is the one stored at that version, never an outdated one.
        const cur = await R.read(userId, "EVENT", pathParams.id);
        // Based on a version that isn't the stored one (changed, or deleted):
        // refused as that, before anything is restored or written.
        if (body._v && cur?.v !== String(body._v)) await R.update(userId, "EVENT", pathParams.id, {}, String(body._v));
        let restored;
        try { restored = masking.restore(body, cur?.data || null); }
        catch (e) { if (e instanceof masking.MaskedWrite) return resp(409, { error: e.message, code: "masked" }); throw e; }
        const year = eventYear(restored);
        let eventBody = restored;
        if (year != null) {
          const colorsByYear = await resolveYearColors(userId, [year]);
          eventBody = { ...restored, yearColor: colorsByYear[year] };
        }
        const out = await saveRecord(userId, "EVENT", pathParams.id, body, eventBody);
        return resp(200, { ok: true, v: out.v });
      } catch (e) { const r = recordError(e); if (r) return r; throw e; }
    }
    if (method === "DELETE" && resource === "/events/{id}") {
      try {
        const v = event.queryStringParameters?.v;
        if (!v) return resp(428, { error: "a delete must name the version it was based on: reload and try again", code: "unversioned" });
        await R.remove(userId, "EVENT", pathParams.id, v, { by: actorOf(userId), via: "app" });
        return resp(200, { ok: true });
      } catch (e) { const r = recordError(e); if (r) return r; throw e; }
    }

    // ── PATCH /travelers/{id} ─────────────────────────────────────────────────
    if (method === "PATCH" && resource === "/travelers/{id}") {
      // passports[] is written to real Document records (see
      // syncPassportDocuments), not stored on the traveler itself -- the
      // client still sends/receives it embedded, this just isn't where it
      // actually lives anymore.
      try {
        const { passports, ...travelerBody } = body;
        const out = await saveRecord(userId, "TRAVELER", pathParams.id, body, travelerBody);
        await syncPassportDocuments(userId, pathParams.id, passports || []);
        return resp(200, { ok: true, v: out.v });
      } catch (e) { const r = recordError(e); if (r) return r; throw e; }
    }

    // ── PATCH /visas/{id}, /currencies/{id}; deletes of all three ────────────
    for (const [kind, route] of [["VISA", "/visas/{id}"], ["CURRENCY", "/currencies/{id}"]]) {
      if (method === "PATCH" && resource === route) {
        try { const out = await saveRecord(userId, kind, pathParams.id, body, body); return resp(200, { ok: true, v: out.v }); }
        catch (e) { const r = recordError(e); if (r) return r; throw e; }
      }
    }
    for (const [kind, route] of [["TRAVELER", "/travelers/{id}"], ["VISA", "/visas/{id}"], ["CURRENCY", "/currencies/{id}"]]) {
      if (method === "DELETE" && resource === route) {
        try {
          const v = event.queryStringParameters?.v;
          if (!v) return resp(428, { error: "a delete must name the version it was based on: reload and try again", code: "unversioned" });
          await R.remove(userId, kind, pathParams.id, v, { by: actorOf(userId), via: "app" });
          return resp(200, { ok: true });
        } catch (e) { const r = recordError(e); if (r) return r; throw e; }
      }
    }

    // ── POST /images/upload-url ───────────────────────────────────────────────
    // Body: { itemId, field, contentType }
    // Returns: { uploadUrl, downloadUrl, s3Key }
    // Flow: app calls this → gets presigned PUT URL → uploads directly to S3
    //       stores s3Key in DynamoDB (not the image bytes)
    //       to display: calls /images/download-url or stores the s3Key and fetches on demand
    if (method === "POST" && resource === "/images/upload-url") {
      const { itemId, field, contentType } = body;
      if (!itemId || !field) return resp(400, { error: "itemId and field required" });

      const key         = imageKey(userId, itemId, field);
      const uploadUrl   = await makeUploadUrl(key, contentType || "image/jpeg");
      const downloadUrl = await makeDownloadUrl(key);

      return resp(200, { uploadUrl, downloadUrl, s3Key: key });
    }

    // ── POST /images/delete ───────────────────────────────────────────────────
    // Body: { s3Key }
    // Validates the key belongs to this user before deleting
    if (method === "POST" && resource === "/images/delete") {
      const { s3Key } = body;
      if (!s3Key) return resp(400, { error: "s3Key required" });

      // Security: enforce key must start with this user's prefix
      if (!s3Key.startsWith(`images/${userId}/`)) {
        return resp(403, { error: "Forbidden" });
      }

      await s3.send(new DeleteObjectCommand({ Bucket: IMAGES_BUCKET, Key: s3Key }));
      return resp(200, { ok: true });
    }

    // ── POST /images/refresh-url ──────────────────────────────────────────────
    // Body: { s3Key }
    // Returns a fresh download URL for an image (URLs expire after DOWNLOAD_TTL)
    if (method === "POST" && resource === "/images/refresh-url") {
      const { s3Key } = body;
      if (!s3Key) return resp(400, { error: "s3Key required" });

      if (!s3Key.startsWith(`images/${userId}/`)) {
        return resp(403, { error: "Forbidden" });
      }

      const downloadUrl = await makeDownloadUrl(s3Key);
      return resp(200, { downloadUrl });
    }

    // ── POST /ai/review ───────────────────────────────────────────────────────
    // Loads all user data from DynamoDB, sends to Bedrock Claude, returns insights
    // Cost: ~$0.01-0.03 per call depending on data size
    if (method === "POST" && resource === "/ai/review") {
      const today = new Date().toISOString().slice(0, 10);

      const [events, travelers] = await Promise.all([
        queryAll(userId, "EVENT#"),
        queryAll(userId, "TRAVELER#"),
      ]);

      const clean = (arr, keep) => arr.map(item =>
        Object.fromEntries(Object.entries(item).filter(([k]) => keep.includes(k)))
      );

      // Keep context lean — strip everything not needed for analysis
      const baseFields = ["type","date","fromCity","toCity","layoverCity","venueName","returnDate",
        "checkOutDate","coverageEnd","confirmation","visaRequired","visaCountry",
        "boardingTime","provider","policyCategory","docType","issuedBy",
        "withWhom","category","isPhysical","distance","difficulty","travelerId"];

      const context = {
        today,
        travelers: clean(travelers, ["name","dob","passports"]).map(t => ({
          ...t,
          passports: (t.passports||[]).map(pp => ({
            country: pp.country, number: pp.number, expiry: pp.expiry
          }))
        })),
        // Only next 90 days of upcoming events. Excludes utility_account --
        // it has no `date` field, so the `!e.date` dateless-event catch-all
        // was scooping it in here as if it were a dateless travel event
        // (it's a standing record, not a dated event, and already covered
        // by the dedicated utilities summary below).
        upcomingEvents: clean(
          events
            .filter(e => e.type!=="utility_account" && (!e.date || (e.date >= today && e.date <= new Date(Date.now()+90*864e5).toISOString().slice(0,10))))
            .sort((a,b) => (a.date||"").localeCompare(b.date||"")),
          baseFields
        ),
        // Documents and policies (all — for expiry checking)
        documentsAndPolicies: clean(
          events.filter(e => e.type==="document" || e.type==="policy"),
          ["type","date","docType","policyCategory","provider","confirmation","checkOutDate","coverageEnd","travelerId","venueName"]
        ),
        // Last 10 past events for context
        recentPast: clean(
          events.filter(e => e.date && e.date < today).sort((a,b) => b.date.localeCompare(a.date)).slice(0,10),
          ["type","date","fromCity","toCity","venueName"]
        ),
        // Utility accounts — pre-computed usage/cost/rate trend deltas (not
        // raw billHistory) so the model reports numbers we've already
        // verified arithmetically rather than re-deriving them itself.
        utilities: summarizeUtilityTrends(events),
      };

      const prompt = `You are a personal travel and life assistant. Today is ${today}. All dates are YYYY-MM-DD. Use exact date arithmetic from today.

Data:
${JSON.stringify(context, null, 2)}

Provide a concise review, at most 4 bullets per category:
1. Urgent issues (expiring docs/passports within 6 months, missing visas) — include exact expiry date and days remaining
2. Time-sensitive actions next 30 days
3. Gaps or missing info
4. Utility trends (from the utilities array's pre-computed percentages, don't recalculate) — flag any account where cost or usage moved notably vs prior month or vs a year ago, and note whether it looks usage-driven or rate-driven (e.g. "electric usage up 11% vs last month, but the effective rate is also up ~15% — both are pushing the bill higher")
5. One positive observation

All 5 categories matter — if categories 1-3 run long, keep them tighter rather than skipping 4 and 5. Be specific with names, dates, countries, providers, and percentages. Short bullet points. Skip only categories with truly nothing to report.`;

      const { text: answer } = await llm.ask("review", { content: prompt, maxTokens: 1500 });
      const review = answer || "No review generated.";
      return resp(200, { review, generatedAt: new Date().toISOString() });
    }


    // ── POST /ai/fill-from-images ─────────────────────────────────────────────
    // Sends event images to Bedrock vision, returns suggested field values
    if (method === "POST" && resource === "/ai/fill-from-images") {
      const { eventType, imageKeys, date: knownDate, returnDate: knownReturnDate } = JSON.parse(event.body || "{}");
      if (!imageKeys || !imageKeys.length) return resp(400, { error: "No images" });

      const imageContents = [];
      let skippedUnsupported = 0;
      const owner = await dataOwner(userId);
      for (const key of imageKeys.slice(0, 3)) {
        try {
          const file = await readAttachment(key, owner);
          if (!file) continue;
          const ct = normalizeImageMediaType(file.ct);
          if (!ct) { skippedUnsupported++; console.log(`Skipping unsupported image type: ${file.ct}`); continue; }
          imageContents.push({ type: "image", source: { type: "base64", media_type: ct, data: file.b64 }});
        } catch(e) { console.log("Image read error:", e.message); }
      }
      // Images go to the model unredacted: only with your authorization (§18.19).
      const imgGate = await attachmentGate(userId, "fill-from-images", imageContents, body.attachmentConsent);
      if (imgGate.refuse) return imgGate.refuse;
      if (!imageContents.length) {
        return resp(400, { error: skippedUnsupported > 0
          ? "This image format isn't supported for AI reading (likely HEIC from an iPhone camera) — try a JPEG, PNG, GIF, or WEBP instead."
          : "Could not load images" });
      }

      // Cruise itineraries are often a day-by-day port table on one ticket image —
      // ask for that separately from the flat top-level fields so the caller can
      // turn each row into its own child event (one per day).
      const itineraryInstructions = eventType === "cruise" ? `

If this image ALSO contains a day-by-day cruise itinerary table (dates paired with ports and/or arrive/depart times, including sea days labeled "Cruising" or "At Sea"), ALSO include an "itineraryDays" array — one entry per calendar day of the ENTIRE cruise, embarkation through debarkation:
"itineraryDays": [
  { "date": "YYYY-MM-DD", "location": "port name, or \\"At Sea\\" for sea/cruising days", "arrivalTime": "e.g. 9:00 AM, or null", "departureTime": "e.g. 6:00 PM, or null" }
]
Rules for itineraryDays:
${knownDate && knownReturnDate
  ? `- This sailing's embarkation date is KNOWN to be ${knownDate} and debarkation date is KNOWN to be ${knownReturnDate} — the itinerary table's first row is ${knownDate} and its last row is ${knownReturnDate}. Use these exact dates as ground truth for the year; do NOT infer or guess a year from the image, even if the image itself shows no year or looks like it could be a different year.`
  : `- Itinerary tables usually omit the year (e.g. "16 OCT") — infer the correct year from any other date/booking info visible in the image, keep every day in strict chronological order, and increment the year if the itinerary crosses a December→January boundary.`}
- Include EVERY calendar day with zero gaps — count the days between the first and last row and make sure itineraryDays has exactly that many entries, one per day, in unbroken sequence.
- Omit "itineraryDays" entirely if the image is not a day-by-day itinerary table.` : "";

      // "document"/"policy" events (passports, licenses, visas, insurance
      // cards, etc.) don't fit the flight/hotel/car/cruise field set below
      // at all — most importantly checkOutDate (expiry), which is the
      // whole reason someone re-scans a renewed license or passport.
      // Without these keys Bedrock has nowhere to put an expiry date it
      // reads off the image, so re-scanning a replacement photo silently
      // updates nothing.
      const docFields = (eventType === "document" || eventType === "policy") ? `,
  "docType": "best match from: Passport, Visa / Entry, Driver's License, Global Entry / TSA, Vaccination, Medical Record, Invoice, Other ID",
  "issuedBy": "issuing authority/state/agency (documents)",
  "provider": "insurance company/provider name (policies)",
  "policyCategory": "best match from: Travel, Health, Auto, Home, Life (policies)",
  "checkOutDate": "YYYY-MM-DD -- expiration/expiry date (documents)",
  "coverageEnd": "YYYY-MM-DD -- coverage end date (policies)"` : "";

      // An inventory item (Notes "thing"): a model/serial label, a receipt
      // or the box -- its own field set, nothing travel about it.
      const thingPrompt = eventType === "thing" && {
        type: "text",
        text: `These photos show something the user owns: a model/serial label, a receipt, a box or the item itself. Return ONLY valid JSON with these keys (omit any not visible):
{
  "title": "what it is, e.g. \"Carrier gas furnace\" or \"Bosch dishwasher\"",
  "brand": "manufacturer",
  "model": "model number exactly as printed",
  "serial": "serial number exactly as printed",
  "purchased": "YYYY-MM-DD purchase date (receipt)",
  "price": "price paid, number only (receipt)",
  "warrantyEnd": "YYYY-MM-DD if a warranty end is printed",
  "specs": "sizes, parts, ratings worth knowing later (filter size, bulb type, voltage, capacity), one per line"
}
JSON only:`
      };
      const textPrompt = thingPrompt || {
        type: "text",
        text: `You are reading a ${eventType||"travel"} document. Extract ALL fields visible and return ONLY valid JSON with these keys (omit any not found):
{
  "date": "YYYY-MM-DD",
  "fromCity": "city",
  "toCity": "city",
  "flightNumber": "XX 123",
  "layoverCity": "connecting city, e.g. \"Reykjavik (KEF)\" (flights only, if a layover is visible)",
  "confirmation": "ABC123",
  "departureTime": "HH:MM",
  "arrivalTime": "HH:MM",
  "airline": "name",
  "hotelName": "name",
  "checkIn": "YYYY-MM-DD",
  "checkOut": "YYYY-MM-DD",
  "agency": "rental agency",
  "rentalNumber": "ref",
  "ship": "ship name",
  "cruiseLine": "line",
  "bookingRef": "ref",
  "boardingTime": "HH:MM -- the guest check-in / all-aboard time (stated on an e-ticket or boarding pass), NOT the ship's scheduled departure/sail-away time. If the only time available is the day-by-day itinerary table's Day 1 departure column, leave this null instead -- that value belongs in portDepartureTime and in itineraryDays[0].departureTime below, never here.",
  "portDepartureTime": "HH:MM -- the ship's actual departure/sail-away time from the embarkation port on Day 1 (e.g. the itinerary table's departure column for the first port). Distinct from boardingTime above.",
  "checkInOpensDate": "YYYY-MM-DD -- cruises only: the date online check-in opens, e.g. a banner reading \"Online check-in opens October 28\" (resolve the year using the sail date). Null if not shown.",
  "fromCity": "embarkation city, country",
  "returnCity": "debarkation city, country",
  "returnDate": "YYYY-MM-DD",
  "operator": "operator",
  "venueName": "${(eventType === "document" || eventType === "policy") ? "full name of the person the document/policy belongs to, exactly as printed" : "terminal/station/port"}",
  "venueAddress": "address",
  "notes": "other useful info"${docFields}
}${itineraryInstructions}
JSON only:`
      };

      let scanText;
      try {
        ({ text: scanText } = await llm.ask("scan", { content: [...imageContents, textPrompt], maxTokens: eventType === "cruise" ? 1500 : 800, attachmentConsent: imgGate.proof }).then(r => ({ text: r.unmask(r.text) })));
      } catch (err) {
        // Bedrock hard-rejects any single image over 5MB (base64-encoded)
        // -- a completely normal size for an unresized phone camera photo,
        // and images here are sent to Bedrock exactly as fetched, with no
        // client- or server-side resizing. Surface this specifically
        // instead of letting it fall through to the generic 500 handler,
        // which just said "Internal server error" and gave no indication
        // a smaller photo would work fine.
        if (err.name === "ValidationException" && /5 ?MB/i.test(err.message || "")) {
          return resp(400, { error: "One of these images is too large for AI scanning (5MB limit per image) — try a lower-resolution photo, or crop/screenshot just the relevant part." });
        }
        throw err;
      }

      let fields = {};
      let itineraryDays = [];
      try {
        const text = scanText || "{}";
        const parsed = extractJson(text);
        itineraryDays = Array.isArray(parsed.itineraryDays) ? parsed.itineraryDays : [];
        delete parsed.itineraryDays;
        fields = Object.fromEntries(Object.entries(parsed).filter(([,v]) => v && v !== "null" && v !== ""));
      } catch(e) { console.log("Parse error:", e.message); }

      return resp(200, { fields, itineraryDays });
    }

    // ── POST /ai/notes-import ───────────────────────────────────────────────────
    // Text pasted into Notes (often straight out of Apple Notes) -> proposed
    // notes, each with a kind, fields, [[links]] and record links. Nothing is
    // saved here: the app shows the proposals and saves what you keep.
    // Passwords/PINs/IDs come back as {secret:true} with a description only --
    // they belong in Apple Passwords, never in LifeDeck.
    if (method === "POST" && resource === "/ai/notes-import") {
      const { text, kinds, noteTitles, records, places, refile } = body;
      const paste = String(text || "").trim();
      if (!paste) return resp(400, { error: "Nothing pasted" });
      if (paste.length > 8000) return resp(400, { error: "That's a lot at once — paste it in smaller pieces (under ~8,000 characters)." });
      const today = new Date().toISOString().slice(0, 10);
      const promptText = `The user is moving their notes into a personal wiki. Turn the pasted text into notes.

Kinds (key: extra fields):
${Object.entries(kinds || {}).map(([k, f]) => `- ${k || '""'}: ${(f || []).join(", ") || "(plain note)"}`).join("\n")}

Existing note titles (link to these with [[Title]] when relevant; use the exact title):
${(noteTitles || []).slice(0, 400).join(" | ") || "(none yet)"}

The user's places (properties/homes): ${(places || []).slice(0, 50).join(", ") || "(none listed)"}

LifeDeck records it can link to (id: label):
${(records || []).slice(0, 300).map(r => `${r.id}: ${r.label}`).join("\n") || "(none)"}

Today: ${today}

${refile ? `This is ONE existing note the user just edited, being re-filed: return it as the FIRST note -- never split it, keep the user's wording in the body (only add [[ ]] links and fix obvious formatting) -- then any new pages (below).

` : ""}Pasted text:
<<<
${paste}
>>>

Respond ONLY with JSON:
{"notes":[{
  "kind": one of the kind keys above ("" for a plain note),
  "title": "short, specific title (a song: \\"Song – Artist\\"; a command: what it does; a person: their name; a thing: the item itself, e.g. \\"Carrier furnace\\", never its part or size)",
  "body": "the content, cleaned up as Markdown -- keep every fact, drop Apple Notes clutter; put [[Title]] around people, places, things and topics worth their own note",
  "fields": {"fieldKey": "value"} using only that kind's fields, dates as YYYY-MM-DD,
  "tags": ["a few lowercase topic tags"],
  "recordIds": ["ids from the records list (people, trips, wishlist places) this note is about or happened on -- a person met on a cruise -> that cruise's id"],
  "appendTo": "an existing note title (exact, no brackets) ONLY when the text is more content for that very note -- a separate item that merely relates to it (a command under \\"Unix\\") gets its own note with [[Unix]] in its body instead; else null",
  "secret": false
}]}
Rules:
- One note per distinct thing: a list of songs is one note per song; a list of commands, one per command; one subject spread over lines is one note.
- A password, PIN, passcode, security answer, account number, login or ID number is a SECRET: return it as {"secret": true, "title": "what it's for (e.g. \\"Verizon account PIN\\")", "body": ""} and NEVER repeat the secret value anywhere in your answer. Other text in the same paste still becomes normal notes.
- A code for a door, lock, keypad, alarm, gate, garage or Wi-Fi is still a SECRET, and ALSO becomes an "access" note: title what it opens ("Elm St side door"), "where" the place as listed (then " · spot"), "device" the lock or system if named, "passwords" the same words as the secret's title (the Apple Passwords entry to look for). Never the code itself.
- A thing's "system" is the closest of its options (a well pump: Water; a mini-split: Heating & cooling).
- New pages: for each [[Title]] you use -- and each place named in a "where" field -- that is NOT an existing note title and is a person, property, place or topic worth its own page, ALSO return it as its own note (title exactly as linked, the fitting kind, body "" unless the text says more about it itself).
- [[Title]] is for notes only. LifeDeck records (trips, accounts, people above) go in recordIds, never in [[ ]].
- A thing's sizes, parts and ratings (filter size, bulb, paint) go in its "specs" field; "purchased"/"price" are only for buying the thing itself -- a repair or replacement part is history, so it goes in the body.
- When the text names one of the user's places, keep it: a thing there is titled with it ("Elm St well", not "Well"), and its "where" field starts with that place exactly as listed (then " · room" if given) -- that's what puts it on the place's page. Other properties may have their own well, furnace, etc. -- the place is what tells them apart.
- Don't repeat field values in the body; the body holds only what no field covers (leave it "" if nothing is left).
- Don't invent facts. Leave a field out rather than guess -- a date the text doesn't state is left out (never today's date), and a partial date stays as written ("2026-03").
JSON only:`;
      const answer = await llm.ask("quick", { content: promptText, maxTokens: 3000 }).then(r => r.unmask(r.text));   // your pasted values back in your notes
      let parsed = null;
      try { parsed = extractJson(answer || "{}"); }
      catch (e) { console.log("Parse error:", e.message); }
      if (!Array.isArray(parsed?.notes)) return resp(502, { error: "Couldn't sort that paste — try a smaller piece." });
      const known = new Set(Object.keys(kinds || {}));
      const ids = new Set((records || []).map(r => r.id));
      const str = v => typeof v === "string" ? v.trim() : "";
      const notes = parsed.notes.filter(n => n && typeof n === "object").map(n => n.secret === true
        ? { secret: true, title: str(n.title) || "Password or ID" }
        : {
          kind: known.has(n.kind) ? n.kind : "",
          title: str(n.title) || "Untitled",
          body: str(n.body),
          fields: Object.fromEntries(Object.entries(n.fields && typeof n.fields === "object" ? n.fields : {}).filter(([, v]) => typeof v === "string" || typeof v === "number").map(([k, v]) => [k, String(v).trim()]).filter(([, v]) => v)),
          tags: Array.isArray(n.tags) ? n.tags.filter(t => typeof t === "string").map(t => t.trim().toLowerCase()).filter(Boolean).slice(0, 8) : [],
          recordIds: Array.isArray(n.recordIds) ? n.recordIds.filter(id => ids.has(id)) : [],
          appendTo: str(n.appendTo).replace(/^\[\[|\]\]$/g, "").trim() || null,
        });
      return resp(200, { notes });
    }

    // ── POST /ai/extract-utility-bill ───────────────────────────────────────────
    // Same pattern as /ai/fill-from-images, but PDF-capable (utility bills are
    // normally downloaded as PDFs, not photographed) and shaped for a utility
    // bill's fields rather than a travel document's. Returns suggestions only
    // -- the caller reviews/edits before saving, same trust model as every
    // other AI-extraction route here.
    if (method === "POST" && resource === "/ai/extract-utility-bill") {
      const { fileKeys, utilityType } = JSON.parse(event.body || "{}");
      if (!fileKeys || !fileKeys.length) return resp(400, { error: "No files" });

      const fileContents = [];
      let skippedUnsupported = 0;
      const owner = await dataOwner(userId);
      for (const key of fileKeys.slice(0, 3)) {
        try {
          const file = await readAttachment(key, owner);
          if (!file) continue;
          if (file.ct === "application/pdf") {
            fileContents.push({ type: "document", source: { type: "base64", media_type: file.ct, data: file.b64 } });
            continue;
          }
          const ct = normalizeImageMediaType(file.ct);
          if (!ct) { skippedUnsupported++; console.log(`Skipping unsupported image type: ${file.ct}`); continue; }
          fileContents.push({ type: "image", source: { type: "base64", media_type: ct, data: file.b64 } });
        } catch(e) { console.log("File read error:", e.message); }
      }
      const fileGate = await attachmentGate(userId, "extract-utility-bill", fileContents, body.attachmentConsent);
      if (fileGate.refuse) return fileGate.refuse;
      if (!fileContents.length) {
        return resp(400, { error: skippedUnsupported > 0
          ? "This image format isn't supported for AI reading (likely HEIC from an iPhone camera) — try a JPEG, PNG, GIF, WEBP, or PDF instead."
          : "Could not load files" });
      }

      const textPrompt = {
        type: "text",
        text: `You are reading a ${utilityType||"utility"} bill/statement. Extract the fields below and return ONLY valid JSON, no explanation, no markdown:
{
  "provider": "company name, e.g. Eversource, Xfinity, a heating oil company",
  "accountNumber": "the account number printed on the bill, if shown -- distinguishes bills from different meters/accounts under the same provider (e.g. two electric meters at one property)",
  "statementDate": "YYYY-MM-DD",
  "periodStart": "YYYY-MM-DD (billing period start, if shown)",
  "periodEnd": "YYYY-MM-DD (billing period end, if shown)",
  "totalAmount": 123.45,
  "usageAmount": 2200.5,
  "usageUnit": "kWh | therms | gallons | null if this is a flat-fee service with no metered usage (e.g. internet)",
  "rateComponents": [
    { "label": "Supply", "quantity": 2200.5, "unit": "kWh", "ratePerUnit": 0.08929, "amount": 196.48 }
  ]
}
Rules:
- rateComponents varies by utility type -- electric/gas bills usually have TWO lines (e.g. "Supply"/"Generation" and "Delivery"/"Distribution"), oil/propane deliveries usually have ONE (price per gallon), flat-fee services (internet, streaming) usually have NONE -- return an empty array [] rather than inventing a rate that isn't shown.
- If the billing period spans a rate change (the bill itself will usually say so explicitly), include one rateComponents entry PER RATE, not an average -- same as the underlying bill's own line items.
- totalAmount is the amount charged for THIS period/statement, not a running balance or amount enclosed for a partial/prior payment.
- Only extract what's actually on the page(s) -- use null for anything not shown, never guess or infer a number that isn't printed.
JSON only:`
      };

      let billText;
      try {
        // Eversource-style bills with a mid-period rate change can print
            // 15-18 individual rateComponents lines (each of ~8 line items
            // doubled across two sub-periods) -- 1200 tokens truncated that
            // mid-array and broke JSON.parse below, silently returning an
            // empty fields object with no field the user could tell was
            // AI-parseable vs. genuinely blank. 3000 comfortably fits it.
        ({ text: billText } = await llm.ask("scan", { content: [...fileContents, textPrompt], maxTokens: 3000, attachmentConsent: fileGate.proof }).then(r => ({ text: r.unmask(r.text) })));
      } catch (err) {
        if (err.name === "ValidationException" && /5 ?MB/i.test(err.message || "")) {
          return resp(400, { error: "One of these files is too large for AI scanning (5MB limit per file)." });
        }
        throw err;
      }

      let fields = {};
      let parseFailed = false;
      try {
        const text = billText || "{}";
        fields = extractJson(text);
      } catch(e) { console.log("Parse error:", e.message); parseFailed = true; }

      return resp(200, { fields, parseFailed });
    }

    // ── POST /ai/find-itinerary ───────────────────────────────────────────────
    // Web-searches for a cruise's day-by-day itinerary by ship name + sail dates.
    // Manual fallback for /ai/fill-from-images when there's no itinerary image —
    // reuses the same webSearch()/Bedrock plumbing as Watches.
    // Body: { ship, cruiseLine, bookingRef, fromCity, date, returnCity, returnDate }
    if (method === "POST" && resource === "/ai/find-itinerary") {
      const { ship, cruiseLine, bookingRef, fromCity, date, returnCity, returnDate } = body;
      if (!ship || !date || !returnDate) {
        return resp(400, { error: "Need ship name, embarkation date, and debarkation date" });
      }

      const query = [cruiseLine, ship, "day by day itinerary port schedule", fromCity, "to", returnCity, date].filter(Boolean).join(" ");

      // Cruise lines publish exact day-by-day schedules on their own sites,
      // often well over a year out -- a site-restricted search against the
      // line's own domain surfaces the authoritative source directly,
      // instead of relying on one generic query to happen to turn up a
      // third-party listing. Run both in parallel and merge; this only
      // improves RECALL (more/better source material) -- the strict
      // "every day must be verifiable in the results" check below is
      // unchanged, so this can't make the model more willing to guess.
      const cruiseLineDomain = Object.entries(CRUISE_LINE_DOMAINS).find(
        ([name]) => (cruiseLine || "").toLowerCase().includes(name)
      )?.[1];
      const siteQuery = cruiseLineDomain
        ? `site:${cruiseLineDomain} ${ship} itinerary ${fromCity || ""} ${returnCity || ""} ${date}`.replace(/\s+/g, " ").trim()
        : null;

      let searchResult;
      try {
        const [general, siteRestricted] = await Promise.all([
          webSearch(query, { maxResults: 8, depth: "advanced" }),
          siteQuery ? webSearch(siteQuery, { maxResults: 5, depth: "advanced" }).catch(() => null) : Promise.resolve(null),
        ]);
        searchResult = siteRestricted
          ? {
              answer: [siteRestricted.answer, general.answer].filter(Boolean).join("\n"),
              snippets: [siteRestricted.snippets, general.snippets].filter(Boolean).join("\n"),
            }
          : general;
      } catch (err) {
        return resp(502, { error: "Web search failed: " + err.message });
      }

      const prompt = `You are extracting a day-by-day cruise itinerary from web search results.

Ship: ${ship}${cruiseLine ? ` (${cruiseLine})` : ""}
Sailing: ${date} (embarkation${fromCity ? `, ${fromCity}` : ""}) to ${returnDate} (debarkation${returnCity ? `, ${returnCity}` : ""})
${bookingRef ? `Booking ref: ${bookingRef}` : ""}

Search query used: "${query}"
Answer: ${searchResult.answer}
${searchResult.snippets}

Cruise itineraries repeat on a schedule, so these results may describe several different sailings of the same ship. Cruise lines' own itinerary pages are usually written for the recurring ROUTE (e.g. "Thailand & Vietnam 12 Nights • Singapore to Hong Kong"), not one specific calendar sailing — they typically give the day-by-day PORT ORDER without dates attached at all. That's expected, and fine to use, as long as the ship, embarkation city, debarkation city, and total length (nights) all match THIS sailing exactly. Once you've confirmed that match, assign calendar dates to the confirmed port sequence starting from the known embarkation date above (Day 1 = that date, Day 2 = the next calendar day, and so on) — that's arithmetic from a date you already know for certain, not a guess.

What you must NOT do is invent or guess which PORT a day visits, or use a source whose ship/route/length doesn't match this sailing.

CRITICAL — do not guess a port: every non-"At Sea" day's location must be a specific port confirmed by a day-by-day sequence in the search results, from a source matching this exact ship + embarkation/debarkation cities + length. Never mark a day "At Sea" just because you're unsure what port it is — one unverified port makes the WHOLE itinerary unreliable, worse than reporting nothing. If the results don't give a confirmed day-by-day port sequence of the right length for this exact ship/route, respond with {"found": false} rather than filling gaps with a best guess.

If found, respond ONLY with valid JSON:
{
  "found": true,
  "itineraryDays": [
    { "date": "YYYY-MM-DD", "location": "port name, or \\"At Sea\\" for sea days explicitly confirmed by the source", "arrivalTime": "e.g. 9:00 AM, or null", "departureTime": "e.g. 6:00 PM, or null" }
  ]
}
itineraryDays must cover every day from ${date} to ${returnDate} inclusive, with no gaps.
JSON only:`;

      const { text: answer } = await llm.ask("research", { content: prompt, maxTokens: 1500 });
      let found = false;
      let itineraryDays = [];
      try {
        const text = answer || "{}";
        const parsed = extractJson(text);
        found = !!parsed.found;
        itineraryDays = Array.isArray(parsed.itineraryDays) ? parsed.itineraryDays : [];
      } catch(e) { console.log("Parse error:", e.message); }

      if (!found) {
        console.log(`find-itinerary miss for ${ship}: siteQuery=${siteQuery || "(none)"} answerLen=${searchResult.answer.length} snippetsLen=${searchResult.snippets.length} snippet=${searchResult.snippets.slice(0,4000)}`);
        console.log(`find-itinerary model response: ${result.content?.[0]?.text || "(none)"}`);
      }

      return resp(200, { found, itineraryDays });
    }

    // ── POST /ai/travel-help ────────────────────────────────────────────────────
    // Consulate + local emergency info for a destination event, tapped from the
    // small "H" badge on non-US event cards. Grounded via live web search rather
    // than trusting the model's static knowledge alone -- a wrong consulate phone
    // number in an actual emergency would be worse than not having this feature
    // at all. Result is cached on the event by the caller (PATCH /events/{id}),
    // this route doesn't write anything itself.
    if (method === "POST" && resource === "/ai/travel-help") {
      const { eventType, location, ship, cruiseLine, ports, portImageKey } = body;
      if (!location) return resp(400, { error: "No location info on this event" });

      let usSearch, ukSearch;
      try {
        [usSearch, ukSearch] = await Promise.all([
          webSearch(`nearest United States Embassy or Consulate to ${location} -- address and phone number`),
          webSearch(`nearest British UK Embassy or Consulate to ${location} -- address and phone number, and local emergency police/ambulance number in ${location}`),
        ]);
      } catch (err) {
        return resp(502, { error: "Web search failed: " + err.message });
      }

      // Cruise lines print a local port-agent / guest-assistance number on
      // each day's onboard planner (RCCL's "Cruise Compass", Celebrity's
      // "Celebrity Today", etc.) -- if the user photographed that page for
      // this port day, read it directly rather than relying on search/
      // general knowledge, since it's the actual number for THIS specific
      // stop, not a generic cruise-line line.
      let portImageContent = null;
      if (portImageKey) {
        try {
          const file = await readAttachment(portImageKey, await dataOwner(userId));
          if (file) {
            const ct = normalizeImageMediaType(file.ct);
            if (ct) {
              portImageContent = { type: "image", source: { type: "base64", media_type: ct, data: file.b64 } };
            } else {
              console.log(`Skipping unsupported port image type: ${file.ct}`);
            }
          }
        } catch (e) { console.log("Port image fetch error:", e.message); }
      }

      const isCruise = eventType === "cruise" || eventType === "port_call";
      const promptText = `You are helping a traveler find emergency contacts for their destination. Accuracy matters -- this may be used in an actual emergency.

Destination: ${location}${isCruise ? ` (cruise aboard ${ship||"?"}${cruiseLine?`, ${cruiseLine}`:""}${ports?.length?`, ports: ${ports.join(", ")}`:""})` : ""}

US Embassy/Consulate search results:
${usSearch.answer}
${usSearch.snippets}

UK Embassy/Consulate + local emergency search results:
${ukSearch.answer}
${ukSearch.snippets}
${portImageContent ? `\nAn image of this port day's cruise-line daily planner/compass page is attached -- look for a printed local port agent, shore assistance, or guest emergency phone number specific to THIS stop.` : ""}

Respond ONLY with JSON, no other text:
{
  "country": "the destination country",
  "isUsDomestic": true or false -- true only if the destination itself IS the United States,
  "usConsulate": { "name": "...", "address": "...", "phone": "..." } or null if isUsDomestic or not found in the results,
  "ukConsulate": { "name": "...", "address": "...", "phone": "..." } or null if not found in the results,
  "localEmergencyNumber": "e.g. 112, 999, 911 -- the number to dial for police/ambulance/fire here" or null,
  "cruiseLineHelp": ${isCruise ? `{ "name": "${cruiseLine||"the cruise line"}", "phone": "their 24/7 guest emergency/assistance line, from your general knowledge -- null if you don't know a real number" }` : "null"},
  "portContact": ${portImageContent ? `{ "label": "whatever it's labeled as on the page, e.g. \\"Port Agent\\" or \\"Local RCCL Assistance\\"", "phone": "the number printed on the page" } or null if no such number is visible in the image` : "null"},
  "notes": "one short sentence of other genuinely useful safety context, or null"
}
Only include information actually present in the search results/image above (or, for cruiseLineHelp only, well-established general knowledge) -- use null rather than guessing at an address or phone number.
JSON only:`;

      const portGate = await attachmentGate(userId, "travel-help", portImageContent ? [portImageContent] : [], body.attachmentConsent);
      if (portGate.refuse) return portGate.refuse;
      const messageContent = portImageContent ? [portImageContent, { type: "text", text: promptText }] : promptText;

      const { text: answer } = await llm.ask("research", { content: messageContent, maxTokens: 700, attachmentConsent: portGate.proof });
      let info = null;
      try {
        const text = answer || "{}";
        info = extractJson(text);
      } catch(e) { console.log("Parse error:", e.message); }

      if (!info) return resp(502, { error: "Could not parse travel help response" });
      return resp(200, { info, fetchedAt: new Date().toISOString() });
    }

    // ── POST /ai/transfer-help ──────────────────────────────────────────────────
    // "How do I get from A to B" for a gap between two bookings on the
    // timeline (app/src/connections.js) -- LHR -> a Southampton hotel, a
    // hotel -> the cruise terminal. Only runs when the user taps "Suggest";
    // the caller caches the answer on the event's connections[gapKey], this
    // route writes nothing. Grounded in a live search, same reasoning as
    // travel-help: a made-up coach route is worse than no answer.
    if (method === "POST" && resource === "/ai/transfer-help") {
      const { from, to, fromAddress, toAddress, when, travelers } = body;
      if (!from || !to) return resp(400, { error: "from and to are required" });
      const fromFull = [from, fromAddress].filter(Boolean).join(", ");
      const toFull = [to, toAddress].filter(Boolean).join(", ");

      let search;
      try {
        search = await webSearch(`best way to get from ${fromFull} to ${toFull} -- train, bus/coach, taxi or rideshare price and journey time`);
      } catch (err) {
        return resp(502, { error: "Web search failed: " + err.message });
      }

      const promptText = `A traveler needs to get between two bookings on their trip.

From: ${fromFull}
To: ${toFull}
When: ${when || "unknown"}
Travelers: ${travelers || 2}, with luggage

Search results:
${search.answer}
${search.snippets}

Respond ONLY with JSON, no other text:
{
  "distance": "e.g. \"80 mi / 130 km\" or \"0.4 mi, 8 min walk\"",
  "options": [
    { "mode": "one of: flight, walk, taxi, train, coach, shuttle, carhire, drive", "summary": "short how-to, e.g. \"Heathrow Express to Paddington, then Waterloo -> Southampton Central\"", "duration": "e.g. \"1h 50m\"", "cost": "rough total for the group in local currency, e.g. \"£70-90\"" }
  ],
  "recommended": "the mode id you'd pick for this traveler and why, one short sentence",
  "tip": "one genuinely useful practical tip (bag storage, booking ahead, which terminal), or null"
}
2-4 options, most sensible first. Include walk only if under about 1.5 km. For a long distance (roughly 300+ miles, e.g. a cruise port to "Home" several states away) flight should be first, with the usual airport(s) in the summary. Base routes, times and prices on the search results; use null for cost rather than guessing when they don't say.
JSON only:`;

      const { text: answer } = await llm.ask("research", { content: promptText, maxTokens: 800 });
      let suggestion = null;
      try { suggestion = extractJson(answer || "{}"); }
      catch (e) { console.log("Parse error:", e.message); }
      if (!suggestion?.options) return resp(502, { error: "Could not parse transfer suggestion" });
      return resp(200, { suggestion, suggestedAt: new Date().toISOString() });
    }

    // ── POST /ai/show-info ──────────────────────────────────────────────────────
    // Release schedule for a TV show on the Watch List: premiere, episode
    // count, weekly/daily/all-at-once, finale. Search-grounded; the caller
    // fills the event's fields and saves, this route writes nothing.
    if (method === "POST" && resource === "/ai/show-info") {
      const { title, service, date } = body;
      if (!title) return resp(400, { error: "title is required" });
      let search;
      try {
        search = await webSearch(`${title} ${service || ""} upcoming release date ${new Date().getFullYear()} ${new Date().getFullYear() + 1} ${new Date().getFullYear() + 2} (TV series: season premiere, episodes, finale; film: theatrical release)`.replace(/\s+/g, " ").trim(), { depth: "advanced" });
      } catch (err) {
        return resp(502, { error: "Web search failed: " + err.message });
      }
      const today = new Date().toISOString().slice(0, 10);
      const promptText = `Find the release schedule for this TV show's current/upcoming season -- or, if it's a film, its release date.

Show: ${title}
Service/network: ${service || "unknown"}
Premiere date we have: ${date || "unknown"}
Today: ${today}

Search results:
${search.answer}
${search.snippets}

Respond ONLY with JSON:
{
  "isSeries": true or false (false if it's a single film),
  "title": "the official title, properly written (e.g. \"X-Men '97\", \"Avengers: Secret Wars\", \"Black Panther 3\" if untitled), or null",
  "service": "streaming service or network; for a film still to open in cinemas, \"In theaters\"; or null",
  "premiereDate": "YYYY-MM-DD -- a show's premiere, or a film's US release date (theatrical, or streaming if it skips theaters); null if not announced",
  "releaseTime": "e.g. \"9:00 PM ET\" or \"3:00 AM ET\", or null",
  "episodes": number of episodes this season, or null,
  "premiereEpisodes": episodes released on premiere day (e.g. 2 for a two-episode premiere), or null,
  "releaseCadence": "weekly" | "daily" | "all" | null,
  "finaleDate": "YYYY-MM-DD or null",
  "dropSchedule": [{"date": "YYYY-MM-DD", "episodes": n}, ...] listing EVERY release date from the premiere on, ONLY when the pattern is irregular (e.g. 2 eps weekly then 1, or a mid-season break); null for a plain N-then-one-a-week schedule,
  "season": season number or null,
  "alternatives": ["other releases this title could mean, e.g. \"X-Men '97 S2 (Disney+, Jul 2026)\""] or [],
  "summary": "one short line, e.g. \"Season 1, 8 episodes, 2-ep premiere then weekly Wednesdays\" or, for a film, \"Marvel film, in theaters Dec 17, 2027\""
}
The user is adding this to a list of things they want to see, so when the
title is ambiguous (a franchise name like "X-Men" with several films/shows),
pick the NEXT one releasing on or after today -- announced but undated counts
-- over anything already out. Put the others in "alternatives".
The user watches in the US. A service/network given above is where they'll
watch it: answer with THAT service's US release and keep it as "service" --
an airing elsewhere first (BBC One in the UK, then Disney+ in the US) is not
the premiere; if that service hasn't dated it yet, premiereDate is null and
the summary says so (e.g. "Aired BBC One Dec 2025; Disney+ US date not
announced"). With no service given, use the US release.
If the user's title names a season ("Foundation season 4"), answer for that
season, not an earlier one. A date that is only rumored, "expected", or a
countdown site's guess is NOT a premiere date -- use null and say so in the
summary. Every field (dates, episodes, cadence, finale) must describe the
SAME season the summary names -- never fill them from an earlier season
when the next one isn't dated. Only state what the search results support -- use null rather than guess.
JSON only:`;
      const { text: answer } = await llm.ask("research", { content: promptText, maxTokens: 900 });
      let info = null;
      try { info = extractJson(answer || "{}"); }
      catch (e) { console.log("Parse error:", e.message); }
      if (!info) return resp(502, { error: "Could not parse show info" });
      // Keep only well-formed values: a `true` where a date or time belongs
      // was saved straight onto a card (Voyage to the Bottom of the Sea), and
      // a schedule beside "no premiere date announced" is the model guessing.
      const isDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
      const posInt = v => Number.isInteger(Number(v)) && Number(v) > 0 && typeof v !== "boolean" ? Number(v) : null;
      if (!isDate(info.premiereDate) || /\b(no|not|un)\s?(official )?(premiere |release )?(date )?(yet )?(been )?(announced|confirmed|dated)\b/i.test(info.summary || "")) info.premiereDate = null;
      if (typeof info.releaseTime !== "string") info.releaseTime = null;
      info.episodes = posInt(info.episodes);
      info.premiereEpisodes = posInt(info.premiereEpisodes);
      if (!["weekly", "daily", "all"].includes(info.releaseCadence)) info.releaseCadence = null;
      if (!isDate(info.finaleDate)) info.finaleDate = null;
      info.dropSchedule = Array.isArray(info.dropSchedule) ? info.dropSchedule.filter(d => d && isDate(d.date) && posInt(d.episodes)) : null;
      if (!info.dropSchedule?.length) info.dropSchedule = null;
      if (!info.premiereDate) { info.releaseTime = null; info.premiereEpisodes = null; info.releaseCadence = null; info.finaleDate = null; info.dropSchedule = null; }
      return resp(200, { info, sources: search.raw.slice(0, 3).map(r => r.url) });
    }

    // ── POST /ai/ask ──────────────────────────────────────────────────────────
    // Ask LifeDeck: one AI, scoped to the view it's asked from. The browser
    // sends the question plus that view's slice of the data as compact text
    // (app/src/lib/ask.js -- it already has the data, and filtering by
    // persona lives there). The answer comes back; anything the model thinks
    // should be done goes to the Inbox as a to-do for approval, never
    // straight onto the timeline. Owner only.
    // ── /settings/llm — Settings > AI models (models.js) ────────────────────────
    if (resource.startsWith("/settings/llm")) {
      if (userId !== OWNER_SUB) return resp(403, { error: "AI models are for the owner" });
      const m = require("./models");
      if (method === "GET" && resource === "/settings/llm") return resp(200, await m.summary());
      if (method === "PUT" && resource === "/settings/llm") { const r = await m.save(body); return resp(r.status, r.body); }
      if (method === "GET" && resource === "/settings/llm/runs") return resp(200, { runs: await m.runs(event.queryStringParameters?.task) });
      if (method === "POST" && resource === "/settings/llm/test") { const r = await m.startTest(body); return resp(r.status, r.body); }
      if (method === "GET" && resource === "/settings/llm/test/{id}") { const r = await m.getTest(pathParams.id); return resp(r.status, r.body); }
      // The Bedrock button: the owner's text as-is, on the "prompt" task's
      // model; the answer has to come back inside API Gateway's 29 s.
      if (method === "POST" && resource === "/settings/llm/prompt") {
        const text = String(body.text || "").trim();
        if (!text) return resp(400, { error: "nothing to send" });
        if (text.length > 100000) return resp(400, { error: "too long (100,000 characters at most)" });
        try {
          const r = await llm.ask("prompt", { content: text, maxTokens: 2000 });
          return resp(200, { text: r.text, model: llm.MODELS[r.model].label, ms: r.ms, usage: r.usage, cost: r.cost, stopReason: r.stopReason });
        } catch (e) { return resp(502, { error: e.message || "Bedrock call failed" }); }
      }
    }

    // ── /ai/analyze — a diagnosis and plan for an alert (analyze.js) ──────────
    if (resource === "/ai/analyze" || resource === "/ai/analyze/{id}") {
      if (userId !== OWNER_SUB) return resp(403, { error: "Analyze is for the owner" });
      const a = require("./analyze");
      const r = method === "POST" ? await a.start(userId, body) : await a.get(userId, pathParams.id);
      return resp(r.status, r.body);
    }

    if (method === "POST" && resource === "/ai/ask") {
      if (userId !== OWNER_SUB) return resp(403, { error: "Ask is for the owner" });
      const { question, scope, context, history, mode } = body;
      if (!question?.trim()) return resp(400, { error: "question is required" });
      const today = new Date().toISOString().slice(0, 10);

      // mode "add": the words describe one thing to put on the timeline
      // ("dentist Tue 3pm with Dr Lee"). It comes back as a LifeDeck event
      // that the browser opens in the editor -- nothing is saved here.
      if (mode === "add") {
        const addPrompt = `Turn this into one LifeDeck event. Today is ${today} (${new Date().toLocaleDateString("en-US", { weekday: "long", timeZone: "America/New_York" })}); resolve relative dates ("Tuesday", "next week") from it, always forward.

Text: ${question.trim().slice(0, 3000)}

${LIFEDECK_SCHEMA}

Also allowed: type "task" (a to-do: venueName = what to do, date = when it's due) and type "note" (venueName = title, notes = body, no date).
Rules: id "new", _source "ask", _saved false. Pick the type that fits; an appointment or phone call is "call". Leave out every field the text doesn't give -- never invent a confirmation number, address or price.
${scope?.kind === "persona" && scope?.id ? `It was added from the ${scope.label} view: for a task, call, document or policy set "persona": "${scope.id}".` : ""}
JSON only:`;
        const answer = await llm.ask("quick", { content: addPrompt, maxTokens: 800, temperature: 0 }).then(r => r.unmask(r.text));
        let ev = null;
        try { ev = extractJson(answer || "{}"); } catch (e) { console.log("Parse error:", e.message); }
        if (!ev?.type) return resp(502, { error: "Couldn't make an event from that" });
        return resp(200, { event: ev });
      }
      const past = (Array.isArray(history) ? history : []).slice(-4)
        .map(h => `Q: ${String(h.q || "").slice(0, 500)}\nA: ${String(h.a || "").slice(0, 1500)}`).join("\n\n");
      const promptText = `You are LifeDeck, a personal assistant that sees one person's travel, home, rental, money, health and project records. Answer from the records below; say so plainly when they don't hold the answer, and never invent bookings, dates or amounts.

Asked from: ${scope?.label || "Overview"}${scope?.kind === "persona" ? ` (a role -- focus on what this role owns, but mention anything in the records from other roles that it touches)` : scope?.kind === "person" ? " (a person -- their own records)" : " (everything -- reason across roles: a trip affects the house, the rentals, money, health and documents)"}
Today: ${today}

Records (one per line: date · persona/person · type · title · details):
${String(context || "").slice(0, 45000)}
${past ? `\nEarlier in this conversation:\n${past}\n` : ""}
Question: ${question.trim().slice(0, 2000)}

Respond ONLY with JSON:
{
  "answer": "the answer: short, plain sentences or '- ' bullet lines, dates written like 'Mar 3, 2029'. No markdown headings or bold.",
  "todos": [ { "title": "a concrete to-do, under 80 characters", "date": "YYYY-MM-DD it should be done by", "persona": "one of traveler, planner, homeowner, landlord, investor, developer, or me", "why": "one sentence" } ]
}
"todos": only things that clearly need doing and aren't already a to-do in the records, at most 5; [] when the question doesn't call for any.
JSON only:`;

      const { text: answer } = await llm.ask("ask", { content: promptText, maxTokens: 1200 });
      let out = null;
      try { out = extractJson(answer || "{}"); } catch (e) { console.log("Parse error:", e.message); }
      if (!out?.answer) return resp(502, { error: "Could not parse the answer" });

      const PERSONA_IDS = ["traveler", "planner", "homeowner", "landlord", "investor", "developer"];
      const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || "");
      const todos = (Array.isArray(out.todos) ? out.todos : []).filter(t => t?.title).slice(0, 5).map(t => ({
        title: String(t.title).slice(0, 120), date: isDate(t.date) ? (t.date < today ? today : t.date) : today,
        persona: PERSONA_IDS.includes(t.persona) ? t.persona : null, why: String(t.why || "").slice(0, 300),
      }));
      // Pre-mapped (raw.lifedeck_event), so pending.js's approve files it as
      // is instead of running its booking mapper over it.
      const now = new Date().toISOString();
      const ttl = Math.floor(Date.now() / 1000) + 30 * 86400;
      const queued = [];
      for (const t of todos) {
        const id = randomBytes(12).toString("hex");
        const lifedeck_event = { type: "task", date: t.date, venueName: t.title, notes: `${t.why ? t.why + " " : ""}(From Ask LifeDeck: “${question.trim().slice(0, 200)}”)`,
          ...(t.persona && t.persona !== "me" ? { persona: t.persona } : {}), actions: [], _saved: true, _source: "ask" };
        await ddb.send(new PutCommand({
          TableName: PENDING_TABLE,
          Item: { PK: `PENDING#${id}`, SK: "EVENT_TYPE#task", id, status: "pending_approval", event_type: "task", persona: "owner", title: t.title,
            raw_json: JSON.stringify({ event_type: "task", title: t.title, start_date: t.date, notes: lifedeck_event.notes, vendor: "Ask LifeDeck", lifedeck_event }),
            agent_version: "ask", extracted_at: now, created_at: now, ttl, start_date: t.date, vendor: "Ask LifeDeck" },
        }));
        queued.push({ id, ...t });
      }
      return resp(200, { answer: String(out.answer), todos: queued });
    }

    // ── /home/heat — the heat zones (heat.js; only when cdk/config.json has "heat")
    if (resource === "/home/heat") {
      if (userId !== OWNER_SUB) return resp(403, { error: "Heat is for the owner" });
      if (!process.env.HEAT_TABLE_NAME) return resp(200, { zones: [] });
      const heat = require("./heat");
      const q = event.queryStringParameters || {};
      if (method === "GET" && /^\d{4}-\d{2}-\d{2}$/.test(q.boiler || "")) return resp(200, await require("./boiler").days(q.boiler));   // boiler minutes by day, for oil cost
      if (method === "GET" && q.before) return resp(200, await heat.getHeatHistory(q.before, Math.min(Math.max(Number(q.days) || 7, 1), 14)));
      if (method === "GET") return resp(200, await heat.getHeat(Math.min(Number(q.hours) || 24, 48)));
      if (method === "POST") { const r = await heat.setHeat(body); return resp(r.status, r.body); }
    }

    // ── GET /home/status — power · network · compute (homenet.js; "heat"."home" in cdk/config.json)
    if (method === "GET" && resource === "/home/status") {
      if (userId !== OWNER_SUB) return resp(403, { error: "Home status is for the owner" });
      if (!process.env.HOME_STATUS) return resp(200, { configured: false });
      return resp(200, await require("./homenet").getHome());
    }

    // ── /home/doors — the home's door controllers (doors.js; "heat"."doors" in cdk/config.json)
    if (resource === "/home/doors") {
      if (userId !== OWNER_SUB) return resp(403, { error: "Doors are for the owner" });
      if (!process.env.HOME_DOORS) return resp(200, { doors: [] });
      const doors = require("./doors");
      if (method === "GET") return resp(200, await doors.getDoors());
      if (method === "POST") { const r = await doors.openDoor(body); return resp(r.status, r.body); }
    }

    // ── GET /watches ──────────────────────────────────────────────────────────
    if (method === "GET" && resource === "/watches") {
      const watches = await queryAll(userId, "WATCH#");
      return resp(200, { watches });
    }

    // ── POST /watches ─────────────────────────────────────────────────────────
    if (method === "POST" && resource === "/watches") {
      const watch = {
        id:            `w_${Date.now().toString(36)}`,
        name:          body.name || "Untitled watch",
        query:         body.query || "",
        trigger:       body.trigger || "",
        eventTemplate: body.eventTemplate || { type: "call", category: "Action" },
        frequency:     body.frequency || "weekly",
        active:        true,
        fired:         false,
        createdAt:     new Date().toISOString(),
        lastChecked:   null,
        lastResult:    null,
      };
      await putItem(userId, `WATCH#${watch.id}`, watch);
      return resp(200, { ok: true, watch });
    }

    // ── PATCH /watches/{id} ───────────────────────────────────────────────────
    if (method === "PATCH" && resource === "/watches/{id}") {
      await putItem(userId, `WATCH#${pathParams.id}`, body);
      return resp(200, { ok: true });
    }

    // ── DELETE /watches/{id} ──────────────────────────────────────────────────
    if (method === "DELETE" && resource === "/watches/{id}") {
      await delItem(userId, `WATCH#${pathParams.id}`);
      return resp(200, { ok: true });
    }

    // ── POST /watches/{id}/run ────────────────────────────────────────────────
    // Manual trigger — run a single watch immediately
    if (method === "POST" && resource === "/watches/{id}/run") {
      const watches = await queryAll(userId, "WATCH#");
      const watch = watches.find(w => w.id === pathParams.id);
      if (!watch) return resp(404, { error: "Watch not found" });

      const searchResult = await webSearch(watch.query);
      const evaluation = await evaluateWatch(watch, searchResult);

      await putItem(userId, `WATCH#${watch.id}`, {
        ...watch,
        lastChecked: new Date().toISOString(),
        lastResult: evaluation.evidence,
      });

      return resp(200, { evaluation, searchResult: { answer: searchResult.answer } });
    }

    // ── GET /settings ──────────────────────────────────────────────────────────
    if (method === "GET" && resource === "/settings") {
      const [settings, icalToken] = await Promise.all([getSettings(userId), getIcalToken(userId)]);
      return resp(200, { settings, icalToken });
    }

    // ── PUT /settings ──────────────────────────────────────────────────────────
    if (method === "PUT" && resource === "/settings") {
      const merged = { ...DEFAULT_SETTINGS, ...body };
      await putItem(userId, "SETTINGS", merged);
      return resp(200, { ok: true, settings: merged });
    }

    // ── POST /settings/ical-token/regenerate ────────────────────────────────────
    if (method === "POST" && resource === "/settings/ical-token/regenerate") {
      const token = await regenerateIcalToken(userId);
      return resp(200, { ok: true, icalToken: token });
    }

    // ── GET /settings/travel-rules ───────────────────────────────────────────────
    // The single source of truth for "which destinations currently need
    // ETIAS/UK ETA" (see pending.js's DEFAULT_TRAVEL_RULES) -- both this
    // endpoint and the server-side auto-approval path in pending.js read
    // the SAME stored record, so there's no second copy of this fact to
    // drift out of sync when a real rule changes.
    if (method === "GET" && resource === "/settings/travel-rules") {
      const rules = await loadTravelRules(userId);
      return resp(200, { rules });
    }

    // ── PUT /settings/travel-rules ───────────────────────────────────────────────
    if (method === "PUT" && resource === "/settings/travel-rules") {
      const rules = {
        schengenCountries:    Array.isArray(body.schengenCountries)    ? body.schengenCountries    : DEFAULT_TRAVEL_RULES.schengenCountries,
        etiasExemptExtra:     Array.isArray(body.etiasExemptExtra)     ? body.etiasExemptExtra     : DEFAULT_TRAVEL_RULES.etiasExemptExtra,
        ukEtaExemptCountries: Array.isArray(body.ukEtaExemptCountries) ? body.ukEtaExemptCountries : DEFAULT_TRAVEL_RULES.ukEtaExemptCountries,
        ukDestKeywords:       Array.isArray(body.ukDestKeywords)       ? body.ukDestKeywords       : DEFAULT_TRAVEL_RULES.ukDestKeywords,
      };
      await saveTravelRules(userId, rules);
      return resp(200, { ok: true, rules });
    }

    // ── POST /settings/reevaluate-travel-rules ──────────────────────────────────
    // The retroactive half of the fix: changing the stored rules (e.g. "EU
    // now requires a visa for US passports") only affects events saved or
    // approved AFTER the change, since autoSuggestActions normally only runs
    // once, at save/approval time. This re-runs it against every existing
    // future flight/train/ferry/bus/cruise so a rule change retroactively
    // patches trips that were already booked and approved under the old
    // facts -- same id-based merge as save()'s own refresh-in-place logic,
    // so it only ever adds a missing reminder, never duplicates or clobbers
    // one the user already edited or completed.
    if (method === "POST" && resource === "/settings/reevaluate-travel-rules") {
      const [rules, travelers, events] = await Promise.all([
        loadTravelRules(userId),
        queryAll(userId, "TRAVELER#"),
        queryAll(userId, "EVENT#"),
      ]);
      const today = new Date().toISOString().slice(0, 10);
      const relevantTypes = new Set(["flight", "train", "ferry", "bus", "cruise"]);
      let checked = 0, patched = 0;
      const patchedEvents = [];
      for (const ev of events) {
        if (!relevantTypes.has(ev.type) || !ev.date || ev.date < today) continue;
        checked++;
        const existingIds = new Set((ev.actions || []).map(a => a.id));
        const suggested = autoSuggestActions(ev, travelers, events, rules).filter(a => !existingIds.has(a.id));
        if (suggested.length) {
          const out = await R.mutate(userId, "EVENT", ev.id, d => {
            const have = new Set((d.actions || []).map(a => a.id));
            const add = autoSuggestActions(d, travelers, events, rules).filter(a => !have.has(a.id));
            return add.length ? { ...d, actions: [...(d.actions || []), ...add] } : null;
          }, { by: actorOf(userId), via: "travel-rules" }).catch(e => { if (e.status === 410) return null; throw e; });
          if (!out?.changed) continue;
          patched++;
          patchedEvents.push({ id: ev.id, title: ev.title || ev.venueName || ev.ship || ev.type, added: suggested.map(s => s.text) });
        }
      }
      return resp(200, { ok: true, checked, patched, patchedEvents });
    }

    // ── GET /settings/model-migration ───────────────────────────────────────────
    // The staged, reviewable candidate from checkBedrockModelLifecycle's daily
    // check -- null when the current model is healthy (nothing to review).
    if (method === "GET" && resource === "/settings/model-migration") {
      const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(userId), SK: "MODELMIGRATION" } }));
      return resp(200, { migration: r.Item?.data || null });
    }

    // ── POST /settings/model-migration/approve ──────────────────────────────────
    // Records the decision -- does NOT itself change BEDROCK_MODEL or deploy
    // anything. A model swap edits two separate repos' config (Tripdeck's
    // CDK stack + personal-ai-agent's .env) and changes production
    // extraction behavior, which stays a deliberate, reviewed action rather
    // than something this endpoint applies silently.
    if (method === "POST" && resource === "/settings/model-migration/approve") {
      const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(userId), SK: "MODELMIGRATION" } }));
      if (!r.Item?.data) return resp(404, { error: "No pending model migration" });
      const updated = { ...r.Item.data, status: "approved", decidedAt: new Date().toISOString() };
      await putItem(userId, "MODELMIGRATION", updated);
      // Keep the dashboard task event -- the real work (editing both repos'
      // config, redeploying) is still outstanding, approval just confirms
      // intent -- but reflect the decision in its notes.
      try {
        await R.mutate(userId, "EVENT", BEDROCK_MIGRATION_TASK_ID, d => /^✅ Approved/.test(d.notes || "") ? null
          : { ...d, notes: `✅ Approved ${updated.decidedAt.slice(0,10)} — ` + (d.notes || "") }, { by: actorOf(userId), via: "model-migration" });
      } catch (_) {}
      return resp(200, { ok: true, migration: updated });
    }

    // ── POST /settings/model-migration/dismiss ──────────────────────────────────
    if (method === "POST" && resource === "/settings/model-migration/dismiss") {
      const r = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(userId), SK: "MODELMIGRATION" } }));
      if (!r.Item?.data) return resp(404, { error: "No pending model migration" });
      const updated = { ...r.Item.data, status: "dismissed", decidedAt: new Date().toISOString() };
      await putItem(userId, "MODELMIGRATION", updated);
      // Dismissed means "not acting on this now" -- drop it off the active
      // dashboard/calendar stream; the Settings card still shows the
      // decision, and the daily email alert keeps repeating as the backstop.
      await clearBedrockMigrationTaskEvent();
      return resp(200, { ok: true, migration: updated });
    }

    // ── GET /settings/aws/backup-instance-status ────────────────────────────────
    // The EC2 failover instance for the home Mac Mini (separate CDK app,
    // backup-workstation, same AWS account) -- a standing, non-expiring
    // Start/Stop control in Settings, as opposed to the offline-alert
    // email's short-lived signed link. Also surfaces the Mini's own
    // heartbeat (same account, backup-workstation-mini-heartbeat table) so
    // this one call answers both "is the failover instance up" and "is the
    // Mini itself still checking in" -- one round trip beats two.
    if (method === "GET" && resource === "/settings/aws/backup-instance-status") {
      if (!BACKUP_INSTANCE_ID || !MINI_HEARTBEAT_TABLE) return resp(200, { configured: false });
      const [described, heartbeatItem] = await Promise.all([
        ec2.send(new DescribeInstancesCommand({ InstanceIds: [BACKUP_INSTANCE_ID] })),
        ddb.send(new GetCommand({ TableName: MINI_HEARTBEAT_TABLE, Key: { device_id: "mac-mini" } })),
      ]);
      const state = described.Reservations?.[0]?.Instances?.[0]?.State?.Name || "unknown";
      const hb = heartbeatItem.Item || {};
      return resp(200, {
        state,
        instanceId: BACKUP_INSTANCE_ID,
        heartbeat: {
          last_seen_at: hb.last_seen_at || null,
          muted_until: hb.muted_until || null,
          muted_indefinitely: hb.muted_indefinitely || false,
          load_1m: hb.load_1m ?? null,
          cpu_count: hb.cpu_count ?? null,
          overloaded: hb.overloaded ?? false,
          disk_measured_at: hb.disk_measured_at || null,
          mem_measured_at: hb.mem_measured_at || null,
          disk_error: hb.disk_error || null,
          mem_error: hb.mem_error || null,
        },
      });
    }

    // ── POST /settings/aws/start-backup-instance ────────────────────────────────
    if (method === "POST" && resource === "/settings/aws/start-backup-instance") {
      if (!BACKUP_INSTANCE_ID || !MINI_HEARTBEAT_TABLE) return resp(404, { error: "Backup workstation not configured" });
      await ec2.send(new StartInstancesCommand({ InstanceIds: [BACKUP_INSTANCE_ID] }));
      return resp(200, { ok: true });
    }

    // ── POST /settings/aws/stop-backup-instance ─────────────────────────────────
    if (method === "POST" && resource === "/settings/aws/stop-backup-instance") {
      if (!BACKUP_INSTANCE_ID || !MINI_HEARTBEAT_TABLE) return resp(404, { error: "Backup workstation not configured" });
      await ec2.send(new StopInstancesCommand({ InstanceIds: [BACKUP_INSTANCE_ID] }));
      return resp(200, { ok: true });
    }

    // ── POST /settings/aws/mute-heartbeat-alerts ────────────────────────────────
    // Body: {"duration_hours": 1} or {"indefinite": true} -- same shape and
    // semantics as condo-access-controller's mute_device (same account).
    if (method === "POST" && resource === "/settings/aws/mute-heartbeat-alerts") {
      if (!BACKUP_INSTANCE_ID || !MINI_HEARTBEAT_TABLE) return resp(404, { error: "Backup workstation not configured" });
      const indefinite = body.indefinite || false;
      const durationHours = body.duration_hours;

      if (indefinite) {
        await ddb.send(new UpdateCommand({
          TableName: MINI_HEARTBEAT_TABLE,
          Key: { device_id: "mac-mini" },
          UpdateExpression: "SET muted_indefinitely = :true REMOVE muted_until",
          ExpressionAttributeValues: { ":true": true },
        }));
        return resp(200, { muted_indefinitely: true });
      }

      if (durationHours != null) {
        const hours = Number(durationHours);
        if (!Number.isFinite(hours) || hours <= 0) {
          return resp(400, { error: "duration_hours must be a positive number" });
        }
        const mutedUntil = new Date(Date.now() + hours * 3600 * 1000).toISOString();
        await ddb.send(new UpdateCommand({
          TableName: MINI_HEARTBEAT_TABLE,
          Key: { device_id: "mac-mini" },
          UpdateExpression: "SET muted_until = :until REMOVE muted_indefinitely",
          ExpressionAttributeValues: { ":until": mutedUntil },
        }));
        return resp(200, { muted_until: mutedUntil });
      }

      return resp(400, { error: "either indefinite or duration_hours is required" });
    }

    // ── POST /settings/aws/unmute-heartbeat-alerts ──────────────────────────────
    if (method === "POST" && resource === "/settings/aws/unmute-heartbeat-alerts") {
      if (!BACKUP_INSTANCE_ID || !MINI_HEARTBEAT_TABLE) return resp(404, { error: "Backup workstation not configured" });
      await ddb.send(new UpdateCommand({
        TableName: MINI_HEARTBEAT_TABLE,
        Key: { device_id: "mac-mini" },
        UpdateExpression: "REMOVE muted_until, muted_indefinitely",
      }));
      return resp(200, { ok: true });
    }

    // ── GET /settings/aws/resource-dashboard ────────────────────────────────────
    // Account-wide view -- every Lambda's 7-day error count and every S3
    // bucket's current size, discovered at request time (ListFunctions/
    // ListBuckets) rather than a hardcoded list, so a new Lambda or bucket
    // in ANY of this account's CDK apps (condo-access-controller,
    // backup-workstation, this one) just shows up automatically. Plus
    // whatever devices (Mac Mini, MacBook Pro) are pushing local stats
    // into the same heartbeat table used for offline alerting.
    if (method === "GET" && resource === "/settings/aws/resource-dashboard") {
      const functionNames = [];
      let marker;
      do {
        const page = await lambdaClient.send(new ListFunctionsCommand({ Marker: marker }));
        functionNames.push(...(page.Functions || []).map(f => f.FunctionName));
        marker = page.NextMarker;
      } while (marker);

      const bucketsResp = await s3.send(new ListBucketsCommand({}));
      const bucketNames = (bucketsResp.Buckets || []).map(b => b.Name);

      const now = new Date();
      const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 3600 * 1000);

      const metricQueries = [
        ...functionNames.map((name, i) => ({
          Id: `fn${i}`,
          MetricStat: {
            Metric: { Namespace: "AWS/Lambda", MetricName: "Errors", Dimensions: [{ Name: "FunctionName", Value: name }] },
            Period: 8 * 24 * 3600,
            Stat: "Sum",
          },
        })),
        ...bucketNames.map((name, i) => ({
          Id: `b${i}`,
          MetricStat: {
            Metric: { Namespace: "AWS/S3", MetricName: "BucketSizeBytes", Dimensions: [{ Name: "BucketName", Value: name }, { Name: "StorageType", Value: "StandardStorage" }] },
            Period: 86400,
            Stat: "Maximum",
          },
        })),
      ];

      let lambdas = functionNames.map(name => ({ name, errors7d: 0 }));
      let buckets = bucketNames.map(name => ({ name, sizeBytes: null }));

      // No metrics = no Lambdas/buckets at all, which can't really happen
      // here but GetMetricData rejects an empty MetricDataQueries array.
      if (metricQueries.length > 0) {
        const metricData = await cloudwatch.send(new GetMetricDataCommand({
          StartTime: eightDaysAgo,
          EndTime: now,
          MetricDataQueries: metricQueries,
        }));
        const byId = Object.fromEntries((metricData.MetricDataResults || []).map(r => [r.Id, r]));

        lambdas = functionNames.map((name, i) => {
          const values = byId[`fn${i}`]?.Values || [];
          return { name, errors7d: values.length ? Math.round(values[0]) : 0 };
        }).sort((a, b) => b.errors7d - a.errors7d);

        buckets = bucketNames.map((name, i) => {
          const result = byId[`b${i}`];
          // Maximum over the 8-day window with a 1-day period returns one
          // datapoint per day -- take the most recent (S3 only publishes
          // this metric once daily, so the newest datapoint is "current").
          if (!result || !result.Timestamps?.length) return { name, sizeBytes: null };
          const newestIdx = result.Timestamps.reduce((best, t, i) => (!best || t > result.Timestamps[best]) ? i : best, null);
          return { name, sizeBytes: Math.round(result.Values[newestIdx]) };
        });
      }

      const ROUTER_NOISE = [
        /_wlcsm_create_nl_socket.*netlink socket error/,          // dnsmasq-script, logged constantly
        /rdpa_system_ipv4_host_address_table_(add|find)/,         // accelerator re-registering the WAN IP on renewal
        /rdpa_cpu_tx_port_enet_lan failed.*tx_rdd_error_count=\d{1,2}\b/, // a few dropped LAN packets (hundreds would show)
        /cfg_server: Error (locking .*deadlock avoided|unlocking -1: 9 Bad file descriptor)/, // mesh config lock contention
      ];
      const heartbeatScan = MINI_HEARTBEAT_TABLE ? await ddb.send(new ScanCommand({ TableName: MINI_HEARTBEAT_TABLE })) : { Items: [] };
      // The home's own machines (router, UPS, its computers) show under
      // Homeowner → 🏠 Home instead (homenet.js).
      const homeIds = process.env.HOME_STATUS ? require("./homenet") : null;
      const devices = (heartbeatScan.Items || []).filter(item => !homeIds?.isHome(item.device_id)).map(item => ({
        device_id: item.device_id,
        last_seen_at: item.last_seen_at || null,
        disk_used_pct: item.disk_used_pct ?? null,
        disk_measured_at: item.disk_measured_at || null,
        disk_error: item.disk_error || null,
        mem_used_pct: item.mem_used_pct ?? null,
        mem_measured_at: item.mem_measured_at || null,
        mem_error: item.mem_error || null,
        cpu_used_pct: item.cpu_used_pct ?? null,
        cpu_error: item.cpu_error || null,
        load_1m: item.load_1m ?? null,
        cpu_count: item.cpu_count ?? null,
        overloaded: item.overloaded ?? false,
        // The rental's router only: last few router log lines containing
        // "error"/"fail" (backup-workstation router_syslog.py).
        // Known-harmless Broadcom/ASUS firmware chatter is dropped (counted
        // as routine) so the badge only counts lines worth a look.
        ...(() => {
          const lines = (item.recent_errors || []).map(l => String(l).replace(/\x1b?\[[0-9;]*m/g, "").replace(/\uFFFD/g, ""));
          const recent_errors = lines.filter(l => !ROUTER_NOISE.some(re => re.test(l)));
          return { recent_errors, routine_errors: lines.length - recent_errors.length };
        })(),
        // Free-text one-liner a device can report (e.g. a UPS:
        // "AC power · battery 100%").
        status: item.status || null,
        // Recent notable events, newest first (e.g. UPS power out/back).
        events: item.events || [],
      }));

      return resp(200, { lambdas, buckets, devices });
    }

    // ── GET /settings/aws/wanderbooks-stats ─────────────────────────────────────
    // Queries the views the standalone wanderbooks-analytics CFT (cdk/analytics/
    // cloudfront-athena-analytics.yaml) creates over CloudFront's own access
    // logs -- human_traffic (bot-filtered, UTM/referrer already parsed out) and
    // finance_page_traffic (the same, scoped to /finance.html). This route only
    // ever reads; all the actual filtering logic lives in those views, not here,
    // so a bot-list or UTM-parsing change is a template redeploy, not a code one.
    // ?days=N (default 30, clamped 1-365) windows every query below.
    if (method === "GET" && resource === "/settings/aws/wanderbooks-stats") {
      if (!WANDERBOOKS_ATHENA_DATABASE || !WANDERBOOKS_ATHENA_WORKGROUP) {
        return resp(200, { configured: false });
      }

      let days = parseInt((event.queryStringParameters || {}).days, 10);
      if (isNaN(days) || days < 1) days = 30;
      if (days > 365) days = 365;
      const since = `request_ts >= date_add('day', -${days}, current_timestamp)`;
      const q = sql => runAthenaQuery(sql, WANDERBOOKS_ATHENA_DATABASE, WANDERBOOKS_ATHENA_WORKGROUP);

      try {
        const [summary, daily, pages, referrers, social, financeSummary, financeDaily] = await Promise.all([
          q(`SELECT count(*) AS total, count(DISTINCT c_ip) AS unique_visitors,
                    min(request_ts) AS first_seen, max(request_ts) AS last_seen
             FROM human_traffic WHERE ${since}`),
          q(`SELECT request_date AS day, count(*) AS visits, count(DISTINCT c_ip) AS unique_visitors
             FROM human_traffic WHERE ${since}
             GROUP BY request_date ORDER BY request_date`),
          // Every page, not a top-N: day pages get a few visits each and
          // would all fall under a cutoff -- grouped by adventure below.
          q(`SELECT cs_uri_stem AS page, count(*) AS visits
             FROM human_traffic WHERE ${since}
             GROUP BY cs_uri_stem ORDER BY visits DESC LIMIT 2000`),
          q(`SELECT coalesce(referer_host, '(direct / no referrer)') AS source, count(*) AS visits
             FROM human_traffic WHERE ${since}
             GROUP BY referer_host ORDER BY visits DESC LIMIT 25`),
          // X/LinkedIn traffic -- either a utm_source of x/twitter/linkedin
          // on the URL, or a referrer domain matching one of those
          // platforms' link-share/redirect domains (t.co, lnkd.in included).
          q(`WITH tagged AS (
               SELECT
                 CASE
                   WHEN lower(utm_source) IN ('x','twitter') OR referer_host LIKE '%twitter.com%'
                        OR referer_host = 't.co' OR referer_host LIKE '%x.com%' THEN 'X / Twitter'
                   WHEN lower(utm_source) = 'linkedin' OR referer_host LIKE '%linkedin.com%'
                        OR referer_host = 'lnkd.in' THEN 'LinkedIn'
                   ELSE 'Other'
                 END AS platform,
                 utm_campaign
               FROM human_traffic
               WHERE ${since}
                 AND (lower(utm_source) IN ('x','twitter','linkedin')
                      OR referer_host LIKE '%twitter.com%' OR referer_host LIKE '%x.com%' OR referer_host = 't.co'
                      OR referer_host LIKE '%linkedin.com%' OR referer_host = 'lnkd.in')
             )
             SELECT platform, coalesce(utm_campaign, '(none)') AS utm_campaign, count(*) AS visits
             FROM tagged GROUP BY platform, utm_campaign ORDER BY visits DESC`),
          q(`SELECT count(*) AS total FROM finance_page_traffic WHERE ${since}`),
          q(`SELECT request_date AS day, count(*) AS visits
             FROM finance_page_traffic WHERE ${since}
             GROUP BY request_date ORDER BY request_date`),
        ]);

        return resp(200, {
          days,
          siteHost: WANDERBOOKS_SITE_HOST,
          summary: summary[0] || { total: "0", unique_visitors: "0", first_seen: null, last_seen: null },
          visits_over_time: daily,
          top_pages: pages.slice(0, 25),
          top_adventures: await wanderbooksByAdventure(pages),
          top_referrers: referrers,
          social_utm: social,
          finance_page: {
            total: financeSummary[0]?.total || "0",
            visits_over_time: financeDaily,
          },
        });
      } catch (err) {
        console.error("Wanderbooks stats error:", err);
        return resp(502, { error: "Athena query failed: " + err.message });
      }
    }

    // ── GET /card-ledger ─────────────────────────────────────────────────────────
    // Every card purchase, for Cash Flow's Card purchases list. The statement
    // importer (tools/card-import, hourly) writes card-ledger-view.json: the
    // ledger with each line's home/travel, category and the bill it's already
    // filed as. A purchase alert added since that run isn't classified yet.
    if (method === "GET" && resource === "/card-ledger") {
      const read = async name => {
        try {
          const got = await s3.send(new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: `ledger/${userId}/${name}` }));
          return JSON.parse(await got.Body.transformToString());
        } catch (e) { if (e.name === "NoSuchKey") return null; throw e; }
      };
      const [ledger, view] = await Promise.all([read("card-transactions.json"), read("card-ledger-view.json")]);
      const key = t => `${t.card}|${t.date}|${Number(t.amount).toFixed(2)}|${t.desc}|${t.statement}`;
      const seen = new Set((view?.rows || []).map(key));
      const rows = [...(view?.rows || []), ...(ledger || []).filter(t => !seen.has(key(t))).map(t => ({ ...t, kind: null }))]
        .sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount);
      return resp(200, { rows, payments: view?.payments || [], kinds: view?.kinds || {}, builtAt: view?.builtAt || null });
    }

    // ── GET /settings/aws/bedrock-usage ─────────────────────────────────────────
    // The Sunday snapshot from refreshBedrockUsage; fetched on the spot the
    // first time, before any Sunday has run.
    if (method === "GET" && resource === "/settings/aws/bedrock-usage") {
      const g = await ddb.send(new GetCommand({ TableName: TABLE, Key: { PK: pk(userId), SK: "BEDROCKUSAGE" } }));
      if (g.Item?.data) return resp(200, { usage: g.Item.data });
      if (userId !== OWNER_SUB) return resp(200, { usage: null });
      return resp(200, { usage: await refreshBedrockUsage() });
    }

    // ── GET /settings/aws/backups ───────────────────────────────────────────────
    // The daily backup check's summary (backup.js latest.json): each table's
    // newest verified export, the mail-agent archive's last run, and problems.
    if (method === "GET" && resource === "/settings/aws/backups") {
      if (userId !== OWNER_SUB || !BACKUP_BUCKET) return resp(200, { status: null });
      try {
        const got = await s3.send(new GetObjectCommand({ Bucket: BACKUP_BUCKET, Key: "latest.json" }));
        return resp(200, { status: JSON.parse(await got.Body.transformToString()) });
      } catch (err) {
        if (err.name === "NoSuchKey") return resp(200, { status: null });
        throw err;
      }
    }

    // ── GET /settings/aws/demo-stats ────────────────────────────────────────────
    // Visits to the public LifeDeck demo, from the lifedeck-demo-analytics
    // stack's human_traffic view (same bot filtering as Wanderbooks). The demo
    // is one page, so a visit = a load of / or /index.html; its JS/icon
    // requests are left out. ?days=N as for wanderbooks-stats.
    if (method === "GET" && resource === "/settings/aws/demo-stats") {
      if (!DEMO_ATHENA_DATABASE || !DEMO_ATHENA_WORKGROUP) {
        return resp(200, { configured: false });
      }
      let days = parseInt((event.queryStringParameters || {}).days, 10);
      if (isNaN(days) || days < 1) days = 30;
      if (days > 365) days = 365;
      const where = `request_ts >= date_add('day', -${days}, current_timestamp) AND cs_uri_stem IN ('/', '/index.html')`;
      const q = sql => runAthenaQuery(sql, DEMO_ATHENA_DATABASE, DEMO_ATHENA_WORKGROUP);
      try {
        const [summary, daily, referrers, devices, locations] = await Promise.all([
          q(`SELECT count(*) AS total, count(DISTINCT c_ip) AS unique_visitors,
                    min(request_ts) AS first_seen, max(request_ts) AS last_seen
             FROM human_traffic WHERE ${where}`),
          q(`SELECT request_date AS day, count(*) AS visits, count(DISTINCT c_ip) AS unique_visitors
             FROM human_traffic WHERE ${where}
             GROUP BY request_date ORDER BY request_date`),
          // LinkedIn's in-app browser and lnkd.in links both count as LinkedIn.
          q(`SELECT CASE
                      WHEN referer_host LIKE '%linkedin.com%' OR referer_host = 'lnkd.in'
                           OR lower(utm_source) = 'linkedin' OR user_agent LIKE '%linkedinapp%' THEN 'LinkedIn'
                      WHEN referer_host IS NULL THEN '(direct / no referrer)'
                      ELSE referer_host
                    END AS source, count(*) AS visits
             FROM human_traffic WHERE ${where}
             GROUP BY 1 ORDER BY visits DESC LIMIT 25`),
          q(`SELECT CASE
                      WHEN user_agent LIKE '%ipad%' OR user_agent LIKE '%tablet%' THEN 'Tablet'
                      WHEN user_agent LIKE '%mobile%' OR user_agent LIKE '%iphone%' OR user_agent LIKE '%android%' THEN 'Phone'
                      ELSE 'Computer'
                    END AS device, count(*) AS visits
             FROM human_traffic WHERE ${where}
             GROUP BY 1 ORDER BY visits DESC`),
          // CloudFront edge (airport code + number) = roughly where the visitor is.
          q(`SELECT regexp_extract(x_edge_location, '^[A-Z]+') AS edge, count(*) AS visits
             FROM human_traffic WHERE ${where}
             GROUP BY 1 ORDER BY visits DESC LIMIT 15`),
        ]);
        return resp(200, {
          days,
          summary: summary[0] || { total: "0", unique_visitors: "0", first_seen: null, last_seen: null },
          visits_over_time: daily,
          top_referrers: referrers,
          devices,
          locations,
        });
      } catch (err) {
        console.error("Demo stats error:", err);
        return resp(502, { error: "Athena query failed: " + err.message });
      }
    }

    return resp(404, { error: "Not found" });

  } catch (err) {
    console.error("Lambda error:", err);
    return resp(500, { error: "Internal server error" });
  }
};
