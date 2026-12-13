// tripdeck-ingest Lambda
// Receives structured events from Mac Mini agent → writes to tripdeck-pending table
// Auth: API Key (x-api-key header)

const { DynamoDBClient, PutItemCommand, ScanCommand } = require("@aws-sdk/client-dynamodb");
const { LambdaClient, InvokeCommand } = require("@aws-sdk/client-lambda");
const lambdaClient = new LambdaClient({});
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { randomUUID } = require("crypto");

const dynamo = new DynamoDBClient({});

// Scan reads at most 1 MB per call -- the pending table outgrew that (300
// items / 1.4 MB, Oct 2026) and newer items silently vanished from the
// inbox, and approve/reject/add-to-utility 404'd on them. Follows
// LastEvaluatedKey to the end; returns the same {Items} shape as one Scan.
async function scanAll(params) {
  const Items = [];
  let ExclusiveStartKey;
  do {
    const page = await dynamo.send(new ScanCommand({ ...params, ExclusiveStartKey }));
    Items.push(...(page.Items || []));
    ExclusiveStartKey = page.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return { Items };
}

const s3     = new S3Client({});
const PENDING_TABLE = process.env.PENDING_TABLE_NAME || "tripdeck-pending";
const OWNER_SUB = process.env.OWNER_USER_SUB || "owner";
const IMAGES_BUCKET = process.env.IMAGES_BUCKET;

// ── GET /ingest/resolved ─────────────────────────────────────────────────────
// Lets personal-ai-agent's pending_resolver.py ask "which of the items I
// submitted got approved/rejected since I last checked" -- there's no way
// for AWS to reach back into the agent (it runs on a home Mac Mini behind
// no public endpoint), so it polls this instead of being pushed to. Same
// API-key auth as POST /ingest, not Cognito -- the agent has no user
// credentials. Approved items are what pending_resolver.py then moves the
// matching source email to Trash for, since the data now lives durably in
// LifeDeck (see pending_tracker.py on the agent side for why that's
// grouped by source email rather than acted on per pending item).
async function handleResolved(event, headers) {
  const since = event.queryStringParameters?.since;
  const sinceDate = since ? new Date(since) : null;
  if (!since || isNaN(sinceDate)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing or invalid ?since=<ISO8601 timestamp>" }) };
  }

  const result = await scanAll({
    TableName: PENDING_TABLE,
    FilterExpression: "(#s = :approved OR #s = :rejected) AND (attribute_exists(approved_at) OR attribute_exists(rejected_at))",
    ExpressionAttributeNames:  { "#s": "status" },
    ExpressionAttributeValues: { ":approved": { S: "approved" }, ":rejected": { S: "rejected" } },
  });

  const items = (result.Items || [])
    .map(i => ({
      id: i.id?.S,
      status: i.status?.S,
      resolvedAt: i.approved_at?.S || i.rejected_at?.S,
    }))
    .filter(i => i.id && i.resolvedAt && new Date(i.resolvedAt) > sinceDate)
    .sort((a, b) => a.resolvedAt.localeCompare(b.resolvedAt));

  return { statusCode: 200, headers, body: JSON.stringify({ items, checkedAt: new Date().toISOString() }) };
}

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  // The agent's models and its shadow comparisons (models.js).
  if (event.resource === "/ingest/llm-config" || event.resource === "/ingest/llm-run") {
    try {
      const m = require("./models");
      if (event.httpMethod === "GET") return { statusCode: 200, headers, body: JSON.stringify(await m.agentConfig()) };
      const r = await m.agentRun(JSON.parse(event.body || "{}"));
      return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
    } catch (err) {
      console.error("llm route error:", err);
      return { statusCode: 500, headers, body: JSON.stringify({ error: "Internal error", detail: err.message }) };
    }
  }

  if (event.httpMethod === "GET" && event.resource === "/ingest/resolved") {
    try {
      return await handleResolved(event, headers);
    } catch (err) {
      console.error("Resolved-poll error:", err);
      return { statusCode: 500, headers, body: JSON.stringify({ error: "Internal error", detail: err.message }) };
    }
  }

  try {
    if (!event.body) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "No body" }) };
    }

    const payload = JSON.parse(event.body);
    // No status from the agent: everything it sends waits in the Inbox for
    // approval (the Inbox lists only pending_approval, so anything else would
    // sit unseen).
    const { event: extracted, agent_version, pdf_base64, pdf_filename, qr_base64, email_body_preview } = payload;

    if (!extracted || !extracted.event_type) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid payload" }) };
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    // Auto-expire in 30 days if never approved/rejected
    const ttl = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30;

    // Upload the source PDF (if any) straight to S3 rather than storing its
    // bytes in the pending item -- base64'd, a ~400KB PDF alone would blow
    // past DynamoDB's 400KB item size limit. Only the resulting S3 key goes
    // into raw_json; pending.js's approve handler generates a fresh
    // presigned download URL from it and attaches that to the event.
    let pdfS3Key = null;
    if (pdf_base64 && IMAGES_BUCKET) {
      const name = String(pdf_filename || "").split(/[\\/]/).pop().replace(/[^\w .()-]/g, "_").slice(0, 120);
      pdfS3Key = `images/${OWNER_SUB}/pending_${id}/${name || "document.pdf"}`;
      await s3.send(new PutObjectCommand({
        Bucket: IMAGES_BUCKET,
        Key: pdfS3Key,
        Body: Buffer.from(pdf_base64, "base64"),
        ContentType: "application/pdf",
      }));
    }

    // Same reasoning as the PDF above -- upload straight to S3, only the
    // key travels through raw_json/DynamoDB. A QR found on the source
    // PDF/image (already a freshly regenerated clean PNG, not a crop --
    // see email_parser._extract_qr_code) gets attached as its own image
    // at approval time, separate from the full source document, so
    // Tripdeck can offer a dedicated one-tap QR button.
    let qrS3Key = null;
    if (qr_base64 && IMAGES_BUCKET) {
      qrS3Key = `images/${OWNER_SUB}/pending_${id}/qr_code.png`;
      await s3.send(new PutObjectCommand({
        Bucket: IMAGES_BUCKET,
        Key: qrS3Key,
        Body: Buffer.from(qr_base64, "base64"),
        ContentType: "image/png",
      }));
    }

    // A payment notice that your own rule says is a subscription charge (a
    // sender and an exact amount; financerules.js, private configuration):
    // it's that charge, and pending.js files it by sender and amount. Any
    // other amount stays a plain payment notice.
    const charge = require("./financerules").rules().subscriptionCharges.find(r => r.payment && r.from?.test(extracted.source_email_from || "")
      && Math.abs(Number(extracted.amount_paid) - r.amount) < 0.005);
    if (charge && extracted.amount_due == null) {
      const m = String(email_body_preview || "").match(/made on (\w+ \d{1,2}, \d{4})/);
      const paidOn = m && !isNaN(Date.parse(`${m[1]} UTC`)) ? new Date(`${m[1]} UTC`).toISOString().slice(0, 10) : now.slice(0, 10);
      extracted.event_type = "utility_bill";
      extracted.amount_due = extracted.amount_paid;
      extracted.due_date = extracted.due_date || paidOn;
    }
    // A Fidelity direct debit alert (a card payment, a utility): the amount
    // and date from the alert's own table when extraction left them out.
    const debit = String(email_body_preview || "").replace(/\s+/g, " ");
    if (/@fidelity\.com$/i.test(extracted.source_email_from || "") && /Direct debit withdrawal/i.test(debit)) {
      const amt = debit.match(/Amount \| \$([\d,]+\.\d{2})/);
      const when = debit.match(/Date and time \| (\w{3})-(\d{2})-(\d{4})/);
      const on = when && new Date(`${when[1]} ${when[2]}, ${when[3]} UTC`);
      if (amt && extracted.amount_due == null) extracted.amount_due = Number(amt[1].replace(/,/g, ""));
      if (on && !isNaN(on)) extracted.due_date = extracted.due_date || on.toISOString().slice(0, 10);
    }

    let extractedWithPdf = pdfS3Key ? { ...extracted, source_pdf_s3_key: pdfS3Key } : extracted;
    if (qrS3Key) extractedWithPdf = { ...extractedWithPdf, source_qr_s3_key: qrS3Key };
    if (email_body_preview) extractedWithPdf = { ...extractedWithPdf, email_body_preview };

    await dynamo.send(new PutItemCommand({
      TableName: PENDING_TABLE,
      Item: {
        PK:            { S: `PENDING#${id}` },
        SK:            { S: `EVENT_TYPE#${extracted.event_type}` },
        id:            { S: id },
        status:        { S: "pending_approval" },
        event_type:    { S: extracted.event_type },
        persona:       { S: extracted.persona || "owner" },
        title:         { S: extracted.title || "Untitled" },
        raw_json:      { S: JSON.stringify(extractedWithPdf) },
        agent_version: { S: agent_version || "unknown" },
        extracted_at:  { S: extracted.extracted_at || now },
        created_at:    { S: now },
        ttl:           { N: String(ttl) },
        // Flattened for easy display without parsing raw_json
        ...(extracted.vendor         && { vendor:         { S: extracted.vendor } }),
        ...(extracted.start_date     && { start_date:     { S: extracted.start_date } }),
        ...(extracted.end_date       && { end_date:       { S: extracted.end_date } }),
        ...(extracted.confirmation_number && { confirmation_number: { S: extracted.confirmation_number } }),
        ...(extracted.flight_number  && { flight_number:  { S: extracted.flight_number } }),
        ...(extracted.origin         && { origin:         { S: extracted.origin } }),
        ...(extracted.destination    && { destination:    { S: extracted.destination } }),
        ...(extracted.hotel_name     && { hotel_name:     { S: extracted.hotel_name } }),
        ...(extracted.amount_due     && { amount_due:     { N: String(extracted.amount_due) } }),
        ...(extracted.due_date       && { due_date:       { S: extracted.due_date } }),
        ...(extracted.payment_url    && { payment_url:    { S: extracted.payment_url } }),
      },
    }));

    console.log(`Ingested: ${extracted.event_type} — ${extracted.title} [${id}]`);

    // Let the inbox's auto actions look at it now rather than on the next
    // 5-minute run (pending.js autoRun). Fire-and-forget: a failure here
    // only delays it.
    if (process.env.PENDING_FUNCTION_NAME) {
      try {
        await lambdaClient.send(new InvokeCommand({
          FunctionName: process.env.PENDING_FUNCTION_NAME,
          InvocationType: "Event",
          Payload: Buffer.from(JSON.stringify({ autoRun: true })),
        }));
      } catch (err) { console.error("Auto-run kick failed:", err.message); }
    }

    return {
      statusCode: 201,
      headers,
      body: JSON.stringify({ id, status: "pending_approval", message: "Event queued for approval" }),
    };

  } catch (err) {
    console.error("Ingest error:", err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Internal error", detail: err.message }),
    };
  }
};
