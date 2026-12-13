// tripdeck-ingest Lambda
// Receives structured events from Mac Mini agent → writes to tripdeck-pending table
// Auth: API Key (x-api-key header)

const { DynamoDBClient, PutItemCommand } = require("@aws-sdk/client-dynamodb");
const { randomUUID } = require("crypto");

const dynamo = new DynamoDBClient({});
const PENDING_TABLE = process.env.PENDING_TABLE_NAME || "tripdeck-pending";
const OWNER_SUB = process.env.OWNER_USER_SUB || "owner";

exports.handler = async (event) => {
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  };

  try {
    if (!event.body) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "No body" }) };
    }

    const payload = JSON.parse(event.body);
    const { event: extracted, status, agent_version } = payload;

    if (!extracted || !extracted.event_type) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid payload" }) };
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    // Auto-expire in 30 days if never approved/rejected
    const ttl = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30;

    await dynamo.send(new PutItemCommand({
      TableName: PENDING_TABLE,
      Item: {
        PK:            { S: `PENDING#${id}` },
        SK:            { S: `EVENT_TYPE#${extracted.event_type}` },
        id:            { S: id },
        status:        { S: status || "pending_approval" },
        event_type:    { S: extracted.event_type },
        persona:       { S: extracted.persona || "owner" },
        title:         { S: extracted.title || "Untitled" },
        raw_json:      { S: JSON.stringify(extracted) },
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
      },
    }));

    console.log(`Ingested: ${extracted.event_type} — ${extracted.title} [${id}]`);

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
