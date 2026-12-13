const { DynamoDBClient, UpdateItemCommand, PutItemCommand, DeleteItemCommand, ScanCommand, QueryCommand, TransactWriteItemsCommand, GetItemCommand } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, GetCommand, PutCommand: DocPutCommand, UpdateCommand: DocUpdateCommand, QueryCommand: DocQueryCommand } = require("@aws-sdk/lib-dynamodb");
const llm = require("./llm");
const { journal, OUTCOMES, toAttr, decisionIdOf } = require("./journal");
const evidence = require("./evidence");
const retention = require("./retention");
const guard = require("./guard");
const corrections = require("./corrections");
const payments = require("./payments");
const instruments = require("./instruments");
const reconcile = require("./reconcile");
const execution = require("./execution");
const { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command, ListObjectVersionsCommand } = require("@aws-sdk/client-s3");
const { LambdaClient, InvokeCommand } = require("@aws-sdk/client-lambda");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { randomUUID, createHash } = require("crypto");
const { AsyncLocalStorage } = require("async_hooks");

const dynamo  = new DynamoDBClient({});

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

const s3      = new S3Client({});
const IMAGES_BUCKET = process.env.IMAGES_BUCKET;
// Document client (auto-marshalling) for approve-to-utility only -- reads/
// writes a nested billHistory array as plain JS, which the raw client's
// hand-rolled toDynamoMap below was never built to round-trip. The rest of
// this file's existing approve/reject paths are left on the raw client
// as-is rather than migrated, to avoid touching working code.
const ddbDoc  = DynamoDBDocumentClient.from(dynamo);

const PENDING_TABLE  = process.env.PENDING_TABLE_NAME || "tripdeck-pending";
const MAIN_TABLE     = process.env.TABLE_NAME          || "tripdeck";
const OWNER_SUB      = process.env.OWNER_SUB;
const intel = journal(dynamo, OWNER_SUB);
// Records (EVENT#…) are written only through records.js (FUTURE_ARCHITECTURE
// §18.20): every write a new revision, read-modify-writes recomputed from
// the current record on a conflict, creations idempotent, deletions marked.
const records = require("./records");
const prepaid = require("./prepaid");
const R = records.store({ dynamo, table: MAIN_TABLE, log: m => console.log(m) });
// SET parts on #d.<field> (or #d.#name) as { field: value }.
const fieldsOf = (setParts, values, names = {}) => Object.fromEntries(setParts.map(p => {
  const [, f, v] = p.match(/^#d\.(#?\w+) = (:\w+)$/); return [f.startsWith("#") ? names[f] : f, values[v]]; }));

// Same palette/scheme as index.js's resolveYearColors -- kept as a separate
// copy (this file already isolates its raw-client approve path from the
// doc-client code, see comment above) but reads/writes the identical
// PK/SK "YEARCOLORS" record, so colors stay consistent for a given user
// regardless of which Lambda assigns them first.
const YEAR_COLOR_PALETTE = [
  "#dce8ff", "#ffe0dc", "#dcffe8", "#fff3cc", "#ecdcff",
  "#cff5ff", "#ffdcf0", "#e2ffd6", "#ffe8cc", "#dce0ff",
];

async function resolveYearColor(sub, dateStr) {
  if (!dateStr) return null;
  const year = String(new Date(dateStr + "T12:00:00").getFullYear());

  let record = {};
  try {
    const result = await ddbDoc.send(new GetCommand({
      TableName: MAIN_TABLE,
      Key: { PK: `USER#${sub}`, SK: "YEARCOLORS" },
    }));
    record = result.Item?.data || {};
  } catch (e) { /* no record yet -- start fresh */ }

  if (!(year in record)) {
    record[year] = Object.keys(record).length;
    await ddbDoc.send(new DocPutCommand({
      TableName: MAIN_TABLE,
      Item: { PK: `USER#${sub}`, SK: "YEARCOLORS", data: record, updatedAt: new Date().toISOString() },
    }));
  }
  return YEAR_COLOR_PALETTE[record[year] % YEAR_COLOR_PALETTE.length];
}

const LIFEDECK_SCHEMA = `
LifeDeck event object schema (all fields optional except id, type, _saved):
{
  "id": "string — keep as provided",
  "type": "one of: flight | hotel | short_term_rental | cruise | car_rental | train | ferry | bus | call | movie | hike | document | policy",
  "_saved": true,
  "_source": "agent_ingest",
  "date": "YYYY-MM-DD — primary event date (sail date for cruise, NOT payment due date; departure for flight; check-in for hotel)",
  "returnDate": "YYYY-MM-DD — end date (debarkation for cruise, check-out for hotel)",
  "fromCity": "departure city or embarkation port",
  "toCity": "arrival city or debarkation port",
  "returnCity": "debarkation city for cruises (separate from toCity for display)",
  "venueName": "hotel name, short-term rental property name, ship name, embarkation terminal name, trail name, or venue",
  "venueAddress": "street address of embarkation terminal for cruises, or venue address",
  "hostName": "host's name for a short-term rental (Airbnb/VRBO), if given",
  "debarkationTerminal": "cruise debarkation terminal name",
  "debarkationAddress": "street address of debarkation terminal for cruises",
  "flightNumber": "flight number",
  "trainNumber": "train number/name (trains only)",
  "pickupTime": "HH:MM only (car rentals / rides only) -- the pickup time, same HH:MM-only rule as departureTime/arrivalTime below",
  "dropOffTime": "HH:MM only (car rentals only) -- the drop-off/return time, same HH:MM-only rule as departureTime/arrivalTime above",
  "operator": "operator/company name for a train, ferry, or bus (e.g. \"Amtrak\", \"Stena Line\", \"Greyhound\")",
  "layoverCity": "connecting/transit city for a multi-leg flight, e.g. \"Reykjavik (KEF)\" — omit for a direct flight",
  "airline": "airline name",
  "bags": "[{weight}] -- flights only: one entry per FREE/included checked bag across all passengers, weight in kg as a plain number string (e.g. \"23\"; convert lbs). Omit when the email doesn't state a checked-bag allowance.",
  "departureTime": "HH:MM only, e.g. \"16:00\" -- never a full ISO datetime, even if the raw data has one. The timeline sorts events within a day by comparing this field as a plain string, so a stray ISO datetime here sorts wrong against every other event's HH:MM.",
  "arrivalTime": "HH:MM only, e.g. \"17:15\" -- same rule as departureTime above.",
  "confirmation": "booking confirmation number (flights, hotels, short-term rentals)",
  "bookingRef": "booking reference (cruises)",
  "cabinNumber": "cabin/stateroom number and deck, e.g. \"10233, Deck 10\" (cruises) -- usually arrives in a separate 'guest vacation documents'/cabin-assignment email well after the original booking confirmation",
  "ship": "ship name for cruises",
  "cruiseLine": "cruise line name",
  "boardingTime": "HH:MM -- for cruises, the guest check-in/all-aboard time (NOT the ship's departure/sail-away time -- if raw data only has a generic departure_time for the cruise, that is the ship's port departure, not boarding; map it to portDepartureTime instead and leave this null). For flights, the gate boarding time from a boarding pass.",
  "portDepartureTime": "HH:MM -- the ship's actual departure/sail-away time from the embarkation port on Day 1, distinct from boardingTime above.",
  "debarkTime": "HH:MM debarkation time for cruises",
  "checkInTime": "check-in time for hotels/short-term rentals",
  "checkOutDate": "YYYY-MM-DD check-out date for hotels/short-term rentals",
  "wifiSsid": "WiFi network name for hotels/short-term rentals, if stated -- do NOT put this in notes",
  "wifiPassword": "WiFi password for hotels/short-term rentals, if stated -- do NOT put this in notes",
  "agency": "rental agency for car rentals",
  "rentalNumber": "rental confirmation number",
  "provider": "insurance/policy provider",
  "policyCategory": "Travel Insurance | Health Insurance | etc",
  "coverageEnd": "YYYY-MM-DD -- policy/coverage expiration date (insurance only)",
  "docType": "Passport | Visa / Entry | Driver's License | Social Security | Medicare | Medicare Summary Notice / EOB | Global Entry / TSA | Vaccination | Medical Record | Eyeglass Rx | Membership Card | Invoice | Other ID",
  "visaCountry": "issuing country/state for a document (identity documents), or destination country requiring a visa (flights)",
  "cost": "cost as string e.g. $1558.54",
  "paymentUrl": "link to pay a utility bill online, if one was found (utility bills only)",
  "notes": "any additional notes",
  "callTime": "HH:MM or as written (e.g. '2:40 PM') — appointment/call time, or a movie's showtime",
  "withWhom": "who the appointment/call is with (person or department)",
  "category": "appointment category, e.g. Medical | Dental | Eye Care",
  "isPhysical": "true for an in-person appointment, false for a phone-only call",
  "movieTitle": "film title (movies only)",
  "episodes": "number of episodes in the season (TV shows only)",
  "releaseCadence": "weekly | daily | all (TV shows only)",
  "premiereEpisodes": "episodes released on premiere day (TV shows only)",
  "finaleDate": "YYYY-MM-DD last-episode date (TV shows only)",
  "outcomes": "[{id, label, value, range, evaluation}] -- structured sub-results on this event (lab values today; see LIFEDECK outcomes[] -- it's polymorphic, this is its lab-value shape). evaluation is always empty string here, left for the reviewer.",
  "procedures": "[{id, date, provider, procedure, billed, approved, paid, patientResponsibility}] -- itemized medical claims (docType \"Medicare Summary Notice / EOB\" only). A second polymorphic sub-result shape alongside outcomes[] above, for billing/medical-history instead of lab values -- keep billed/approved/paid/patientResponsibility as separate numbers, never collapse them into one cost."
}`;

// The mapping prompt for an extraction (raw JSON text) and event id. Its
// version is a hash of the template itself, so an evaluation run names the
// exact prompt it ran without anyone having to remember to bump a number.
function mapPromptText(rawJson, eventId) {
  return `You are mapping a travel booking extraction to a LifeDeck event object.

Raw extracted data:
${rawJson}

${LIFEDECK_SCHEMA}

Rules:
- Map ALL relevant fields from the raw data to the LifeDeck schema
- event id must be: "${eventId}"
- Choose the correct "type" based on event_type: cruise→cruise, flight→flight, hotel→hotel, short_term_rental→short_term_rental, car_rental→car_rental, utility_bill→document, loyalty_statement→document, call→call, movie→movie, insurance→policy, unknown→document
- "date" must be the PRIMARY event date (sail_date for cruise, appointment_date for call/movie) — NOT a payment/due date, EXCEPT for utility_bill, where due_date IS the primary date (see below)
- For cruises: ship = ship_name, bookingRef = booking_ref or confirmation_number, cabinNumber = cabin_number, fromCity = embarkation_port, toCity = debarkation_port, returnCity = debarkation_port, venueName = embarkation_terminal or ship_name, venueAddress = embarkation_address, debarkationTerminal = debarkation_terminal, debarkationAddress = debarkation_address, returnDate = return_date, portDepartureTime = port_departure_time (the ship's actual sail-away time -- do NOT put this in boardingTime, they are different things; only set boardingTime if a distinct check-in/all-aboard time is stated separately)
- For flights (event_type "flight"): returnDate = the local ARRIVAL date ONLY when the flight lands on a later calendar day than it departs (overnight/long-haul, e.g. "arrives January 2 (next day)", "+1"); leave returnDate null for a same-day arrival. boardingTime = boarding_time (the gate boarding time, if given -- only present on a boarding pass/check-in email, distinct from departureTime). bags = the included checked-bag allowance from raw.notes, counted per passenger and summed (e.g. "Checked bags 1 and 2 are free (23 kg each)" for one passenger + "First checked bag free; second bag $55" for another = 3 entries of {"weight":"23"}) -- a bag that costs extra is not included. Keep the bag text in notes too.
- For short-term rentals (event_type "short_term_rental"): venueName = hotel_name, hostName = host_name, venueAddress = address, checkInTime and checkOutDate from check_in/check_out, date = check_in
- For hotels and short-term rentals (event_type "hotel" or "short_term_rental"): wifiSsid = raw.wifi_ssid, wifiPassword = raw.wifi_password if those raw fields are present. If they're NOT present but the network name/password are stated somewhere in raw.notes (older extractions bundled WiFi into free-text notes instead of separate fields), pull them out into wifiSsid/wifiPassword and REMOVE that WiFi mention from the notes text you map over, so it isn't duplicated in both places.
- For appointments/calls (event_type "call"): date = appointment_date, callTime = appointment_time, withWhom = with_whom, venueName = vendor, venueAddress = address, category = category, isPhysical = is_physical (default true if an address was given)
- For lab results (event_type "call", category "Lab Work" -- a blood-test/lab report, not a future appointment): withWhom = with_whom (the lab/facility), outcomes = raw.lab_results mapped 1:1, each entry {id: a short unique string like "out_" + 6 random lowercase alnum chars, label: lab_results[i].label, value: lab_results[i].value, range: lab_results[i].range, evaluation: ""} -- do not invent an evaluation
- For movies (event_type "movie"): date = appointment_date, callTime = appointment_time (the showtime), venueName = vendor (the theater), venueAddress = address, movieTitle = movie_title, episodes = episode_count, releaseCadence = release_cadence, premiereEpisodes = premiere_episodes, finaleDate = finale_date
- For utility bills (event_type "utility_bill"): date = due_date (a bill's actionable date IS its due date -- this is the one exception to "date is never due_date" above), docType = "Invoice", venueName = vendor, cost = amount_due formatted as a cost string using raw.currency as the symbol (see "For costs" below), paymentUrl = payment_url (copy as-is, or omit if not present -- never invent one)
- For loyalty/mileage statements (event_type "loyalty_statement"): date = statement_date, venueName = program_name, confirmation = account_number, notes = balance + " miles/points as of " + statement_date (plus ", expiring " + expiration_date if present) -- this is only a fallback for approving without the dedicated "Add to Loyalty" picker, which is the normal path and writes directly into a loyalty_account's balanceHistory instead
- For car rentals (event_type "car_rental"): date = start_date, pickupTime = the time portion of departure_time (e.g. "12:30", NOT the full ISO string -- pickupTime is a bare HH:MM field), returnDate = end_date, agency = vendor, rentalNumber = confirmation_number or booking_ref, venueName = address (this is the pickup location -- personal-ai-agent's extraction has no separate "location name" field, only a street address, so use it directly rather than leaving venueName empty), venueAddress = address, debarkationAddress = debarkation_address (the drop-off location, if given and different from pickup -- shown on a separate "Return" card on the drop-off date), dropOffTime = the time portion of arrival_time (bare HH:MM, same rule as pickupTime -- also shown on the Return card), notes = category (the rental item description, e.g. "5' x 9' Utility Trailer"). Do NOT use departureTime/arrivalTime for a car rental -- those are flight-specific fields; pickupTime and returnDate are the car_rental equivalents.
- For travel insurance (event_type "insurance"): date = coverage_start (when the policy takes effect), coverageEnd = coverage_end (when it expires), provider = vendor, policyCategory = "Travel Insurance", confirmation = policy_number or confirmation_number, notes = notes (the emergency assistance/claims phone number, if present)
- For trains, ferries, and buses (event_type train/ferry/bus): fromCity = origin, toCity = destination, venueName = origin (the departure station/terminal name -- there is no separate raw field for it, reuse origin directly, same reasoning as car rentals' venueName = address), venueAddress = address if given, operator = vendor, trainNumber = train_number (trains only -- leave unset for ferry/bus), confirmation = confirmation_number, layoverCity = layover_city if a connection is involved
- For identity documents (event_type "identity_document" -- a photo/scan of a passport, driver's license, Social Security card, Medicare card, etc., not a booking): docType = doc_type (use it as-is: "Passport", "Driver's License", "Social Security", "Medicare", "Global Entry / TSA", "Vaccination", "Medicare Summary Notice / EOB", or "Other ID"), issuedBy = issued_by, confirmation = confirmation_number (the document's own number), checkOutDate = expiration_date, visaCountry = issuing_country, venueName = holder_name (this is a fallback label only -- the approval handler separately matches holder_name against known Travelers and overwrites travelerId directly; still set venueName so the card has a readable title even if no match is found), date = null unless the email states an issue date explicitly
- For a Medicare Summary Notice / EOB specifically (doc_type "Medicare Summary Notice / EOB"): date = statement_date (falling back to the earliest procedures[].date if statement_date is null -- a statement always needs SOME date to sort by on the timeline), procedures = raw.procedures mapped 1:1, each entry {id: a short unique string like "proc_" + 6 random lowercase alnum chars, date: procedures[i].date, provider: procedures[i].provider, procedure: procedures[i].procedure, billed: procedures[i].billed, approved: procedures[i].approved, paid: procedures[i].paid, patientResponsibility: procedures[i].patient_responsibility} -- keep all four money fields as separate numbers, never combine them into "cost". notes = raw.notes as-is (the statement-level summary only -- it should NOT already contain a per-procedure listing; do not append the procedures again yourself)
- For costs: format amount_due as a cost string using raw.currency as the symbol, e.g. "€106.98" when raw.currency is "€" -- do NOT default to "$" unless raw.currency is missing entirely or is itself "$"/"USD"
- traveler_names is NOT part of the schema — skip it
- _source must be "agent_ingest"
- _saved must be true
- Return ONLY a valid JSON object, no explanation, no markdown

JSON only:`;
}
const MAP_PARAMS = { maxTokens: 800, temperature: 0 };
const MAP_PROMPT = (() => {
  const templateHash = createHash("sha256").update(mapPromptText("{{raw}}", "{{eventId}}")).digest("hex");
  return { version: `map@${templateHash.slice(0, 12)}`, templateHash, params: MAP_PARAMS, inputs: ["raw extraction (JSON, 2-space indent)", "event id"] };
})();
const mapPrompt = (raw, eventId) => mapPromptText(JSON.stringify(raw, null, 2), eventId);

// opts.model: run on that model instead (a replay test, which also passes
// opts.meta to get its timing and cost); opts.ref tags a shadow comparison
// with the Inbox item.
async function bedrockMapToEvent(raw, eventId, opts = {}) {
  const r0 = await llm.ask("map", { content: mapPrompt(raw, eventId), ...MAP_PARAMS, model: opts.model, ref: opts.ref });
  // The model saw the email masked; the record it maps to keeps the email's values.
  const r = { ...r0, text: r0.unmask ? r0.unmask(r0.text) : r0.text };
  if (opts.meta) Object.assign(opts.meta, { ms: r.ms, usage: r.usage, cost: r.cost, manifest: r.manifest });
  const text = r.text;
  const clean = (text || "{}").replace(/```json|```/g, "").trim();
  const start = clean.indexOf("{"), end = clean.lastIndexOf("}") + 1;
  return JSON.parse(clean.slice(start, end));
}

// Airline confirmations almost never print the departure terminal, so a
// flight's Airport/Terminal (venueName) would always be flagged missing.
// Fill it from what the model knows about where this airline usually
// departs at this airport, tagged "(est.)" since gates do move.
async function estimateDepartureTerminal(airline, fromCity, flightNumber) {
  if (!fromCity) return null;
  const prompt = `Give your best estimate of the terminal/concourse ${airline || "the airline operating flight " + flightNumber} usually departs from at ${fromCity} (flight ${flightNumber || "unknown"}). An educated guess is fine -- it will be shown as an estimate.
Answer with ONLY "<short airport name> / <terminal or concourse>", e.g. "Miami International / Concourse H" or "Logan / Terminal A". If the airport has a single terminal, give "<short airport name> / Main terminal". Answer exactly UNKNOWN only if you can't identify the airport.`;
  const { text: answer } = await llm.ask("map", { content: prompt, maxTokens: 60, temperature: 0, noShadow: true });
  const text = (answer || "").trim().split("\n")[0].replace(/^"|"$/g, "");
  if (!text || /unknown/i.test(text) || text.length > 80) return null;
  return `${text} (est.)`;
}

// A dollar reward balance read with its decimal point dropped ("$58.18"
// extracted as 5818, real case: REI Co-op) -- when the notes show a
// cents amount whose digits are exactly the extracted balance, use that.
function statementBalance(raw) {
  const n = parseFloat(raw.balance);
  if (!raw.currency || !Number.isInteger(n)) return n;
  for (const m of String(raw.notes || "").matchAll(/[$€£]\s?([\d,]+\.\d{2})\b/g)) {
    const amt = m[1].replace(/,/g, "");
    if (amt.replace(".", "") === String(n)) return parseFloat(amt);
  }
  return n;
}

function toDynamoMap(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string")       out[k] = { S: v };
    else if (typeof v === "number")  out[k] = { N: String(v) };
    else if (typeof v === "boolean") out[k] = { BOOL: v };
    else if (Array.isArray(v))       out[k] = { L: v.map(i => typeof i === "object" ? { M: toDynamoMap(i) } : { S: String(i) }) };
    else if (typeof v === "object")  out[k] = { M: toDynamoMap(v) };
  }
  return out;
}

// Passports no longer live embedded on the Traveler record -- see
// syncPassportDocuments/documentToPassport in index.js. They're real
// Document events now (docType "Passport"), computed here the same way
// GET /data computes them, using queryEvents (already defined below) --
// this function previously read d.passports?.L directly off the raw
// Traveler item, which would now always be empty since nothing writes
// that field anymore.
async function loadTravelersWithPassports(ownerSub) {
  const [result, allEvents] = await Promise.all([
    dynamo.send(new QueryCommand({
      TableName: MAIN_TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk":     { S: `USER#${ownerSub}` },
        ":prefix": { S: "TRAVELER#" },
      },
    })),
    queryEvents(ownerSub),
  ]);
  const passportDocs = allEvents.filter(e => e.type === "document" && e.docType === "Passport");
  return (result.Items || []).map(item => {
    const d = item.data?.M || {};
    const getS = f => d[f]?.S || null;
    const travelerId = getS("id");
    const passports = passportDocs.filter(doc => doc.travelerId === travelerId).map(doc => ({ id: doc.id, country: doc.visaCountry || null }));
    return { id: travelerId, name: getS("name"), passports };
  }).filter(t => t.name && t.id);
}

// ── AUTO-SUGGESTED ACTIONS (eVisa / trip insurance reminders) ──────────────────
// Same deterministic rules as the client's autoSuggestActions in App.jsx --
// kept as a separate copy (like resolveYearColor above) so an AI-approved
// booking gets these reminders immediately at approval time, not only after
// the user next opens and re-saves the event from the client.
function unmarshalDeep(v) {
  if (v.S !== undefined) return v.S;
  if (v.N !== undefined) return Number(v.N);
  if (v.BOOL !== undefined) return v.BOOL;
  if (v.NULL !== undefined) return null;
  if (v.L !== undefined) return v.L.map(unmarshalDeep);
  if (v.M !== undefined) return Object.fromEntries(Object.entries(v.M).map(([k, vv]) => [k, unmarshalDeep(vv)]));
  return null;
}

async function queryEvents(ownerSub, { versions = false } = {}) {
  // Paged: a query stops at 1MB, and a match past that page would be missed.
  const items = [];
  let startKey;
  do {
    const result = await dynamo.send(new QueryCommand({
      TableName: MAIN_TABLE,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
      ExpressionAttributeValues: {
        ":pk":     { S: `USER#${ownerSub}` },
        ":prefix": { S: "EVENT#" },
      },
      ExclusiveStartKey: startKey,
    }));
    items.push(...(result.Items || []));
    startKey = result.LastEvaluatedKey;
  } while (startKey);
  return items.map(item => ({ ...unmarshalDeep({ M: item.data?.M || {} }), ...(versions ? { _v: records.tokenOf(item) } : {}) }));
}

function findCoveringPolicy(events, event) {
  if (!event?.date) return null;
  return (events || []).find(p =>
    p.type === "policy" && p.policyCategory === "Travel Insurance" &&
    p.date && p.coverageEnd &&
    event.date >= p.date && event.date <= p.coverageEnd
  ) || null;
}

// Single source of truth for these facts: stored as a per-user DynamoDB
// record (SK "TRAVELRULES", same pattern as YEARCOLORS above) instead of
// being hardcoded here AND independently in App.jsx -- two copies of the
// same regulatory fact with no re-check mechanism is how "no visa needed
// for the EU" quietly goes stale the day a real law changes. This object is
// only the seed used the FIRST time a user has no record yet; after that,
// loadTravelRules/saveTravelRules below are the only source either the
// client (via /settings/travel-rules) or the server reads from.
const DEFAULT_TRAVEL_RULES = {
  schengenCountries: ["austria","belgium","croatia","czechia","czech republic","denmark","estonia",
    "finland","france","germany","greece","hungary","iceland","italy","latvia","liechtenstein","lithuania",
    "luxembourg","malta","netherlands","norway","poland","portugal","slovakia","slovenia","spain","sweden",
    "switzerland"],
  // EU citizens don't need ETIAS to enter Schengen even though their own
  // country isn't in Schengen itself (Ireland/Cyprus/Romania/Bulgaria).
  etiasExemptExtra: ["ireland", "cyprus", "romania", "bulgaria"],
  ukEtaExemptCountries: ["united kingdom", "uk", "great britain", "ireland"],
  ukDestKeywords: ["united kingdom", "uk", "england", "scotland", "wales", "northern ireland", "britain", "great britain"],
};

async function loadTravelRules(sub) {
  try {
    const result = await ddbDoc.send(new GetCommand({
      TableName: MAIN_TABLE,
      Key: { PK: `USER#${sub}`, SK: "TRAVELRULES" },
    }));
    if (result.Item?.data) return result.Item.data;
  } catch (e) { /* no record yet -- seed below */ }

  await ddbDoc.send(new DocPutCommand({
    TableName: MAIN_TABLE,
    Item: { PK: `USER#${sub}`, SK: "TRAVELRULES", data: DEFAULT_TRAVEL_RULES, updatedAt: new Date().toISOString() },
  }));
  return DEFAULT_TRAVEL_RULES;
}

async function saveTravelRules(sub, rules) {
  await ddbDoc.send(new DocPutCommand({
    TableName: MAIN_TABLE,
    Item: { PK: `USER#${sub}`, SK: "TRAVELRULES", data: rules, updatedAt: new Date().toISOString() },
  }));
  return rules;
}

function eventDestinationString(event) {
  if (event.type === "cruise") return [...(event.visaCountries || []), event.toCity, event.returnCity].filter(Boolean).join(", ");
  return [event.visaCountry, event.toCountry, event.toCity].filter(Boolean).join(", ");
}

function assignedPassportCountries(event, travelers) {
  const tp = event.travelerPassports || [];
  if (!tp.length) return null;
  const countries = [];
  for (const { travelerId, passportId } of tp) {
    const t = (travelers || []).find(tt => tt.id === travelerId);
    const pp = t?.passports?.find(p => p.id === passportId);
    if (pp?.country) countries.push(pp.country.toLowerCase().trim());
  }
  return countries;
}

function autoSuggestActions(event, travelers, allEvents, rules) {
  const suggestions = [];
  if (!["flight", "train", "ferry", "bus", "cruise"].includes(event.type) || !event.date) return suggestions;

  rules = rules || DEFAULT_TRAVEL_RULES;
  const etiasExemptSet = new Set([...rules.schengenCountries, ...(rules.etiasExemptExtra || [])]);
  const ukEtaExemptSet = new Set(rules.ukEtaExemptCountries);

  const dest = eventDestinationString(event).toLowerCase();
  const passportCountries = assignedPassportCountries(event, travelers);
  const needsCheck = exemptSet => passportCountries === null || !passportCountries.every(c => exemptSet.has(c));

  if (dest && rules.schengenCountries.some(c => dest.includes(c)) && needsCheck(etiasExemptSet)) {
    suggestions.push({ id: "act_auto_etias", text: "Apply for ETIAS (EU entry authorization) — etiasvisa.com", daysBefore: -14, done: false, auto: true });
  }
  if (dest && rules.ukDestKeywords.some(k => dest.includes(k)) && needsCheck(ukEtaExemptSet)) {
    suggestions.push({ id: "act_auto_uk_eta", text: "Apply for UK ETA (electronic travel authorization) — gov.uk/eta", daysBefore: -14, done: false, auto: true });
  }
  // Trip insurance: no per-leg reminder any more -- the app shows one
  // medical/evacuation cover check per trip (App.jsx CoverageCard).
  return suggestions;
}

// "Shareholder Onboard Credit of $250.00 USD applied to booking ..." -> 250.
// Null for any other cruise email (a plain onboard credit isn't one).
function shareholderObcAmount(raw) {
  const text = `${raw.title || ""} ${raw.source_email_subject || ""} ${raw.notes || ""}`;
  if (!/shareholder/i.test(text)) return null;
  const m = text.match(/shareholder\s+on-?\s?board\s+credit[^$]{0,40}\$\s?([\d,]+(?:\.\d+)?)/i)
    || text.match(/\$\s?([\d,]+(?:\.\d+)?)[^$]{0,40}shareholder/i);
  const n = m ? Math.round(Number(m[1].replace(/,/g, ""))) : 0;
  return n > 0 ? n : null;
}

// The booking's own perk/promo onboard credit ("Onboard credit: $50.00",
// "Onboard Credit: $50 for Guest 2") -- never the shareholder credit, which
// has its own field. "$350 incl. $250 shareholder" leaves the $100.
function bookingObcAmount(raw) {
  const text = `${raw.notes || ""}`;
  const m = text.match(/(?<!shareholder\s)on-?\s?board\s+credit\b[:\s]*(?:of\s+)?\$\s?([\d,]+(?:\.\d+)?)(?:[^.$]{0,12}incl\.?\s*\$\s?([\d,]+(?:\.\d+)?)\s*shareholder)?/i);
  if (!m) return null;
  const n = Math.round(Number(m[1].replace(/,/g, "")) - (m[2] ? Number(m[2].replace(/,/g, "")) : 0));
  return n > 0 ? n : null;
}

// The Travel Credits income account's line for this booking (id
// bh_obc<booking>, dated on the sail date), matching the entry App.jsx's
// save writes when a credit is typed onto a cruise.
async function addTravelCredit(sub, cruise, amount, applied) {
  const acct = (await queryEvents(sub)).find(e => e.type === "utility_account" && e.provider === "Travel Credits");
  if (!acct || !cruise.date) return;
  const id = `bh_obc${cruise.bookingRef || cruise.id}`;
  const [y, m] = cruise.date.split("-").map(Number);
  const entry = {
    id, statementDate: cruise.date, periodStart: `${cruise.date.slice(0, 7)}-01`,
    periodEnd: `${cruise.date.slice(0, 7)}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`,
    totalAmount: amount, accountNumber: "Shareholder onboard credit", vendor: "Royal Caribbean Group",
    bookingRef: cruise.bookingRef || null, notes: `${cruise.ship || "Cruise"} · sails ${cruise.date} · applied ${applied}`,
  };
  await R.mutate(sub, "EVENT", acct.id, d => {
    const hist = d.billHistory || [];
    return { ...d, billHistory: hist.some(b => b.id === id) ? hist.map(b => b.id === id ? { ...b, ...entry } : b) : [...hist, entry] };
  }, { via: "inbox" });
}

// Cruise balance due: a reminder 5 days before the payment deadline, stored
// like every other action as a daysBefore offset from the sail date. None
// for autopay (nothing to do), a zero balance, or a deadline already past.
function paymentDueAction(raw, sailDate, today) {
  if (raw.event_type !== "cruise" || raw.is_draft || raw.is_cancellation) return null;
  const due = raw.due_date;
  if (!due || !sailDate || due <= today || due >= sailDate) return null;
  if (raw.amount_due != null && !(Number(raw.amount_due) > 0)) return null;
  if (/auto[\s-]?pay/i.test(`${raw.title || ""} ${raw.notes || ""} ${raw.source_email_subject || ""}`)) return null;
  const remind = new Date(due + "T12:00:00Z");
  remind.setUTCDate(remind.getUTCDate() - 5);
  const daysBefore = Math.round((remind - new Date(sailDate + "T12:00:00Z")) / 86400000);
  return { id: "act_payment_due", text: `Pay cruise balance — due ${due}`, daysBefore, done: false, auto: true };
}

// A traveler holding more than one passport (dual citizenship) previously
// always got passports[0] attached, regardless of where the trip actually
// goes -- real case: a traveler holding both a USA and a UK passport had
// the USA one attached to a UK-bound flight just because it happened to be
// stored first, which would run the UK-ETA auto-suggestion (see
// autoSuggestActions) against the wrong citizenship and could surface
// "Apply for UK ETA" for a trip home on a UK passport that needs no such
// thing. Only one case is actually decidable without speculating: a
// traveler going TO a country matching one of their own passports should
// travel on that passport (arriving home, not as a foreign visitor) --
// same ukDestKeywords match autoSuggestActions already trusts for the ETA
// suggestion itself, so this doesn't introduce a new, unverified signal.
// Every other case (not matched, or a traveler with one passport) keeps
// the original passports[0] behavior unchanged.
function pickBestPassport(passports, destString, rules) {
  if (!passports || !passports.length) return null;
  if (passports.length === 1) return passports[0];
  const dest = (destString || "").toLowerCase();
  if (dest && rules) {
    const ukDest = rules.ukDestKeywords.some(k => dest.includes(k));
    if (ukDest) {
      const ukPassport = passports.find(p => (p.country || "").toLowerCase().trim() === "uk" || (p.country || "").toLowerCase().includes("united kingdom"));
      if (ukPassport) return ukPassport;
    }
  }
  return passports[0];
}

const OWNER_TRAVEL_TYPES = ["flight", "hotel", "short_term_rental", "car_rental", "train", "ferry", "cruise", "bus"];

// Settings' "This is me" traveler (settings.selfTravelerId, set in the app)
// -> their name, for matchTravelers. null when not set.
async function selfTravelerName(ownerSub) {
  const settings = await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${ownerSub}`, SK: "SETTINGS" } }));
  const id = settings.Item?.data?.selfTravelerId;
  if (!id) return null;
  const t = await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${ownerSub}`, SK: `TRAVELER#${id}` } }));
  return t.Item?.data?.name || null;
}

async function matchTravelers(ownerSub, extractedNames, destString, rules) {
  if (!extractedNames || extractedNames.length === 0) return [];
  try {
    const travelers = await loadTravelersWithPassports(ownerSub);

    const matched = [];
    for (const extractedName of extractedNames) {
      const norm = extractedName.toLowerCase().trim();
      for (const traveler of travelers) {
        const tNorm = traveler.name.toLowerCase().trim();
        const tLast = tNorm.split(" ").pop();
        const eLast = norm.split(" ").pop();
        if (tNorm === norm || tNorm.includes(eLast) || norm.includes(tLast)) {
          const ppId = pickBestPassport(traveler.passports, destString, rules)?.id;
          if (ppId) { matched.push({ travelerId: traveler.id, passportId: ppId }); }
          break;
        }
      }
    }
    return matched;
  } catch (err) {
    console.error("Traveler matching error:", err);
    return [];
  }
}

// Attribution for a single identity document (passport/license/SSN/etc.)
// by the name printed on it -- same fuzzy last-name-or-full-name match as
// matchTravelers above, but returns one travelerId instead of a
// {travelerId, passportId} list, since a document belongs to exactly one
// person and doesn't need a passport attached to itself. This is the whole
// point of the identity_document pipeline: a companion can forward her own
// document from her own email address, to any inbox, and it still lands on
// her record -- attribution comes from what's printed on the document, not
// from which mailbox received it or who sent it. Returns null (not a guess)
// when no known Traveler matches, so an unrecognized name doesn't get
// silently attached to the wrong person.
async function matchTravelerByName(ownerSub, holderName) {
  if (!holderName) return null;
  try {
    const travelers = await loadTravelersWithPassports(ownerSub);
    const norm = holderName.toLowerCase().trim();
    for (const traveler of travelers) {
      const tNorm = traveler.name.toLowerCase().trim();
      const tLast = tNorm.split(" ").pop();
      const eLast = norm.split(" ").pop();
      if (tNorm === norm || tNorm.includes(eLast) || norm.includes(tLast)) {
        return traveler.id;
      }
    }
    return null;
  } catch (err) {
    console.error("Traveler name-match error:", err);
    return null;
  }
}

function normalize(s) {
  return String(s).toLowerCase().replace(/\s+/g, "");
}

// Flights: persona + flight_number + departure date, falling back to
// persona + route + departure date when flight_number is missing (e.g. a
// portal confirmation email that omits it).
// Cruises: persona + booking reference, falling back to persona + ship +
// sail date when no reference is present -- a cruise line's own reservation
// ID is a much stronger duplicate signal than route/date ever is for
// flights, since re-sent/forwarded confirmation and payment-reminder emails
// for the same booking always carry it.
// Returns null when there isn't enough data to safely group on.
function matchKey(raw) {
  // A draft cruise must never fold into a real booking's card (or another
  // draft's) -- each draft is its own inbox item.
  if (raw.is_draft) return null;
  const persona = normalize(raw.persona || "owner");
  if (raw.event_type === "cruise") {
    const ref = raw.booking_ref || raw.confirmation_number;
    if (ref) return `cruise-ref:${persona}:${normalize(ref)}`;
    const sailDate = (raw.sail_date || "").slice(0, 10);
    if (raw.ship_name && sailDate) return `cruise:${persona}:${normalize(raw.ship_name)}:${sailDate}`;
    return null;
  }
  const date = (raw.departure_time || raw.start_date || "").slice(0, 10);
  if (!date) return null;
  if (raw.flight_number) return `fn:${persona}:${normalize(raw.flight_number)}:${date}`;
  if (raw.origin && raw.destination) {
    return `route:${persona}:${normalize(raw.origin)}:${normalize(raw.destination)}:${date}`;
  }
  return null;
}

// Dedups identical values, joins distinct ones with the given separator
// (e.g. two confirmation codes for the same flight from different senders,
// or two different-but-both-useful notes blocks from two cruise emails).
function combineField(primary, others, separator = " / ") {
  const all = [primary, ...others].filter(Boolean).map(v => String(v).trim());
  const unique = [...new Set(all)];
  return unique.length ? unique.join(separator) : null;
}

// Fields worth explicitly joining rather than gap-filling -- these can
// legitimately hold distinct, both-useful values from two source emails
// (a booking portal's confirmation code vs. the vendor's own; a stateroom
// details email's notes vs. a balance-due reminder's notes).
const JOINED_FIELDS = { confirmation_number: " / ", vendor: " / ", notes: "\n\n" };

// Automatically folds duplicate flight/cruise pending-items (e.g. the
// vendor's own confirmation email AND a travel-portal's confirmation email
// for the same booking, or a detailed itinerary email followed by a
// balance-due reminder for the same cruise) into one card before they're
// shown for approval. Runs as part of every GET /pending rather than at
// ingest time, so it also cleans up duplicates that were already sitting in
// the inbox before this existed -- self-healing, no separate
// migration/backfill needed. Losing duplicates are marked status="merged"
// (never deleted), same convention as reject.
// A merge write, only while the item is pending and no decision holds it.
async function mergeWrite(input) {
  try {
    await dynamo.send(new UpdateItemCommand({ ...input,
      ConditionExpression: "#s = :pending AND (attribute_not_exists(lock_owner) OR lock_until < :now)",
      ExpressionAttributeNames: { ...input.ExpressionAttributeNames, "#s": "status" },
      ExpressionAttributeValues: { ...input.ExpressionAttributeValues, ":pending": { S: "pending_approval" }, ":now": { S: new Date().toISOString() } },
    }));
    return true;
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") return false;
    throw err;
  }
}

async function mergeDuplicatePendingItems(rawItems) {
  const groups = new Map();
  const passthrough = [];

  for (const item of rawItems) {
    const u = unmarshal(item);
    if (!["flight", "cruise"].includes(u.event_type) || u.status !== "pending_approval") { passthrough.push(item); continue; }
    let raw;
    try { raw = JSON.parse(u.raw_json || "{}"); } catch { passthrough.push(item); continue; }
    const key = matchKey(raw);
    if (!key) { passthrough.push(item); continue; }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ item, u, raw });
  }

  const survivors = [];
  for (const group of groups.values()) {
    if (group.length === 1) { survivors.push(group[0].item); continue; }

    group.sort((a, b) => new Date(a.u.created_at) - new Date(b.u.created_at));
    const [survivor, ...dupes] = group;

    for (const [field, separator] of Object.entries(JOINED_FIELDS)) {
      survivor.raw[field] = combineField(survivor.raw[field], dupes.map(d => d.raw[field]), separator);
    }
    // Gap-fill every other field: two emails for the same booking are often
    // unequally detailed (one has boarding time/stateroom info, the other
    // doesn't) rather than holding two genuinely different values -- prefer
    // whatever the earlier (survivor) email already has, only pulling from
    // a duplicate to fill in something the survivor is missing.
    const isEmpty = v => v === undefined || v === null || v === "";
    // Airlines often send one confirmation email per passenger (same PNR,
    // same flight) -- the card is one event with everyone on it, so union
    // the names instead of keeping only the first email's passenger. Each of
    // those emails carries that passenger's own fare, so the cost is their
    // sum -- but only for an email whose passengers are all new, so a portal
    // + airline pair for the same booking (same names, same total) doesn't
    // double.
    const namesOf = r => (Array.isArray(r.traveler_names) ? r.traveler_names : []).filter(Boolean);
    const seenNames = new Set(namesOf(survivor.raw).map(normalize));
    let fareTotal = Number(survivor.raw.amount_due) || 0;
    for (const dupe of dupes) {
      const dn = namesOf(dupe.raw).map(normalize);
      if (seenNames.size && dn.length && dn.every(n => !seenNames.has(n)) && Number(dupe.raw.amount_due) > 0) {
        fareTotal += Number(dupe.raw.amount_due);
      }
      dn.forEach(n => seenNames.add(n));
    }
    if (fareTotal > 0) survivor.raw.amount_due = Math.round(fareTotal * 100) / 100;
    const allNames = [survivor.raw, ...dupes.map(d => d.raw)].flatMap(namesOf);
    const uniqueNames = [...new Map(allNames.map(n => [normalize(n), String(n).trim()])).values()];
    if (uniqueNames.length) survivor.raw.traveler_names = uniqueNames;
    for (const dupe of dupes) {
      for (const [field, value] of Object.entries(dupe.raw)) {
        if (field in JOINED_FIELDS || field === "traveler_names") continue;
        if (isEmpty(survivor.raw[field]) && !isEmpty(value)) survivor.raw[field] = value;
      }
    }
    const combinedConfirmation = survivor.raw.confirmation_number;
    const combinedVendor       = survivor.raw.vendor;

    // A card a decision holds (or has just decided) is left as it is; the
    // next load merges it if it's still pending.
    if (!await mergeWrite({
      TableName: PENDING_TABLE,
      Key: { PK: survivor.item.PK, SK: survivor.item.SK },
      UpdateExpression: "SET raw_json = :rj, confirmation_number = :cn, vendor = :v, merged_source_ids = :ids",
      ExpressionAttributeValues: {
        ":rj":  { S: JSON.stringify(survivor.raw) },
        ":cn":  { S: combinedConfirmation || "" },
        ":v":   { S: combinedVendor || "" },
        ":ids": { L: dupes.map(d => ({ S: d.u.id })) },
      },
    })) { passthrough.push(...group.map(g => g.item)); continue; }

    // Reflect the merge in the in-memory item too, so this same GET
    // response already shows the combined card without a second read.
    survivor.item.raw_json = { S: JSON.stringify(survivor.raw) };
    survivor.item.confirmation_number = { S: combinedConfirmation || "" };
    survivor.item.vendor = { S: combinedVendor || "" };
    survivors.push(survivor.item);

    for (const dupe of dupes) {
      await mergeWrite({
        TableName: PENDING_TABLE,
        Key: { PK: dupe.item.PK, SK: dupe.item.SK },
        UpdateExpression: "SET #s = :merged, merged_into = :sid",
        ExpressionAttributeNames:  { "#s": "status" },
        ExpressionAttributeValues: { ":merged": { S: "merged" }, ":sid": { S: survivor.u.id } },
      });
    }
  }

  return [...survivors, ...passthrough];
}

// Exported for index.js's /settings/travel-rules and
// /settings/reevaluate-travel-rules endpoints, so the facts and the
// deterministic rule logic that reads them live in exactly one place
// (this file) rather than being re-implemented a third time there.
exports.loadTravelRules = loadTravelRules;
exports.saveTravelRules = saveTravelRules;
exports.autoSuggestActions = autoSuggestActions;
exports.DEFAULT_TRAVEL_RULES = DEFAULT_TRAVEL_RULES;
exports.bedrockMapToEvent = bedrockMapToEvent;
exports.mapPrompt = mapPrompt;
exports.MAP_PROMPT = MAP_PROMPT;
exports.LIFEDECK_SCHEMA = LIFEDECK_SCHEMA;

// The existing event a cancellation email removes (approve deletes it).
function findCancelMatch(raw, existingEvents, now) {
  let match;

  if (raw.event_type === "call") {
    // Appointment cancellations rarely restate a confirmation
    // number -- match by vendor/practice name (fuzzy, same
    // includes-either-way rule used elsewhere in this file) plus
    // date within 2 days, since a cancellation notice's stated date
    // can be the appointment date or the notice date depending on
    // the sender's template.
    const rawName = (raw.vendor || raw.with_whom || "").trim().toLowerCase();
    const rawDate = raw.appointment_date || null;
    if (rawName) {
      match = existingEvents.find(e => {
        if (e.type !== "call") return false;
        const existingName = (e.venueName || e.withWhom || "").trim().toLowerCase();
        if (!existingName || !(existingName.includes(rawName) || rawName.includes(existingName))) return false;
        if (!rawDate || !e.date) return true;
        const days = Math.abs((new Date(rawDate) - new Date(e.date)) / 86400000);
        return days <= 2;
      });
    }
  } else if (raw.event_type === "hotel" || raw.event_type === "short_term_rental") {
    const rawConf = (raw.confirmation_number || "").trim().toLowerCase();
    if (rawConf) {
      match = existingEvents.find(e =>
        (e.type === "hotel" || e.type === "short_term_rental") &&
        e.confirmation && e.confirmation.trim().toLowerCase() === rawConf
      );
    }
    if (!match) {
      const rawName = (raw.hotel_name || raw.vendor || "").trim().toLowerCase();
      const rawCheckIn = raw.check_in || null;
      if (rawName) {
        match = existingEvents.find(e => {
          if (e.type !== "hotel" && e.type !== "short_term_rental") return false;
          const existingName = (e.venueName || "").trim().toLowerCase();
          if (!existingName || !(existingName.includes(rawName) || rawName.includes(existingName))) return false;
          if (!rawCheckIn || !e.date) return true;
          const days = Math.abs((new Date(rawCheckIn) - new Date(e.date)) / 86400000);
          return days <= 2;
        });
      }
    }
  } else if (raw.event_type === "flight") {
    // Same confirmation-number-first fix as the update matcher below --
    // see its comment for the real case (a check-in email with the
    // confirmation number but no flight_number/departure_time).
    const rawConf = (raw.confirmation_number || "").trim().toLowerCase();
    if (rawConf) {
      match = existingEvents.find(e => e.type === "flight" && e.confirmation && e.confirmation.trim().toLowerCase() === rawConf);
    }
    if (!match) {
      const rawDate = (raw.departure_time || raw.start_date || "").slice(0, 10);
      const rawFlightNums = (raw.flight_number || "").split("/").map(s => s.trim()).filter(Boolean);
      match = existingEvents.find(e => {
        if (e.type !== "flight") return false;
        if (rawDate && e.date && e.date !== rawDate) return false;
        if (rawFlightNums.length && e.flightNumber) {
          const existingNums = e.flightNumber.split("/").map(s => s.trim());
          return rawFlightNums.some(n => existingNums.includes(n));
        }
        return !!rawDate;
      });
    }
  } else if (raw.event_type === "cruise") {
    const rawRef = (raw.booking_ref || raw.confirmation_number || "").trim().toLowerCase();
    const rawShip = (raw.ship_name || "").trim().toLowerCase();
    const rawSailDate = raw.sail_date || null;
    const refMatches = rawRef ? existingEvents.filter(e => e.type === "cruise" && e.bookingRef && e.bookingRef.trim().toLowerCase() === rawRef) : [];
    if (refMatches.length === 1) {
      match = refMatches[0];
    } else if (refMatches.length > 1) {
      const anchor = new Date(rawSailDate || now);
      match = refMatches.reduce((best, e) => Math.abs(new Date(e.date) - anchor) < Math.abs(new Date(best.date) - anchor) ? e : best);
    } else {
      match = existingEvents.find(e => {
        if (e.type !== "cruise") return false;
        if (rawShip && e.ship && e.ship.trim().toLowerCase() === rawShip) {
          if (!rawSailDate || !e.date) return true;
          const days = Math.abs((new Date(rawSailDate) - new Date(e.date)) / 86400000);
          return days <= 3;
        }
        return false;
      });
    }
    if (!match && !rawRef && !rawShip) match = cruiseBySailDate(raw, existingEvents);
  } else if (raw.event_type === "car_rental") {
    const rawNum = (raw.confirmation_number || raw.booking_ref || "").trim().toLowerCase();
    if (rawNum) {
      match = existingEvents.find(e => e.type === "car_rental" && e.rentalNumber && e.rentalNumber.trim().toLowerCase() === rawNum);
    }
    if (!match) {
      const rawAgency = (raw.vendor || "").trim().toLowerCase();
      const rawDate = raw.start_date || null;
      if (rawAgency) {
        match = existingEvents.find(e => {
          if (e.type !== "car_rental") return false;
          const existingAgency = (e.agency || "").trim().toLowerCase();
          if (!existingAgency || existingAgency !== rawAgency) return false;
          if (!rawDate || !e.date) return true;
          const days = Math.abs((new Date(rawDate) - new Date(e.date)) / 86400000);
          return days <= 2;
        });
      }
    }
  }
  return match;
}

// The existing flight/cruise/hotel a booking or follow-up email folds into
// (approve patches it instead of creating a duplicate).
function findUpdateMatch(raw, existingEvents, now) {
  let match;

  if (raw.event_type === "hotel" || raw.event_type === "short_term_rental") {
    // Confirmation number is a far more reliable match than
    // anything fuzzy -- Booking.com/Airbnb/hotels all put the same
    // one on every follow-up email about a stay (receipt, special
    // request, check-in info). Real case: a receipt and a
    // check-in-approved email for booking 6138165480 both created
    // separate duplicate hotel events instead of matching the
    // "Your booking is confirmed" event already on file for it.
    const rawConf = (raw.confirmation_number || "").trim().toLowerCase();
    if (rawConf) {
      match = existingEvents.find(e =>
        (e.type === "hotel" || e.type === "short_term_rental") &&
        e.confirmation && e.confirmation.trim().toLowerCase() === rawConf
      );
    }
    if (!match) {
      // Fallback for a follow-up email that never restates the
      // confirmation number at all (real case: a re-forwarded
      // "Check-in Information" email lost the property's relay
      // address -- the only place the number was recoverable from
      // -- once it was forwarded through the owner's own address
      // instead). Match by property name + check-in date within 2
      // days, same reasoning as the cruise ship+sail_date fallback.
      const rawName = (raw.hotel_name || raw.vendor || "").trim().toLowerCase();
      const rawCheckIn = raw.check_in || null;
      if (rawName) {
        match = existingEvents.find(e => {
          if (e.type !== "hotel" && e.type !== "short_term_rental") return false;
          const existingName = (e.venueName || "").trim().toLowerCase();
          if (!existingName || !(existingName.includes(rawName) || rawName.includes(existingName))) return false;
          if (!rawCheckIn || !e.date) return true;
          const days = Math.abs((new Date(rawCheckIn) - new Date(e.date)) / 86400000);
          return days <= 2;
        });
      }
    }
    if (!match) {
      // Last-resort fallback: the property's OWN system (as
      // opposed to the booking platform) may use an entirely
      // different name for the specific unit than what's on the
      // original listing (e.g. a platform's "Example Homes: Charming
      // Gem in the Old Town" vs. the property's own "Example Homes
      // Old Town – Unit 2" for the exact same reservation) -- no
      // name-based match is possible there.
      // The physical address is the one thing that's actually
      // consistent regardless of which system is emailing, even
      // across formatting/language differences ("1 Eisgrube" vs
      // "Eisgrube 1", "Germany" vs "Deutschland") -- compare by
      // shared digit groups (house number + postal code) instead
      // of the words around them.
      const digitsOf = s => (s || "").match(/\d+/g) || [];
      const rawDigits = digitsOf(raw.address);
      if (rawDigits.length >= 2) {
        match = existingEvents.find(e => {
          if (e.type !== "hotel" && e.type !== "short_term_rental") return false;
          const existingDigits = digitsOf(e.venueAddress);
          return rawDigits.every(d => existingDigits.includes(d));
        });
      }
    }
  } else if (raw.event_type === "flight") {
    // Confirmation number first, same reasoning as hotel/short_term_rental
    // above -- a "check-in now open" email often restates the booking
    // confirmation but NOT the flight number or even departure_time
    // (e.g. an airline check-in email with confirmation ABC123 but
    // no flight_number/departure_time extracted at all -- the date+
    // flight-number fallback below had nothing to match on and would
    // have created a duplicate flight event instead of patching the
    // existing one, despite the confirmation number being right there).
    // Merged pending cards carry "H-XYZ123 / DEF456" (portal + airline
    // codes), and either may be on file as confirmation or bookingRef.
    const codes = v => (v || "").split("/").map(c => c.trim().toLowerCase()).filter(Boolean);
    const rawCodes = codes(raw.confirmation_number);
    if (rawCodes.length) {
      match = existingEvents.find(e => e.type === "flight" &&
        [...codes(e.confirmation), ...codes(e.bookingRef)].some(c => rawCodes.includes(c)));
    }
    if (!match) {
      const rawDate = (raw.departure_time || raw.start_date || "").slice(0, 10);
      // "XX 123" and "XX123" are the same flight.
      const nums = v => (v || "").split("/").map(n => n.replace(/[^a-z0-9]/gi, "").toUpperCase()).filter(Boolean);
      const rawFlightNums = nums(raw.flight_number);
      match = existingEvents.find(e => {
        if (e.type !== "flight") return false;
        if (rawDate && e.date && e.date !== rawDate) return false;
        if (rawFlightNums.length && e.flightNumber) {
          return rawFlightNums.some(n => nums(e.flightNumber).includes(n));
        }
        // Loose same-day match only for check-in/boarding emails --
        // a new booking with no flight number to compare could be a
        // genuinely different flight that day.
        return raw.is_update === true && !!rawDate;
      });
    }
  } else if (raw.event_type === "car_rental") {
    // Hertz sends a booking, a rental agreement, a pre-rental inspection and
    // a "here are your return details" email for one rental, each with a
    // different number (the return one quotes your Gold member number) --
    // every one made a new rental (e.g. a one-way rental across two
    // states). The reservation or agreement number, else the same agency
    // picking up within 2 days or returning within 1.
    const nums = [raw.confirmation_number, raw.booking_ref].map(n => (n || "").trim().toLowerCase()).filter(Boolean);
    const rentals = existingEvents.filter(e => e.type === "car_rental" && !e.draft);
    match = nums.length ? rentals.find(e => [e.rentalNumber, e.confirmation].some(n => n && nums.includes(n.trim().toLowerCase()))) : null;
    const agency = (raw.vendor || "").trim().toLowerCase();
    const within = (a, b, days) => a && b && Math.abs(new Date(a.slice(0, 10)) - new Date(b.slice(0, 10))) <= days * 86400000;
    if (!match && agency) {
      match = rentals.find(e => (e.agency || "").trim().toLowerCase() === agency &&
        (within(raw.start_date, e.date, 2) || within(raw.end_date, e.returnDate, 1)));
    }
  } else {
    // Cruise: prefer booking_ref (most reliable), then ship_name +
    // sail_date matched to within 3 days -- a check-in confirmation
    // often arrives with a slightly different date reference (e.g.
    // check-in window open date) than the actual sail_date on file.
    const rawRef = (raw.booking_ref || raw.confirmation_number || "").trim().toLowerCase();
    const rawShip = (raw.ship_name || "").trim().toLowerCase();
    const rawSailDate = raw.sail_date || null;
    // A real booking never patches a draft here -- that path only adds
    // a few fields and would leave it a draft (e.g. a booked sailing that
    // stayed a "Pacific" draft after approval). Skipping
    // it lets the normal approve below promote the draft properly.
    const candidates = raw.is_draft ? existingEvents : existingEvents.filter(e => !e.draft);
    // A real reservation number can be reused across sailings (real
    // case: the same ship, same calendar dates two years apart,
    // same booking_ref "1234567") -- .find() would silently pick
    // whichever happens to come first in query order, which isn't
    // guaranteed to be the right one and could patch a cabin
    // assignment onto an already-completed cruise instead of the
    // upcoming one. Collect every ref match and pick whichever's
    // date is closest to the email's own sail_date (or to today, if
    // the email doesn't state one) instead of trusting array order.
    const refMatches = rawRef ? candidates.filter(e => e.type === "cruise" && e.bookingRef && e.bookingRef.trim().toLowerCase() === rawRef) : [];
    if (refMatches.length === 1) {
      match = refMatches[0];
    } else if (refMatches.length > 1) {
      const anchor = new Date(rawSailDate || now);
      match = refMatches.reduce((best, e) => Math.abs(new Date(e.date) - anchor) < Math.abs(new Date(best.date) - anchor) ? e : best);
    } else if (rawShip) {
      // Same ship within 3 days is the same sailing, flagged as an update
      // or not (e.g. a cruise line's check-in notice, its booking number in
      // confirmation_number, became a second cruise). Ship alone,
      // no date to compare, only for an email flagged as an update.
      match = candidates.find(e => {
        if (e.type !== "cruise") return false;
        if (e.ship && e.ship.trim().toLowerCase() === rawShip) {
          if (!rawSailDate || !e.date) return raw.is_update === true;
          const days = Math.abs((new Date(rawSailDate) - new Date(e.date)) / 86400000);
          return days <= 3;
        }
        return false;
      });
    }
    if (!match && !rawRef && !rawShip) match = cruiseBySailDate(raw, candidates) || cruiseSailingSoon(raw, candidates, now);
  }
  return match;
}

// A flight change: the airline re-sends the booking confirmation under the
// same code with a new date/flight/route (e.g. booking ABC123, XX 896 AAA->BBB
// on the 29th changed to XX 1070 CCC->BBB on the 22nd). The additive
// update path kept the old schedule. Returns the leg to move and its new
// fields, or null. With several legs on one code, only a leg sharing an end
// with the email moves -- otherwise there's no telling which one changed.
function flightReschedule(raw, existingEvents) {
  if (raw.event_type !== "flight" || raw.is_update === true || raw.is_cancellation === true) return null;
  const date = (raw.departure_time || raw.start_date || "").slice(0, 10);
  if (!date || !raw.flight_number || !raw.origin || !raw.destination || !raw.confirmation_number) return null;
  const codes = v => (v || "").split("/").map(c => c.trim().toLowerCase()).filter(Boolean);
  const rawCodes = codes(raw.confirmation_number);
  const legs = existingEvents.filter(e => e.type === "flight" &&
    [...codes(e.confirmation), ...codes(e.bookingRef)].some(c => rawCodes.includes(c)));
  const iata = s => ((s || "").match(/\b[A-Z]{3}\b/g) || []).pop() || (s || "").trim().toUpperCase();
  const leg = legs.length === 1 ? legs[0]
    : legs.filter(e => iata(e.fromCity) === iata(raw.origin) || iata(e.toCity) === iata(raw.destination)).length === 1
      ? legs.find(e => iata(e.fromCity) === iata(raw.origin) || iata(e.toCity) === iata(raw.destination)) : null;
  if (!leg) return null;
  // "XX 1070", "XX1070" and "1070" are the same flight.
  const num = n => (n || "").replace(/[^a-z0-9]/gi, "").toUpperCase().replace(/^([A-Z]{2}|[A-Z]\d|\d[A-Z])(?=\d)/, "");
  const sameFlight = leg.date === date && num(leg.flightNumber) === num(raw.flight_number);
  if (sameFlight) return null;
  const fields = { date, flightNumber: raw.flight_number, fromCity: raw.origin, toCity: raw.destination };
  if (/T\d\d:\d\d/.test(raw.departure_time || "")) fields.departureTime = raw.departure_time.slice(11, 16);
  if (/T\d\d:\d\d/.test(raw.arrival_time || "")) fields.arrivalTime = raw.arrival_time.slice(11, 16);
  return { leg, fields };
}

// A cruise follow-up naming only the line and sail date (RCCL's "You're
// officially checked in" has no ship or booking number, just FR20261203 in a
// link) is the one booked cruise sailing that day on that line.
function cruiseBySailDate(raw, events) {
  const day = (raw.sail_date || "").slice(0, 10);
  if (raw.is_update !== true || !day) return null;
  const line = s => String(s || "").trim().toLowerCase().split(/\s+/)[0];
  const rawLine = line(raw.cruise_line || raw.vendor);
  const same = events.filter(e => e.type === "cruise" && !e.draft && e.date === day &&
    (!rawLine || !e.cruiseLine || line(e.cruiseLine) === rawLine));
  return same.length === 1 ? same[0] : null;
}

// A pre-cruise email naming only the line and port, with no ship, date or
// booking number (RCCL's "Boarding Day Information": terminal, parking and
// arrival rules, Dec 2026) belongs to the one cruise on that line sailing in
// the next two weeks -- from that port, when the email names one.
function cruiseSailingSoon(raw, events, now) {
  if (raw.sail_date || raw.ship_name || raw.booking_ref || raw.confirmation_number) return null;
  const line = s => String(s || "").trim().toLowerCase().split(/\s+/)[0];
  const city = s => String(s || "").split(",")[0].trim().toLowerCase();
  const rawLine = line(raw.cruise_line || raw.vendor), port = city(raw.embarkation_port);
  if (!rawLine) return null;
  const t0 = new Date(now || Date.now()), from = new Date(t0 - 864e5).toISOString().slice(0, 10),
    to = new Date(+t0 + 14 * 864e5).toISOString().slice(0, 10);
  const soon = events.filter(e => e.type === "cruise" && !e.draft && e.date >= from && e.date <= to &&
    e.cruiseLine && line(e.cruiseLine) === rawLine && (!port || !e.fromCity || city(e.fromCity) === port));
  return soon.length === 1 ? soon[0] : null;
}

// "You're officially checked in" -- the check-in reminder is done.
const isCheckedInEmail = raw => /officially checked in|check-?in (is )?complete|you'?re checked in/i.test(raw.source_email_subject || "");

// Short name for an existing event in an inbox preview ("KE92 Boston (BOS) → Seoul (ICN)").
function eventLabel(e) {
  if (e.type === "flight") return [e.flightNumber, e.fromCity && e.toCity ? `${e.fromCity} → ${e.toCity}` : null].filter(Boolean).join(" ");
  return e.ship || e.venueName || e.withWhom || e.agency || e.movieTitle || e.title || e.type;
}

// What approving a pending item will do, mirroring the approve handler's own
// matching (findCancelMatch/findUpdateMatch, draft promotion, movie fold-in,
// transport cost filing) so the inbox can say it in one line before the click.
function previewApproval(raw, events, transport, now) {
  const brief = e => e && { id: e.id, type: e.type, label: eventLabel(e), date: e.date || null };
  if (raw.is_cancellation === true && ["call", "flight", "hotel", "short_term_rental", "cruise", "car_rental"].includes(raw.event_type)) {
    return { action: "cancel", match: brief(findCancelMatch(raw, events, now)) };
  }
  if ((raw.is_update === true || ["hotel", "short_term_rental", "flight", "cruise", "car_rental"].includes(raw.event_type)) &&
      ["flight", "cruise", "hotel", "short_term_rental", "car_rental"].includes(raw.event_type)) {
    const resched = flightReschedule(raw, events);
    if (resched) return { action: "reschedule", match: brief(resched.leg), to: eventLabel({ type: "flight", ...resched.fields }), date: resched.fields.date };
    const match = findUpdateMatch(raw, events, now);
    if (match) return { action: "update", match: brief(match) };
  }
  if (raw.event_type === "movie" && raw.movie_title) {
    const day = (raw.appointment_date || "").slice(0, 10);
    const match = events.find(e => e.type === "movie" && !e.watched && normalize(e.movieTitle || "") === normalize(raw.movie_title) &&
      (!raw.address && !e.venueAddress ? true : (e.date || "") === day));
    if (match) return { action: "update", match: brief(match) };
  }
  if (raw.event_type === "cruise" && !raw.is_draft && raw.ship_name && raw.sail_date) {
    const draft = events.find(e => e.type === "cruise" && e.draft && e.ship && e.date &&
      normalize(e.ship) === normalize(raw.ship_name) && Math.abs(new Date(e.date) - new Date(raw.sail_date)) <= 3 * 86400000);
    if (draft) return { action: "book_draft", match: brief(draft) };
  }
  const plan = { action: "create" };
  // Same rule as the approve handler's Travel Bookings filing.
  if (transport && ["flight", "train", "ferry", "bus", "car_rental"].includes(raw.event_type) &&
      parseFloat(raw.amount_due) > 0 && !raw.is_draft) {
    const ref = raw.confirmation_number || raw.booking_ref || null;
    const filed = ref && (transport.billHistory || []).some(b => b.bookingRef === ref);
    if (!filed) plan.cost = { accountId: transport.id, account: transport.provider || "Travel Bookings", segment: transportMode(raw.event_type, raw.vendor) };
  }
  return plan;
}


// ── Approval plan: the inbox's one-line summary and what its button does ────
// Built here (not in the app) so the scheduled auto runner and the inbox
// agree on every card. kind: "known" (recognized -- may auto-run when its
// kind is switched on), "guess" (shown in yellow, never auto), "manual"
// (no plan -- the full card with pickers). steps: the POSTs the button makes,
// in order, as {action: "approve" | "approve-to-utility" | ..., body}.

const TRIP_TYPES = ["flight", "hotel", "short_term_rental", "car_rental", "train", "ferry", "cruise", "bus", "restaurant", "movie", "call"];
const TRANSPORT_TYPES = ["flight", "car_rental", "train", "ferry", "cruise", "bus"];
const PLAN_ICONS = { flight: "✈", hotel: "🏨", short_term_rental: "🏠", cruise: "🚢", car_rental: "🚗", restaurant: "🍽", call: "📞", movie: "🎬" };
const UTILITY_LABELS = { electric: "Electric", gas: "Gas", oil: "Oil Heat", water: "Water", internet: "Internet", other: "Other" };

function planDate(d) {
  if (!d) return "";
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00Z` : d;
  const t = new Date(iso);
  return isNaN(t) ? d : t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

// Current tenants of a rent income account (app/src/tenants.js
// activeTenantNames): no move-out, last rent within 45 days.
function currentTenants(account, today) {
  if (!(account?.utilityType === "rent" && account?.direction === "income")) return [];
  const last = new Map();
  for (const b of account.billHistory || []) {
    const name = (b.accountNumber || "").trim();
    if (!name) continue;
    const end = b.periodEnd || b.statementDate || "";
    if (!last.has(name) || end > last.get(name)) last.set(name, end);
  }
  for (const name of Object.keys(account.tenants || {})) if (!last.has(name)) last.set(name, null);
  const cutoff = new Date(Date.parse(today) - 45 * 86400000).toISOString().slice(0, 10);
  return [...last].filter(([name, end]) => {
    const moveOut = (account.tenants || {})[name]?.moveOut;
    return moveOut ? moveOut >= today : (!end || end >= cutoff);
  }).map(([name]) => name);
}

// The account a bill/receipt files to (the app's "Add to Utility" default).
function utilityPick(raw, type, accounts, today) {
  const isTrip = TRIP_TYPES.includes(type);
  const vendor = (raw.vendor || "").trim().toLowerCase();
  const nameMatches = p => p && (p === vendor || p.includes(vendor) || vendor.includes(p));
  // Never file a bill to an income account by name ("Enterprise Rental" vs rent "Rental").
  // Nor to a card's payments account ("Capital One" on every Capital One email).
  const spendable = a => a.direction !== "income" && !a.cardPayments;
  // A policy/account number on file is the surest match (a renewal notice
  // for policy OK… goes to the account that holds it).
  const num = String(raw.policy_number || raw.account_number || "").replace(/\s/g, "").toUpperCase();
  const byNumber = num.length >= 5 ? accounts.find(a => spendable(a) &&
    [a.accountNumber, ...(a.billHistory || []).map(b => b.accountNumber)].some(n => String(n || "").replace(/\s/g, "").toUpperCase() === num)) : null;
  // The account's own name in the title at its address ("Liberty Mutual Home
  // Insurance — 12 Elm St" is that property's "Home Insurance").
  const street = v => { const m = String(v || "").toLowerCase().match(/(\d+)\s+([a-z]+)/); return m ? `${m[1]} ${m[2]}` : ""; };
  const title = (raw.title || "").toLowerCase(), at = street(raw.address || raw.title);
  const byTitle = !byNumber && at ? accounts.find(a => spendable(a) && street(a.venueAddress) === at &&
    (a.provider || "").trim().length >= 4 && title.includes((a.provider || "").trim().toLowerCase())) : null;
  const match = byNumber || byTitle || (vendor ? accounts.find(a => spendable(a) && nameMatches((a.provider || "").trim().toLowerCase())) : null);
  // Category accounts file each vendor as a segment ("Internet" · Breezeline).
  // A card's spending categories ("Insurance", "Gas") are not payees, so
  // "Liberty Mutual Insurance" never lands in a card's Insurance line.
  // The strongest segment wins: the vendor's own name or its initials
  // ("EHP" for Example Health Plan) over one word of it ("Health",
  // a travel policy's line, isn't Example Health Plan).
  let segMatch = null;
  if (!match && vendor) {
    const words = vendor.match(/[a-z0-9]+/g) || [];
    const initials = words.length >= 2 ? words.map(w => w[0]).join("") : "";
    const within = s => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(vendor);
    const strength = s => !s ? 0 : s === vendor || s === initials ? 3 : s.includes(vendor) ? 2 : within(s) ? (s.split(/\s+/).length >= 2 ? 2 : 1) : 0;
    let best = 0;
    for (const a of accounts) {
      for (const seg of new Set((a.billHistory || []).filter(b => b.vendor !== "Card purchases").map(b => (b.accountNumber || "").trim()))) {
        const n = strength(seg.toLowerCase());
        if (n > best) { best = n; segMatch = { account: a, segment: seg }; }
      }
    }
  }
  const isStay = type === "hotel" || type === "short_term_rental";
  const housing = isStay ? accounts.find(a => /^(housing|lodging)$/i.test((a.provider || "").trim())) : null;
  // Only travel files to Travel Bookings -- a priced call, meal or movie never does.
  const transportation = TRANSPORT_TYPES.includes(type) && !housing ? accounts.find(a => a.utilityType === "transportation") : null;
  const account = housing || transportation || match || segMatch?.account || null;
  if (!account) return null;
  const tenants = currentTenants(account, today);
  // Matched by name at its address: the email's own number ("Map 9, Lot 24")
  // only becomes a segment if the account already files bills by segment.
  const segmented = (account.billHistory || []).some(b => (b.accountNumber || "").trim());
  const ownNumber = byTitle && account === byTitle && !segmented ? "" : raw.account_number || raw.policy_number;
  const segment = (account === transportation ? transportMode(type, raw.vendor) : "") ||
    (tenants.length === 1 ? tenants[0] : "") || segMatch?.segment || ownNumber || (byTitle && account === byTitle ? account.accountNumber || "" : "") || (isTrip ? raw.vendor || "" : "") ||
    (!isTrip && account.direction !== "income" ? meterByAmount(account, raw) || "" : "");
  return { account, segment, tenants };
}

// The statement names a member number and the account has a different one:
// someone else's account in the same program (two Saga Club members get the
// same email), never filed onto this one.
function otherMember(raw, number) {
  const digits = v => String(v || "").replace(/\D/g, "");
  const a = digits(raw.account_number), b = digits(number);
  return a.length >= 6 && b.length >= 6 && a !== b;
}

// Where a loyalty statement files: member number first, then program/vendor name.
function loyaltyPick(raw, events) {
  const targets = [
    ...events.filter(e => e.type === "loyalty_account").map(a => ({ id: a.id, name: a.provider || "Loyalty account", number: a.accountNumber })),
    ...events.filter(e => e.type === "document" && e.docType === "Membership Card").map(d => {
      const last4 = String(d.confirmation || "").replace(/\s/g, "").slice(-4);
      return { id: d.id, name: d.venueName || "Membership card", label: last4 ? `${d.venueName || "Membership card"} ··${last4}` : null, number: d.confirmation };
    }),
  ];
  const digits = v => String(v || "").replace(/\D/g, "");
  const acct = digits(raw.account_number);
  const byNumber = acct.length >= 6 ? targets.find(t => digits(t.number) === acct) : null;
  const byName = [raw.program_name, raw.vendor].map(n => (n || "").trim().toLowerCase()).filter(Boolean)
    .reduce((found, n) => found || targets.find(t => { const p = t.name.trim().toLowerCase(); return p && !otherMember(raw, t.number) && (p === n || p.includes(n) || n.includes(p)); }), null);
  const t = byNumber || byName;
  return t ? { ...t, label: t.label || t.name } : null;
}

// A program you have no account for yet: "Marriott" + "Bonvoy" is
// "Marriott Bonvoy", "Delta" + "Delta SkyMiles" stays "Delta SkyMiles".
function loyaltyProvider(raw) {
  const v = (raw.vendor || "").trim(), p = (raw.program_name || "").trim();
  if (!p) return v || "Loyalty account";
  return !v || p.toLowerCase().includes(v.toLowerCase()) || v.toLowerCase().includes(p.toLowerCase()) ? (p.length >= v.length ? p : v) : `${v} ${p}`;
}
function loyaltyKind(raw) {
  const s = `${raw.vendor || ""} ${raw.program_name || ""}`;
  if (/marriott|bonvoy|hilton|hyatt|ihg|accor|wyndham|choice privileges|best western|radisson|hotel/i.test(s)) return "hotel";
  if (/cruise|crown\s*&?\s*anchor|captain'?s club|caribbean|celebrity|carnival|princess|norwegian|latitudes|oceania|regent|viking/i.test(s)) return "cruise";
  if (/air|airline|miles|skymiles|flyer|skywards|aadvantage|mileageplus|skypass|trueblue|flying blue|avios/i.test(s)) return "airline";
  return "other";
}

function statusGuessOf(raw) {
  if (raw.balance != null || !/status|tier|elite/i.test(raw.title || "")) return "";
  let t = (raw.title || "").split(/\s+[—–-]\s+/)[0];
  for (const w of [raw.vendor, raw.program_name]) if (w) t = t.replace(w, "");
  return t.replace(/\b(status|tier|elite)\b/ig, "").replace(/\s+/g, " ").trim();
}

// Your past decisions per sender + kind: a bill/booking/loyalty email is only
// "known" (auto-able) once you approved the last one like it; a first-of-
// its-kind email, or one like an email you rejected last time, stays a guess.
// That way a mislabeled LinkedIn digest or a statement you always reject
// never runs by itself, and a new sender becomes known after one approval.
// Card purchase alerts all come from one bank address; the merchant is
// the sender that matters (an AWS charge must not teach where Amazon goes).
const CARD_ALERT_FROM = /@notification\.capitalone\.com$/;
const PERSONAL_MAIL = /@(icloud|me|mac|gmail|googlemail|yahoo|outlook|hotmail|live|aol|proton|protonmail)\.(com|me)$/;
function historyKey(item, raw) {
  const from = String(raw.source_email_from || "").toLowerCase();
  const vendor = (raw.vendor || item.vendor || "").trim().toLowerCase();
  let sender = (from.match(/[\w.+-]+@[\w.-]+/) || [])[0] || vendor;
  if (CARD_ALERT_FROM.test(sender)) sender += `/${vendor}`;
  // One you forwarded yourself ("app income" from your iCloud) is about
  // whoever it's from, not you: the last forwarded Uber receipt's account
  // is no place for an Apple deposit.
  if (PERSONAL_MAIL.test(sender)) sender = `fwd/${vendor}`;
  // A prepaid account's emails are learned by what they're for (a settings
  // notice, a top-up, toll activity), never one decision for the sender.
  const purpose = prepaid.classify(raw, item)?.purpose;
  return `${sender}|${item.event_type || raw.event_type}|${raw.amount_due != null ? "$" : ""}${purpose ? `|prepaid-${purpose}` : ""}`;
}

// A subscription the merchant name alone can't place (Amazon): the amount
// and where it comes from do -- your own rules, from the deployment's private
// configuration (financerules.js); none are built in.
const SUBSCRIPTION_CHARGES = require("./financerules").rules().subscriptionCharges;
// A card purchase alert ("A new transaction was charged to your account"):
// card, day, merchant and amount from the alert text, or null for any other
// bank email (payments, statements, credits).
const MONTH_NUM = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function cardAlert(raw, item) {
  const from = String(raw.source_email_from || "").toLowerCase();
  const body = String(raw.email_body_preview || "").replace(/\s+/g, " ");
  if (!CARD_ALERT_FROM.test(from) || !/purchase was charged|transaction was charged/i.test(`${raw.source_email_subject || ""} ${body}`)) return null;
  const amount = Number(raw.amount_due);
  if (!(amount > 0)) return null;
  const m = body.match(/on (\w{3})\w*\.? (\d{1,2}), (\d{4}), at (.+?), a pending authorization or purchase/i);
  const mon = m && MONTH_NUM[m[1].toLowerCase()];
  const date = mon ? `${m[3]}-${String(mon).padStart(2, "0")}-${m[2].padStart(2, "0")}` : String(item.created_at || "").slice(0, 10);
  const card = (body.match(/ending in (\d{4})/i) || [])[1] || "";
  return { card, date, desc: (m ? m[4] : raw.vendor || item.vendor || "").trim(), amount: Math.round(amount * 100) / 100 };
}

// A card's credit alert ("You have a credit from TEMU.COM"): the same
// ledger row as a purchase, as a minus -- card spending nets it, and the
// statement's credit line (also a minus) replaces it when imported.
function cardCredit(raw, item) {
  const from = (String(raw.source_email_from || "").toLowerCase().match(/[\w.+-]+@[\w.-]+/) || [""])[0];
  if (!CARD_ALERT_FROM.test(from) || !isCardCredit(raw, item)) return null;
  const amount = creditAmount(raw);
  if (!(amount > 0)) return null;
  const text = `${raw.notes || ""} ${raw.email_body_preview || ""}`.replace(/\s+/g, " ");
  const m = text.match(/\b(\w{3})\w*\.? (\d{1,2}), (\d{4})\b/);
  const mon = m && MONTH_NUM[m[1].toLowerCase()];
  const date = mon ? `${m[3]}-${String(mon).padStart(2, "0")}-${m[2].padStart(2, "0")}` : String(item.created_at || "").slice(0, 10);
  const card = (text.match(/ending in (\d{4})/i) || [])[1] || "";
  return { card, date, desc: (raw.vendor || item.vendor || "").trim(), amount: -Math.round(amount * 100) / 100 };
}

// Appends a purchase to the card ledger the statement importer reads
// (tools/card-import, which rolls the ledger into the monthly Card Spending /
// Travel Spending bills and drops an alert once its statement line arrives).
// If-Match: two runs adding at once retry rather than lose one.
const ledgerKey = t => `${t.card}|${t.date}|${Number(t.amount).toFixed(2)}|${t.desc}|${t.statement}`;
// Capital One can send two alerts for one purchase (the purchase alert and
// an "International" one that names no card, merchant in other capitals):
// same amount and merchant within a day, on the same card or one unnamed.
const merchantKey = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const sameAlert = (a, b) => a.statement === "alert" && b.statement === "alert" &&
  Math.abs(Number(a.amount) - Number(b.amount)) < 0.005 && merchantKey(a.desc) === merchantKey(b.desc) &&
  (!a.card || !b.card || a.card === b.card) && Math.abs(Date.parse(a.date) - Date.parse(b.date)) <= 864e5;
const addToCardLedger = (sub, tx) => editCardLedger(sub, ledger => ledger.some(t => ledgerKey(t) === ledgerKey(tx) || sameAlert(t, tx)) ? null : [...ledger, tx]);
// Undo of an alert approval; gone already if its statement line replaced it.
const removeFromCardLedger = (sub, tx) => editCardLedger(sub, ledger => {
  const kept = ledger.filter(t => ledgerKey(t) !== ledgerKey(tx));
  return kept.length < ledger.length ? kept : null;
});
// edit returns the new ledger, or null for no change.
async function editCardLedger(sub, edit) {
  const Key = `ledger/${sub}/card-transactions.json`;
  for (let attempt = 0; attempt < 4; attempt++) {
    let ledger = [], etag = null;
    try {
      const got = await s3.send(new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key }));
      ledger = JSON.parse(await got.Body.transformToString());
      etag = got.ETag;
    } catch (e) { if (e.name !== "NoSuchKey") throw e; }
    const next = edit(ledger);
    if (!next) return false;
    try {
      await s3.send(new PutObjectCommand({ Bucket: IMAGES_BUCKET, Key, Body: JSON.stringify(next),
        ContentType: "application/json", ServerSideEncryption: "AES256", ...(etag ? { IfMatch: etag } : { IfNoneMatch: "*" }) }));
      return true;
    } catch (e) {
      if (e.$metadata?.httpStatusCode !== 412 && e.name !== "PreconditionFailed") throw e;
    }
  }
  throw new Error("Card ledger busy, try again");
}

function subscriptionPick(raw, item, accounts) {
  const amount = Number(raw.amount_due);
  const vendor = (raw.vendor || item.vendor || "").trim();
  const day = new Date(raw.due_date || item.created_at || "").getUTCDate();
  const nearFirst = day <= 3 || day >= 29;
  const from = String(raw.source_email_from || "").toLowerCase();
  const rule = SUBSCRIPTION_CHARGES.find(r => Math.abs(r.amount - amount) < 0.005 && (r.from ? r.from.test(from) : nearFirst && r.vendor.test(vendor)));
  const account = rule && accounts.find(a => a.provider === rule.provider);
  return account ? { account, segment: rule.segment, tenants: [] } : null;
}

// An auto-pay rule you set on an account (Netflix $26.99 on the 28th; Prime
// Video $4.99 on the 1st, card shows "Amazon"): a charge from that merchant
// for that amount is that line. The merchant is the rule's "card shows"
// name, else its line or account name. If the app already added the
// month's charge, alreadyFiled makes this email the duplicate.
function autoPayRuleFor(account, segment) {
  return (account?.autoPay || []).find(r => !r.paused && (r.segment || "").trim() === (segment || "").trim());
}
function autoPayPick(raw, item, accounts) {
  const amount = Number(raw.amount_due);
  if (!(amount > 0)) return null;
  const alert = cardAlert(raw, item);
  const seen = merchantKey(alert?.desc || raw.vendor || item.vendor);
  if (seen.length < 3) return null;
  // Charged within 4 days of the rule's day (a random $4.99 Amazon order mid-month isn't Prime Video).
  const on = new Date(`${alert?.date || String(raw.due_date || raw.statement_date || item.created_at || "").slice(0, 10)}T12:00:00Z`);
  const nearDay = r => { if (Number.isNaN(on.getTime()) || !r.day) return true;
    const d = Math.abs(on.getUTCDate() - Number(r.day)); return Math.min(d, 31 - d) <= 4; };
  for (const account of accounts) for (const r of account.autoPay || []) {
    if (r.paused || Math.abs(Number(r.amount) - amount) >= 0.005 || !nearDay(r)) continue;
    const name = merchantKey(r.merchant || r.segment || account.provider);
    if (name.length >= 3 && (seen.includes(name) || name.includes(seen))) return { account, segment: (r.segment || "").trim(), tenants: [] };
  }
  return null;
}

// Paying a card is money moving from the bank to the card, not spending: the
// purchases are counted on the card (statement import, purchase alerts).
// Fidelity's direct debit to a card, or Capital One's own payment email, goes
// on that card's payments account (cardPayments, left out of spending); the
// second email about the same payment is its duplicate. The importer checks
// each one against the statement's payment line.
const CARD_PAYEES = [
  { to: /^CAPITAL ONE\b/i, provider: "Capital One" },
  { to: /^APPLECARD\b/i, provider: "Apple Card" },
  { to: /^(AMEX|AMERICAN EXPRESS)\b/i, provider: "American Express" },
];
// A card payment, from either side (payments.js): the card issuer's notice
// names the card paid (the destination, a credit line from the instrument
// registry); the bank's names the account it came from (the source). A
// notice whose other side is already recorded is linked to that record,
// not filed again; anything uncertain is yours.
function cardPaymentPick(raw, item, accounts) {
  const from = String(raw.source_email_from || "").toLowerCase();
  const body = String(raw.email_body_preview || "").replace(/\s+/g, " ");
  const title = `${raw.source_email_subject || ""} ${raw.title || item.title || ""}`;
  const list = instrumentCache.list;
  let provider, side, segment = "", source = null, destination = null, scheduled = false;
  if (/@fidelity\.com$/.test(from)) {
    const to = (body.match(/\bTo \| (.+?) Amount \|/) || [])[1] || (/\bto capital one\b/i.test(`${title} ${body} ${raw.notes || ""}`) ? "CAPITAL ONE" : "");
    const payee = to && CARD_PAYEES.find(p => p.to.test(to.trim()));
    if (!payee) return null;
    provider = payee.provider; side = "bank";
    const last4 = String(raw.account_number || "").replace(/\D/g, "").slice(-4) || (`${body} ${raw.notes || ""}`.match(/account ending in (\d{4})/i) || [])[1];
    source = instruments.byLast4(list, last4, "Fidelity").find(x => x.type !== "credit_card") || null;
  } else if (CARD_ALERT_FROM.test(from) && /payment (received|confirmation|scheduled)/i.test(title) &&
             !/zelle|deposit|checking|\b360\b/i.test(title)) {
    // Money coming in (Zelle "Payment Received", a 360 deposit) is not a
    // card being paid.
    provider = "Capital One"; side = "issuer";
    // A scheduled payment hasn't happened: never recorded as a payment.
    if (/\bscheduled\b/i.test(title) && !/\b(received|posted|confirmation)\b/i.test(title)) scheduled = true;
    const product = (title.match(/Capital One (\w[\w ]*?) Payment/i) || [])[1] || "";
    destination = instruments.creditByProduct(list, "Capital One", product);
    segment = destination ? destination.creditAccount.line : "";
  } else return null;
  const account = accounts.find(a => a.cardPayments && a.provider === provider);
  if (!account) return null;
  const amount = Number(raw.amount_due);
  const date = String(raw.due_date || raw.statement_date || raw.extracted_at || item.created_at || "").slice(0, 10);
  const notCredit = instruments.notCreditNumbers(list);
  const match = payments.counterparts(account, { side, amount, date }, notCredit);
  const again = payments.repeats(account, { side, amount, date }, notCredit);
  return { account, segment, tenants: [], side, amount, date, source, destination, scheduled, counterpart: match.length === 1 ? match[0] : null,
    ambiguous: match.length > 1 ? match : null, repeat: again[0] || null };
}

// A Zelle in from a tenant ("JANE DOE has just sent you money with
// Zelle") is their rent: the income account they're a tenant on.
function zelleRentPick(raw, accounts) {
  const body = String(raw.email_body_preview || "").replace(/\s+/g, " ");
  const who = [...body.matchAll(/([A-Za-z][A-Za-z.'-]*(?: [A-Za-z][A-Za-z.'-]*)*) has just sent you money with Zelle/gi)].map(m => m[1].trim().toLowerCase());
  for (const a of accounts) {
    if (a.direction !== "income") continue;
    const names = [...Object.keys(a.tenants || {}), ...(a.billHistory || []).map(b => b.accountNumber || "")];
    const hit = names.find(n => n && who.some(w => w === n.trim().toLowerCase() || w.endsWith(" " + n.trim().toLowerCase())));
    if (hit) return { account: a, segment: hit, tenants: [] };
  }
  return null;
}

// A bank's own deposit notice ("A deposit has been made to your 360
// Checking account...6890: $2,400.00") names the bank, not who paid -- so
// it's the other side of money already filed as income (a tenant's Zelle,
// Dec 2026), or income to pick by hand, never a bill to the bank's credit
// card (one guessed the issuer's card from the sender).
const BANK_DEPOSIT = /\bdeposit notice\b|a deposit has been made|deposit (was |has been )?received|\bdirect deposit\b/i;
const isBankDeposit = (raw, item) => BANK_DEPOSIT.test(`${raw.title || item.title || ""} ${raw.source_email_subject || ""} ${String(raw.email_body_preview || "").slice(0, 400)}`);
// An income entry of this amount within DUP_DAYS of the day: {account, bill}.
function incomeFiledNear(accounts, amount, date) {
  const at = Date.parse(String(date || "").slice(0, 10));
  if (!(amount > 0) || Number.isNaN(at)) return null;
  for (const account of accounts.filter(a => a.direction === "income")) {
    const bill = (account.billHistory || []).find(b => Math.abs(Number(b.totalAmount) - amount) < 0.005 &&
      Math.abs(Date.parse(String(b.statementDate || "").slice(0, 10)) - at) <= DUP_DAYS * 864e5);
    if (bill) return { account, bill };
  }
  return null;
}

// A deposit (an ACH credit from Apple Inc) is income: the income account
// named for whoever paid it (Apple App Revenue), never an expense.
// The 360 Money Market only ever receives the Apple payouts: a deposit
// notice for it is app revenue (a 360 Checking deposit is anything else).
const MONEY_MARKET_INCOME = "Apple App Revenue";
function depositPick(raw, item, accounts) {
  const text = `${raw.title || item.title || ""} ${raw.notes || ""} ${raw.source_email_subject || ""}`;
  if (!/\bdeposit\b|\bACH\W*CRED|\bdirect dep/i.test(text)) return null;
  if (/money market/i.test(`${text} ${raw.email_body_preview || ""}`)) {
    const mm = accounts.find(a => a.direction === "income" && a.provider === MONEY_MARKET_INCOME);
    if (mm) return { account: mm, segment: "", tenants: [] };
  }
  const first = ((raw.vendor || item.vendor || "").match(/[a-z]{3,}/i) || [""])[0].toLowerCase();
  if (!first) return null;
  const account = accounts.find(a => a.direction === "income" && ((a.provider || "").match(/[a-z]{3,}/i) || [""])[0].toLowerCase() === first);
  return account ? { account, segment: "", tenants: [] } : null;
}

// A bank's "deposit received" alert with no amount (Fidelity's) can't say
// which deposit it was -- identical alerts arrive for Social Security and
// 401(k) withdrawals alike, sometimes the same day (the agent keeps one),
// and withdrawals can come any number of times a month. Income accounts
// with depositAlertAccount "1234" are the ones paid into the account ending
// 1234. One with a depositSchedule ({week: 2, weekday: 3} = 2nd Wednesday)
// is the alert when it lands up to 3 days before that day: offered at its
// usual deposit (last entry's gross less its splitTemplate deductions)
// unless that month is filed. The others' entries within a few days of the
// deposit are named alongside, since the alert may be one of those. Never auto.
function scheduledDay(date, { week, weekday }) {
  const [y, m] = date.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return Date.UTC(y, m - 1, 1 + ((weekday - first + 7) % 7) + (week - 1) * 7);
}
function usualDepositPick(raw, item, accounts) {
  const text = `${raw.title || item.title || ""} ${raw.source_email_subject || ""}`;
  const body = String(raw.email_body_preview || "").replace(/\s+/g, " ");
  if (!/deposit received/i.test(`${text} ${body}`)) return null;
  const paidInto = accounts.filter(a => a.direction === "income" && a.depositAlertAccount &&
    new RegExp(`(?:X|\\*|ending in |account )+${String(a.depositAlertAccount).replace(/\D/g, "")}\\b`, "i").test(`${text} ${body}`));
  if (!paidInto.length) return null;
  const m = body.match(/received on (\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  const date = m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : String(item.created_at || "").slice(0, 10);
  const day = s => Date.parse(String(s || "").slice(0, 10));
  const entries = a => [...(a.billHistory || [])].filter(b => Number(b.totalAmount) > 0)
    .sort((x, y) => String(x.statementDate || "").localeCompare(String(y.statementDate || "")));
  const onSchedule = a => { if (!a.depositSchedule?.week) return false; const d = (scheduledDay(date, a.depositSchedule) - day(date)) / 864e5; return d >= 0 && d <= 3; };
  const regular = paidInto.find(a => onSchedule(a) && entries(a).length) || null;
  let usual = null;
  if (regular) {
    const deducted = (regular.splitTemplate?.deductions || []).filter(d => d.accountId).reduce((s, d) => s + (parseFloat(d.amount) || 0), 0);
    const net = Math.round((Number(entries(regular).pop().totalAmount) - deducted) * 100) / 100;
    const filed = entries(regular).find(b => String(b.statementDate || "").slice(0, 7) === date.slice(0, 7));
    if (net > 0) usual = { account: regular, net, filed: filed?.statementDate || null };
  }
  const nearby = paidInto.filter(a => a !== regular).flatMap(a => entries(a)
    .filter(b => Math.abs(day(b.statementDate) - day(date)) <= DUP_DAYS * 864e5)
    .map(b => ({ account: a, amount: Number(b.totalAmount), date: b.statementDate })));
  return { date, usual, nearby };
}

// A fuel delivery notice: gallons, no price (the price comes on a later
// statement, or never). Files to the account that already logs deliveries
// in that unit at the address -- by name if it matches, else the one at the
// same street whose bills are in gallons -- priced at the last delivery's
// rate, from the previous delivery to this one.
function fuelDeliveryPick(raw, item, accounts) {
  const qty = parseFloat(raw.usage_amount), unit = String(raw.usage_unit || "").toLowerCase();
  if (!(qty > 0) || !unit) return null;
  const street = v => { const m = String(v || "").toLowerCase().match(/(\d+)\s+([a-z]+)/); return m ? `${m[1]} ${m[2]}` : ""; };
  const at = street(raw.address || raw.title);
  const priced = a => (a.billHistory || []).filter(b => Number(b.totalAmount) > 0 && Number(b.usageAmount) > 0 && String(b.usageUnit || "").toLowerCase() === unit)
    .sort((x, y) => String(x.statementDate || "").localeCompare(String(y.statementDate || "")));
  const named = utilityPick(raw, "utility_bill", accounts, "")?.account;
  const account = (named && priced(named).length ? named : null) ||
    (at ? accounts.find(a => a.direction !== "income" && street(a.venueAddress) === at && priced(a).length) : null);
  if (!account) return null;
  const last = priced(account).pop();
  const rate = Number(last.totalAmount) / Number(last.usageAmount);
  const date = String(raw.extracted_at || item.created_at || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || last.statementDate >= date) return null;
  return { account, qty, unit, rate, amount: Math.round(qty * rate * 100) / 100, date, since: last.statementDate };
}

// The supplier's invoice for a delivery filed above at an estimate: within
// two months after it, same vendor or same gallons. Its real amount
// replaces the estimate (one bill, on the delivery day). And a bill whose
// invoice number is already filed (the invoice, then the statement for it)
// replaces that bill -- the invoice email names the vendor "Heating Fuel
// Delivery", the statement "Downeast Energy", so neither matched by vendor
// or amount and one delivery was filed three times.
function fuelInvoicePick(raw, item, accounts) {
  const amount = parseFloat(raw.amount_due), vendor = String(raw.vendor || "").trim().toLowerCase();
  if (!(amount > 0)) return null;
  const qty = parseFloat(raw.usage_amount);
  const ref = String(raw.confirmation_number || item.confirmation_number || "").trim();
  const date = String(raw.statement_date || raw.extracted_at || item.created_at || "").slice(0, 10);
  const days = d => (Date.parse(date) - Date.parse(d)) / 864e5;
  const sameQty = b => qty > 0 && Math.abs(Number(b.usageAmount) - qty) < 0.5;
  for (const account of accounts.filter(a => a.direction !== "income")) {
    const bills = account.billHistory || [];
    const filed = ref.length >= 4 && bills.find(b => String(b.bookingRef || "").trim() === ref && days(b.statementDate) >= -60 && days(b.statementDate) <= 60);
    const bill = filed || bills.find(b => /^Estimated at/.test(b.notes || "") && days(b.statementDate) >= 0 && days(b.statementDate) <= 60 &&
      (vendor && String(b.vendor || "").trim().toLowerCase() === vendor ? !(qty > 0) || sameQty(b) : sameQty(b)));
    if (bill) return { account, bill, amount, ref: !!filed, qty: qty > 0 ? qty : Number(bill.usageAmount), unit: bill.usageUnit || raw.usage_unit || "" };
  }
  return null;
}

// A 401(k)/IRA distribution is money in, whatever type the extraction gave
// it (a self-sent "401k dist" note came through as a "call"): it files to
// the income account named for it, net of the tax withheld.
const RETIREMENT = /\b401\s*\(?k\)?|\bIRA\b[^.]{0,40}distribution|retirement distribution/i;
function retirementPick(raw, item, accounts) {
  const text = `${raw.title || item.title || ""} ${raw.notes || ""} ${raw.source_email_subject || ""}`;
  if (!RETIREMENT.test(text)) return null;
  const account = accounts.find(a => a.direction === "income" && /401\s*\(?k|\bIRA\b|retirement/i.test(a.provider || ""));
  return account ? { account, segment: "", tenants: [] } : null;
}
// {gross, withheld, net}: the amount is the cash you get; the tax withheld
// comes on top of it ("$8,000 (Federal Tax Withheld $2,000)" is a $10,000
// withdrawal) -- the email's own "gross"/"net" lines are ignored, the
// extraction has read them backwards.
function distributionSplit(raw, item) {
  const net = Number(raw.amount_due);
  if (!(net > 0)) return null;
  const text = `${raw.title || item.title || ""} ${raw.notes || ""} ${raw.email_body_preview || ""}`;
  const num = re => { const m = text.match(re); return m ? parseFloat(m[1].replace(/,/g, "")) : null; };
  const withheld = num(/(?:tax(?:es)?|withholding)\s*(?:withheld)?[^$\d]{0,20}\$\s*([\d,]+(?:\.\d+)?)/i);
  if (!(withheld > 0)) return null;
  return { gross: Math.round((net + withheld) * 100) / 100, withheld, net };
}

// A card credit or store refund ("Credit Posted from Apple Store R631",
// a return) is money back: on a spending account it files as a minus.
// Every amount used to file as spending, so a $1,128 return showed as
// $1,128 more spent and a $590 trade-in credit landed twice.
const CARD_CREDIT = /\b(credit posted|refund(?:ed|s)?|return(?:ed)? credit|merchant credit|credit (?:from|issued|for your return))\b/i;
const isCardCredit = (raw, item) => CARD_CREDIT.test(`${raw.title || item.title || ""} ${raw.source_email_subject || ""}`);
// Where a credit belongs: the refund already filed (same amount as a minus,
// within two weeks -- a duplicate), else the charge it reverses (same
// amount, within four months, most recent first).
// A card's "new transaction" alert the extractor read as a booking
// ("International Transaction — Hotel at Booking.com ($321.54)"): an amount,
// no dates, no confirmation number. Approved as a booking it made a dateless
// second hotel beside the real one; it belongs on that booking as what was
// paid in dollars.
const CARD_ALERT = /\b(transaction|charged? (?:to|on) (?:your|\w+'s) (?:account|card)|card ending)\b/i;
const isCardAlert = raw => raw.amount_due != null && !raw.confirmation_number && !raw.booking_ref &&
  !(raw.check_in || raw.start_date || raw.departure_time || raw.sail_date) &&
  CARD_ALERT.test(`${raw.title || ""} ${raw.source_email_subject || ""}`);

// The booking a charge alert pays for: the one booking of that type from the
// same seller (Booking.com) that came in within 3 days of the alert, either
// way round. Two candidates is a guess too far -- none is returned.
function chargeBookingPick(item, raw, events, history) {
  const type = item.event_type || raw.event_type;
  const vendor = String(raw.vendor || "").trim().toLowerCase();
  const at = Date.parse(item.created_at || raw.extracted_at || "");
  if (!vendor || isNaN(at)) return null;
  const ids = new Set((history?.bookings || [])
    .filter(b => b.type === type && String(b.vendor || "").trim().toLowerCase() === vendor && Math.abs(Date.parse(b.at) - at) <= 3 * 86400000)
    .map(b => b.eventId));
  const found = events.filter(e => ids.has(e.id) && e.date);
  return found.length === 1 ? found[0] : null;
}

// Where a credit with nothing to go against is filed (not a card's -- those
// net card spending): one account, created by the first.
const REFUND_BUCKET = "Refunds & Credits";

// A card credit's amount: the extractor sometimes leaves amount_due empty
// and puts it only in the notes ("TEMU.COM credited $39.60 to ...").
function creditAmount(raw) {
  if (raw.amount_due != null) return Math.abs(Number(raw.amount_due));
  const m = String(raw.notes || "").match(/\$\s?([\d,]+\.\d{2})/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

// The booking a card refund is for: the one approved booking from the same
// seller in the last six months (a cancelled hotel), any type. Two
// candidates is a guess too far -- none is returned.
function refundBookingPick(item, raw, events, history) {
  const vendor = String(raw.vendor || "").trim().toLowerCase();
  const at = Date.parse(item.created_at || raw.extracted_at || "");
  if (!vendor || isNaN(at)) return null;
  const ids = new Set((history?.bookings || [])
    .filter(b => String(b.vendor || "").trim().toLowerCase() === vendor && at - Date.parse(b.at) <= 183 * 86400000 && Date.parse(b.at) <= at + 86400000)
    .map(b => b.eventId));
  const found = events.filter(e => ids.has(e.id) && e.date);
  return found.length === 1 ? found[0] : null;
}

// A store return ("Amazon Return — Travel Kettle", order 112-…): the order
// it reverses is already filed (File under, or the card import) with the
// order number in its bookingRef or notes. The minus goes on that same
// account and line -- the refund lands on the store balance, so no card
// credit will ever net it. Several lines for the order (one email per
// item, or the order total): the one at the returned amount, else the
// account they all share. { none } -- no order on file, nothing to reverse.
const STORE_RETURN = /\breturn(?:ed|s| started| requested| label| received)?\b/i;
function storeReturnPick(raw, item, accounts) {
  const order = String(raw.confirmation_number || raw.booking_ref || "").trim();
  const amount = creditAmount(raw);
  if (!order || !(amount > 0) || !STORE_RETURN.test(`${raw.title || item.title || ""} ${raw.source_email_subject || ""}`)) return null;
  const lines = [];
  for (const account of accounts.filter(a => a.direction !== "income"))
    for (const bill of account.billHistory || [])
      if (bill.bookingRef === order || String(bill.notes || "").includes(order)) lines.push({ account, bill });
  const same = (a, b) => Math.abs(a - b) < 0.005;
  const filed = lines.find(l => same(Number(l.bill.totalAmount), -amount));
  if (filed) return { ...filed, order, amount, filed: true };
  const orders = lines.filter(l => Number(l.bill.totalAmount) > 0);
  const hit = orders.find(l => same(Number(l.bill.totalAmount), amount)) || (new Set(orders.map(l => l.account.id)).size === 1 ? orders[0] : null);
  return hit ? { ...hit, order, amount } : orders.length ? null : { order, amount, none: true };
}

function creditPick(raw, item, accounts) {
  const amount = Math.abs(parseFloat(raw.amount_due));
  if (!(amount > 0)) return null;
  const at = Date.parse(String(raw.statement_date || raw.start_date || item.created_at || "").slice(0, 10));
  if (Number.isNaN(at)) return null;
  const ago = b => (at - Date.parse(String(b.statementDate || "").slice(0, 10))) / 864e5;
  const same = (a, b) => Math.abs(a - b) < 0.005;
  const spend = accounts.filter(a => a.direction !== "income");
  for (const account of spend) {
    const bill = (account.billHistory || []).find(b => same(Number(b.totalAmount), -amount) && Math.abs(ago(b)) <= 14);
    if (bill) return { account, bill, filed: true, amount };
  }
  let best = null;
  for (const account of spend) for (const b of account.billHistory || [])
    if (same(Number(b.totalAmount), amount) && ago(b) >= 0 && ago(b) <= 120 && (!best || ago(b) < ago(best.bill))) best = { account, bill: b, amount };
  return best;
}

// A Fidelity debit to anyone else (a health insurer) is that bill being
// paid: it goes where that payee's bills are filed (a bill whose vendor
// has every word of the payee), on the latest one's line (HPHC) -- so the
// autopay notice already filed makes it a duplicate.
// An autopay lands near the bill's due date, weeks after its statement:
// a filed bill of the same amount due around the debit is the one it paid
// (`paid` -- a duplicate). With none, and another line on the account
// due then (two meters billed together), it's the missing line's bill for
// that same cycle (`cycle` -- filed with that bill's dates, not this month).
const AUTOPAY_DAYS = 10;
function debitPayeePick(raw, accounts) {
  const from = String(raw.source_email_from || "").toLowerCase();
  if (!/@fidelity\.com$/.test(from)) return null;
  const body = String(raw.email_body_preview || "").replace(/\s+/g, " ");
  const to = (body.match(/\bTo \| (.+?) Amount \|/) || [])[1];
  const words = to ? to.toUpperCase().match(/[A-Z]{3,}/g) || [] : [];
  if (!words.length) return null;
  const hits = a => (a.billHistory || []).filter(b => { const v = String(b.vendor || a.provider || "").toUpperCase(); return words.every(w => v.includes(w)); });
  let best = null;
  for (const a of accounts) {
    if (a.cardPayments) continue;
    for (const b of hits(a)) {
      const d = b.statementDate || b.dueDate || "";
      if (!best || d > best.d) best = { account: a, segment: b.accountNumber || "", d };
    }
  }
  if (!best) return null;
  const amount = Number(raw.amount_due);
  const m = body.match(/Date and time \| (\w{3})-(\d{1,2})-(\d{4})/);
  const paidOn = Date.parse(m ? `${m[1]} ${m[2]} ${m[3]}` : String(raw.due_date || "").slice(0, 10));
  if (amount > 0 && !Number.isNaN(paidOn)) {
    const days = s => (paidOn - Date.parse(String(s || "").slice(0, 10))) / 864e5;
    // Due within ~10 days of the debit, or (no due date) stated in the 45 days before it.
    const thisCycle = b => b.dueDate ? Math.abs(days(b.dueDate)) <= AUTOPAY_DAYS : days(b.statementDate) >= 0 && days(b.statementDate) <= 45;
    const cycle = hits(best.account).filter(thisCycle);
    const paid = cycle.find(b => Math.abs(Number(b.totalAmount) - amount) < 0.005);
    if (paid) return { account: best.account, segment: paid.accountNumber || "", tenants: [], paid };
    const lines = [...new Set(hits(best.account).filter(b => days(b.statementDate) <= 120).map(b => b.accountNumber || ""))];
    const missing = lines.filter(l => !cycle.some(b => (b.accountNumber || "") === l));
    if (cycle.length && missing.length === 1) return { account: best.account, segment: missing[0], tenants: [], cycle: cycle[0] };
  }
  return { account: best.account, segment: best.segment, tenants: [] };
}

// An Amazon order delivered to a property's town is for that property: an
// account with amazonDeliveryTo (e.g. "Springfield, IL") takes the orders
// whose email names it. Any other order is yours to pick, never where the
// last one went or a name guess (AWS).
const AMAZON_FROM = /@amazon\.com$/;
function deliveryPick(raw, accounts) {
  const from = String(raw.source_email_from || "").toLowerCase();
  if (!AMAZON_FROM.test(from)) return null;
  const body = String(raw.email_body_preview || "").replace(/\s+/g, " ").toLowerCase();
  const norm = t => String(t).toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
  const account = accounts.find(a => a.amazonDeliveryTo && norm(body).includes(norm(a.amazonDeliveryTo)));
  return account ? { account, segment: "Amazon", tenants: [] } : null;
}

async function loadDecisionHistory() {
  const result = await scanAll({
    TableName: PENDING_TABLE,
    FilterExpression: "#s IN (:a, :r)",
    ProjectionExpression: "#s, event_type, vendor, raw_json, created_at, approved_at, rejected_at, choice_json, promoted_id",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":a": { S: "approved" }, ":r": { S: "rejected" } },
  });
  const decided = (result.Items || []).map(unmarshal).map(it => {
    let raw = {};
    try { raw = JSON.parse(it.raw_json || "{}"); } catch {}
    return { it, key: historyKey(it, raw), at: it.approved_at || it.rejected_at || it.created_at || "" };
  }).sort((a, b) => a.at.localeCompare(b.at));
  const history = new Map();
  for (const { it, key, at } of decided) {
    const h = history.get(key) || { approved: 0, rejected: 0, last: null, lastAt: "", choice: null, rejectStreak: 0 };
    h[it.status]++;
    h.last = it.status; h.lastAt = at;
    // Rejections in a row since the last approval (auto-dismiss at 2).
    h.rejectStreak = it.status === "rejected" ? h.rejectStreak + 1 : 0;
    // The account you filed the latest approved one to.
    if (it.choice_json) { try { h.choice = JSON.parse(it.choice_json); } catch {} }
    history.set(key, h);
  }
  // Approved bookings and the event each became -- a card's charge alert
  // finds its booking here (chargeBookingPick).
  history.bookings = decided.filter(({ it }) => it.status === "approved" && it.promoted_id && TRIP_TYPES.includes(it.event_type))
    .map(({ it }) => ({ type: it.event_type, vendor: it.vendor, at: it.created_at, eventId: it.promoted_id }));
  return history;
}

// Your last pick for emails like this one, if that account still exists:
// { utility: {account, segment} } or { loyalty: {id, label} }.
// An Eversource account with two meters whose bill email names neither (the "New
// Electric Bill" notices: one per meter, the same day, no account number --
// Dec 2026): the meter whose latest bill is nearest in size, on a ratio
// scale (the house meter's bill runs 2-3x the other's). Only meters billed
// in the 4 months before the email count.
function meterByAmount(account, raw) {
  // Eversource only -- the one sender known to bill two meters this way.
  if (!/eversource/i.test(`${account.provider || ""} ${raw.vendor || ""}`)) return null;
  const amount = parseFloat(raw.amount_due);
  if (!(amount > 0) || String(raw.account_number || raw.policy_number || "").trim()) return null;
  const at = Date.parse(String(raw.extracted_at || "").slice(0, 10)) || Date.now();
  const latest = new Map();
  for (const b of account.billHistory || []) {
    const seg = String(b.accountNumber || "").trim(), d = Date.parse(String(b.statementDate || "").slice(0, 10));
    // Meters are account numbers -- never a vendor line ("Amazon", "Home Depot").
    if (!/\d{4,}/.test(seg.replace(/\s/g, "")) || !(Number(b.totalAmount) > 0) || !(d >= at - 120 * 864e5 && d <= at + 864e5)) continue;
    if (!latest.has(seg) || d > latest.get(seg).d) latest.set(seg, { d, amount: Number(b.totalAmount) });
  }
  if (latest.size < 2) return null;
  let best = null, gap = Infinity;
  for (const [seg, x] of latest) { const g = Math.abs(Math.log(amount / x.amount)); if (g < gap) { gap = g; best = seg; } }
  return best;
}

function pastChoice(item, raw, events, history) {
  const c = history?.get(historyKey(item, raw))?.choice;
  if (!c) return null;
  if (c.utilityAccountId) {
    const account = events.find(e => e.id === c.utilityAccountId && e.type === "utility_account");
    if (!account) return null;
    // Far bigger than anything the account has held (a $1,128 iPad from the
    // sender whose $2.99 charges go to subscriptions) isn't another one of those.
    const amount = Number(raw.amount_due), most = Math.max(0, ...(account.billHistory || []).map(b => Number(b.totalAmount) || 0));
    if (amount > 0 && most > 0 && amount > 5 * most && amount - most > 100) return null;
    // A bill naming one of the account's existing meters/segments (one
    // line of a two-meter Eversource detail) files there, not wherever the
    // last email from this sender went.
    const own = (raw.account_number || "").trim();
    const known = own && (account.billHistory || []).some(b => (b.accountNumber || "").trim() === own);
    return { utility: { account, segment: known ? own : meterByAmount(account, raw) || c.accountNumber || "", tenants: [] } };
  }
  if (c.loyaltyAccountId) {
    const t = events.find(e => e.id === c.loyaltyAccountId);
    if (!t) return null;
    const name = t.type === "loyalty_account" ? t.provider || "Loyalty account" : t.venueName || "Membership card";
    return { loyalty: { id: t.id, name, label: name } };
  }
  return null;
}

function applyHistory(plan, item, raw, history) {
  if (plan.kind !== "known" || !plan.autoKind || !history) return plan;
  if (raw.is_promotional) return { ...plan, kind: "guess", why: "looks promotional" };
  const want = plan.autoKind === "dismiss" ? "rejected" : "approved";
  const h = history.get(historyKey(item, raw));
  // Matched to a booking on file: known unless you rejected the last
  // follow-up from this sender (review requests, upsell receipts).
  if (["update", "cancel", "book_draft"].includes(plan.autoKind)) {
    return h?.last === "rejected" ? { ...plan, kind: "guess", why: "you rejected the last one like this" } : plan;
  }
  if (!h) return { ...plan, kind: "guess", why: "first email like this — after you decide once, the next ones are recognized" };
  if (h.last !== want) return { ...plan, kind: "guess", why: `you ${h.last} the last one like this` };
  return { ...plan, why: `${h[want]} like this ${want} before` };
}

const DISMISS_AFTER = 2;

// The same charge reaching the inbox twice: the card's purchase alert and
// the vendor's invoice (AWS bills $65.12; the marketplace statement lists
// it as $65.07 + $0.05 under one statement ID). Amount (or the sum of
// pending lines sharing a statement ID) matches a bill on that account
// dated within DUP_DAYS, or the sum of bills filed on one date.
const DUP_DAYS = 5;
function siblingTotals(items) {
  const by = new Map();
  for (const it of items) {
    let raw; try { raw = JSON.parse(it.raw_json || "{}"); } catch { continue; }
    const conf = raw.confirmation_number || it.confirmation_number;
    if (!conf || raw.amount_due == null) continue;
    const k = `${raw.vendor || it.vendor || ""}|${conf}`;
    const g = by.get(k) || { n: 0, sum: 0 };
    g.n++; g.sum += Number(raw.amount_due) || 0;
    by.set(k, g);
  }
  return by;
}
function alreadyFiled(account, raw, item, siblings) {
  if (!account || account.utilityType === "transportation" || raw.amount_due == null) return null;
  const split = account.direction === "income" && RETIREMENT.test(`${raw.title || item.title || ""} ${raw.notes || ""}`) ? distributionSplit(raw, item) : null;
  const amount = split ? split.net : Number(raw.amount_due);
  if (!(amount > 0)) return null;
  const conf = raw.confirmation_number || item.confirmation_number;
  const g = conf && siblings?.get(`${raw.vendor || item.vendor || ""}|${conf}`);
  const amounts = g && g.n > 1 ? [amount, Math.round(g.sum * 100) / 100] : [amount];
  const day = s => Date.parse(String(s || "").slice(0, 10));
  const at = day(raw.due_date || raw.statement_date || raw.start_date || item.created_at);
  if (Number.isNaN(at)) return null;
  const near = (account.billHistory || []).filter(b => {
    const d = day(b.statementDate || b.dueDate);
    return !Number.isNaN(d) && Math.abs(d - at) <= DUP_DAYS * 864e5 && b.totalAmount != null;
  });
  const same = (a, b) => Math.abs(a - b) < 0.005;
  for (const b of near) if (amounts.some(a => same(a, Number(b.totalAmount)))) return b.statementDate || b.dueDate;
  const byDate = new Map();
  for (const b of near) { const d = b.statementDate || b.dueDate; byDate.set(d, (byDate.get(d) || 0) + Number(b.totalAmount)); }
  for (const [d, sum] of byDate) if (amounts.some(a => same(a, sum))) return d;
  return null;
}

// A payment confirmation for a bill already on file (a town tax bill paid
// online): payments.js matches it to the open bill from the same payee --
// paid in full (up to 5% over is the card fee), in part, or already
// recorded -- so it is recorded on that bill instead of filed as a second.
function openBillPayPick(raw, item, accounts, today) {
  const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  const payee = norm(raw.vendor || item.vendor);
  const sameName = n => { n = norm(n); return n.length > 3 && (payee.includes(n) || n.includes(payee)); };
  // Paid when the notice arrived (a plan can be made again later); its references, where it has them.
  return payments.matchPayment({ amount: raw.amount_due, payee, accounts, today, sameName, on: String(item.created_at || today).slice(0, 10),
    refs: [raw.confirmation_number, raw.booking_ref].filter(x => x && String(x).length >= 4),
    text: `${raw.title || item.title || ""} ${raw.source_email_subject || ""} ${String(raw.email_body_preview || "").slice(0, 800)}` });
}

const PROMOTION = /\b(sale|deals?|offer|promotion(al)?|save up to|black friday|cyber monday|limited[- ]time|\d+% off)\b/i;

// A filing line the email doesn't support: the line was carried over from
// an earlier email (pastChoice) but this one names something else -- the
// one subscription's renewal filed under another line of that provider, one
// card's statement under another card's number. Recognizers (duplicates, subscriptions
// matched by merchant and amount, the card ledger) decide by their own rule
// and aren't second-guessed. Returns why it's unsure, or null.
function lineDoubt(plan, raw, item, events) {
  if (plan.duplicate || plan.subscription || plan.ledger || plan.kind !== "known") return null;
  const text = `${raw.title || item.title || ""} ${raw.source_email_subject || ""} ${String(raw.email_body_preview || "").slice(0, 800)}`.toLowerCase();
  for (const step of plan.steps || []) {
    const b = step.body || {};
    const line = String(b.accountNumber || "").trim();
    if (step.action !== "approve-to-utility" || !b.utilityAccountId || !line || b.noSegment) continue;
    const acct = events.find(e => e.id === b.utilityAccountId);
    if (!acct) continue;
    if (acct.cardPayments) {
      // Never a debit card's or bank account's number as a credit line.
      if (instruments.notCreditNumbers(instrumentCache.list).has(line.replace(/\D/g, "").slice(-4))) return `··${line.replace(/\D/g, "").slice(-4)} is a debit card or bank account, not a card on ${acct.provider}`;
      // A card account: the product or card number the email names.
      const products = [...new Set((acct.billHistory || []).map(x => String(x.accountNumber || "").trim()).filter(x => x && !/^\d+$/.test(x)))];
      const named = products.filter(p => text.includes(p.toLowerCase()));
      const last4 = [...text.matchAll(/(?:ending(?: in)?|\.\.\.|…|x{3,}|\*{3,})\s*(\d{4})\b/g)].map(m => m[1]);
      const ok = /^\d{4}$/.test(line) ? last4.includes(line) || (!named.length && !last4.length) : named.includes(line) || (!named.length && !last4.length);
      if (!ok) return `the email names ${[...named, ...last4.map(x => `··${x}`)].join(", ")}, not ${line}`;
    } else if (!/^[\d\s-]+$/.test(line)) {
      // A named line (a product, a service): the email should say it.
      const words = line.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !/^(with|from|plan|monthly|annual|credits?|storage)$/.test(w));
      if (words.length && !words.some(w => text.includes(w))) return `this email doesn't mention ${line}, the line the last one went to`;
    }
  }
  return null;
}

// The safety guard (guard.js) has the last word on every plan: a safety,
// security, action-required or financial alert -- or a message that may be
// one -- is never handled automatically, whatever recognized it, and a
// financial record is never dismissed automatically. Before it, a filing
// line the email doesn't support makes the plan yours to confirm.
function planApproval(item, raw, events, transport, now, history, siblings) {
  const unguarded = planUnguarded(item, raw, events, transport, now, history, siblings);
  const doubt = lineDoubt(unguarded, raw, item, events);
  const plan = doubt ? { ...unguarded, kind: "guess", why: doubt } : unguarded;
  return guard.apply(plan, guard.classify(raw, item)) || plan;
}

function planUnguarded(item, raw, events, transport, now, history, siblings) {
  const plan = basePlan(item, raw, events, transport, now, pastChoice(item, raw, events, history), siblings, history);
  // A duplicate is a duplicate however you handled this sender before; a
  // known subscription charge files where it always does.
  if (plan.duplicate || plan.subscription || plan.ledger) return plan;
  // You rejected the last 2+ like this (and approved none since): clear it.
  // Never a booking, or anything matched to one on file — one rejected
  // duplicate confirmation must not start binning that airline's flights.
  // Nor an email you forwarded/replied to on purpose ("Fwd: Medicare MSN"),
  // nor one like any you ever approved (a Capital One bill whose duplicate
  // receipts you rejected is still a real bill).
  const type = item.event_type || raw.event_type;
  const h = history?.get(historyKey(item, raw));
  const forwarded = /^\s*(fwd?|fw|re)\s*:/i.test(raw.source_email_subject || "");
  // Nor a prepaid account's settings notice that changes something: what it
  // says is always yours to see.
  if (h?.rejectStreak >= DISMISS_AFTER && !h.approved && !forwarded && !TRIP_TYPES.includes(type) && !["update", "cancel", "book_draft"].includes(plan.autoKind)
    && !(plan.prepaid === "config" && plan.kind === "guess")) {
    return { kind: "known", autoKind: "dismiss", icon: "🚫", text: `${raw.vendor || item.vendor || raw.title || item.title || "Email"} — you rejected the last ${h.rejectStreak} like this`,
      button: "Dismiss", steps: [{ action: "reject" }], why: `${h.rejectStreak} like this rejected in a row` };
  }
  return applyHistory(plan, item, raw, history);
}

// choice: your last pick for this sender (pastChoice) — used over the
// name-matching guess, so auto files where you did, not where it guessed.
function basePlan(item, raw, events, transport, now, choice, siblings, history) {
  const pv = previewApproval(raw, events, transport, now);
  const today = now.slice(0, 10);
  const type = item.event_type || raw.event_type || "unknown";
  const typeName = type.replace(/_/g, " ");
  const when = raw.departure_time || raw.check_in || raw.sail_date || raw.start_date || raw.appointment_date || raw.due_date || raw.statement_date;
  const on = when ? ` · ${planDate(when)}` : "";
  const what = m => `${m.label}${m.date ? ` · ${planDate(m.date)}` : ""}`;
  const amountDue = raw.amount_due;
  const money = amountDue != null ? `${raw.currency && raw.currency !== "USD" ? raw.currency + " " : "$"}${Number(amountDue).toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "";
  const sure = (raw.raw_confidence || 0) >= 0.6 && type !== "unknown";
  const procedures = raw.procedures || [];
  const draftPlan = raw.is_draft ? (raw.draft_plan || "Unsorted drafts") : null;
  const isExpenseLike = !draftPlan && (type === "utility_bill" || (type !== "loyalty_statement" && amountDue != null));
  const isTrip = TRIP_TYPES.includes(type);
  const accounts = events.filter(e => e.type === "utility_account");
  const label = (a, seg) => { const n = a.provider || UTILITY_LABELS[a.utilityType] || "account"; return seg ? `${n} · ${seg}` : n; };
  const approve = [{ action: "approve" }];
  const manual = { kind: "manual" };

  if (pv.action === "cancel") return pv.match
    ? { kind: "known", autoKind: "cancel", icon: "🗑", text: `Remove ${what(pv.match)} from the timeline`, button: "Remove", steps: approve }
    : { kind: "guess", icon: "🗑", text: "Cancellation, but nothing on file matches — approving just clears it", button: "Clear", steps: approve };
  if (pv.action === "reschedule") return { kind: "known", autoKind: "update", icon: "✈️", text: `Flight changed: move ${what(pv.match)} to ${what({ label: pv.to, date: pv.date })}`, button: "Move", steps: approve };
  if (pv.action === "update") return { kind: "known", autoKind: "update", icon: "↻", text: `Update ${what(pv.match)} with anything new in this email`, button: "Update", steps: approve };
  if (pv.action === "book_draft") return { kind: "known", autoKind: "book_draft", icon: "🚢", text: `Book draft ${what(pv.match)} — the draft becomes the real booking`, button: "Book", steps: approve };

  if (type === "loyalty_statement") {
    const hasBalance = raw.balance != null;
    const status = statusGuessOf(raw);
    const chosen = choice?.loyalty && !otherMember(raw, events.find(e => e.id === choice.loyalty.id)?.accountNumber) ? choice.loyalty : null;
    const t = chosen || loyaltyPick(raw, events);
    // A member number for a program not on Loyalty yet starts its account
    // there (a Marriott Bonvoy screenshot, no points shown).
    if (!t && raw.account_number) return { kind: "guess", icon: "🎫",
      text: `Add ${loyaltyProvider(raw)} ··${String(raw.account_number).replace(/\s/g, "").slice(-4)} to Loyalty`, button: "Add", steps: approve };
    if (!hasBalance && !status) return manual;
    if (!t) return manual;
    // A 0 that would wipe out a balance on file is a "miles earned this year"
    // figure (a co-brand card's rewards recap that says to log in for the
    // balance), not the balance -- nothing to file.
    const last = [...(events.find(e => e.id === t.id)?.balanceHistory || [])].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))[0];
    if (hasBalance && Number(raw.balance) === 0 && Number(last?.balance) > 0) return { kind: "known", autoKind: "dismiss", icon: "🔁",
      text: `${t.label} has ${Number(last.balance).toLocaleString("en-US")} on file — this email's 0 is miles earned, not the balance; nothing to file`, button: "Dismiss", steps: [{ action: "reject" }] };
    // Two members with the same programme and no member number in the email,
    // or a promotion quoting a balance: which account, and whether it's the
    // balance, is yours to say.
    const digits = v => String(v || "").replace(/\D/g, "");
    const members = events.filter(e => e.type === "loyalty_account" && (e.provider || "").trim().toLowerCase() === String(t.name || "").trim().toLowerCase());
    const byNumber = digits(raw.account_number).length >= 6 && members.some(m => digits(m.accountNumber) === digits(raw.account_number));
    const unsure = members.length > 1 && !byNumber ? `${members.length} ${t.name} accounts and no member number in the email` :
      PROMOTION.test(`${raw.title || item.title || ""} ${raw.source_email_subject || ""}`) ? "a promotional email: its balance may not be the statement's" : null;
    return { kind: unsure ? "guess" : "known", autoKind: "loyalty", icon: "🎫", ...(unsure ? { why: unsure } : {}),
      text: hasBalance ? `Set ${t.label} balance to ${Number(raw.balance).toLocaleString("en-US")}` : `Set ${t.label} status to ${status}`,
      button: "Update", steps: [{ action: "approve-to-loyalty", body: { loyaltyAccountId: t.id, ...(hasBalance ? {} : { statusTier: status }) } }] };
  }

  // A prepaid account with automatic replenishment (prepaid.js): a settings
  // notice proposes a settings change for you to confirm (never a bill,
  // never automatic); a top-up is prepaid funding, filed once on the
  // account (the card's alert for it is linked, not counted again); toll
  // activity was paid for by the top-ups, so nothing is filed.
  const pre = !draftPlan && prepaid.classify(raw, item);
  if (pre) {
    const acct = prepaid.accountFor(pre, accounts);
    const name = acct ? label(acct) : pre.provider || "this prepaid account";
    const usd = n => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
    if (pre.purpose === "config") {
      const prop = prepaid.proposal(acct, pre), st = prop.settings;
      const desc = [st.amount != null && `top-up ${prop.context.previousAmount != null && prop.context.previousAmount !== st.amount ? `${usd(prop.context.previousAmount)} → ` : ""}${usd(st.amount)}`,
        st.threshold != null && `when the balance is below ${usd(st.threshold)}`, st.thresholdPercent != null && `when the balance is below ${st.thresholdPercent}%`,
        st.reviewEveryDays != null && `reviewed every ${st.reviewEveryDays} days`, st.effectiveDate && `from ${planDate(st.effectiveDate)}`].filter(Boolean).join(" · ");
      if (acct && !prop.changes.length) return { kind: "known", autoKind: "dismiss", icon: "⚙️", text: `${name} replenishment settings are already on file (${desc}) — a settings notice, not a bill; nothing to file`,
        button: "Dismiss", steps: [{ action: "reject" }], prepaid: pre.purpose };
      const settings = { ...st, ...(prop.context.previousAmount != null ? { previousAmount: prop.context.previousAmount } : {}), ...(prop.context.reviewPeriod ? { reviewPeriod: prop.context.reviewPeriod } : {}),
        ...(prop.context.averageUsage != null ? { averageUsage: prop.context.averageUsage } : {}) };
      return { kind: "guess", icon: "⚙️", prepaid: pre.purpose, why: "a change to the account's settings: yours to confirm, never a bill",
        text: acct ? `Update ${name}: ${desc} — a settings change, not a bill` : `Add ${name} as a prepaid account: ${desc} — a settings change, not a bill`,
        button: "Update", steps: [{ action: "approve-to-utility", body: acct ? { utilityAccountId: acct.id, replenish: settings } : { provider: name, utilityType: "other", replenish: settings } }] };
    }
    // Toll activity: kept on the account as the source evidence of what the
    // balance paid for; never an expense (the top-ups were the cost).
    if (pre.purpose === "usage") return acct ? { kind: "guess", icon: "🛣", prepaid: pre.purpose,
      text: `Keep ${name} activity${pre.amount ? ` (${usd(pre.amount)})` : ""} on the account as a record — paid from the prepaid balance, so not counted again`, button: "Keep",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: acct.id, prepaidActivity: { amount: pre.amount ?? null, date: String(raw.statement_date || item.created_at || today).slice(0, 10) } } }] }
      : { ...manual, why: `${name} activity: no prepaid account on file to keep it with` };
    if (pre.purpose === "charge") {
      if (!acct) return { ...manual, why: `a ${usd(pre.amount)} top-up for ${name}: no prepaid account on file for it — add one, or file it yourself` };
      const day = pre.date || String(raw.statement_date || raw.extracted_at || item.created_at || today).slice(0, 10);
      // A duplicate only on evidence: this same email, or the provider's own
      // transaction reference. The same amount the same day may be a second
      // real top-up: yours to say, never assumed.
      const same = (acct.billHistory || []).find(b => b.sourceItemId === item.id || (pre.reference && b.reference === pre.reference));
      if (same) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁", prepaid: pre.purpose,
        text: `The ${usd(pre.amount)} top-up is already filed to ${name} (${planDate(same.statementDate)}${same.reference ? `, reference ${same.reference}` : ""}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
      const step = { action: "approve-to-utility", body: { utilityAccountId: acct.id, prepaidFunding: true, amount: pre.amount, statementDate: day,
        ...(pre.card ? { card: pre.card } : {}), ...(pre.reference ? { reference: pre.reference } : {}) } };
      const alike = (acct.billHistory || []).filter(b => b.prepaidFunding && Math.abs(Number(b.totalAmount) - pre.amount) < 0.005 && String(b.statementDate || "").slice(0, 10) === day);
      if (alike.length) return { kind: "guess", icon: "🛣", prepaid: pre.purpose, button: "Add", steps: [step],
        why: `${alike.length} ${usd(pre.amount)} top-up${alike.length > 1 ? "s" : ""} already filed for ${planDate(day)} without a matching reference: another top-up, or the same one again — yours to say`,
        text: `Add another ${usd(pre.amount)} top-up to ${name} (${planDate(day)})? One of that amount is already filed that day` };
      return { kind: "known", autoKind: "bill", icon: "🛣", prepaid: pre.purpose,
        text: `Add the ${usd(pre.amount)} top-up to ${name} (${planDate(day)}) — prepaid funding${pre.card ? `, card ending ${pre.card}` : ""}; the card's charge is counted once, through it`, button: "Add", steps: [step] };
    }
  }
  // Any other email about a prepaid account LifeDeck can't read (new
  // wording): never a bill by itself; yours to decide.
  if (!pre && !draftPlan && amountDue != null) {
    const acct = prepaid.accountFor({ provider: raw.vendor || item.vendor, last4: String(raw.account_number || "").replace(/\D/g, "").slice(-4) || null }, accounts.filter(a => a.replenish));
    if (acct) return { kind: "guess", icon: "❔", why: "an email from a prepaid account that LifeDeck doesn't recognize: never filed by itself",
      text: `${label(acct)}: not a recognized settings notice, top-up or activity statement — file it only if it's a real charge`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: acct.id } }] };
  }

  // Rent by Zelle ("JANE DOE has just sent you money with Zelle"): the
  // amount is what was paid -- there's nothing due, so the bill paths below
  // never saw it and it became a timeline item (Dec 2026). Filed to the
  // income account they're a tenant on, under their name, on the day.
  const zelle = !draftPlan && zelleRentPick(raw, accounts);
  const paidIn = parseFloat(raw.amount_due ?? raw.amount_paid);
  const usd2 = n => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const dayOf = String(raw.statement_date || raw.extracted_at || item.created_at || today).slice(0, 10);
  if (zelle && paidIn > 0) {
    const filed = (zelle.account.billHistory || []).find(b => Math.abs(Number(b.totalAmount) - paidIn) < 0.005 &&
      Math.abs(Date.parse(String(b.statementDate || "").slice(0, 10)) - Date.parse(dayOf)) <= DUP_DAYS * 864e5);
    if (filed) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `${usd2(paidIn)} from ${zelle.segment} is already filed to ${label(zelle.account, zelle.segment)} (${planDate(filed.statementDate)}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    return { kind: "known", autoKind: "bill", subscription: true, icon: "🏠",
      text: `Add ${usd2(paidIn)} Zelle from ${zelle.segment} to ${label(zelle.account, zelle.segment)} (${planDate(dayOf)})`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: zelle.account.id, accountNumber: zelle.segment, amount: paidIn, statementDate: dayOf } }] };
  }
  // The bank's deposit notice for money filed as income already (the
  // tenant's Zelle above): the same money -- set aside. One naming no
  // income account and matching nothing waits for you; once its other half
  // is filed, the next look dismisses it.
  if (amountDue != null && !draftPlan && isBankDeposit(raw, item) && !retirementPick(raw, item, accounts) && !depositPick(raw, item, accounts)) {
    const same = incomeFiledNear(accounts, Number(amountDue), dayOf);
    if (same) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `${usd2(Number(amountDue))} deposit is the ${label(same.account, same.bill.accountNumber)} ${usd2(Number(same.bill.totalAmount))} filed ${planDate(same.bill.statementDate)} — same money`, button: "Dismiss", steps: [{ action: "reject" }] };
    return manual;
  }

  if (procedures.length) return { kind: "known", icon: "🩺", text: `File ${procedures.length} procedure${procedures.length > 1 ? "s" : ""} to Medical History`, button: "File", steps: approve };

  const dep = amountDue == null && usualDepositPick(raw, item, accounts);
  if (dep) {
    const usd = n => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const also = dep.nearby.map(n => `${n.account.provider} ${usd(n.amount)} filed ${planDate(n.date)}`).join(", ");
    const u = dep.usual;
    if (u && !u.filed) return { kind: "guess", autoKind: "bill", icon: "💵",
      text: `Add ${u.account.provider}'s usual ${usd(u.net)} deposit (${planDate(dep.date)}) — the email has no amount${also ? `; may also be ${also}` : ""}`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: u.account.id, accountNumber: "", amount: u.net, statementDate: dep.date } }] };
    if (also) return { kind: "guess", autoKind: "dismiss", icon: "🔁",
      text: `Deposit ${planDate(dep.date)} matches ${also}${u ? ` (${u.account.provider} is filed for that month)` : ""}`, button: "Dismiss", steps: [{ action: "reject" }] };
    return manual;
  }

  const fuel = type === "utility_bill" && amountDue == null && fuelDeliveryPick(raw, item, accounts);
  if (fuel) {
    const usd = n => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return { kind: "guess", autoKind: "bill", icon: "⛽",
      text: `Add ${fuel.qty} ${fuel.unit} to ${label(fuel.account)} (${planDate(fuel.date)}) — about ${usd(fuel.amount)} at the last delivery's ${usd(fuel.rate)}/${fuel.unit.replace(/s$/, "")}; the email has no price`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: fuel.account.id, accountNumber: "", noSegment: true, amount: fuel.amount, statementDate: fuel.date, periodStart: fuel.since,
        notes: `Estimated at ${usd(fuel.rate)}/${fuel.unit.replace(/s$/, "")} (last delivery) -- the delivery email had no price` } }] };
  }

  const ret = !draftPlan && !isTrip && storeReturnPick(raw, item, accounts);
  if (ret) {
    const usd = n => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const thing = (item.title || raw.title || "").split(" — ").slice(1).join(" — ");
    if (ret.none) return { kind: "guess", autoKind: "dismiss", icon: "↩️",
      text: `${usd(ret.amount)} return${thing ? ` (${thing})` : ""} — order ${ret.order} was never filed, so nothing to take back`, button: "Dismiss", steps: [{ action: "reject" }] };
    if (ret.filed) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `The ${usd(ret.amount)} return is already on ${label(ret.account, ret.bill.accountNumber)} as −${usd(ret.amount)} (${planDate(ret.bill.statementDate)}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    return { kind: "known", autoKind: "bill", icon: "↩️",
      text: `File the ${usd(ret.amount)} return as −${usd(ret.amount)} to ${label(ret.account, ret.bill.accountNumber)} — it takes back order ${ret.order} (${usd(ret.bill.totalAmount)}, ${planDate(ret.bill.statementDate)})`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: ret.account.id, accountNumber: ret.bill.accountNumber || "", noSegment: !ret.bill.accountNumber, storeReturn: true,
        notes: [`Returned${thing ? `: ${thing}` : ""}`, `order ${ret.order}`].join(" · "), ...(ret.bill.side && { side: ret.bill.side }), ...(amountDue == null && { amount: ret.amount }) } }] };
  }

  const credit = !draftPlan && !isTrip && isCardCredit(raw, item) ? creditAmount(raw) : null;
  if (credit != null) {
    const usd = n => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const b = refundBookingPick(item, raw, events, history);
    const name = b && `${b.venueName || b.title || String(b.type || "booking").replace(/_/g, " ")} · ${planDate(b.date)}`;
    if (b && String(b.notes || "").includes(`Refund ${usd(credit)}`)) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `The ${usd(credit)} refund is already on ${name} — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    if (b) return { kind: "guess", autoKind: "update", icon: "↩️",
      text: `Note the ${usd(credit)} refund from ${raw.vendor} on ${name}`, button: "Add",
      steps: [{ action: "charge-to-event", body: { eventId: b.id, refund: true, amount: credit } }] };
    const c = creditPick({ ...raw, amount_due: credit }, item, accounts);
    if (c?.filed) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `The ${usd(c.amount)} credit is already filed to ${label(c.account, c.bill.accountNumber)} as −${usd(c.amount)} (${planDate(c.bill.statementDate)}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    if (c) return { kind: "guess", autoKind: "bill", icon: "↩️",
      text: `File the ${usd(c.amount)} credit as −${usd(c.amount)} to ${label(c.account, c.bill.accountNumber)} — it cancels the ${usd(c.amount)} on ${planDate(c.bill.statementDate)}`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: c.account.id, accountNumber: c.bill.accountNumber || "", noSegment: !c.bill.accountNumber, ...(amountDue == null && { amount: credit }) } }] };
    // No booking and no charge on file to cancel (a Temu return): money is
    // money -- a card's credit comes off card spending (the purchase it
    // reverses is in there), any other goes to Refunds & Credits.
    const cc = cardCredit(raw, item);
    if (cc) return { kind: "known", autoKind: "bill", ledger: true, icon: "📒",
      text: `Take the ${usd(credit)} credit from ${cc.desc || "the merchant"} off card spending${cc.card ? ` (card ${cc.card}, ${planDate(cc.date)})` : ""}`, button: "Add", steps: [{ action: "approve-to-ledger" }] };
    const bucket = accounts.find(a => a.provider === REFUND_BUCKET);
    return { kind: "guess", autoKind: "bill", icon: "↩️",
      text: `File the ${usd(credit)} credit from ${raw.vendor || "the merchant"} as −${usd(credit)} to ${REFUND_BUCKET} — no booking or filed charge to put it on`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { ...(bucket ? { utilityAccountId: bucket.id } : { utilityType: "other", provider: REFUND_BUCKET }), accountNumber: "", noSegment: true, ...(amountDue == null && { amount: credit }) } }] };
  }

  const invoice = type === "utility_bill" && amountDue != null && fuelInvoicePick(raw, item, accounts);
  if (invoice) {
    const usd = n => `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (invoice.ref && Math.abs(invoice.amount - Number(invoice.bill.totalAmount)) < 0.005) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `${usd(invoice.amount)} (invoice ${invoice.bill.bookingRef}) is already filed to ${label(invoice.account)} (${planDate(invoice.bill.statementDate)}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    if (invoice.ref) return { kind: "guess", autoKind: "bill", icon: "🧾",
      text: `Update invoice ${invoice.bill.bookingRef} on ${label(invoice.account)} (${planDate(invoice.bill.statementDate)}) from ${usd(invoice.bill.totalAmount)} to ${usd(invoice.amount)}`, button: "Update",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: invoice.account.id, accountNumber: invoice.bill.accountNumber || "", noSegment: !invoice.bill.accountNumber, replaceBillId: invoice.bill.id } }] };
    return { kind: "guess", autoKind: "bill", icon: "⛽",
      text: `Replace the estimated ${usd(invoice.bill.totalAmount)} on ${label(invoice.account)} (${planDate(invoice.bill.statementDate)}) with the invoice's ${usd(invoice.amount)} for ${invoice.qty} ${invoice.unit}`, button: "Replace",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: invoice.account.id, accountNumber: "", noSegment: true, replaceBillId: invoice.bill.id } }] };
  }

  // "Your statement is ready": nothing to file, the one action is clearing it.
  if (type === "utility_bill" && amountDue == null) return { kind: "known", autoKind: "dismiss", icon: "📭",
    text: `${raw.vendor || "Statement"} notice with no amount in the email — nothing to file`, button: "Dismiss", steps: [{ action: "reject" }] };

  // A deposit is money in, whatever type the extraction gave it (an Apple
  // ACH credit came through as a "call").
  // Only a plain payment in full is handled by itself; a fee (counted once,
  // where the card ledger counts it), a part payment or a second email about
  // a paid bill is yours to confirm.
  const match = isExpenseLike && !isTrip && openBillPayPick(raw, item, accounts, today);
  // A payment that could be more than one record, or in another currency: yours.
  if (match?.kind === "review") return { ...manual, why: match.why };
  const paid = match;
  const billName = paid && `${label(paid.account)} bill (${planDate(paid.bill.dueDate || paid.bill.statementDate)})`;
  // filing: which bill the payment belongs to (the routing evaluation reads it).
  const filing = paid && { accountId: paid.account.id, billId: paid.bill.id, line: paid.bill.accountNumber || "", obligation: Number(paid.bill.totalAmount) };
  if (paid?.kind === "duplicate") return { kind: "guess", autoKind: "dismiss", icon: "🔁", filing,
    text: `A payment of ${usd2(paid.amount)} is already recorded on the ${billName} — nothing to file`, button: "Dismiss", steps: [{ action: "reject" }],
    why: "a second notice about a payment already recorded" };
  if (paid) return { kind: paid.kind === "full" && !(paid.fee > 0) ? "known" : "guess", autoKind: "bill", icon: "✅", filing,
    text: paid.kind === "partial" ? `Record a part payment of ${usd2(paid.amount)} on the ${billName}`
      : `Mark the ${billName} paid${paid.fee > 0 ? ` — the ${usd2(paid.fee)} card fee is counted once, in card spending` : ""}`,
    button: paid.kind === "partial" ? "Record payment" : "Mark paid",
    ...(paid.kind === "partial" ? { why: "a part payment: the bill stays open until the rest is paid" } : paid.fee > 0 ? { why: "a payment with a card fee: confirm it before it's recorded" } : {}),
    steps: [{ action: "approve-to-utility", body: { utilityAccountId: paid.account.id, payBillId: paid.bill.id } }] };
  const retirement = amountDue != null && !draftPlan && retirementPick(raw, item, accounts);
  const deposit = amountDue != null && !draftPlan && (retirement || depositPick(raw, item, accounts));
  if ((isExpenseLike && !isTrip) || deposit) {
    const sub = subscriptionPick(raw, item, accounts) || autoPayPick(raw, item, accounts);
    const income = !sub && (retirement || zelleRentPick(raw, accounts) || depositPick(raw, item, accounts));
    const pay = !sub && !income && cardPaymentPick(raw, item, accounts);
    const debit = !sub && !income && !pay && debitPayeePick(raw, accounts);
    const ship = !sub && !income && !pay && !debit && deliveryPick(raw, accounts);
    const amazon = AMAZON_FROM.test(String(raw.source_email_from || "").toLowerCase());
    // A card purchase goes to the card ledger unless it's a known
    // subscription or a merchant you filed somewhere before (AWS) -- never
    // a name guess ("Amazon" is not Amazon Web Services).
    const alert = cardAlert(raw, item);
    // A subscription line is placed by its amount (its auto-pay rule,
    // subscriptionPick), so last month's $4.99 Prime Video alert doesn't
    // teach where the next Amazon purchase goes.
    const learned = choice?.utility && !(alert && (autoPayRuleFor(choice.utility.account, choice.utility.segment)
      || SUBSCRIPTION_CHARGES.some(r => r.provider === choice.utility.account?.provider && r.segment === choice.utility.segment))) ? choice.utility : null;
    const p = sub || income || pay || debit || ship || (amazon ? null : learned || (alert ? null : utilityPick(raw, type, accounts, today)));
    if (!p && alert) return { kind: "known", autoKind: "bill", ledger: true, icon: "📒",
      text: `Add ${money} at ${alert.desc} to card spending`, button: "Add", steps: [{ action: "approve-to-ledger" }] };
    if (!p) return manual;
    // A rent payment with several tenants and none named needs a pick.
    if (p.tenants.length > 1 && !p.segment) return manual;
    if (debit?.paid) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `${money} is the autopay of the ${label(p.account, p.segment)} bill already filed (${planDate(debit.paid.statementDate || debit.paid.dueDate)}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    if (debit?.cycle) return { kind: "guess", autoKind: "bill", icon: "💵",
      text: `Add ${money} to ${label(p.account, p.segment)} — its bill for ${planDate(debit.cycle.periodStart)}–${planDate(debit.cycle.periodEnd)} (billed with ${debit.cycle.accountNumber || "the other line"}, paid by autopay)`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, accountNumber: p.segment, cycleBillId: debit.cycle.id } }] };
    if (pay) {
      const src = pay.source ? instruments.label(pay.source) : null, dst = pay.destination ? instruments.label(pay.destination) : null;
      const ids = { side: pay.side, sourceInstrumentId: pay.source?.id || null, destinationInstrumentId: pay.destination?.id || null };
      // Safeguard: a scheduled payment is not a completed one. It is
      // recorded when the payment is received (the issuer's "received" or
      // the bank's debit); the notice stays with you.
      if (pay.scheduled) return { ...manual, why: `a ${money} card payment is scheduled, not made: it's recorded when the payment is received` };
      if (pay.repeat) return { kind: "guess", autoKind: "dismiss", duplicate: true, icon: "🔁", button: "Dismiss", steps: [{ action: "reject" }],
        text: `Another ${pay.side === "bank" ? "bank" : "card issuer"} notice of the ${money} payment already recorded (${planDate(pay.repeat.statementDate)}) — nothing to file`,
        why: "the same notice twice" };
      if (pay.ambiguous) return { ...manual, why: `${pay.ambiguous.length} recorded payments of ${money} could be this one — yours to match` };
      if (pay.counterpart) {
        const other = pay.counterpart;
        return { kind: "known", autoKind: "bill", subscription: true, icon: "🔗", button: "Link",
          text: pay.side === "bank" ? `The bank's notice of the ${money} payment to ${other.accountNumber || "the card"} (${planDate(other.statementDate)}): paid from ${src || "an account not in your registry"}`
            : `The card issuer's notice of the ${money} payment from ${other.paymentSource?.label || "the bank"} (${planDate(other.statementDate)}): it paid ${dst || "an unidentified card"}`,
          ...(pay.side === "issuer" && !dst ? { kind: "guess", why: "which card this paid isn't in the registry" } : {}),
          steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, reconcileBillId: other.id, ...(pay.side === "issuer" && dst ? { accountNumber: pay.segment } : {}), ...ids } }] };
      }
      const unsure = pay.side === "bank" ? `a payment from ${src || "your bank"} to ${p.account.provider}: the email doesn't say which card it paid` : !dst ? "which card this paid isn't in the registry" : null;
      return { kind: unsure ? "guess" : "known", autoKind: "bill", subscription: true, icon: "💳", ...(unsure ? { why: unsure } : {}),
        text: `Card payment ${money} to ${dst || p.account.provider}${src ? ` from ${src}` : ""} — the purchases are counted on the card`, button: "Add",
        steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, accountNumber: pay.segment, noSegment: !pay.segment, ...ids } }] };
    }
    const filedOn = alreadyFiled(p.account, raw, item, siblings);
    if (filedOn) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `${money} is already filed to ${label(p.account, p.segment)} (${planDate(filedOn)}) — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    // A $0 order was paid with a gift card or credit: the item still cost
    // something, but the email doesn't say what, and no card charge will
    // follow -- so it waits for you to add it and put the price on the bill.
    if (!retirement && !(Number(amountDue) > 0)) return { kind: "guess", icon: "🎁",
      text: `Add to ${label(p.account, p.segment)} — ${raw.vendor || "the order"} shows ${money || "no amount"} (paid with a gift card or credit), so put the item price on the bill after`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, accountNumber: p.segment } }] };
    const split = retirement && distributionSplit(raw, item);
    const usd = n => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    const amountText = split ? `${usd(split.net)} (${usd(split.gross)} less ${usd(split.withheld)} withheld)` : money;
    // Travel insurance is a cost and a policy: filing only the premium left
    // the policy (dates, limits, claims number) off the timeline.
    if (type === "insurance" && !sub && !income && !debit) return { kind: sure ? "known" : "guess", autoKind: "trip_cost", icon: "🛡",
      text: `Add the policy to the timeline + ${money} to ${label(p.account, p.segment)}`, button: "Add both",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, accountNumber: p.segment, keepPending: true } }, ...approve] };
    return { kind: sure || sub || ship || debit || income ? "known" : "guess", autoKind: "bill", subscription: !!(sub || ship || debit || income), icon: "💵", text: `Add ${amountText} to ${label(p.account, p.segment)}`, button: "Add",
      steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, accountNumber: p.segment } }] };
  }

  if (isTrip && !draftPlan && isCardAlert(raw)) {
    const usd = `$${Number(amountDue).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const b = chargeBookingPick(item, raw, events, history);
    const name = b && `${b.venueName || b.title || typeName} · ${planDate(b.date)}`;
    if (b && String(b.cost || "").includes(usd)) return { kind: "known", autoKind: "dismiss", duplicate: true, icon: "🔁",
      text: `The ${usd} charge is already on ${name} — duplicate`, button: "Dismiss", steps: [{ action: "reject" }] };
    if (b) return { kind: "known", autoKind: "update", icon: "💳",
      text: `Put the ${usd} card charge on ${name}${b.cost ? ` (booked as ${b.cost})` : ""}`, button: "Add",
      steps: [{ action: "charge-to-event", body: { eventId: b.id } }] };
    return { kind: "guess", icon: "⏳",
      text: `Card charge ${usd} at ${raw.vendor || "a booking site"} — no dates, so not a booking; leave it until the booking email arrives and it goes onto that booking`,
      button: "Dismiss", steps: [{ action: "reject" }] };
  }

  if (isTrip) {
    const icon = PLAN_ICONS[type] || "📋";
    if (draftPlan) return { kind: sure ? "known" : "guess", autoKind: "trip", icon: "📝", text: `Add draft ${typeName}${on} to plan “${draftPlan}”`, button: "Add", steps: approve };
    const base = `Add ${typeName}${on} to the timeline`;
    // Approve files flight/train/ferry/bus/car costs to Travel Bookings itself.
    if (pv.cost) return { kind: sure ? "known" : "guess", autoKind: "trip_cost", icon,
      text: `${base} + ${money} to ${pv.cost.account}${pv.cost.segment ? ` · ${pv.cost.segment}` : ""}`, button: "Add both", steps: approve };
    if (amountDue > 0 && !["flight", "train", "ferry", "bus", "car_rental"].includes(type)) {
      const p = choice?.utility || utilityPick(raw, type, accounts, today);
      const ref = raw.confirmation_number || raw.booking_ref;
      const filed = p && ref && (p.account.billHistory || []).some(b => b.bookingRef === ref);
      if (p && !filed) return { kind: sure ? "known" : "guess", autoKind: "trip_cost", icon,
        text: `${base} + ${money} to ${label(p.account, p.segment)}`, button: "Add both",
        steps: [{ action: "approve-to-utility", body: { utilityAccountId: p.account.id, accountNumber: p.segment, keepPending: true } }, ...approve] };
      if (!p) return { kind: "guess", icon, text: `${base} (cost ${money} not filed — pick an account in Details)`, button: "Add", steps: approve };
    }
    return { kind: sure ? "known" : "guess", autoKind: "trip", icon, text: base, button: "Add", steps: approve };
  }

  if (isExpenseLike) return manual;
  // Documents, policies, unknown: Approve lets the AI map it to a type.
  return { kind: sure ? "known" : "guess", icon: PLAN_ICONS[type] || "📋",
    text: `Add “${raw.title || item.title}”${on} to the timeline${type === "unknown" ? " (AI picks the type)" : ` as ${typeName}`}`, button: "Add", steps: approve };
}

const route = async (event) => {
  const by = event[AUTO] ? "automatic" : "owner";
  const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };
  const method = event.httpMethod;
  const path   = event.path || "";
  const sub    = event.requestContext?.authorizer?.claims?.sub || "unknown";

  // Inbox is owner-only — the pending table has no per-user scoping (agent ingest
  // is single-tenant), so any other authenticated caller (e.g. a read-only guest)
  // must be blocked here rather than being able to view/approve/reject it.
  if (sub !== OWNER_SUB) {
    return { statusCode: 403, headers, body: JSON.stringify({ error: "Forbidden" }) };
  }

  try {
    if (method === "GET" && path.endsWith("/pending")) {
      const result = await scanAll({
        TableName: PENDING_TABLE,
        FilterExpression: "#s = :pending",
        ExpressionAttributeNames:  { "#s": "status" },
        ExpressionAttributeValues: { ":pending": { S: "pending_approval" } },
      });
      const merged = await mergeDuplicatePendingItems(result.Items || []);
      const items = merged.map(unmarshal).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      // Attach what Approve will do; a failure here only loses the preview.
      try {
        const events = items.length ? await queryEvents(sub) : [];
        const transport = events.find(e => e.type === "utility_account" && e.utilityType === "transportation");
        const now = new Date().toISOString();
        const history = items.length ? await loadDecisionHistory() : null;
        if (items.length) await loadInstruments();
        const siblings = siblingTotals(items);
        for (const it of items) {
          try { it.plan = planApproval(it, JSON.parse(it.raw_json || "{}"), events, transport, now, history, siblings); } catch (e) { console.error("plan failed", it.id, e.message); }
        }
      } catch (err) { console.error("Approval preview failed:", err.message); }
      // What the authorized rules would do (Release D shadow), shown on each card.
      try {
        const ex = items.length ? await execStore().forItems(items.map(it => it.id)) : {};
        for (const it of items) if (ex[it.id]) it.execution = ex[it.id];
      } catch (err) { console.error("Execution preview failed:", err.message); }
      return { statusCode: 200, headers, body: JSON.stringify({ items: items.map(maskInboxItem) }) };
    }

    // endsWith, not includes -- "/approve-to-utility" contains "/approve"
    // as a substring and would otherwise get caught by this block first.
    if (method === "POST" && path.endsWith("/approve")) {
      const id = extractId(path);
      if (!id) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing id" }) };

      const result = await scanAll({
        TableName: PENDING_TABLE,
        FilterExpression: "id = :id",
        ExpressionAttributeValues: { ":id": { S: id } },
      });
      if (!result.Items?.length) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };

      const pending = unmarshal(result.Items[0]);
      const raw     = JSON.parse(pending.raw_json || "{}");
      const now     = new Date().toISOString();
      const eventId = "e_" + Math.random().toString(36).slice(2, 9);

      console.log(`Approving: ${raw.title} (${raw.event_type})`);

      // "Your appointment/reservation/flight has been cancelled" emails --
      // classifier.is_cancellation_email() flags them via raw.is_cancellation.
      // Unlike is_update below, approving one should DELETE the matching
      // existing event, never create or patch anything -- a cancellation
      // notice isn't new data about an upcoming booking, it's notice that a
      // booking no longer exists. Real case: a cancelled massage
      // appointment's email got approved like a normal confirmation and
      // created a third event alongside the still-sitting, now-stale
      // original appointment instead of removing it. Deliberately checked
      // and returned BEFORE the is_update block below, and deliberately
      // never falls through to the normal create-new-event flow at the
      // bottom even when no match is found -- a "cancelled" email should
      // never result in a new event on the calendar either way.
      if (raw.is_cancellation === true && ["call", "flight", "hotel", "short_term_rental", "cruise", "car_rental"].includes(raw.event_type)) {
        try {
          const existingEvents = await queryEvents(sub);
          const match = findCancelMatch(raw, existingEvents, now);

          if (match) {
            await R.remove(sub, "EVENT", match.id, null, { by, via: "inbox-cancellation", reason: "a cancellation email" })
              .catch(e => { if (e.status !== 410) throw e; });
            console.log(`${raw.event_type} cancellation matched and deleted existing event ${match.id}`);
          } else {
            console.log(`${raw.event_type} cancellation found no matching existing event -- nothing to delete`);
          }

          await sendPending(new UpdateItemCommand({
            TableName: PENDING_TABLE,
            Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
            UpdateExpression: "SET #s = :approved, approved_at = :now, cancelled_id = :cid",
            ExpressionAttributeNames: { "#s": "status" },
            ExpressionAttributeValues: {
              ":approved": { S: "approved" },
              ":now": { S: now },
              ":cid": match ? { S: match.id } : { NULL: true },
            },
          }));
          return { statusCode: 200, headers, body: JSON.stringify({ cancelled: true, deletedId: match ? match.id : null }) };
        } catch (err) {
          console.error("Cancellation matching failed:", err.message);
          return { statusCode: 500, headers, body: JSON.stringify({ error: "Cancellation matching failed", detail: err.message }) };
        }
      }

      // "Your boarding pass" / "check-in is now open" / "you're officially
      // checked in" emails aren't new bookings -- classifier.
      // is_reservation_update_email() flags them via raw.is_update, since
      // approving them the normal way would create a duplicate of the
      // event that already exists from the original confirmation (real
      // case: a Royal Caribbean check-in confirmation created a second,
      // content-free "cruise" event alongside the real one). Match against
      // the user's existing events of the same type and patch boardingTime
      // onto the match instead of creating anything new. Any failure here
      // falls through to the normal create-new-event flow below rather
      // than silently dropping the email's data.
      //
      // Hotel/short_term_rental skip the is_update gate entirely and
      // always attempt matching -- chasing every possible subject phrase a
      // property might use ("Access Data", "You have a message from...",
      // German subjects, etc.) turned into real whack-a-mole: five
      // different emails about the SAME Bamberg reservation each used
      // different wording and needed a separate keyword added after the
      // fact, still not enough to catch the next one. Matching by
      // confirmation number / name+date / address is specific enough on
      // its own that gating it behind keyword detection first was adding
      // fragility without adding safety -- a genuinely new booking won't
      // match anything on file regardless, so this is a no-op for that
      // case and only helps the update case.
      //
      // Flights always match too: a travel portal's receipt (Capital One
      // Travel) and the airline's own confirmation for the same booking
      // arrive as two new-booking emails, and once the first was approved
      // the second created a duplicate flight event (e.g. a portal's and
      // the airline's confirmations of one flight). Without is_update the flight match
      // below is strict -- confirmation, or flight number AND date.
      // Cruises too, by booking number only: Celebrity sends one
      // confirmation per guest, and the second approval created a duplicate
      // cruise (e.g. bookings 1234567/1234568 for one cabin).
      const alwaysMatch = ["hotel", "short_term_rental", "flight", "cruise", "car_rental"].includes(raw.event_type);
      if ((raw.is_update === true || alwaysMatch) && ["flight", "cruise", "hotel", "short_term_rental", "car_rental"].includes(raw.event_type)) {
        try {
          const existingEvents = await queryEvents(sub);
          const resched = flightReschedule(raw, existingEvents);
          const match = resched?.leg || findUpdateMatch(raw, existingEvents, now);

          if (match) {
            // Additive only -- never overwrite a field the existing event
            // already has (e.g. don't clobber richer notes from the
            // original confirmation with a receipt's sparser ones). The
            // one exception is a flight change, which moves the schedule.
            // What this email adds, computed from the record as it is when
            // written (a retry after a conflict starts again from there).
            let credit = null;
            const plan = m => {
              const setParts = [];
              const exprValues = { ":now": now };
              if (resched) {
                Object.entries(resched.fields).forEach(([k, v]) => {
                  setParts.push(`#d.${k} = :rs_${k}`);
                  exprValues[`:rs_${k}`] = v;
                });
              }
              if (raw.boarding_time) {
                setParts.push("#d.boardingTime = :bt");
                exprValues[":bt"] = raw.boarding_time;
              }
              // A rental's follow-up fills only what the booking left blank
              // (the return address and time, the pickup time).
              if (raw.event_type === "car_rental") {
                const hhmm = t => /T\d\d:\d\d/.test(t || "") ? t.slice(11, 16) : null;
                const fill = { returnDate: raw.end_date, pickupTime: hhmm(raw.departure_time), dropOffTime: hhmm(raw.arrival_time),
                  debarkationAddress: raw.debarkation_address, venueAddress: raw.address, venueName: raw.address };
                Object.entries(fill).forEach(([k, v]) => {
                  if (v && !m[k]) { setParts.push(`#d.${k} = :car_${k}`); exprValues[`:car_${k}`] = v; }
                });
              }
              if (raw.event_type === "cruise" && raw.cabin_number && !m.cabinNumber) {
                setParts.push("#d.cabinNumber = :cab");
                exprValues[":cab"] = raw.cabin_number;
              }
              // A cruise's Guest Invoice fills in the fare, but a Shareholder
              // Onboard Credit email's "$100" is a credit, never the fare.
              const isCruiseFare = raw.event_type === "cruise" && !/on-?board credit|\bOBC\b/i.test(`${raw.title || ""} ${raw.source_email_subject || ""}`);
              if (["hotel", "short_term_rental", "flight"].includes(raw.event_type) || isCruiseFare) {
                if (raw.amount_due != null && raw.amount_due > 0 && !m.cost) {
                  setParts.push("#d.cost = :cost");
                  exprValues[":cost"] = `${raw.currency || "$"}${raw.amount_due}`;
                }
              }
              // Notes append also covers cruise follow-ups that aren't a cost
              // (e.g. Shareholder Onboard Credit confirmations) -- cost stays
              // hotel/short_term_rental-only above since "cost" means the stay
              // price there, not a credit applied to an existing cruise fare.
              if (raw.event_type === "flight" && !raw.is_update && raw.confirmation_number && !m.bookingRef) {
                setParts.push("#d.bookingRef = :bref");
                exprValues[":bref"] = raw.confirmation_number;
              }
              // Flights: only a second booking email's notes (seats, tickets,
              // fare) -- check-in emails' notes are boilerplate.
              const checkedIn = raw.event_type === "cruise" && isCheckedInEmail(raw);
              if ((raw.event_type === "hotel" || raw.event_type === "short_term_rental" || (raw.event_type === "cruise" && !checkedIn) ||
                   (raw.event_type === "flight" && !raw.is_update)) && raw.notes) {
                setParts.push("#d.notes = :notes");
                exprValues[":notes"] = m.notes ? `${m.notes}\n\n${raw.notes}` : raw.notes;
              }
              // A balance-due email for a booked cruise: add the reminder, or
              // move an open one if the deadline changed. A done one stays done.
              const payAction = paymentDueAction(raw, m.date, now.slice(0, 10));
              const prevPay = (m.actions || []).find(a => a.id === "act_payment_due");
              let acts = null;
              if (payAction && !prevPay?.done && prevPay?.text !== payAction.text) {
                acts = [...(m.actions || []).filter(a => a.id !== "act_payment_due"), payAction];
              }
              // A Shareholder On-Board Credit confirmation: the credit goes on
              // the cruise (shareholderObc, the request reminder ticked off) and
              // into Cash Flow's Travel Credits account, one line per booking on
              // the sail date -- the same entry the app writes when it's typed in.
              const obc = raw.event_type === "cruise" ? shareholderObcAmount(raw) : null;
              if (obc && String(m.shareholderObc || "") !== String(obc)) {
                const applied = new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
                setParts.push("#d.shareholderObc = :obc", "#d.shareholderObcDate = :obcd");
                exprValues[":obc"] = String(obc);
                exprValues[":obcd"] = applied;
                acts = (acts || m.actions || []).map(a => a.id === "act_auto_shareholder_obc" ? { ...a, done: true } : a);
                credit = { obc, applied };
              }
              const bObc = raw.event_type === "cruise" && !obc && !m.bookingObc ? bookingObcAmount(raw) : null;
              if (bObc) {
                setParts.push("#d.bookingObc = :bobc");
                exprValues[":bobc"] = String(bObc);
              }
              if (checkedIn && (acts || m.actions || []).some(a => a.id === "act_auto_checkin" && !a.done)) {
                acts = (acts || m.actions || []).map(a => a.id === "act_auto_checkin" ? { ...a, done: true } : a);
              }
              if (acts) {
                setParts.push("#d.actions = :acts");
                exprValues[":acts"] = acts;
              }
              return { setParts, fields: fieldsOf(setParts, exprValues) };
            };
            const { setParts } = plan(match);
            if (credit) await addTravelCredit(sub, match, credit.obc, credit.applied);
            if (setParts.length > 0) await R.mutate(sub, "EVENT", match.id, d => { const p = plan(d); return p.setParts.length ? { ...d, ...p.fields } : null; }, { by, via: "inbox" });
            await sendPending(new UpdateItemCommand({
              TableName: PENDING_TABLE,
              Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
              UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: match.id } },
            }));
            console.log(`${raw.event_type} update matched existing event ${match.id}${setParts.length ? ` (${setParts.length} field(s) updated)` : " (no new data)"}`);
            return { statusCode: 200, headers, body: JSON.stringify({ id: match.id, updated: true, fieldsUpdated: setParts.length }) };
          }
          console.log(`${raw.event_type} update found no matching existing reservation -- falling back to creating a new event`);
        } catch (err) {
          console.error("Reservation-update matching failed, falling back to normal approve:", err.message);
        }
      }

      // Movies / shows: the same title emailed twice (a "remind me" sent
      // again, or a theater ticket plus its reminder) folds into the one
      // already on file -- fill blanks only. A streaming show matches on
      // title alone; a theater movie (has an address) on title + date,
      // since seeing the same film twice is a real thing.
      const showTitle = raw.event_type === "movie" ? normalize(raw.movie_title || "") : "";
      if (showTitle) {
        try {
          const day = (raw.appointment_date || "").slice(0, 10);
          const match = (await queryEvents(sub)).find(e => e.type === "movie" && !e.watched &&
            normalize(e.movieTitle || "") === showTitle &&
            (!raw.address && !e.venueAddress ? true : (e.date || "") === day));
          if (match) {
            const fill = {
              date: day || null, callTime: raw.appointment_time, venueName: raw.vendor, venueAddress: raw.address,
              episodes: raw.episode_count, releaseCadence: raw.release_cadence,
              premiereEpisodes: raw.premiere_episodes, finaleDate: raw.finale_date, notes: raw.notes,
            };
            // Blanks only, of the record as it is when written.
            const blanks = m => Object.fromEntries(Object.entries(fill).filter(([k, v]) => !(v == null || v === "" || (m[k] != null && m[k] !== ""))));
            const setParts = Object.keys(blanks(match));
            if (setParts.length) await R.mutate(sub, "EVENT", match.id, d => { const f = blanks(d); return Object.keys(f).length ? { ...d, ...f } : null; }, { by, via: "inbox" });
            await sendPending(new UpdateItemCommand({
              TableName: PENDING_TABLE,
              Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
              UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: match.id } },
            }));
            console.log(`movie matched existing event ${match.id} (${setParts.length} field(s) filled)`);
            return { statusCode: 200, headers, body: JSON.stringify({ id: match.id, updated: true, fieldsUpdated: setParts.length }) };
          }
        } catch (err) {
          console.error("Movie matching failed, falling back to normal approve:", err.message);
        }
      }

      // Calls / appointments: a reminder ("A reminder about your upcoming
      // phone meeting") for one already on file folds into it -- same day,
      // same person or practice (includes-either-way), fill blanks only.
      const callName = raw.event_type === "call" && raw.category !== "Lab Work" ? (raw.with_whom || raw.vendor || "").trim().toLowerCase() : "";
      const callDay = (raw.appointment_date || "").slice(0, 10);
      if (callName && callDay) {
        try {
          const match = (await queryEvents(sub)).find(e => {
            if (e.type !== "call" || e.date !== callDay) return false;
            const names = [e.withWhom, e.venueName].filter(Boolean).map(n => n.trim().toLowerCase());
            const rawNames = [raw.with_whom, raw.vendor].filter(Boolean).map(n => n.trim().toLowerCase());
            return names.some(n => rawNames.some(r => n.includes(r) || r.includes(n)));
          });
          if (match) {
            const fill = { callTime: raw.appointment_time, withWhom: raw.with_whom, venueName: raw.vendor, venueAddress: raw.address, category: raw.category, notes: raw.notes };
            // Blanks only, of the record as it is when written.
            const blanks = m => Object.fromEntries(Object.entries(fill).filter(([k, v]) => !(v == null || v === "" || (m[k] != null && m[k] !== ""))));
            const setParts = Object.keys(blanks(match));
            if (setParts.length) await R.mutate(sub, "EVENT", match.id, d => { const f = blanks(d); return Object.keys(f).length ? { ...d, ...f } : null; }, { by, via: "inbox" });
            await sendPending(new UpdateItemCommand({
              TableName: PENDING_TABLE,
              Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
              UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: match.id } },
            }));
            console.log(`call matched existing event ${match.id} (${setParts.length} field(s) filled)`);
            return { statusCode: 200, headers, body: JSON.stringify({ id: match.id, updated: true, fieldsUpdated: setParts.length }) };
          }
        } catch (err) {
          console.error("Call matching failed, falling back to normal approve:", err.message);
        }
      }

      // Lab results: no is_update flag applies here (a lab report isn't "an
      // update to an existing booking", it's just data that might already
      // be on file -- the same email forwarded twice, or the same draw
      // already logged manually/via bulk import). Match on exact date
      // instead -- a real draw happens on one specific day, so a second
      // "Lab Work" event dated the same day is almost certainly the same
      // draw, not a coincidence. Merge incoming results into the existing
      // event's outcomes[] by label (update a value that changed, append a
      // label that's new, leave an identical one alone) rather than
      // creating a duplicate event.
      if (raw.event_type === "call" && raw.category === "Lab Work" && Array.isArray(raw.lab_results) && raw.lab_results.length) {
        try {
          const existingEvents = await queryEvents(sub);
          const rawDate = raw.appointment_date || null;
          const match = rawDate ? existingEvents.find(e => e.type === "call" && e.category === "Lab Work" && e.date === rawDate) : null;

          if (match) {
            // Merged into the record as it is when written.
            let added = 0, updated = 0;
            const merge = m => {
            const existingOutcomes = Array.isArray(m.outcomes) ? [...m.outcomes] : [];
            added = 0; updated = 0;
            for (const r of raw.lab_results) {
              if (!r.label) continue;
              const value = r.value ?? null;
              const idx = existingOutcomes.findIndex(o => (o.label || "").trim().toLowerCase() === String(r.label).trim().toLowerCase());
              if (idx === -1) {
                existingOutcomes.push({ id: "out_" + Math.random().toString(36).slice(2, 8), label: r.label, value, range: r.range || "", evaluation: "" });
                added++;
              } else if (existingOutcomes[idx].value !== value) {
                existingOutcomes[idx] = { ...existingOutcomes[idx], value, range: r.range || existingOutcomes[idx].range };
                updated++;
              }
            }
            return added || updated ? { ...m, outcomes: existingOutcomes } : null;
            };
            await R.mutate(sub, "EVENT", match.id, merge, { by, via: "inbox" });
            await sendPending(new UpdateItemCommand({
              TableName: PENDING_TABLE,
              Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
              UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: match.id } },
            }));
            console.log(`Lab results matched existing event ${match.id} (${added} added, ${updated} updated, ${raw.lab_results.length - added - updated} unchanged)`);
            return { statusCode: 200, headers, body: JSON.stringify({ id: match.id, updated: true, labsAdded: added, labsUpdated: updated }) };
          }
          console.log("Lab results: no existing event on this date -- creating new");
        } catch (err) {
          console.error("Lab-result matching failed, falling back to normal approve:", err.message);
        }
      }

      // Medicare Summary Notices / EOBs arrive on a predictable monthly-ish
      // cadence and the same statement can land twice (a second "reminder"
      // copy of the same email, or a manual re-forward) -- match on the
      // same docType + same statement date + same holder (when resolvable),
      // and merge incoming procedures into the existing document's
      // procedures[] by (date+provider+procedure) rather than creating a
      // duplicate Document for the same statement. A genuinely different
      // month's statement carries its own date and so never matches here --
      // this is deliberately per-statement, not one giant lifetime record,
      // so "lots of MSNs over time" stays N documents, each independently
      // editable/deletable, not one record that keeps growing forever.
      if (raw.event_type === "identity_document" && raw.doc_type === "Medicare Summary Notice / EOB" && Array.isArray(raw.procedures) && raw.procedures.length) {
        try {
          const existingEvents = await queryEvents(sub);
          const rawDate = raw.statement_date || raw.procedures.find(p => p.date)?.date || null;
          const matchedTravelerId = raw.holder_name ? await matchTravelerByName(sub, raw.holder_name) : null;
          const match = rawDate ? existingEvents.find(e =>
            e.type === "document" && e.docType === "Medicare Summary Notice / EOB" && e.date === rawDate &&
            (matchedTravelerId ? e.travelerId === matchedTravelerId : true)
          ) : null;

          if (match) {
            // Merged into the record as it is when written.
            let added = 0;
            const merge = m => {
            const existingProcs = Array.isArray(m.procedures) ? [...m.procedures] : [];
            added = 0;
            for (const p of raw.procedures) {
              const dup = existingProcs.some(ep =>
                (ep.date || null) === (p.date || null) &&
                (ep.provider || "").trim().toLowerCase() === (p.provider || "").trim().toLowerCase() &&
                (ep.procedure || "").trim().toLowerCase() === (p.procedure || "").trim().toLowerCase()
              );
              if (!dup) {
                existingProcs.push({
                  id: "proc_" + Math.random().toString(36).slice(2, 8),
                  date: p.date || null, provider: p.provider || null, procedure: p.procedure || null,
                  billed: p.billed ?? null, approved: p.approved ?? null, paid: p.paid ?? null,
                  patientResponsibility: p.patient_responsibility ?? null,
                });
                added++;
              }
            }
            return added ? { ...m, procedures: existingProcs } : null;
            };
            await R.mutate(sub, "EVENT", match.id, merge, { by, via: "inbox" });
            await sendPending(new UpdateItemCommand({
              TableName: PENDING_TABLE,
              Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
              UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: match.id } },
            }));
            console.log(`MSN/EOB matched existing document ${match.id} (${added} procedure(s) added, ${raw.procedures.length - added} already present)`);
            return { statusCode: 200, headers, body: JSON.stringify({ id: match.id, updated: true, proceduresAdded: added }) };
          }
          console.log("MSN/EOB: no existing document for this statement date -- creating new");
        } catch (err) {
          console.error("MSN/EOB matching failed, falling back to normal approve:", err.message);
        }
      }

      let mappedEvent;
      try {
        // Ask LifeDeck's to-dos arrive already in LifeDeck's shape.
        mappedEvent = raw.lifedeck_event ? { ...raw.lifedeck_event, id: eventId } : await bedrockMapToEvent(raw, eventId, { ref: id });
        console.log(`Mapped: type=${mappedEvent.type} date=${mappedEvent.date} ship=${mappedEvent.ship||"—"}`);
        // The mapper has dropped pickupTime before (Uber reservation, 12:50
        // pickup in the body) -- the extraction's departure_time is the
        // pickup, so backfill it deterministically.
        if (mappedEvent.type === "car_rental" && !mappedEvent.pickupTime && /T\d\d:\d\d/.test(raw.departure_time || "")) {
          mappedEvent.pickupTime = raw.departure_time.slice(11, 16);
        }
      } catch (err) {
        console.error("Bedrock mapping failed, fallback:", err.message);
        mappedEvent = {
          id: eventId, type: mapEventType(raw.event_type), _saved: true, _source: "agent_ingest",
          date: raw.due_date || raw.statement_date || raw.sail_date || raw.start_date || raw.departure_time?.slice(0,10) || raw.check_in || raw.appointment_date || raw.coverage_start || raw.procedures?.find(p => p.date)?.date || null,
          confirmation: raw.event_type === "insurance" ? (raw.policy_number || raw.confirmation_number || null) : raw.event_type === "loyalty_statement" ? (raw.account_number || null) : (raw.confirmation_number || null),
          provider: raw.event_type === "insurance" ? (raw.vendor || null) : null,
          policyCategory: raw.event_type === "insurance" ? "Travel Insurance" : null,
          coverageEnd: raw.event_type === "insurance" ? (raw.coverage_end || null) : null,
          venueName: raw.event_type === "car_rental" ? (raw.address || raw.vendor || null) : raw.event_type === "loyalty_statement" ? (raw.program_name || null) : raw.event_type === "identity_document" ? (raw.holder_name || raw.title) : (raw.embarkation_terminal || raw.ship_name || raw.hotel_name || raw.vendor || raw.title),
          venueAddress: raw.embarkation_address || raw.address || null,
          pickupTime: raw.event_type === "car_rental" ? (raw.departure_time?.slice(11,16) || null) : null,
          agency: raw.event_type === "car_rental" ? (raw.vendor || null) : null,
          rentalNumber: raw.event_type === "car_rental" ? (raw.confirmation_number || raw.booking_ref || null) : null,
          hostName: raw.host_name || null,
          debarkationTerminal: raw.debarkation_terminal || null,
          debarkationAddress: raw.debarkation_address || null,
          bookingRef: raw.booking_ref || raw.confirmation_number,
          cabinNumber: raw.cabin_number || null,
          returnDate: raw.return_date || raw.end_date || null,
          fromCity: raw.embarkation_port || null,
          toCity: raw.debarkation_port || null,
          returnCity: raw.debarkation_port || null,
          layoverCity: raw.layover_city || null,
          ship: raw.ship_name || null,
          portDepartureTime: raw.event_type === "cruise" ? (raw.port_departure_time || null) : null,
          cruiseLine: raw.cruise_line || null,
          bookingObc: raw.event_type === "cruise" ? (bookingObcAmount(raw) ? String(bookingObcAmount(raw)) : null) : null,
          docType: raw.event_type === "utility_bill" ? "Invoice" : raw.event_type === "identity_document" ? (raw.doc_type || "Other ID") : null,
          issuedBy: raw.event_type === "identity_document" ? (raw.issued_by || null) : null,
          checkOutDate: raw.event_type === "identity_document" ? (raw.expiration_date || null) : null,
          visaCountry: raw.event_type === "identity_document" ? (raw.issuing_country || null) : null,
          cost: raw.amount_due ? `${raw.currency || "$"}${raw.amount_due}` : null,
          paymentUrl: raw.payment_url || null,
          callTime: raw.appointment_time || null,
          withWhom: raw.with_whom || null,
          category: raw.category || null,
          notes: raw.event_type === "car_rental" ? (raw.category || null) : raw.event_type === "insurance" || raw.event_type === "call" ? (raw.notes || null) : raw.event_type === "loyalty_statement" && raw.balance != null ? (`${raw.balance} miles/points as of ${raw.statement_date || "unknown date"}${raw.expiration_date ? `, expiring ${raw.expiration_date}` : ""}`) : null,
          isPhysical: raw.is_physical ?? true,
          movieTitle: raw.movie_title || null,
          episodes: raw.episode_count || null,
          releaseCadence: raw.release_cadence || null,
          premiereEpisodes: raw.premiere_episodes || null,
          finaleDate: raw.finale_date || null,
          outcomes: Array.isArray(raw.lab_results) ? raw.lab_results.map(r => ({
            id: "out_" + Math.random().toString(36).slice(2, 8),
            label: r.label || "", value: r.value ?? null, range: r.range || "", evaluation: "",
          })) : null,
          procedures: Array.isArray(raw.procedures) ? raw.procedures.map(p => ({
            id: "proc_" + Math.random().toString(36).slice(2, 8),
            date: p.date || null, provider: p.provider || null, procedure: p.procedure || null,
            billed: p.billed ?? null, approved: p.approved ?? null, paid: p.paid ?? null,
            patientResponsibility: p.patient_responsibility ?? null,
          })) : null,
        };
      }

      // A real utility bill always has a dollar amount -- "utility_bill"
      // with no amount_due is the extraction forcing something that isn't a
      // bill at all into the closest category it had available (real case:
      // a UOCAVA absentee-ballot deadline from a town clerk, "Town of X" +
      // a due date matching the same shape a property-tax bill would,
      // routed toward Cash Flow with an "Add to Utility" action that makes
      // no sense for a $0 civic deadline). Recategorize to the generic
      // task Event instead -- same archetype as the Bedrock-EOL reminder
      // (see the Life Event Schema's Event/task finding), shown on the
      // Timeline by its due date rather than filed as a bill.
      if (raw.event_type === "utility_bill" && raw.amount_due == null) {
        mappedEvent = {
          type: "task",
          date: raw.due_date || raw.statement_date || null,
          venueName: raw.title || raw.vendor || "Reminder",
          withWhom: raw.with_whom || null,
          notes: raw.notes || null,
        };
      }

      // A loyalty email for a program with no account yet becomes that
      // account on Loyalty -- the mapper made it a "Membership Card"
      // document, which only shows under Documents.
      if (raw.event_type === "loyalty_statement" && raw.account_number && !loyaltyPick(raw, await queryEvents(sub))) {
        mappedEvent = {
          type: "loyalty_account",
          provider: loyaltyProvider(raw),
          loyaltyType: loyaltyKind(raw),
          accountNumber: String(raw.account_number).trim(),
          ...(raw.balance != null ? { balanceHistory: [{
            id: "bal_" + Math.random().toString(36).slice(2, 9),
            date: raw.statement_date || new Date().toISOString().slice(0, 10),
            balance: statementBalance(raw), expirationDate: raw.expiration_date || null, note: null, source: "agent_ingest",
          }] } : {}),
        };
      }

      mappedEvent.id = eventId;
      mappedEvent._saved = true;
      mappedEvent._source = raw.lifedeck_event?._source || "agent_ingest";
      if (mappedEvent.type === "flight" && !mappedEvent.venueName) {
        mappedEvent.venueName = await estimateDepartureTerminal(mappedEvent.airline || raw.vendor, mappedEvent.fromCity, mappedEvent.flightNumber)
          .catch(err => { console.warn("Terminal estimate failed:", err.message); return null; }) || undefined;
      }

      const travelRulesForMatch = await loadTravelRules(sub);
      // Most booking emails are yours and never print a passenger name the
      // extractor can use -- an "owner" travel booking with no names gets
      // the "This is me" traveler from Settings instead of nobody.
      let travelerNames = raw.traveler_names || [];
      if (!travelerNames.length && (raw.persona || "owner") === "owner" && OWNER_TRAVEL_TYPES.includes(mappedEvent.type)) {
        const me = await selfTravelerName(sub).catch(err => { console.warn("Self traveler lookup failed:", err.message); return null; });
        if (me) travelerNames = [me];
      }
      const travelerPassports = await matchTravelers(sub, travelerNames, eventDestinationString(mappedEvent), travelRulesForMatch);
      if (travelerPassports.length > 0) {
        mappedEvent.travelerPassports = travelerPassports;
        console.log(`Attached ${travelerPassports.length} traveler(s)`);
      }

      if (raw.event_type === "identity_document" && raw.holder_name) {
        const matchedTravelerId = await matchTravelerByName(sub, raw.holder_name);
        if (matchedTravelerId) {
          mappedEvent.travelerId = matchedTravelerId;
          console.log(`Matched identity document to traveler ${matchedTravelerId} by name "${raw.holder_name}"`);
        } else {
          console.log(`No traveler match for identity document holder "${raw.holder_name}" -- leaving unassigned for manual review`);
        }
      }

      mappedEvent.yearColor = await resolveYearColor(sub, mappedEvent.date);

      try {
        const [travelersForActions, existingEvents] = await Promise.all([
          loadTravelersWithPassports(sub),
          queryEvents(sub),
        ]);
        const existingActionIds = new Set((mappedEvent.actions || []).map(a => a.id));
        const autoActions = autoSuggestActions(mappedEvent, travelersForActions, existingEvents, travelRulesForMatch)
          .filter(a => !existingActionIds.has(a.id));
        const payAction = paymentDueAction(raw, mappedEvent.date, now.slice(0, 10));
        if (payAction && !existingActionIds.has(payAction.id)) autoActions.push(payAction);
        if (autoActions.length) mappedEvent.actions = [...(mappedEvent.actions || []), ...autoActions];
      } catch (err) {
        console.error("Auto-action suggestion failed:", err.message);
      }

      // Attach the source PDF (uploaded to S3 by the ingest Lambda, see
      // ingest.js) as a viewable image on the promoted event, so approving
      // a scanned confirmation/policy doesn't leave the document orphaned
      // with no way to view it again.
      if (raw.source_pdf_s3_key && IMAGES_BUCKET) {
        try {
          const downloadUrl = await getSignedUrl(
            s3,
            new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: raw.source_pdf_s3_key }),
            { expiresIn: 604800 } // 7 days -- refreshed the same way as any other image (see index.js's /images/refresh-url)
          );
          mappedEvent.images = [
            ...(mappedEvent.images || []),
            { id: "img_" + Math.random().toString(36).slice(2, 9), label: "Source Document", s3Key: raw.source_pdf_s3_key, downloadUrl, isPdf: true },
          ];
        } catch (err) {
          console.error("Failed to attach source PDF:", err.message);
        }
      }

      // Same idea, for a QR code found on the source PDF/image (already a
      // freshly regenerated clean PNG, not a crop -- see email_parser's
      // _extract_qr_code) -- attached as its OWN image, separate from the
      // full source document, labeled distinctly so the client can offer
      // a dedicated one-tap QR button instead of routing through the
      // full gallery to find it.
      if (raw.source_qr_s3_key && IMAGES_BUCKET) {
        try {
          const qrDownloadUrl = await getSignedUrl(
            s3,
            new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: raw.source_qr_s3_key }),
            { expiresIn: 604800 }
          );
          mappedEvent.images = [
            ...(mappedEvent.images || []),
            { id: "img_" + Math.random().toString(36).slice(2, 9), label: "QR Code", s3Key: raw.source_qr_s3_key, downloadUrl: qrDownloadUrl, isPdf: false },
          ];
        } catch (err) {
          console.error("Failed to attach QR code:", err.message);
        }
      }

      // Draft cruises ("Draft: <plan>" emails -- personal-ai-agent's
      // extract_draft_cruises): being considered, not booked. The app keeps
      // drafts out of points, costs, the calendar feed and reminders, and
      // only puts them on the Timeline when their plan is switched on.
      if (raw.is_draft && mappedEvent.type === "cruise") {
        mappedEvent.draft = true;
        mappedEvent.draftPlan = raw.draft_plan || "Unsorted drafts";
        if (raw.cruise_ports?.length) mappedEvent.itineraryPorts = raw.cruise_ports;
        if (raw.amount_due != null) mappedEvent.cost = `${raw.currency || "$"}${Number(raw.amount_due).toLocaleString("en-US")} pp (advertised)`;
      }

      // Booking a draft: the real confirmation for the same ship sailing
      // within 3 days of a draft becomes that draft (booked now) instead of
      // a second cruise next to it -- same idea as the flight matching above.
      let savedId = eventId;
      if (!raw.is_draft && mappedEvent.type === "cruise" && mappedEvent.ship && mappedEvent.date) {
        try {
          const draft = (await queryEvents(sub)).find(e => e.type === "cruise" && e.draft && e.ship && e.date &&
            normalize(e.ship) === normalize(mappedEvent.ship) &&
            Math.abs(new Date(e.date) - new Date(mappedEvent.date)) <= 3 * 86400000);
          if (draft) {
            const booked = { ...draft };
            for (const [k, v] of Object.entries(mappedEvent)) {
              if (v !== null && v !== undefined && v !== "") booked[k] = v;
            }
            if (!mappedEvent.cost && /\(advertised\)$/.test(booked.cost || "")) delete booked.cost;
            booked.notes = [mappedEvent.notes, draft.notes && `From draft: ${draft.notes}`].filter(Boolean).join("\n\n") || null;
            booked.id = draft.id;
            delete booked.draft;
            delete booked.draftPlan;
            mappedEvent = booked;
            savedId = draft.id;
            console.log(`Cruise booking ${raw.booking_ref || raw.confirmation_number || ""} promoted draft ${draft.id}`);
          }
        } catch (err) {
          console.error("Draft matching failed, creating a new cruise:", err.message);
        }
      }

      // A new record, idempotent per Inbox item; a promoted draft is the
      // draft updated from the version read when it was matched.
      const stored = JSON.parse(JSON.stringify(mappedEvent));
      if (savedId === eventId) await R.create(sub, "EVENT", savedId, stored, { idem: `inbox:${id}`, by, via: "inbox" });
      else await R.mutate(sub, "EVENT", savedId, d => d.draft ? stored : null, { by, via: "inbox" });

      await sendPending(new UpdateItemCommand({
        TableName: PENDING_TABLE,
        Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
        UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
        ExpressionAttributeNames:  { "#s": "status" },
        ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: savedId } },
      }));

      // A priced transport booking also files its cost to the Travel Bookings
      // account -- the inbox card is gone after Approve, so there's no
      // second chance to "Add to Utility". Skipped only when this same
      // booking was already filed (same booking ref, or with no ref the same
      // vendor, amount and day) -- two real $56 bus tickets days apart are
      // two bills, so no amount-only matching here.
      const TRANSPORT_COST = ["flight", "train", "ferry", "bus", "car_rental"];
      if (TRANSPORT_COST.includes(mappedEvent.type) && parseFloat(raw.amount_due) > 0 && !raw.is_draft && !raw.is_cancellation) {
        try {
          let acct = null, startKey;
          do {
            const page = await dynamo.send(new QueryCommand({
              TableName: MAIN_TABLE,
              KeyConditionExpression: "PK = :pk AND begins_with(SK, :prefix)",
              FilterExpression: "#d.#t = :ua AND #d.utilityType = :tr",
              ExpressionAttributeNames: { "#d": "data", "#t": "type" },
              ExpressionAttributeValues: { ":pk": { S: `USER#${sub}` }, ":prefix": { S: "EVENT#" }, ":ua": { S: "utility_account" }, ":tr": { S: "transportation" } },
              ExclusiveStartKey: startKey,
            }));
            if (page.Items?.length) acct = unmarshalDeep({ M: page.Items[0].data.M });
            startKey = page.LastEvaluatedKey;
          } while (!acct && startKey);
          const ref = raw.confirmation_number || raw.booking_ref || null;
          const vend = raw.vendor || mappedEvent.airline || mappedEvent.operator || mappedEvent.agency || null;
          const already = acct && (acct.billHistory || []).some(b => ref ? b.bookingRef === ref
            : b.vendor === vend && Math.abs((b.totalAmount || 0) - parseFloat(raw.amount_due)) < 0.01 && b.statementDate === now.slice(0, 10));
          if (acct && !already) {
            // A past trip (backfilled history) is filed on its travel date,
            // not today -- otherwise last year's flights all land in this month.
            const tripDate = /^\d{4}-\d{2}-\d{2}/.test(mappedEvent.date || "") ? mappedEvent.date.slice(0, 10) : null;
            const statementDate = tripDate && tripDate < now.slice(0, 10) ? tripDate : now.slice(0, 10);
            const [py, pm] = statementDate.split("-").map(Number);
            const bill = {
              id: "bill_" + Math.random().toString(36).slice(2, 9),
              statementDate,
              periodStart: `${statementDate.slice(0, 7)}-01`,
              periodEnd: `${statementDate.slice(0, 7)}-${String(new Date(py, pm, 0).getDate()).padStart(2, "0")}`,
              totalAmount: parseFloat(raw.amount_due),
              accountNumber: transportMode(mappedEvent.type, raw.vendor || mappedEvent.agency),
              vendor: raw.vendor || mappedEvent.airline || mappedEvent.operator || mappedEvent.agency || null,
              bookingRef: raw.confirmation_number || raw.booking_ref || null,
              usageAmount: null, usageUnit: null, rateComponents: [],
              sourceImageKey: null, sourceImageUrl: null, dueDate: null, paymentUrl: null,
            };
            await convertBillToUsd(bill, raw.currency);
            bill.sourceItemId = id;
            // Recomputed on the account as it is when written: never twice.
            const filed = h => (h || []).some(b => b.id === bill.id || b.sourceItemId === id || (ref ? b.bookingRef === ref
              : b.vendor === vend && Math.abs((b.totalAmount || 0) - parseFloat(raw.amount_due)) < 0.01 && b.statementDate === now.slice(0, 10)));
            await R.mutate(sub, "EVENT", acct.id, d => filed(d.billHistory) ? null : { ...d, billHistory: [...(d.billHistory || []), bill] }, { by, via: "inbox" });
            console.log(`Filed ${bill.accountNumber} $${bill.totalAmount} to Travel Bookings ${acct.id}`);
          }
        } catch (err) {
          console.error("Filing transport cost failed (event still approved):", err.message);
        }
      }

      return { statusCode: 200, headers, body: JSON.stringify({ message: "Approved", event_id: savedId, promotedDraft: savedId !== eventId }) };
    }

    // Utility bills only — routes straight into an existing or brand-new
    // utility_account's billHistory instead of the generic approve path's
    // standalone document/Invoice event, which the Utilities tab never
    // reads from. No Bedrock mapping call needed here (unlike approve) --
    // personal-ai-agent's utility_bill extraction (vendor/amount_due/
    // due_date/payment_url) already lines up directly with a bill entry's
    // fields, nothing to interpret.
    // Body: { utilityAccountId } to append to an existing account, OR
    // { utilityType, provider } to create a new one first.
    if (method === "POST" && path.endsWith("/approve-to-ledger")) {
      const id = extractId(path);
      const item = id && await findPending(id);
      if (!item) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
      const pending = unmarshal(item);
      const raw = JSON.parse(pending.raw_json || "{}");
      const alert = cardAlert(raw, pending) || cardCredit(raw, pending);
      if (!alert) return { statusCode: 400, headers, body: JSON.stringify({ error: "Not a card purchase or credit alert" }) };
      const tx = { card: alert.card, holder: alert.card, date: alert.date, desc: alert.desc, amount: alert.amount, statement: "alert" };
      const added = await addToCardLedger(sub, tx);
      const now = new Date().toISOString();
      // The other alert for this purchase already added it: nothing changed,
      // so an automatic run files it as reviewed instead of asking.
      const auto = event[AUTO] && (added ? event[AUTO]
        : { ...event[AUTO], summary: `🔁 $${alert.amount.toFixed(2)} at ${alert.desc} — already in card spending from the other alert` });
      await recordApproval(id, added ? [{ ledger: tx }] : [], auto, null);
      await sendPending(new UpdateItemCommand({
        TableName: PENDING_TABLE, Key: { PK: item.PK, SK: item.SK },
        UpdateExpression: `SET #s = :approved, approved_at = :now, promoted_id = :pid${!added && auto ? ", reviewed_at = :now" : ""}`,
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: "card-ledger" } },
      }));
      return { statusCode: 200, headers, body: JSON.stringify({ message: added ? "Added to card ledger" : "Already in card ledger", tx }) };
    }

    if (method === "POST" && path.endsWith("/approve-to-utility")) {
      const id = extractId(path);
      if (!id) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing id" }) };

      const reqBody = JSON.parse(event.body || "{}");

      const result = await scanAll({
        TableName: PENDING_TABLE,
        FilterExpression: "id = :id",
        ExpressionAttributeValues: { ":id": { S: id } },
      });
      if (!result.Items?.length) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };

      const pending = unmarshal(result.Items[0]);
      const raw     = JSON.parse(pending.raw_json || "{}");

      // A prepaid account's replenishment settings, as you confirmed them
      // from a notice (prepaid.js): recorded on the account (its earlier
      // settings kept in its history, the email named as the source), never
      // a bill. Your decision is journaled with this command; the email
      // stays with the Inbox item and the archive.
      if (reqBody.replenish) {
        const settings = prepaid.cleanSettings(reqBody.replenish);
        if (!Object.keys(settings).length) return { statusCode: 400, headers, body: JSON.stringify({ error: "No settings to record" }) };
        const now = new Date().toISOString();
        const source = { itemId: id, from: raw.source_email_from || null, subject: raw.source_email_subject || null, receivedAt: pending.created_at || null, confirmedAt: now };
        let accountId = reqBody.utilityAccountId;
        if (accountId) {
          const out = await R.mutate(sub, "EVENT", accountId, d => d.type === "utility_account" ? prepaid.applySettings(d, settings, source) : null, { by, via: "inbox" })
            .catch(e => { if (e.status === 410) return { missing: true }; throw e; });
          if (out.missing || (!out.changed && out.data?.type !== "utility_account")) return { statusCode: 404, headers, body: JSON.stringify({ error: "Utility account not found" }) };
        } else {
          if (!reqBody.provider) return { statusCode: 400, headers, body: JSON.stringify({ error: "utilityAccountId or provider is required" }) };
          accountId = "e_" + Math.random().toString(36).slice(2, 9);
          await R.create(sub, "EVENT", accountId, prepaid.applySettings({ id: accountId, type: "utility_account", utilityType: reqBody.utilityType || "other", provider: String(reqBody.provider).slice(0, 80),
            accountNumber: "", venueAddress: "", billHistory: [], _saved: true, _source: "agent_ingest" }, settings, source), { idem: `inbox:${id}:prepaid`, by, via: "inbox" });
        }
        await sendPending(new UpdateItemCommand({
          TableName: PENDING_TABLE, Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
          UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid", ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: accountId } },
        }));
        return { statusCode: 200, headers, body: JSON.stringify({ message: "Replenishment settings recorded", utility_account_id: accountId, settings: true }) };
      }
      // Toll activity kept on a prepaid account as the evidence of what its
      // balance paid for (never a bill; once per email).
      if (reqBody.prepaidActivity && reqBody.utilityAccountId) {
        const a = reqBody.prepaidActivity, now = new Date().toISOString();
        const entry = { id: `act_${id}`, sourceItemId: id, date: /^\d{4}-\d{2}-\d{2}$/.test(a.date || "") ? a.date : now.slice(0, 10),
          amount: Number.isFinite(Number(a.amount)) && a.amount != null ? Number(a.amount) : null, from: raw.source_email_from || null, subject: raw.source_email_subject || null, keptAt: now };
        const out = await R.mutate(sub, "EVENT", reqBody.utilityAccountId, d => d.type !== "utility_account" || (d.prepaidActivity || []).some(x => x.sourceItemId === id) ? null
          : { ...d, prepaidActivity: [...(d.prepaidActivity || []), entry] }, { by, via: "inbox" }).catch(e => { if (e.status === 410) return { missing: true }; throw e; });
        if (out.missing || out.data?.type !== "utility_account") return { statusCode: 404, headers, body: JSON.stringify({ error: "Utility account not found" }) };
        await sendPending(new UpdateItemCommand({
          TableName: PENDING_TABLE, Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
          UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid", ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: reqBody.utilityAccountId } },
        }));
        return { statusCode: 200, headers, body: JSON.stringify({ message: "Activity kept on the account", utility_account_id: reqBody.utilityAccountId, activity: true }) };
      }
      // A top-up of a prepaid balance: the amount and day the plan read from
      // the email; filed as prepaid funding (the card named, so reconcile.js
      // can link the card's charge to it and it's counted once).
      if (reqBody.prepaidFunding && parseFloat(reqBody.amount) > 0) {
        raw.amount_due = parseFloat(reqBody.amount);
        raw.period_start = raw.period_end = raw.due_date = null;
        if (/^\d{4}-\d{2}-\d{2}$/.test(reqBody.statementDate || "")) raw.statement_date = reqBody.statementDate;
      }
      // Originally gated on event_type === "utility_bill" -- too narrow:
      // a one-off store receipt (e.g. a Home Depot purchase for property
      // maintenance) has a real amount_due but the classifier correctly
      // doesn't call it a recurring "utility_bill". Any pending item with
      // an actual dollar amount is a legitimate expense to track this way,
      // regardless of what event_type the classifier guessed -- the
      // frontend already only shows this picker's button when amount_due
      // is present (see PendingApprovals.jsx), this is just the matching
      // server-side check instead of trusting the client's event_type.
      // An amount-less deposit alert files at the income's usual deposit
      // (usualDepositPick), which the plan passes as amount + statementDate.
      const planned = raw.amount_due == null && parseFloat(reqBody.amount) > 0 ? parseFloat(reqBody.amount) : null;
      if (raw.amount_due == null && planned == null) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "No amount on this item to add as a bill" }) };
      }
      let delivery = false;
      if (planned != null) {
        raw.amount_due = planned;
        if (/^\d{4}-\d{2}-\d{2}$/.test(reqBody.statementDate || "")) raw.statement_date = reqBody.statementDate;
        // A delivery's period runs from the one before it (heating fuel).
        if (raw.statement_date && /^\d{4}-\d{2}-\d{2}$/.test(reqBody.periodStart || "") && reqBody.periodStart < raw.statement_date) {
          raw.period_start = reqBody.periodStart; raw.period_end = raw.statement_date; raw.due_date = null; delivery = true;
        }
      }

      // A store return (storeReturnPick) files the day it's approved: its
      // due_date is the drop-off deadline, not a bill date.
      if (reqBody.storeReturn) raw.due_date = null;

      const now = new Date().toISOString();
      // period_end (the bill's actual service-period close) is a far
      // better anchor than due_date (the payment deadline, often weeks
      // later) whenever personal-ai-agent found one -- using due_date here
      // used to both misfile which month's chart bar a bill's usage landed
      // in, AND break the duplicate-merge check below when the same real
      // bill got re-submitted from a second, fuller source (e.g. a PDF
      // after an initial dollar-only email): the due_date on each could
      // differ, or one email just never states a due_date at all, while
      // period_end for the same real bill is identical every time.
      // A past trip's booking (backfilled history) has no period/due date --
      // file it on its travel date, not today.
      const tripDay = (raw.sail_date || raw.check_in || raw.start_date || raw.departure_time || raw.coverage_start || "").slice(0, 10);
      const pastTrip = /^\d{4}-\d{2}-\d{2}$/.test(tripDay) && tripDay < now.slice(0, 10) ? tripDay : null;
      // An upcoming trip's invoice ("final payment of $X by <date>") is the
      // balance still owed, not money spent -- file only what's been paid
      // so far (the deposit), today. The final-payment email files the rest.
      const futureTrip = /^\d{4}-\d{2}-\d{2}$/.test(tripDay) && tripDay >= now.slice(0, 10);
      let depositOnly = null;
      if (futureTrip && raw.due_date && raw.due_date > now.slice(0, 10)) {
        const paidText = `${raw.notes || ""} ${raw.email_body_preview || ""}`;
        const m = paidText.match(/amount paid(?: to date)?[:\s]*(?:USD\s*)?[$€£]?\s*([\d,]+(?:\.\d+)?)/i);
        const paid = raw.amount_paid != null ? parseFloat(raw.amount_paid) : m ? parseFloat(m[1].replace(/,/g, "")) : 0;
        if (!(paid > 0)) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: `Nothing paid yet -- the ${raw.currency || "$"}${raw.amount_due} balance isn't due until ${raw.due_date}. File it when the paid-in-full email arrives.` }) };
        }
        depositOnly = { paid, balance: raw.amount_due, dueDate: raw.due_date };
      }
      // A premium for a year (or half) is paid when the term starts, not at
      // its end: a Dec 2026–Dec 2027 home policy is a Dec 2026 bill.
      // (Not a delivery: months since the last fill-up is still one bill, on the delivery day.)
      const longTerm = !delivery && raw.period_start && raw.period_end && (Date.parse(raw.period_end) - Date.parse(raw.period_start)) > 62 * 86400000;
      const statementDate = depositOnly ? now.slice(0, 10) : (longTerm && !raw.due_date ? raw.period_start : raw.period_end) || raw.due_date || pastTrip || ((planned != null || reqBody.prepaidFunding) && raw.statement_date) || now.slice(0, 10);
      // Real billing period from extraction, when personal-ai-agent found
      // one -- falls back to the full calendar month of statementDate
      // (the client's AddBillDrawer does the same for a manual upload
      // with no period entered) only when it didn't.
      let periodStart, periodEnd;
      if (raw.period_start && raw.period_end) {
        periodStart = raw.period_start; periodEnd = raw.period_end;
      } else {
        const periodDate = new Date(statementDate + "T12:00:00");
        const py = periodDate.getFullYear(), pm = periodDate.getMonth();
        const pad = n => String(n).padStart(2, "0");
        const lastDay = new Date(py, pm + 1, 0).getDate();
        periodStart = `${py}-${pad(pm + 1)}-01`; periodEnd = `${py}-${pad(pm + 1)}-${pad(lastDay)}`;
      }
      const bill = {
        id: "bill_" + Math.random().toString(36).slice(2, 9),
        statementDate,
        periodStart, periodEnd,
        totalAmount: depositOnly ? depositOnly.paid : raw.amount_due != null ? parseFloat(raw.amount_due) : 0,
        ...(depositOnly && { notes: `Deposit. Balance ${raw.currency || "$"}${depositOnly.balance} due ${depositOnly.dueDate}.` }),
        // A store order filed from the inbox's File under: what it was, and
        // which side of a rented duplex it's for (Renter, Shared, Landlord).
        ...(!depositOnly && reqBody.notes && { notes: String(reqBody.notes).slice(0, 200) }),
        ...(["Renter", "Shared", "Landlord"].includes(reqBody.side) && { side: reqBody.side }),
        // Lets one utility account hold multiple distinct meters/charges
        // (e.g. two Eversource meters, or one line item per Apple
        // subscription under a single "Apple" account) as separate stacked
        // segments in UtilityChart -- see monthlyDailyAverages, which
        // groups by exactly this field. "" (most accounts, one meter) is
        // the existing single-segment behavior, unchanged. reqBody.accountNumber
        // (a label the user typed in the approval picker) takes priority
        // over whatever personal-ai-agent extracted -- most bills never
        // state a member/account number extraction could find at all
        // (e.g. a health insurance autopay confirmation), so this is the
        // only way to give it one for stacking.
        accountNumber: reqBody.noSegment ? "" : (reqBody.accountNumber || "").trim() || raw.account_number || "",
        vendor: raw.vendor || null,
        bookingRef: raw.confirmation_number || raw.booking_ref || null,
        usageAmount: raw.usage_amount != null ? parseFloat(raw.usage_amount) : null,
        usageUnit: raw.usage_unit || null,
        rateComponents: [],
        sourceImageKey: null, sourceImageUrl: null,
        // Extra fields a manually-uploaded bill never carries (AddBillDrawer
        // has no due-date/pay-link concept) -- kept alongside the rest
        // rather than dropped, since "Auto Pay Scheduled" due dates are the
        // whole reason this card exists.
        dueDate: depositOnly ? null : raw.due_date || null,
        paymentUrl: raw.payment_url || null,
        // A top-up of a prepaid balance (prepaid.js): funding, filed once.
        ...(reqBody.prepaidFunding ? { prepaidFunding: true, notes: `Top-up (prepaid funding)${/^\d{4}$/.test(reqBody.card || "") ? `, charged to card ending ${reqBody.card}` : ""}.`,
          ...(/^[A-Z0-9][A-Z0-9-]{4,40}$/.test(reqBody.reference || "") ? { reference: reqBody.reference } : {}) } : {}),
      };

      // Cash Flow is dollars-only -- a £ hotel or € train ticket used to
      // land as if its number were USD. Convert here; the original amount
      // and rate go in the bill's notes.
      await convertBillToUsd(bill, raw.currency);

      // Previously split an annual charge into 12 smoothed monthly
      // entries here -- tried and reverted (real case: a 5-service
      // Streaming account amortized this way rendered as a wall of
      // sub-$2/day bars, unreadable). A real once-a-year spike in its
      // actual month, at the real amount, reads correctly instead.
      if (reqBody.storeReturn) bill.totalAmount = -Math.abs(bill.totalAmount);
      const bills = [bill];

      let utilityAccountId = reqBody.utilityAccountId;
      bill.sourceItemId = id;

      // Computed from the account as read and written only at that version;
      // on a conflict, read again and recompute from scratch. Never twice:
      // a bill from this Inbox item already on the account is the answer.
      const baseBill = structuredClone(bill);
      const writeHist = async (cur, billHistory) => {
        try { await R.update(sub, "EVENT", utilityAccountId, { ...cur.data, billHistory }, cur.v, { by, via: "inbox" }); return true; }
        catch (e) { if (e.code === "changed") return false; throw e; }
      };
      if (utilityAccountId) for (let attempt = 1; ; attempt++) {
        if (attempt > 10) return { statusCode: 409, headers, body: JSON.stringify({ error: "The account kept changing while filing; nothing was filed. Try again." }) };
        for (const k of Object.keys(bill)) delete bill[k];
        Object.assign(bill, structuredClone(baseBill));
        const cur = await R.read(sub, "EVENT", utilityAccountId);
        const existing = { Item: cur ? { data: cur.data } : null };
        if (!existing.Item || existing.Item.data?.type !== "utility_account") {
          return { statusCode: 404, headers, body: JSON.stringify({ error: "Utility account not found" }) };
        }
        // A card-payment account never takes a debit card's or bank
        // account's number as a line: those are sources, not cards.
        const acctData = existing.Item.data;
        const notCredit = instruments.notCreditNumbers((await loadInstruments()).list);
        const asked = String(reqBody.accountNumber || (!reqBody.noSegment && raw.account_number) || "").replace(/\D/g, "").slice(-4);
        if (acctData.cardPayments && asked && notCredit.has(asked))
          return { statusCode: 400, headers, body: JSON.stringify({ error: `··${asked} is a debit card or bank account: the payment's source, never a line on ${acctData.provider}` }) };
        if (acctData.cardPayments && !reqBody.accountNumber && !reqBody.noSegment) bill.accountNumber = "";
        const already = (acctData.billHistory || []).find(b => b.sourceItemId === id && !reqBody.reconcileBillId && !reqBody.payBillId);
        if (already) return { statusCode: 200, headers, body: JSON.stringify({ message: "Already on this account", utility_account_id: utilityAccountId, bill_id: already.id, repeated: true }) };
        // The other side's notice of a card payment already recorded
        // (payments.counterparts): link it to that record -- its source or
        // its card -- instead of filing the payment twice.
        const twin = reqBody.reconcileBillId && (acctData.billHistory || []).find(b => b.id === reqBody.reconcileBillId);
        if (reqBody.reconcileBillId && !twin) return { statusCode: 404, headers, body: JSON.stringify({ error: "That payment is no longer on the account" }) };
        if (twin) {
          const list = (await loadInstruments()).list;
          const src = list.find(x => x.id === reqBody.sourceInstrumentId), dst = list.find(x => x.id === reqBody.destinationInstrumentId);
          const linked = { ...twin,
            ...(src && !twin.paymentSource ? { paymentSource: { instrumentId: src.id, label: instruments.label(src) } } : {}),
            ...(dst && !twin.destination ? { destination: { instrumentId: dst.id, label: instruments.label(dst) } } : {}),
            ...(dst && !String(twin.accountNumber || "").trim() ? { accountNumber: dst.creditAccount.line } : {}),
            notices: [...(twin.notices || [{ side: reqBody.side === "bank" ? "issuer" : "bank", itemId: null, date: twin.statementDate }]),
              { side: reqBody.side, itemId: id, date: now.slice(0, 10) }] };
          if (!(await writeHist(cur, acctData.billHistory.map(b => b === twin ? linked : b)))) continue;
          await sendPending(new UpdateItemCommand({ TableName: PENDING_TABLE, Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
            UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid", ExpressionAttributeNames: { "#s": "status" },
            ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: utilityAccountId } } }));
          return { statusCode: 200, headers, body: JSON.stringify({ ok: true, linked: twin.id }) };
        }
        if (acctData.cardPayments && reqBody.side) {
          const list = (await loadInstruments()).list;
          const src = list.find(x => x.id === reqBody.sourceInstrumentId), dst = list.find(x => x.id === reqBody.destinationInstrumentId);
          if (src) bill.paymentSource = { instrumentId: src.id, label: instruments.label(src) };
          if (dst) bill.destination = { instrumentId: dst.id, label: instruments.label(dst) };
          bill.notices = [{ side: reqBody.side, itemId: id, date: now.slice(0, 10) }];
        }
        // A payment confirmation for a bill on file (openBillPayPick): the
        // payment is recorded on that bill (payments.js) rather than filed as
        // a second bill for the same tax.
        const owed = reqBody.payBillId && (existing.Item.data.billHistory || []).find(b => b.id === reqBody.payBillId);
        if (reqBody.payBillId && !owed) return { statusCode: 404, headers, body: JSON.stringify({ error: "That bill is no longer on the account" }) };
        if (owed) {
          // The payment is recorded on the bill; what was owed doesn't change
          // (payments.js). A card fee is looked up in the card ledger, where
          // it is counted, and never added to the bill.
          const conf = raw.confirmation_number || pending.confirmation_number;
          const ledger = await cardLedgerRows().catch(() => []);
          const applied = payments.applyPayment(owed, { amount: bill.totalAmount, date: now.slice(0, 10), confirmation: conf || null, sourceItemId: id, ledger });
          if (applied.error) return { statusCode: 409, headers, body: JSON.stringify({ error: applied.error }) };
          const paidBill = applied.bill;
          if (!(await writeHist(cur, existing.Item.data.billHistory.map(b => b === owed ? paidBill : b)))) continue;
          await sendPending(new UpdateItemCommand({
            TableName: PENDING_TABLE,
            Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
            UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
            ExpressionAttributeNames:  { "#s": "status" },
            ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: utilityAccountId } },
          }));
          return { statusCode: 200, headers, body: JSON.stringify({ message: "Marked the bill paid", utility_account_id: utilityAccountId, bill_id: owed.id }) };
        }
        // A provider commonly sends more than one email about the SAME
        // bill -- a statement ("your bill is ready"), then later a payment
        // receipt once AutoPay processes it -- each landing in the inbox
        // as its own utility_bill classification. Approving both used to
        // silently create two billHistory entries for one real charge
        // (confirmed with real Breezeline and Verizon duplicates, a few
        // days apart, same amount). Treat a same-account bill within 5
        // days and matching amount as the same bill: merge into it rather
        // than appending, preferring whichever email has a value for each
        // field (a receipt confirming the actual payment date is at least
        // as good as the original statement's estimated due date).
        // A retirement distribution files net, gross and withholding as its
        // components (how the 401(k) account's hand-entered months look).
        if (existing.Item.data.direction !== "income" && isCardCredit(raw, pending)) bill.totalAmount = -Math.abs(bill.totalAmount);
        const dist = existing.Item.data.direction === "income" && RETIREMENT.test(`${raw.title || pending.title || ""} ${raw.notes || ""}`) ? distributionSplit(raw, pending) : null;
        if (dist) {
          bill.totalAmount = dist.net;
          bill.rateComponents = [
            { label: "Gross distribution", amount: dist.gross },
            { label: `– Federal withholding (${Math.round(dist.withheld / dist.gross * 100)}%)`, amount: dist.withheld },
          ];
        }
        const splitBills = applyDeductionTemplate(bill, existing.Item.data.splitTemplate);
        let billHistory = existing.Item.data.billHistory || [];
        // An invoice replacing an estimate (a fuel delivery): it keeps the
        // delivery's date and period, and its gallons if the invoice has none.
        const replaced = reqBody.replaceBillId && billHistory.find(b => b.id === reqBody.replaceBillId);
        // An autopay for a line billed with another (two meters, one bill):
        // that bill's cycle, not the payment's month.
        const cycle = reqBody.cycleBillId && billHistory.find(b => b.id === reqBody.cycleBillId);
        if (cycle) Object.assign(bill, { statementDate: cycle.statementDate, periodStart: cycle.periodStart, periodEnd: cycle.periodEnd, dueDate: cycle.dueDate || null });
        // A metered bill that states no period (Eversource's "New Electric
        // Bill" notice): it runs from where that meter's last bill ended to
        // the day before this one, not the statement's calendar month -- a
        // Dec 2 bill is November's use.
        const prevEnd = !cycle && !replaced && !(raw.period_start && raw.period_end) && ["electric", "gas", "water"].includes(existing.Item.data.utilityType)
          && billHistory.filter(b => (b.accountNumber || "") === bill.accountNumber && b.periodEnd && b.periodEnd < bill.statementDate).map(b => b.periodEnd).sort().at(-1);
        if (prevEnd && (new Date(bill.statementDate) - new Date(prevEnd)) / 864e5 <= 45) {
          const dayBefore = new Date(bill.statementDate + "T12:00:00Z"); dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
          Object.assign(bill, { periodStart: prevEnd, periodEnd: dayBefore.toISOString().slice(0, 10) });
        }
        if (replaced) {
          Object.assign(bill, { statementDate: replaced.statementDate, periodStart: replaced.periodStart, periodEnd: replaced.periodEnd, dueDate: replaced.bookingRef ? bill.dueDate || null : null });
          if (bill.usageAmount == null) Object.assign(bill, { usageAmount: replaced.usageAmount, usageUnit: replaced.usageUnit });
          billHistory = billHistory.filter(b => b !== replaced);
        }
        // Top-ups are each their own (two $30 top-ups a few days apart are two).
        for (const b of bills) billHistory = b.prepaidFunding ? [...billHistory, b] : mergeOrAppendBill(billHistory, b);
        if (!(await writeHist(cur, billHistory))) continue;
        // Each deduction lands as its own bill in its target account (e.g.
        // Medicare Part B -> Medical). Same merge check as above, so a
        // second email for the same deposit doesn't double them up; merged
        // into the target as it is when written.
        for (const [targetId, targetBills] of splitBills) {
          const out = await R.mutate(sub, "EVENT", targetId, d => {
            if (d.type !== "utility_account") return null;
            let targetHistory = d.billHistory || [];
            for (const b of targetBills) if (!targetHistory.some(x => x.id === b.id)) targetHistory = mergeOrAppendBill(targetHistory, { ...b, sourceItemId: id });
            return { ...d, billHistory: targetHistory };
          }, { by, via: "inbox" }).catch(e => { if (e.status === 410) return { missing: true }; throw e; });
          if (out.missing) console.warn(`Deduction target account ${targetId} not found -- skipped`);
        }
        break;
      }
      else {
        if (!reqBody.provider) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: "utilityAccountId or provider is required" }) };
        }
        utilityAccountId = "e_" + Math.random().toString(36).slice(2, 9);
        if (isCardCredit(raw, pending)) for (const b of bills) b.totalAmount = -Math.abs(b.totalAmount);
        const account = {
          id: utilityAccountId, type: "utility_account",
          utilityType: reqBody.utilityType || "other",
          provider: reqBody.provider,
          accountNumber: "", venueAddress: "",
          billHistory: bills,
          _saved: true, _source: "agent_ingest",
        };
        await R.create(sub, "EVENT", utilityAccountId, account, { idem: `inbox:${id}:utility`, by, via: "inbox" });
      }

      // keepPending: a priced trip booking (bus/flight/...) is both a cost
      // and a timeline event -- filing the cost leaves it pending so the
      // normal Approve can still turn it into the event afterwards.
      if (!reqBody.keepPending) {
        await sendPending(new UpdateItemCommand({
          TableName: PENDING_TABLE,
          Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
          UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
          ExpressionAttributeNames:  { "#s": "status" },
          ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: utilityAccountId } },
        }));
      }

      return { statusCode: 200, headers, body: JSON.stringify({ message: "Added to utility account", utility_account_id: utilityAccountId, bill_id: bill.id }) };
    }

    // Loyalty / frequent-flyer-miles statements only — same shape as
    // approve-to-utility above (routes into an existing or brand-new
    // account's history instead of the generic approve path's standalone
    // document event, which the Loyalty tab never reads from).
    // Body: { loyaltyAccountId } to append to an existing account, OR
    // { loyaltyType, provider } to create a new one first.
    // NOTE: endsWith, not includes -- "/approve-to-loyalty" also contains
    // "/approve", same reasoning as the utility route's own comment above.
    // A card's charge alert onto the booking it paid for (planApproval's
    // isCardAlert): the dollar amount joins the booking's cost (₩430052 →
    // "$321.54 (₩430052)") and the card goes in its notes.
    if (method === "POST" && path.endsWith("/charge-to-event")) {
      const id = extractId(path);
      const reqBody = JSON.parse(event.body || "{}");
      const found = id && await findPending(id);
      if (!found) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
      const raw = JSON.parse(unmarshal(found).raw_json || "{}");
      // { refund: true }: a card credit (planApproval's refundBookingPick) --
      // a "Refund $X" note only; the booking's cost stays what was paid.
      const amount = reqBody.refund ? creditAmount(raw) : raw.amount_due;
      if (amount == null) return { statusCode: 400, headers, body: JSON.stringify({ error: "No amount in this email" }) };
      const Key = { PK: `USER#${sub}`, SK: `EVENT#${reqBody.eventId}` };
      const before = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key }))).Item?.data;
      if (!before) return { statusCode: 404, headers, body: JSON.stringify({ error: "Booking not found" }) };
      const usd = `$${Number(amount).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const card = (String(raw.notes || "").match(/\b([A-Z][\w ]{2,40}?card ending (?:in )?\d{4})/i) || [])[1];
      const charged = (String(raw.notes || "").match(/\b(\d{4}-\d{2}-\d{2})\b/) || [])[1] || String(found.created_at?.S || "").slice(0, 10);
      // Applied to the booking as it is when written (an amount already there isn't added again).
      const charge = b => {
        const after = { ...b }, cost = String(b.cost || "");
        if (reqBody.refund) {
          if (!String(b.notes || "").includes(`Refund ${usd}`)) after.notes = [`Refund ${usd}${card ? ` to ${card}` : ""}${charged ? ` (credited ${planDate(charged)})` : ""}.`, b.notes].filter(Boolean).join(" ");
        } else {
          if (!cost.includes(usd)) after.cost = !cost ? usd : /^\$/.test(cost) ? cost : `${usd} (${cost})`;
          if (!String(b.notes || "").includes(usd)) after.notes = [`Paid ${usd}${card ? ` on ${card}` : ""}${charged ? ` (charged ${planDate(charged)})` : ""}.`, b.notes].filter(Boolean).join(" ");
        }
        return after;
      };
      const now = new Date().toISOString();
      await R.mutate(sub, "EVENT", before.id, charge, { by, via: "inbox" });
      await sendPending(new UpdateItemCommand({
        TableName: PENDING_TABLE,
        Key: { PK: found.PK, SK: found.SK },
        UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
        ExpressionAttributeNames:  { "#s": "status" },
        ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: before.id } },
      }));
      await recordApproval(id, diffEvents([before], [after]), event[AUTO]);
      return { statusCode: 200, headers, body: JSON.stringify({ message: reqBody.refund ? "Refund noted on the booking" : "Charge added to the booking", event_id: before.id }) };
    }

    if (method === "POST" && path.endsWith("/approve-to-loyalty")) {
      const id = extractId(path);
      if (!id) return { statusCode: 400, headers, body: JSON.stringify({ error: "Missing id" }) };

      const reqBody = JSON.parse(event.body || "{}");

      const result = await scanAll({
        TableName: PENDING_TABLE,
        FilterExpression: "id = :id",
        ExpressionAttributeValues: { ":id": { S: id } },
      });
      if (!result.Items?.length) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };

      const pending = unmarshal(result.Items[0]);
      const raw     = JSON.parse(pending.raw_json || "{}");
      if (pending.event_type !== "loyalty_statement") {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "Not a loyalty statement" }) };
      }
      // A status-only email ("you've landed Mosaic", no points balance)
      // files the tier and its end date onto the account instead.
      const statusTier = (reqBody.statusTier || "").trim();
      if (raw.balance == null && !statusTier) {
        return { statusCode: 400, headers, body: JSON.stringify({ error: "No balance extracted from this email" }) };
      }
      const status = statusTier ? { tier: statusTier, expires: raw.expiration_date || null, updated: raw.statement_date || new Date().toISOString().slice(0, 10) } : null;

      // The extractor sometimes leaves account_number null but writes the
      // full number into notes ("Member number 1234567890 shown in full") --
      // recover it from there, including filler and spaced numbers ("Member
      // number shown as XX 123 456 789", "ending in 3-12345678901"). Masked
      // numbers ("****7890", "ending in 8901") never match -- the skip
      // before the number can't cross a "*" or "●". Case-sensitive so the
      // letter prefix is only a real one like "EK", never "in".
      const memberNumber = raw.account_number ||
        ((String(raw.notes || "").match(/[Mm]ember(?:ship)?\s*(?:[Nn]umber|[Nn]o\.?|I[Dd]|id|#)[^0-9*●]{0,25}?\b((?:[A-Z]{1,3}\s?)?\d[\d -]{4,}\d)\b/) || [])[1] || "").trim();
      const now = new Date().toISOString();
      const statementDate = raw.statement_date || now.slice(0, 10);
      const entry = {
        id: "bal_" + Math.random().toString(36).slice(2, 9),
        date: statementDate,
        balance: statementBalance(raw),
        expirationDate: raw.expiration_date || null,
        note: null,
        source: "agent_ingest",
      };

      let loyaltyAccountId = reqBody.loyaltyAccountId;

      if (loyaltyAccountId) {
        const existing = await ddbDoc.send(new GetCommand({
          TableName: MAIN_TABLE,
          Key: { PK: `USER#${sub}`, SK: `EVENT#${loyaltyAccountId}` },
        }));
        // A Membership Card document (cruise clubs: Crown & Anchor,
        // Captain's Club) takes a statement the same way: balance into its
        // balanceHistory, tier into loyaltyTier (what the card shows), the
        // member number into confirmation.
        const target = existing.Item?.data;
        const isCard = target?.type === "document" && target.docType === "Membership Card";
        if (!target || (target.type !== "loyalty_account" && !isCard)) {
          return { statusCode: 404, headers, body: JSON.stringify({ error: "Loyalty account not found" }) };
        }
        const numberField = isCard ? "confirmation" : "accountNumber";
        const cardTier = isCard ? (statusTier || (String(raw.notes || "").match(/\bTier:\s*([^.;\n]+)/i) || [])[1]?.trim() || "") : "";
        // A program sometimes sends more than one statement email for the
        // same period (a monthly summary, then a separate "miles expiring
        // soon" reminder a few days later) -- same same-date-within-a-few-
        // days merge reasoning as the utility bill dedup above, keyed on
        // date proximity alone since there's no separate "amount" to also
        // match on for a balance snapshot.
        // Recomputed on the account as it is when written.
        await R.mutate(sub, "EVENT", loyaltyAccountId, d => {
        const prevHistory = d.balanceHistory || [];
        const dupIdx = prevHistory.findIndex(b =>
          b.date && entry.date &&
          Math.abs((new Date(b.date) - new Date(entry.date)) / 86400000) <= 3
        );
        // Fill a blank member number on the account; never overwrite one.
        const fillNumber = !!memberNumber && !d[numberField];
        let balanceHistory;
        if (raw.balance == null) {
          balanceHistory = prevHistory;
        } else if (dupIdx !== -1) {
          const merged = { ...prevHistory[dupIdx] };
          for (const [k, v] of Object.entries(entry)) {
            if (k === "id") continue;
            if (v !== null && v !== undefined) merged[k] = v;
          }
          balanceHistory = [...prevHistory];
          balanceHistory[dupIdx] = merged;
        } else {
          balanceHistory = [...prevHistory, entry];
        }
        return { ...d, balanceHistory, ...(fillNumber ? { [numberField]: memberNumber } : {}),
          ...(cardTier ? { loyaltyTier: cardTier } : status && !isCard ? { status } : {}) };
        }, { by, via: "inbox" });
      } else {
        if (!reqBody.provider) {
          return { statusCode: 400, headers, body: JSON.stringify({ error: "loyaltyAccountId or provider is required" }) };
        }
        loyaltyAccountId = "e_" + Math.random().toString(36).slice(2, 9);
        const account = {
          id: loyaltyAccountId, type: "loyalty_account",
          loyaltyType: reqBody.loyaltyType || "airline",
          provider: reqBody.provider,
          accountNumber: memberNumber,
          balanceHistory: raw.balance == null ? [] : [entry],
          ...(status ? { status } : {}),
          _saved: true, _source: "agent_ingest",
        };
        await R.create(sub, "EVENT", loyaltyAccountId, account, { idem: `inbox:${id}:loyalty`, by, via: "inbox" });
      }

      await sendPending(new UpdateItemCommand({
        TableName: PENDING_TABLE,
        Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
        UpdateExpression: "SET #s = :approved, approved_at = :now, promoted_id = :pid",
        ExpressionAttributeNames:  { "#s": "status" },
        ExpressionAttributeValues: { ":approved": { S: "approved" }, ":now": { S: now }, ":pid": { S: loyaltyAccountId } },
      }));

      return { statusCode: 200, headers, body: JSON.stringify({ message: "Added to loyalty account", loyalty_account_id: loyaltyAccountId, balance_id: entry.id }) };
    }

    if (method === "POST" && path.endsWith("/reject")) {
      const id = extractId(path);
      const result = await scanAll({
        TableName: PENDING_TABLE,
        FilterExpression: "id = :id",
        ExpressionAttributeValues: { ":id": { S: id } },
      });
      if (!result.Items?.length) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
      await sendPending(new UpdateItemCommand({
        TableName: PENDING_TABLE,
        Key: { PK: result.Items[0].PK, SK: result.Items[0].SK },
        UpdateExpression: "SET #s = :rejected, rejected_at = :now",
        ExpressionAttributeNames:  { "#s": "status" },
        ExpressionAttributeValues: { ":rejected": { S: "rejected" }, ":now": { S: new Date().toISOString() } },
      }));
      return { statusCode: 200, headers, body: JSON.stringify({ message: "Rejected" }) };
    }

    return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };

  } catch (err) {
    if (err instanceof LockLost) return lockLostResponse(headers);
    console.error("Pending handler error:", err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
};

// A provider commonly sends more than one email about the SAME bill -- a
// statement ("your bill is ready"), then later a payment receipt once
// AutoPay processes it -- each landing in the inbox as its own
// utility_bill classification. Approving both used to silently create two
// billHistory entries for one real charge (confirmed with real Breezeline
// and Verizon duplicates, a few days apart, same amount). Treat a
// same-account bill within 5 days and matching amount as the same bill:
// merge into it rather than appending, preferring whichever email has a
// value for each field (a receipt confirming the actual payment date is
// at least as good as the original statement's estimated due date).
//
// A matching due date (within 3 days) also counts: the statement date the
// extractor picks varies more between emails than the due date does --
// e.g. Breezeline's Oct 2026 bill arrived once as statement 10-11 and again
// as 10-20 (9 days apart, past the 5-day window) with the same 10-11 due date.
// Currency symbols/codes personal-ai-agent emits -> ISO code. "kr" is
// left out on purpose (SEK, NOK and DKK all use it).
const CURRENCY_CODES = {
  "£": "GBP", "€": "EUR", "¥": "JPY", "CHF": "CHF", "C$": "CAD", "CA$": "CAD",
  "A$": "AUD", "AU$": "AUD", "NZ$": "NZD", "₹": "INR", "₩": "KRW", "R$": "BRL",
  "MX$": "MXN", "zł": "PLN", "Kč": "CZK", "₪": "ILS", "฿": "THB", "₺": "TRY",
  "Rp": "IDR", "S$": "SGD", "HK$": "HKD", "RM": "MYR", "₱": "PHP", "R": "ZAR",
};
function currencyCode(currency) {
  const c = (currency || "").trim();
  if (!c || c === "$" || c.toUpperCase() === "USD" || c === "US$") return null;
  if (CURRENCY_CODES[c]) return CURRENCY_CODES[c];
  return /^[A-Za-z]{3}$/.test(c) ? c.toUpperCase() : null;
}

// Rewrites bill.totalAmount in place from `currency` to USD at the ECB
// rate for the bill's date (frankfurter.dev, free, no key). Never throws:
// an unknown currency or a failed lookup leaves the amount as-is and says
// so in notes, so the bill is still filed.
async function convertBillToUsd(bill, currency) {
  const code = currencyCode(currency);
  const c = (currency || "").trim();
  // An unrecognized symbol used to file as if it were dollars (real case:
  // Rp 17,138,160 for a Bali hotel showed as $17,138,160).
  if (!code && c && c !== "$" && c.toUpperCase() !== "USD" && c !== "US$" && bill.totalAmount > 0) {
    bill.notes = `${c}${bill.totalAmount.toFixed(2)} -- unknown currency, NOT converted to USD; edit the amount.`;
    return;
  }
  if (!code || !(bill.totalAmount > 0)) return;
  const original = `${currency}${bill.totalAmount.toFixed(2)}`;
  const today = new Date().toISOString().slice(0, 10);
  const day = bill.statementDate && bill.statementDate < today ? bill.statementDate : "latest";
  try {
    // Asked as USD->code and inverted: the API rounds rates to 5 decimals,
    // so IDR->USD comes back as 0.00006 (off by several percent).
    const res = await fetch(`https://api.frankfurter.dev/v1/${day}?from=USD&to=${code}`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const inv = (await res.json())?.rates?.[code];
    if (!(inv > 0)) throw new Error("no USD rate");
    const rate = Number((1 / inv).toPrecision(5));
    bill.totalAmount = Math.round(bill.totalAmount * rate * 100) / 100;
    bill.notes = `${original} converted at ${rate} ${code}→USD (ECB rate, ${day === "latest" ? today : day}); card statement may differ slightly.`;
  } catch (err) {
    console.warn(`Currency conversion ${code}->USD failed: ${err.message}`);
    bill.notes = `${original} -- NOT converted to USD (rate lookup failed); edit the amount.`;
  }
}

// Travel Bookings account segment for a booking: charted by mode, the
// vendor kept separately on the bill. Mirrors PendingApprovals.jsx.
function transportMode(type, vendor) {
  if (/\b(uber|lyft|taxi|cab)\b/i.test(vendor || "")) return "Taxi/Uber";
  return { flight: "Airplane", bus: "Bus", train: "Train", ferry: "Ferry", car_rental: "Taxi/Uber", cruise: "Cruise" }[type] || "";
}

function mergeOrAppendBill(prevBillHistory, bill) {
  const daysApart = (a, b) => Math.abs((new Date(a) - new Date(b)) / 86400000);
  const dupIdx = prevBillHistory.findIndex(b =>
    Math.abs((b.totalAmount || 0) - bill.totalAmount) < 0.01 &&
    ((b.statementDate && bill.statementDate && daysApart(b.statementDate, bill.statementDate) <= 5) ||
     (b.dueDate && bill.dueDate && daysApart(b.dueDate, bill.dueDate) <= 3)) &&
    // Without this, two DIFFERENT same-priced meters/subscriptions
    // billing within the same 5-day window (e.g. two Apple subscriptions
    // that happen to both cost $9.99, charged a day apart) would wrongly
    // merge into one bill instead of staying two separate stacked
    // segments. An unlabeled bill still matches a labeled one: the short
    // "New Electric Bill" email names no meter, the detail email does, and
    // they're the same charge either way round.
    (!b.accountNumber || !bill.accountNumber || b.accountNumber === bill.accountNumber)
  );
  if (dupIdx === -1) return [...prevBillHistory, bill];
  const merged = { ...prevBillHistory[dupIdx] };
  for (const [k, v] of Object.entries(bill)) {
    if (k === "id") continue;
    if (v !== null && v !== undefined && v !== "") merged[k] = v;
  }
  const result = [...prevBillHistory];
  result[dupIdx] = merged;
  return result;
}

// Income that arrives net of deductions (Social Security: Medicare Part
// B/D and federal withholding come out before the deposit) carries an
// editable account.splitTemplate = {deductions: [{label, amount,
// accountId}]}. Rewrites `bill` in place to the gross (deposit + all
// deductions -- derived, so a COLA raise in the deposit flows through
// without touching the template) and returns the deduction bills grouped
// by target account id. Mirrors splitByTemplate in app/src/App.jsx.
function applyDeductionTemplate(bill, template) {
  const deductions = (template?.deductions || []).filter(d => d.accountId && parseFloat(d.amount) > 0);
  const byTarget = new Map();
  if (!deductions.length) return byTarget;
  const net = bill.totalAmount;
  const totalDeducted = deductions.reduce((s, d) => s + parseFloat(d.amount), 0);
  const gross = Math.round((net + totalDeducted) * 100) / 100;
  bill.totalAmount = gross;
  bill.rateComponents = [
    { label: "Gross benefit", amount: gross },
    ...deductions.map(d => ({ label: `– ${d.label}`, amount: parseFloat(d.amount) })),
    { label: "Net deposit", amount: net },
  ];
  for (const d of deductions) {
    const list = byTarget.get(d.accountId) || [];
    list.push({
      id: "bill_" + Math.random().toString(36).slice(2, 9),
      statementDate: bill.statementDate, periodStart: bill.periodStart, periodEnd: bill.periodEnd,
      totalAmount: parseFloat(d.amount), accountNumber: d.label,
      usageAmount: null, usageUnit: null, rateComponents: [],
      sourceImageKey: null, sourceImageUrl: null, dueDate: null, paymentUrl: null,
    });
    byTarget.set(d.accountId, list);
  }
  return byTarget;
}

function mapEventType(t) {
  return { flight:"flight", hotel:"hotel", short_term_rental:"short_term_rental", cruise:"cruise", utility_bill:"document", loyalty_statement:"document", car_rental:"car_rental", train:"train", ferry:"ferry", bus:"bus", restaurant:"call", call:"call", movie:"movie", insurance:"policy", identity_document:"document", unknown:"document" }[t] || "document";
}
function extractId(path) {
  const parts = path.split("/").filter(Boolean);
  const idx = parts.indexOf("pending");
  return idx >= 0 ? parts[idx + 1] : null;
}
function unmarshal(item) {
  const out = {};
  for (const [k, v] of Object.entries(item)) {
    if (v.S !== undefined) out[k] = v.S;
    else if (v.N !== undefined) out[k] = Number(v.N);
    else if (v.BOOL !== undefined) out[k] = v.BOOL;
    else out[k] = v;
  }
  return out;
}

// ── Auto actions, review log and undo ───────────────────────────────────────
// The inbox can approve recognized emails by itself, per kind the owner
// switched on (INBOXAUTO). Every approval records what it changed in the
// main table (a before/after diff of the events it touched), so the review
// log can undo it: restore changed fields, drop added bill/balance entries,
// delete a created event, put back a deleted one.

const AUTO_KINDS = ["update", "cancel", "book_draft", "bill", "loyalty", "trip_cost", "trip", "dismiss"];
const LOG_DAYS = 30, MINE_DAYS = 7;

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const plain = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const isIdList = v => Array.isArray(v) && v.length > 0 && v.every(x => x && typeof x === "object" && x.id);

// Field-level changes between two event lists. Lists of {id,...} entries
// (billHistory, balanceHistory, actions) record only the entries added or
// changed, so undo leaves anything added to the same account later alone.
function diffEvents(beforeList, afterList) {
  const before = new Map(beforeList.map(e => [e.id, e]));
  const after = new Map(afterList.map(e => [e.id, e]));
  const changes = [];
  for (const [id, a] of after) {
    const b = before.get(id);
    if (!b) { changes.push({ id, created: true }); continue; }
    if (sameJson(a, b)) continue;
    const fields = {}, lists = {};
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (sameJson(a[k], b[k])) continue;
      if (isIdList(a[k]) && (b[k] == null || isIdList(b[k]) || (Array.isArray(b[k]) && !b[k].length))) {
        const prev = new Map((b[k] || []).map(x => [x.id, x]));
        const now = new Set(a[k].map(x => x.id));
        lists[k] = {
          added: a[k].filter(x => !prev.has(x.id)).map(x => x.id),
          changed: a[k].filter(x => prev.has(x.id) && !sameJson(x, prev.get(x.id))).map(x => prev.get(x.id)),
          removed: (b[k] || []).filter(x => !now.has(x.id)),
        };
      } else fields[k] = { before: plain(b[k]) ?? null, after: plain(a[k]) ?? null };
    }
    changes.push({ id, fields, lists });
  }
  for (const [id, b] of before) if (!after.has(id)) changes.push({ id, deleted: plain(b) });
  return changes;
}

// Your undo (decision: the undo command's journaled decision). A record the
// approval deleted comes back only as a restore under that decision, never
// if it was erased since; everything else is reverted on the record as it
// is now, leaving later edits alone.
async function undoChanges(sub, changes, decision) {
  const conflicts = [];
  const gone = e => { if (e.status !== 410) throw e; return null; };
  for (const c of [...changes].reverse()) {
    if (c.ledger) { await removeFromCardLedger(sub, c.ledger); continue; }
    if (c.created) { await R.remove(sub, "EVENT", c.id, null, { by: "owner", via: "inbox-undo", reason: "undo of the approval that created it" }).catch(gone); continue; }
    if (c.deleted) {
      // Its own journal entry, in the restore's transaction (naming the undo
      // command): an undo interrupted after this still leaves the restore
      // journaled, and running the undo again finds the record there and
      // restores nothing twice.
      if (!decision?.decisionId) { conflicts.push(`${c.deleted.title || c.id}: restore it with Restore`); continue; }
      if (await R.read(sub, "EVENT", c.id)) continue;
      let dec;
      try { dec = await intel.decisionPut({ action: "undo-restore", outcome: "restored", actor: "owner", trusted: true, category: "records",
        details: { record: `EVENT#${c.id}`, undoDecision: decision.decisionId } }); }
      catch { conflicts.push(`${c.deleted.title || c.id}: couldn't record the restore, so it wasn't restored; undo again`); continue; }
      try { await R.restore(sub, "EVENT", c.id, c.deleted, { decision: dec, by: "owner" }); }
      catch (e) {
        if (e.code === "exists") continue;
        if (e.code === "erased") conflicts.push(`${c.deleted.title || c.deleted.provider || c.id} was permanently erased: not restored`);
        else if (e.code === "not-authorized") conflicts.push(`${c.deleted.title || c.id}: restore it with Restore`);
        else throw e;
      }
      continue;
    }
    let notes = [];
    const out = await R.mutate(sub, "EVENT", c.id, cur => {
      notes = [];
      const data = { ...cur };
      for (const [k, f] of Object.entries(c.fields || {})) {
        // A field edited again since keeps the newer value.
        if (!sameJson(plain(data[k]) ?? null, f.after)) { notes.push(`${data.title || data.provider || c.id}: ${k} changed since`); continue; }
        if (f.before === null) delete data[k]; else data[k] = f.before;
      }
      for (const [k, l] of Object.entries(c.lists || {})) {
        const added = new Set(l.added);
        const changed = new Map(l.changed.map(x => [x.id, x]));
        data[k] = [...(data[k] || []).filter(x => !added.has(x.id)).map(x => changed.get(x.id) || x), ...l.removed.filter(x => !(data[k] || []).some(y => y.id === x.id))];
      }
      return plain(data);
    }, { by: "owner", via: "inbox-undo" }).catch(gone);
    if (!out || out.missing) { conflicts.push(`${c.id} no longer exists`); continue; }
    conflicts.push(...notes);
  }
  return conflicts;
}

async function findPending(id) {
  const result = await scanAll({ TableName: PENDING_TABLE, FilterExpression: "id = :id", ExpressionAttributeValues: { ":id": { S: id } } });
  return result.Items?.[0] || null;
}

// Appends this call's changes (an "Add both" is two calls) and, for an auto
// action (auto = { kind, summary } from autoRun, never a request), marks the
// item for the review log.
async function recordApproval(id, changes, auto, choice) {
  const item = await findPending(id);
  if (!item) return;
  const prev = (() => { try { return JSON.parse(item.undo_json?.S || "[]"); } catch { return []; } })();
  const sets = ["undo_json = :u"];
  const vals = { ":u": { S: JSON.stringify([...prev, ...changes]) } };
  // Where you filed it — the next email like it files there too (pastChoice).
  if (choice) { sets.push("choice_json = :c"); vals[":c"] = { S: JSON.stringify(choice) }; }
  if (auto) {
    sets.push("auto_kind = :k", "auto_summary = :s", "auto_at = :t");
    vals[":k"] = { S: String(auto.kind || "") };
    vals[":s"] = { S: String(auto.summary || "") };
    vals[":t"] = { S: new Date().toISOString() };
  }
  await sendPending(new UpdateItemCommand({
    TableName: PENDING_TABLE, Key: { PK: item.PK, SK: item.SK },
    UpdateExpression: `SET ${sets.join(", ")}`, ExpressionAttributeValues: vals,
  }));
}

// Approve every recognized pending item whose kind is switched on, through
// the same handler paths as the inbox buttons (so each is diffed and lands
// on the review log). Runs every 5 minutes, after each ingest, and when a
// kind is switched on. Each item is claimed first so overlapping runs can't
// approve it twice.
async function autoRun(context) {
  const data = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: "INBOXAUTO" } }))).Item?.data || {};
  const ctl = execution.controlsOf(data);
  // The master switch stops every automatic action; the kinds are kept as they were.
  const settings = ctl.master ? data.kinds || {} : {};
  const shadowD = ctl.master && ctl.mode === "shadow";
  if (!Object.values(settings).some(Boolean) && !shadowD) return { ran: 0 };
  const result = await scanAll({
    TableName: PENDING_TABLE,
    FilterExpression: "#s = :pending AND attribute_not_exists(undone_at)",
    ExpressionAttributeNames: { "#s": "status" },
    ExpressionAttributeValues: { ":pending": { S: "pending_approval" } },
  });
  if (!result.Items?.length) return { ran: 0 };
  // Same duplicate folding as the inbox list (a portal + airline email pair).
  const items = (await mergeDuplicatePendingItems(result.Items)).map(unmarshal);
  let ran = 0, events = null;
  const planned = [];
  const history = await loadDecisionHistory();
  await loadInstruments();
  const siblings = siblingTotals(items);
  const firewall = await firewallHistory(items, history);
  for (const it of items) {
    if (context?.getRemainingTimeInMillis && context.getRemainingTimeInMillis() < 60000) break;
    const now = new Date().toISOString();
    if (!events) events = await queryEvents(OWNER_SUB);
    const transport = events.find(e => e.type === "utility_account" && e.utilityType === "transportation");
    let plan;
    try { plan = planApproval(it, JSON.parse(it.raw_json || "{}"), events, transport, now, history, siblings); } catch { continue; }
    if (firewall) await shadowPlan(it, plan, firewall, { events, transport, now, siblings, settings });
    // Release D sees the plan as it stood before anything acted on it.
    if (shadowD) planned.push({ it, plan, raw: JSON.parse(it.raw_json || "{}"), events });
    if (plan.kind !== "known" || !plan.autoKind || !settings[plan.autoKind]) continue;
    // One command for the whole plan ("Add both" is two steps under one lock),
    // journaled under the plan's last step. A deterministic recognition
    // carries its recognizer's id: authorized by its kind, never evidence.
    const auto = { kind: plan.autoKind, summary: `${plan.icon} ${plan.text}`, recognizer: recognizerOf(plan) };
    const item = { PK: { S: it.PK }, SK: { S: it.SK }, id: { S: it.id }, raw_json: { S: it.raw_json || "{}" },
      ...(it.event_type ? { event_type: { S: it.event_type } } : {}), ...(it.vendor ? { vendor: { S: it.vendor } } : {}), ...(it.created_at ? { created_at: { S: it.created_at } } : {}) };
    const out = await runCommand({ item, cmd: `auto-${randomUUID()}`, action: plan.steps[plan.steps.length - 1].action, actor: "automatic", auto, mode: "decide",
      run: async () => {
        let res = { statusCode: 200 };
        for (const step of plan.steps) {
          res = await exports.handler({
            httpMethod: "POST", path: `/pending/${it.id}/${step.action}`,
            body: JSON.stringify(step.body || {}),
            requestContext: { authorizer: { claims: { sub: OWNER_SUB } } },
            [AUTO]: auto, [LOCK]: heldLock.getStore(),
          });
          if (res.statusCode !== 200) { console.error(`Auto ${plan.autoKind} failed for ${it.id}: ${res.body}`); break; }
        }
        return res;
      } });
    if (out.refused) continue; // another run, or you, has it (or the journal is down)
    console.log(`Auto ${plan.autoKind}: ${plan.text} [${it.id}]`);
    ran++;
    events = null; // what was just applied can change the next item's plan
  }
  const shadow = shadowD && planned.length ? await releaseDShadow(planned, planned[planned.length - 1].events) : null;
  return { ran, ...(shadow ? { releaseD: shadow } : {}) };
}

// ── Evaluation (Phase 2 Release B, evalset.js) ─────────────────────────────
// Frozen datasets, the owner's field-by-field validation, and model runs
// against them. Only reads the Inbox; never decides anything in it.
let evalsetInstance = null;
// The routing evaluation's system under test: where the current Inbox
// planner would file an email (account, line, signed amount), replayed with
// today's accounts and decision history. Read-only.
let routeContext = null;
async function routeOf(raw, fix = {}) {
  return routeOfPlan(raw, (await routePlan(raw, fix)).plan);
}
// The plan the Inbox would make for raw, as things stood before its filing.
async function routePlan(raw, { accountId, billId } = {}) {
  if (!routeContext || Date.now() - routeContext.at > 60000) {
    const events = await queryEvents(OWNER_SUB);
    routeContext = { at: Date.now(), events, history: await loadDecisionHistory(), transport: events.find(e => e.type === "utility_account" && e.utilityType === "transportation") };
    await loadInstruments();
  }
  const { history, transport } = routeContext;
  // As things stood before this filing: its own bill set aside -- reopened
  // (no payments, not paid) if it was a payment, otherwise removed.
  const events = !billId ? routeContext.events : routeContext.events.map(e => e.id !== accountId ? e : { ...e, billHistory: (e.billHistory || []).flatMap(b => {
    if (b.id !== billId) return [b];
    if (!(b.paid || b.payments?.length || /\bpaid\b/i.test(b.notes || ""))) return [];
    const { paid: _p, payments: _q, ...open } = b;
    return [{ ...open, notes: String(b.notes || "").replace(/\s*·\s*Paid\b.*$/i, "") }];
  }) });
  const item = { id: "eval", title: raw.title || null, vendor: raw.vendor || null, event_type: raw.event_type || null, created_at: raw.extracted_at || new Date().toISOString() };
  const plan = planApproval(item, raw, events, transport, new Date().toISOString(), history, siblingTotals([]));
  return { plan, events, item };
}
function routeOfPlan(raw, plan) {
  const step = [...(plan.steps || [])].reverse().find(x => String(x.action).startsWith("approve")) || null;
  const b = step?.body || {};
  const amount = Number(b.amount ?? raw.amount_due);
  if (plan.filing) return { accountId: plan.filing.accountId, line: plan.filing.line, totalAmount: plan.filing.obligation, plan: plan.text || null };
  if (!step) return { accountId: null, line: null, totalAmount: null, plan: plan.text || null };
  if (step.action === "approve-to-ledger") return { accountId: "card-ledger", line: null, totalAmount: amount, plan: plan.text || null };
  return { accountId: b.utilityAccountId || null, line: b.noSegment ? "" : String(b.accountNumber || "").trim() || raw.account_number || "",
    totalAmount: b.storeReturn ? -Math.abs(amount) : amount, plan: plan.text || null };
}

function evals() {
  return evalsetInstance ||= require("./evalset").evalset({ router: routeOf,
    doc: ddbDoc, s3, bucket: IMAGES_BUCKET, intelTable: process.env.INTEL_TABLE_NAME, mainTable: MAIN_TABLE, pendingTable: PENDING_TABLE, owner: OWNER_SUB,
    intel, llm,
    mapper: { prompt: MAP_PROMPT, run: (raw, eventId, model) => llm.ask("map", { content: mapPrompt(raw, eventId), ...MAP_PARAMS, model, noShadow: true }) },
    invokeSelf: payload => new LambdaClient({}).send(new InvokeCommand({ FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME, InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify(payload)) })),
  });
}

// ── Rules and suggestions (Phase 2 Release C, rulestore.js) ───────────────
// Versioned rules, the candidate miner and your decisions on them. Suggestion
// only: planApproval and autoRun never read a rule, and promotion to active
// is refused until Release D/E.
let rulestoreInstance = null;
function rulesStore() {
  return rulestoreInstance ||= require("./rulestore").rulestore({ dynamo, table: process.env.INTEL_TABLE_NAME, owner: OWNER_SUB, intel,
    // Account names for explanations ("filed to Electric"), and every other
    // event's label for the review's destinations (a booking an update changed).
    accountLabels: async () => Object.fromEntries((await queryEvents(OWNER_SUB))
      .map(e => [e.id, e.type === "utility_account" ? e.provider || UTILITY_LABELS[e.utilityType] || "Account"
        : e.type === "loyalty_account" || e.docType === "Membership Card" ? e.provider || e.venueName || "Account" : eventLabel(e)])),
    // Inbox rows by id, for the review's destinations and examples.
    // Only ids and labels come from undo_json (what an action changed), never its contents.
    inboxRows: async () => new Map((await scanAll({ TableName: PENDING_TABLE, ProjectionExpression: "id, title, vendor, raw_json, created_at, choice_json, undo_json, auto_summary" }))
      .Items.map(unmarshal).map(it => {
        let raw = {}, choice = null, undo = [];
        try { raw = JSON.parse(it.raw_json || "{}"); } catch {}
        try { choice = it.choice_json ? JSON.parse(it.choice_json) : null; } catch {}
        try { undo = [].concat(it.undo_json ? JSON.parse(it.undo_json) : []); } catch {}
        const targets = undo.map(u => u?.ledger ? { id: `ledger:${u.ledger.card || "card"}`, label: `Card spending ··${u.ledger.card || ""}` } : u?.id ? { id: String(u.id) } : null).filter(Boolean);
        return [it.id, { title: it.title || raw.title || raw.source_email_subject || null, subject: raw.source_email_subject || null, vendor: raw.vendor || it.vendor || null,
          amount: raw.amount_due ?? null, createdAt: it.created_at || null, choice, targets, summary: it.auto_summary || null }];
      })),
    // Destinations a routing rule may name, and the cards seen in your card
    // ledger (the only instrument record until the Phase 3 registry).
    accounts: async () => (await queryEvents(OWNER_SUB))
      .filter(e => e.type === "utility_account" || e.type === "loyalty_account" || (e.type === "document" && e.docType === "Membership Card"))
      .map(e => ({ id: e.id, type: e.type, cardPayments: !!e.cardPayments, provider: e.provider || null, direction: e.direction || null,
        // A subscription account's lines (a subscription per line).
        billLines: e.type === "utility_account" && !e.cardPayments ? [...new Set((e.billHistory || []).map(b => b.accountNumber).filter(Boolean))].slice(0, 60) : [],
        // A card account's lines (one per card product): the products a card identity names.
        lines: e.cardPayments ? [...new Set((e.billHistory || []).map(b => b.accountNumber).filter(x => x && !/^\d+$/.test(x)))].slice(0, 30) : [],
        label: e.type === "utility_account" ? e.provider || UTILITY_LABELS[e.utilityType] || "Account" : e.provider || e.venueName || "Account" })),
    // The instrument registry (instruments.js) for card and credit-account identities.
    instrumentList: async () => { instrumentCache.at = 0; const c = await loadInstruments(); return { list: c.list, version: c.version }; },
    cardsSeen: async () => {
      let view;
      try { view = JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: `ledger/${OWNER_SUB}/card-ledger-view.json` }))).Body.transformToString()); }
      catch (err) { if (err.name === "NoSuchKey") return []; throw err; }
      const by = new Map();
      for (const r of view.rows || []) {
        if (!/^\d{4}$/.test(r.card || "")) continue;
        const c = by.get(r.card) || { last4: r.card, holders: new Set(), rows: 0, last: "" };
        c.rows++; if (r.holder) c.holders.add(r.holder); if (r.date > c.last) c.last = r.date;
        by.set(r.card, c);
      }
      return [...by.values()].map(c => ({ ...c, holders: [...c.holders] })).sort((a, b) => b.rows - a.rows);
    },
  });
}

// ── The temporal knowledge graph (Phase 3 Stage 3.0, graph.js) ────────────
// Foundation only: reachable by direct invoke, read by nothing else, holding
// only synthetic households. Stage 3.0b: every household except the first
// (plaintext) drill seals its content under per-record data keys (one KMS
// key wraps them all, keyring.js), and erasures go to a hash-chained ledger
// in the backups bucket (erasures/), outside every restorable table.
const PLAINTEXT_DRILL = "synthetic-drill";
let graphInstances = new Map(), ledgerInstance = null;
function erasureLedger() {
  return ledgerInstance ||= require("./erasure").ledger({ sink: {
    list: async () => {
      const out = [];
      let ContinuationToken;
      do {
        const r = await s3.send(new ListObjectsV2Command({ Bucket: process.env.BACKUP_BUCKET, Prefix: "erasures/", ContinuationToken }));
        for (const o of r.Contents || []) out.push(JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: process.env.BACKUP_BUCKET, Key: o.Key }))).Body.transformToString()));
        ContinuationToken = r.NextContinuationToken;
      } while (ContinuationToken);
      return out;
    },
    // Written only if absent: an entry is never replaced.
    put: async (name, e) => s3.send(new PutObjectCommand({ Bucket: process.env.BACKUP_BUCKET, Key: `erasures/${name}`, Body: JSON.stringify(e), ContentType: "application/json",
      ServerSideEncryption: "AES256", IfNoneMatch: "*" })),
  } });
}
// Synthetic households wrap to the drill key only; every other to each of
// your active recovery keys (the registry below).
function graphKek() {
  const { KMSClient } = require("@aws-sdk/client-kms");
  return require("./keyring").kmsKek({ kms: new KMSClient({}), keyId: process.env.GRAPH_KEK_ARN });
}
function graphVault(household) {
  const recoveryPublicKey = household.startsWith("synthetic-") ? process.env.GRAPH_DRILL_RECOVERY_PUBLIC_KEY || null : activeRecoveryKeys;
  return require("./keyring").keyring({ dynamo, table: process.env.GRAPH_KEYS_TABLE, kek: graphKek(),
    recoveryPublicKey, erased: () => erasureLedger().refused(), scope: household });
}

// ── Your recovery keys (recoverykeys.js) ────────────────────────────────────
// One per device, each made there; only public keys come here. The registry
// is RECOVERYKEYS#<domain> in the intel table (each version also kept as
// RECOVERYKEYSV#<domain>#<v>), every change one of your journaled decisions,
// written in the same transaction. The key configured in the stack counts as
// active until the registry records it.
const RK_DOMAIN = "owner";
let rkCache = null;
async function recoveryRegistry() {
  const r = await dynamo.send(new GetItemCommand({ TableName: process.env.INTEL_TABLE_NAME, Key: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `RECOVERYKEYS#${RK_DOMAIN}` } }, ConsistentRead: true }));
  const state = r.Item ? require("./journal").fromAttr({ M: r.Item }) : null;
  return require("./recoverykeys").effective(state, process.env.GRAPH_RECOVERY_PUBLIC_KEY || null);
}
async function activeRecoveryKeys() {
  if (!rkCache || rkCache.at < Date.now() - 60000) rkCache = { at: Date.now(), keys: require("./recoverykeys").active(await recoveryRegistry()).map(k => k.publicKey) };
  return rkCache.keys;
}
async function saveRegistry(prev, next, action, details) {
  const dec = await intel.decisionPut({ action: `graph-recovery-key-${action}`, outcome: "recorded", actor: "owner", trusted: true, category: "graph", details });
  const v = prev.version + 1;
  const rec = { ...next, version: v, domain: RK_DOMAIN, decisionId: dec.decisionId, at: dec.decidedAt };
  const item = sk => ({ PK: { S: `USER#${OWNER_SUB}` }, SK: { S: sk }, ...require("./journal").toAttr(rec).M });
  await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put },
    { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: item(`RECOVERYKEYS#${RK_DOMAIN}`),
      ConditionExpression: prev.version ? "version = :v" : "attribute_not_exists(SK)", ...(prev.version ? { ExpressionAttributeValues: { ":v": { N: String(prev.version) } } } : {}) } },
    { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: item(`RECOVERYKEYSV#${RK_DOMAIN}#${String(v).padStart(6, "0")}`), ConditionExpression: "attribute_not_exists(SK)" } }] }));
  rkCache = null;
  return rec;
}
// The re-wrap, inside this Lambda: every live key in your recovery domain
// gets a wrap for each active key and loses the revoked ones'; erased keys
// are never touched. Counts only; no key material leaves keyring.js.
async function recoveryRewrap({ dryRun = false } = {}) {
  const rk = require("./recoverykeys"), st = await recoveryRegistry();
  const r = await require("./keyring").rewrapRecovery({ dynamo, table: process.env.GRAPH_KEYS_TABLE, kek: graphKek(), active: rk.active(st).map(k => k.publicKey),
    revoked: rk.list(st).filter(k => k.status === "revoked").map(k => k.rkid), domain: rk.domain(st), refused: await erasureLedger().refused(), dryRun });
  if (!dryRun) {
    // A replacement retires the key it replaces once it covers every live key.
    let cur = st;
    for (const due of rk.replacementsDue(st, r.coverage, r.inDomain)) {
      cur = await saveRegistry(cur, rk.revoke(cur, due.revoke, `replaced by ${due.by}`, new Date().toISOString()), "replaced", { revoked: due.revoke, by: due.by });
    }
    if (cur !== st) return { ...r, then: await recoveryRewrap() };
  }
  if (!dryRun) console.log("Recovery re-wrap:", JSON.stringify({ ...r, failed: r.failed.length }));
  // The identifier keys follow the same recovery keys.
  if (!dryRun) r.identifierKeys = await identifierKeyStore().rewrap().catch(e => ({ error: e.message }));
  return r;
}
async function recoveryKeysView() {
  const rk = require("./recoverykeys"), st = await recoveryRegistry();
  const cov = await recoveryRewrap({ dryRun: true });
  return { version: st.version, keys: rk.list(st).map(({ challenge, ...k }) => ({ ...k, checkPending: challenge ? challenge.kind : null })),
    coverage: cov.coverage, liveKeys: cov.inDomain, erasedSkipped: cov.erasedSkipped, readiness: rk.readiness(st, cov.coverage, cov.inDomain),
    gate: gateView(await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`)) };
}
async function registerRecoveryKey({ publicKey, label, replaces } = {}) {
  const kr = require("./keyring"), rk = require("./recoverykeys");
  const pub = kr.normalizePublicKey(publicKey);
  const st = await recoveryRegistry();
  const drill = process.env.GRAPH_DRILL_RECOVERY_PUBLIC_KEY ? [kr.recoveryKeyId(process.env.GRAPH_DRILL_RECOVERY_PUBLIC_KEY)] : [];
  const next = rk.register(st, { publicKey: pub, label, replaces: replaces || null }, new Date().toISOString(), drill);
  const rkid = kr.recoveryKeyId(pub);
  await saveRegistry(st, next, replaces ? "replace" : "register", { rkid, label: next.keys[rkid].label, replaces: replaces || null });
  return { status: 200, body: { rkid, status: "pending", next: "ask for a possession check and answer it on the device" } };
}
// A check for the device: possession (a fresh secret wrapped to a pending
// key) or recovery (a live key, freshly made and stored like every data key,
// read back through this key's own wrap).
// via: who carried the check out at your request (recorded with it).
const viaOf = via => via ? String(via).slice(0, 120) : null;
async function challengeRecoveryKey(rkid, { kind, via, copy } = {}) {
  const kr = require("./keyring"), rk = require("./recoverykeys");
  const st = await recoveryRegistry();
  const k = st.keys[rkid];
  if (!k) return { status: 404, body: { error: "no such key" } };
  const want = kind || (k.status === "pending" ? "possession" : "recovery");
  let c;
  if (want === "possession") c = kr.challengeFor(k.publicKey, `check:possession:${rkid}:${Date.now()}`);
  else {
    if (k.status !== "active") return { status: 409, body: { error: "a recovery check needs an active key" } };
    const vault = graphVault("owner-canary"), unit = `canary:${rkid}:${new Date().toISOString()}`;
    const secret = await vault.dataKey(unit, { create: true });
    const it = (await dynamo.send(new GetItemCommand({ TableName: process.env.GRAPH_KEYS_TABLE, Key: { K: { S: `DEK#${unit}` } }, ConsistentRead: true }))).Item;
    const w = kr.wrapsOf(it).find(x => x.rkid === rkid);
    if (!w) return { status: 409, body: { error: "the new live key has no wrap for this key yet: try again in a minute" } };
    c = kr.challengeOf(w, unit, secret);
    vault.forget();
  }
  const backup = copy === "backup" ? "backup" : null;
  await saveRegistry(st, rk.issue(st, rkid, { kind: want, answerHash: c.answerHash, unit: c.challenge.unit, copy: backup }, new Date().toISOString()), backup ? "backup-check" : `${want}-check`, { rkid, unit: c.challenge.unit, copy: backup, via: viaOf(via) });
  return { status: 200, body: { kind: want, copy: backup, check: c.challenge } };
}
async function answerRecoveryKey(rkid, { answer, via } = {}) {
  const kr = require("./keyring"), rk = require("./recoverykeys");
  const st = await recoveryRegistry();
  const k = st.keys[rkid];
  if (!k?.challenge) return { status: 409, body: { error: "ask for a check first" } };
  const kind = k.challenge.kind, backup = k.challenge.copy === "backup";
  const next = rk.answer(st, rkid, kr.fingerprintHash(answer || "") === k.challenge.answerHash, new Date().toISOString());
  // A backup check proves the backup's key and passphrase open a live key; that
  // it was the emailed copy is your statement (recorded as such).
  await saveRegistry(st, next, kind === "possession" ? "activated" : backup ? "backup-verified" : "recovery-verified",
    { rkid, unit: k.challenge.unit, via: viaOf(via), ...(backup ? { copy: "backup", copyIs: "owner-stated" } : {}) });
  const rewrap = kind === "possession" ? await recoveryRewrap() : null;
  return { status: 200, body: { rkid, status: next.keys[rkid].status, recoveryVerifiedAt: next.keys[rkid].recoveryVerifiedAt, backupVerifiedAt: next.keys[rkid].backupVerifiedAt || null, rewrap } };
}
async function revokeRecoveryKey(rkid, { reason } = {}) {
  const rk = require("./recoverykeys");
  const st = await recoveryRegistry();
  await saveRegistry(st, rk.revoke(st, rkid, reason, new Date().toISOString()), "revoked", { rkid, reason: reason || null });
  return { status: 200, body: { rkid, status: "revoked", rewrap: await recoveryRewrap() } };
}
function graphStore(household) {
  if (!graphInstances.has(household)) graphInstances.set(household, require("./graph").graphstore({ dynamo, table: process.env.GRAPH_TABLE_NAME, household,
    vault: household === PLAINTEXT_DRILL ? null : graphVault(household), erasures: erasureLedger() }));
  return graphInstances.get(household);
}
// { graphVerify: { household } }: every invariant, with journal references
// checked against the journal and erasures against the copies outside the table.
async function graphVerify({ household = DRILL_HOUSEHOLD } = {}) {
  const decisionIds = new Set();
  let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: process.env.INTEL_TABLE_NAME, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: "DECISION#" } }, ProjectionExpression: "decisionId", ExclusiveStartKey }));
    for (const it of r.Items || []) decisionIds.add(it.decisionId.S);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return { household, ...(await graphStore(household).verify({ decisionIds })) };
}
// { phase3Estimate: { month } }: this month's Phase 3 costs, tagged (in the
// budget) and untagged (exports, Bedrock evaluation runs, Lambda), from what
// the graph and the journal hold (phase3cost.js). Read-only.
async function phase3Estimate({ month = new Date().toISOString().slice(0, 7) } = {}) {
  const graphItems = [];
  let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new ScanCommand({ TableName: process.env.GRAPH_TABLE_NAME, ExclusiveStartKey }));
    graphItems.push(...(r.Items || []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const recorded = graphItems.filter(it => String(it.recordedAt?.S || "").startsWith(month));
  // A version is three puts (envelope, content, pointer); an alias version two.
  const writes = recorded.reduce((n, it) => n + (it.ns ? 2 : 3), 0);
  const evalRuns = [];
  ExclusiveStartKey = undefined;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: process.env.INTEL_TABLE_NAME, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: "EVALRUN#" } }, ExclusiveStartKey }));
    for (const it of r.Items || []) evalRuns.push({ task: it.manifest?.M?.task?.S || "", estimate: Number(it.estimate?.N || 0), startedAt: it.startedAt?.S || "" });
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return require("./phase3cost").estimate({ month, tableBytes: Buffer.byteLength(JSON.stringify(graphItems)), writesThisMonth: writes,
    readsThisMonth: writes * 10, evalRuns, directInvokes: 0 });
}

// { graphErasureDrill: { action } } -- synthetic households only, never a
// real one, never an agent or the automatic run: seed (two people, one's own
// diary, a co-owned laptop, a router, aliases), erase { entityId | personId },
// rotate (the lookup key), status (the ledger), verify.
const ERASURE_DRILL = "synthetic-erasure";
async function graphErasureDrill({ action = "status", entityId, personId } = {}) {
  const g = graphStore(ERASURE_DRILL);
  const sys = { principal: { kind: "system", id: "stage-3.0b-drill" }, source: "system", authenticity: "unknown", confidence: "proposed" };
  if (action === "status") return erasureLedger().status();
  if (action === "verify") return graphVerify({ household: ERASURE_DRILL });
  if (action === "rotate") return g.rotateLookup(sys);
  if (action === "erase") return g.erase(entityId ? { entityId } : { personId }, sys);
  if (action !== "seed") return { error: "action is seed, erase, rotate, status or verify" };
  if ((await g.byType("person")).length) return { seeded: false, why: "already seeded" };
  const ana = await g.putEntity({ type: "person", label: "Synthetic Ana", attributes: { born: "1980-01-02" } }, sys);
  await g.putEntity({ id: ana.id, type: "person", label: "Synthetic Ana", attributes: { born: "1980-01-02" }, ownership: { subjectPerson: ana.id }, expectedVersion: 1 }, sys);
  const ben = await g.putEntity({ type: "person", label: "Synthetic Ben" }, sys);
  const diary = await g.putEntity({ type: "document", label: "Synthetic diary of Ana", attributes: { text: "synthetic private text" }, ownership: { subjectPerson: ana.id } }, sys);
  const laptop = await g.putEntity({ type: "item", label: "Synthetic shared laptop", ownership: { owners: [{ person: ana.id, share: 0.5 }, { person: ben.id, share: 0.5 }], sharing: "household" } }, sys);
  const router = await g.putEntity({ type: "item", label: "Synthetic router" }, sys);
  await g.putRelationship({ type: "uses", from: ana.id, to: laptop.id, attributes: { since: "2025" } }, sys);
  await g.putRelationship({ type: "connectsTo", from: laptop.id, to: router.id }, sys);
  await g.putRelationship({ type: "dependsOn", from: diary.id, to: laptop.id }, { ...sys, source: "derived", confidence: "derived" });
  await g.putAlias("email", "ana@example.invalid", ana.id, sys);
  await g.putAlias("serial", "SN-SYNTHETIC-0001", router.id, sys);
  return { seeded: true, ids: { ana: ana.id, ben: ben.id, diary: diary.id, laptop: laptop.id, router: router.id }, ...(await graphVerify({ household: ERASURE_DRILL })) };
}

// { recoveryCanary: true }: a synthetic data key (unit canary:<time>, no
// content) wrapped by the KMS key and by the owner's recovery key, so the
// next escrow export can prove the owner's offline key recovers it.
async function recoveryCanary() {
  if (!(await activeRecoveryKeys()).length) return { error: "no recovery key is active" };
  const kr = graphVault("owner-canary");
  const unit = `canary:${new Date().toISOString()}`;
  await kr.dataKey(unit, { create: true });
  return { unit, recoveryKeyIds: (await activeRecoveryKeys()).map(require("./keyring").recoveryKeyId) };
}

// ── Stage 3.1: the identity import (graphimport.js) ─────────────────────────
// The plan is made fresh from the main table, the registry, the journal and
// the rules; the owner reviews it group by group (IMPORTREVIEW#<group> in
// the intel table, each a journaled decision); the import writes only
// confirmed groups, and only once the recovery gate (GRAPHGATE: your offline
// copies verified) is open. Personal details are read from their source at
// import time, sealed under the household's keys, and never in a plan.
const IMPORT_HOUSEHOLD = "home";
const flat = s => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
async function importSources() {
  const all = await queryEvents(OWNER_SUB);
  const travellers = [];
  let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: MAIN_TABLE, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: "TRAVELER#" } }, ExclusiveStartKey }));
    for (const it of r.Items || []) { const d = require("./journal").fromAttr({ M: it }).data || {}; travellers.push({ kind: "traveler", id: d.id, name: d.name, dob: d.dob, phone: d.phone, travelerDocs: d.travelerDocs }); }
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const reg = await loadInstruments();
  const products = reg.list.filter(i => i.type === "credit_card" && i.form !== "virtual");
  const accounts = all.filter(e => e.type === "utility_account").map(e => ({ kind: "account", id: e.id, provider: e.provider || null, cardPayments: !!e.cardPayments,
    direction: e.direction || null, subscription: !!reconcile.adapterFor(e), billLines: [...new Set((e.billHistory || []).map(b => b.accountNumber).filter(Boolean))] }));
  const memberships = all.filter(e => e.type === "loyalty_account" || (e.type === "document" && e.docType === "Membership Card"))
    .map(e => { const provider = e.provider || e.venueName || null;
      // A card's rewards programme ("<Product> Rewards") belongs to its credit account.
      const card = products.find(i => i.product && provider && flat(provider).includes(flat(i.product)) && /reward/i.test(provider));
      return { kind: "membership", id: e.id, provider, hasNumber: !!String(e.accountNumber || e.memberNumber || "").trim(), travelerId: e.travelerId || null, rewardsFromInstitution: card?.institution || null }; });
  // A second cardholder: proposed only from records that name the holder --
  // the card's spending account and a statement line naming its last four --
  // matched to a traveller by first name. A proposal for you to confirm.
  const cardholders = [];
  for (const i of reg.list.filter(x => x.holder && x.holder !== "primary" && x.spendingAccountId)) {
    const acct = all.find(e => e.id === i.spendingAccountId);
    const line = all.flatMap(e => e.billHistory || []).map(b => b.accountNumber || "").find(l => l.includes(i.last4) && /[A-Za-z]{3,}/.test(l));
    const t = travellers.filter(t => t.name && acct?.provider && flat(acct.provider).includes(flat(t.name.split(" ")[0])));
    if (t.length === 1) cardholders.push({ instrumentId: i.id, travelerId: t[0].id, evidence: [`the card's spending account is named for its holder (${acct.id})`, ...(line ? ["a statement line names the holder with ··" + i.last4] : []), `${i.holder} in your registry`] });
  }
  const decisions = [];
  ExclusiveStartKey = undefined;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: process.env.INTEL_TABLE_NAME, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: "DECISION#" } }, ExclusiveStartKey }));
    for (const it of r.Items || []) {
      if (it.action?.S !== "instruments-set" || it.actor?.S !== "owner") continue;
      decisions.push({ decisionId: it.decisionId.S, decidedAt: it.decidedAt.S, instruments: (require("./journal").fromAttr(it.result)?.after || []).map(x => x.id) });
    }
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const { heads } = await execStore().ruleState();
  return { all, travellers, reg, plan: require("./graphimport").plan({ household: IMPORT_HOUSEHOLD, events: [...travellers, ...accounts, ...memberships],
    registry: { version: reg.version, instruments: reg.list }, registryDecisions: decisions, rules: [...heads.values()], cardholders }) };
}
async function graphImportDryRun() { return (await importSources()).plan; }

const intelGet = async sk => { const r = await dynamo.send(new GetItemCommand({ TableName: process.env.INTEL_TABLE_NAME, Key: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: sk } }, ConsistentRead: true }));
  return r.Item ? require("./journal").fromAttr({ M: r.Item }) : null; };
async function importReview() {
  const { plan } = await importSources();
  const gs = require("./graphimport").groups(plan);
  const reviews = {};
  for (const g of gs) reviews[g.id] = await intelGet(`IMPORTREVIEW#${IMPORT_HOUSEHOLD}#${g.id}`);
  return { household: IMPORT_HOUSEHOLD, gate: gateView(await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`)), counts: plan.counts, ruleSubjects: plan.ruleSubjects, notMoved: plan.notMoved,
    groups: gs.map(g => ({ ...g, review: reviews[g.id] ? { status: reviews[g.id].status, hash: reviews[g.id].hash, current: reviews[g.id].hash === g.hash, at: reviews[g.id].at, note: reviews[g.id].note || null } : null })) };
}
// Your decision on one group: confirm (for this exact plan) or hold.
async function reviewGroup(groupId, { action, hash, note } = {}) {
  if (!["confirm", "hold"].includes(action)) return { status: 400, body: { error: "action is confirm or hold" } };
  const g = (await importReview()).groups.find(x => x.id === groupId);
  if (!g) return { status: 404, body: { error: "no such group" } };
  if (action === "confirm" && hash !== g.hash) return { status: 409, body: { error: "the plan changed since you loaded it: review it again", hash: g.hash } };
  const dec = await intel.decisionPut({ action: `graph-import-${action}`, outcome: action === "confirm" ? "confirmed" : "held", actor: "owner", trusted: true, category: "graph",
    details: { household: IMPORT_HOUSEHOLD, group: groupId, hash: g.hash, entities: g.entities, relationships: g.relationships, note: note ? String(note).slice(0, 300) : null } });
  const rec = { group: groupId, status: action === "confirm" ? "confirmed" : "held", hash: g.hash, decisionId: dec.decisionId, at: dec.decidedAt, note: note ? String(note).slice(0, 300) : null };
  await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put },
    { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `IMPORTREVIEW#${IMPORT_HOUSEHOLD}#${groupId}` }, ...require("./journal").toAttr(rec).M } } }] }));
  return { status: 200, body: rec };
}
// The recovery gate: you state that your offline copies are made and verified.
// It also needs two independent recovery keys, each with a passed possession
// and recovery check and a wrap on every live key.
async function openGate({ offlineCopies, verified, note } = {}) {
  if (!(Number(offlineCopies) >= 2) || verified !== true) return { status: 400, body: { error: "the gate opens when at least two offline copies are made and each verified" } };
  const view = await recoveryKeysView();
  if (!view.readiness.ok) return { status: 409, body: { error: "two independent recovery keys must each pass their checks and cover every live key first", readiness: view.readiness } };
  const keys = view.readiness.keys.filter(k => k.possession && k.recovery && k.complete).map(k => k.rkid);
  const dec = await intel.decisionPut({ action: "graph-recovery-gate", outcome: "recorded", actor: "owner", trusted: true, category: "graph",
    details: { household: IMPORT_HOUSEHOLD, offlineCopies: Number(offlineCopies), recoveryKeys: keys, registryVersion: view.version, note: note || null } });
  const prev = await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`);
  const rec = { open: true, mode: "permanent", offlineCopies: Number(offlineCopies), recoveryKeyIds: keys, registryVersion: view.version, decisionId: dec.decisionId, at: dec.decidedAt,
    supersedes: require("./recoverykeys").isException(prev) ? prev.decisionId : null };
  await putGate(rec, dec.put);
  return { status: 200, body: rec };
}
const putGate = (rec, journalPut) => dynamo.send(new TransactWriteItemsCommand({ TransactItems: [...(journalPut ? [{ Put: journalPut }] : []),
  { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `GRAPHGATE#${IMPORT_HOUSEHOLD}` }, ...require("./journal").toAttr(rec).M } } }] }));
// The gate as shown and as the import reads it: an exception past its expiry is closed.
const gateView = g => g ? { ...g, open: require("./recoverykeys").gateOpen(g) } : null;

// A temporary gate exception (your decision): while the offline copies can't
// be made, each ready key's encrypted backup copy, kept outside this AWS
// account, has passed a recovery check in the last 24 hours. It expires;
// the offline copies stay outstanding and the permanent gate is unchanged.
const EXCEPTION_RISKS = [
  "Each key's backup copy is stored outside this AWS account, protected only by its own passphrase; whoever gets the copy and that passphrase can open data keys from a copy of the key table.",
  "The copy's storage (an email mailbox) can't be reliably deleted: treat it as permanent; if its passphrase is ever exposed, revoke and replace the key.",
  "That the checked file was the stored backup is the owner's statement; the check proves only that a copy of the key and its passphrase open a live key.",
  "Offline copies are not made: they remain outstanding, and losing a device and its backup together loses that key.",
  "A key without a checked backup copy exists only on its own device for the exception's duration; losing that device loses that key (the other key still recovers everything).",
  "At expiry the exception stops admitting imports; data already imported stays, recoverable from the keys and their copies.",
];
async function openGateException({ storage, days, acknowledged, note } = {}) {
  const rk = require("./recoverykeys");
  const d = Number(days || 10);
  if (!(d >= 1 && d <= rk.EXCEPTION_MAX_DAYS)) return { status: 400, body: { error: `an exception lasts 1 to ${rk.EXCEPTION_MAX_DAYS} days` } };
  if (acknowledged !== true) return { status: 400, body: { error: "acknowledge the exception's risks first" } };
  if (!String(storage || "").trim()) return { status: 400, body: { error: "say where the encrypted backup copies are kept" } };
  const prev = await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`);
  if (prev?.open && prev.mode !== "temporary-exception") return { status: 409, body: { error: "the recovery gate is already open with your offline copies" } };
  if (rk.isException(prev) && rk.gateOpen(prev)) return { status: 409, body: { error: `an exception is already open until ${prev.expiresAt}` } };
  const view = await recoveryKeysView(), st = await recoveryRegistry();
  const ready = rk.exceptionReady(st, view.readiness);
  if (!ready.ok) return { status: 409, body: { error: view.readiness.ok ? "at least one key's backup copy needs a backup check in the last 24 hours" : "two independent recovery keys must each pass their checks and cover every live key first", missing: ready.missing } };
  const expiresAt = new Date(Date.now() + d * 86400e3).toISOString();
  const details = { household: IMPORT_HOUSEHOLD, mode: "temporary-exception", days: d, expiresAt, storage: String(storage).trim().slice(0, 80), backups: ready.keys.filter(k => !ready.missing.includes(k.rkid)),
    withoutBackup: ready.keys.filter(k => ready.missing.includes(k.rkid)).map(k => ({ rkid: k.rkid, label: k.label, copy: "its own device only" })),
    offlineCopies: 0, offlineCopiesOutstanding: true, permanentRequirement: "at least two offline copies, each verified", risks: EXCEPTION_RISKS, registryVersion: view.version, note: note || null };
  const dec = await intel.decisionPut({ action: "graph-gate-exception", outcome: "recorded", actor: "owner", trusted: true, category: "graph", details });
  const rec = { open: true, ...details, recoveryKeyIds: ready.keys.map(k => k.rkid), reminders: [], decisionId: dec.decisionId, at: dec.decidedAt };
  await putGate(rec, dec.put);
  return { status: 200, body: rec };
}
// Daily (with the erasure check): reminders before an exception expires, and
// its close at expiry, journaled. Sent to the owner's alert email.
// Withdrawing a gate decision recorded in error (your decision): the gate
// closes; the decision it withdraws stays in the journal, named here.
async function withdrawGate({ reason } = {}) {
  const prev = await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`);
  if (!prev?.open) return { status: 409, body: { error: "the recovery gate isn't open" } };
  if (!String(reason || "").trim()) return { status: 400, body: { error: "say why it's withdrawn" } };
  const dec = await intel.decisionPut({ action: "graph-recovery-gate-withdrawn", outcome: "recorded", actor: "owner", trusted: true, category: "graph",
    details: { household: IMPORT_HOUSEHOLD, withdraws: prev.decisionId, withdrawnMode: prev.mode || "permanent", recordedOfflineCopies: Number(prev.offlineCopies || 0), reason: String(reason).trim().slice(0, 200) } });
  const rec = { open: false, mode: "withdrawn", withdraws: prev.decisionId, reason: String(reason).trim().slice(0, 200), decisionId: dec.decisionId, at: dec.decidedAt };
  await putGate(rec, dec.put);
  return { status: 200, body: rec };
}
async function gateExceptionCheck(now = Date.now()) {
  const rk = require("./recoverykeys");
  const g = await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`);
  const due = rk.remindersDue(g, now);
  if (!due.length) return { reminders: [] };
  const expired = due.includes("expired"), when = new Date(g.expiresAt).toUTCString().slice(0, 22);
  const text = expired
    ? `LifeDeck's temporary recovery gate exception expired (${when} UTC). No further imports until the gate opens: make two offline copies of your recovery keys (USB), verify each, then open the recovery gate in Systems -> Recovery keys.`
    : `LifeDeck's temporary recovery gate exception expires ${when} UTC. Before then: make two offline copies of your recovery keys (USB), verify each, and open the recovery gate in Systems -> Recovery keys. The offline copies are still outstanding.`;
  if (process.env.ALERT_TOPIC_ARN) await new (require("@aws-sdk/client-sns").SNSClient)({}).send(new (require("@aws-sdk/client-sns").PublishCommand)({ TopicArn: process.env.ALERT_TOPIC_ARN,
    Subject: expired ? "LifeDeck: recovery gate exception expired" : "LifeDeck: recovery gate exception expires soon", Message: text }));
  const rec = { ...g, reminders: [...(g.reminders || []), ...due], ...(expired ? { open: false, expiredAt: new Date(now).toISOString() } : {}) };
  const dec = expired ? await intel.decisionPut({ action: "graph-gate-exception-expired", outcome: "recorded", actor: "system", trusted: false, category: "graph",
    details: { household: IMPORT_HOUSEHOLD, exceptionDecisionId: g.decisionId, expiresAt: g.expiresAt, offlineCopiesOutstanding: true } }) : null;
  await putGate(rec, dec?.put);
  console.log(JSON.stringify({ gateException: { reminders: due, expired } }));
  return { reminders: due, expired };
}
async function runImport() {
  const gate = gateView(await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`));
  if (!gate?.open) return { status: 409, body: { error: gate?.mode === "temporary-exception" ? "the temporary recovery gate exception has expired: make and verify your offline copies, then open the gate" : "the recovery gate isn't open: make and verify your offline recovery copies first" } };
  const { plan, all, travellers, reg } = await importSources();
  const gi = require("./graphimport");
  const gs = gi.groups(plan);
  const confirmations = new Map();
  for (const g of gs) { const r = await intelGet(`IMPORTREVIEW#${IMPORT_HOUSEHOLD}#${g.id}`); if (r) confirmations.set(g.id, r); }
  const byKey = new Map(plan.entities.map(e => [e.key, e]));
  const sourceOf = async (e, id) => {
    const full = byKey.get(e.key) || e;
    const [kind, ref] = e.key.split(/:(.*)/s);
    if (kind === "traveler") { const t = travellers.find(x => x.id === ref) || {}; return { label: t.name || e.label, attributes: { dob: t.dob || null, phone: t.phone || null, travelerDocs: t.travelerDocs || null }, ownership: { sharing: "private", subjectPerson: id }, sensitivity: "identity" }; }
    if (kind === "member") { const m = all.find(x => x.id === ref) || {}; return { label: e.label, attributes: { accountNumber: m.accountNumber || null, source: full.source } }; }
    if (kind === "ins") { const i = reg.list.find(x => x.id === ref) || {}; return { label: e.label, attributes: { ...full.attributes, institution: i.institution, product: i.product, source: full.source }, sensitivity: "financial" }; }
    return { label: e.label, attributes: { ...(full.attributes || {}), source: full.source || null } };
  };
  const decide = async (grp, facts, reviewDecisionId) => {
    const dec = await intel.decisionPut({ action: "graph-import", outcome: "imported", actor: "owner", trusted: true, category: "graph",
      details: { household: IMPORT_HOUSEHOLD, group: grp.id, hash: grp.hash, reviewDecisionId, facts: facts.length } });
    return { principal: { kind: "person", id: "owner" }, source: "owner", authenticity: "verified", confidence: "confirmed",
      decision: { decisionId: dec.decisionId, actor: "owner", authority: { level: "explicit", by: "owner" }, establishes: facts }, journalPut: dec.put };
  };
  return { status: 200, body: { results: await gi.importGroups({ groups: gs, confirmations, gate, g: graphStore(IMPORT_HOUSEHOLD), sourceOf, decide }) } };
}

// The import runs in the background (it outlasts API Gateway's 29 s), one
// at a time: IMPORTRUN#<household> is the lock (a lease) and the last run's
// outcome, which the review card polls.
const IMPORT_LEASE_MS = 10 * 60e3;
async function startImport() {
  const gate = gateView(await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`));
  if (!gate?.open) return runImport();                      // the same refusal, at once
  const now = Date.now(), runId = require("./ids").newId("run");
  try {
    await dynamo.send(new PutItemCommand({ TableName: process.env.INTEL_TABLE_NAME,
      Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `IMPORTRUN#${IMPORT_HOUSEHOLD}` }, ...require("./journal").toAttr({ runId, state: "running", startedAt: new Date(now).toISOString(), leaseUntil: now + IMPORT_LEASE_MS }).M },
      ConditionExpression: "attribute_not_exists(PK) OR #s <> :r OR leaseUntil < :now", ExpressionAttributeNames: { "#s": "state" },
      ExpressionAttributeValues: { ":r": { S: "running" }, ":now": { N: String(now) } } }));
  } catch (err) {
    if (err.name === "ConditionalCheckFailedException") return { status: 409, body: { error: "an import is already running: wait for it to finish", ...(await intelGet(`IMPORTRUN#${IMPORT_HOUSEHOLD}`)) } };
    throw err;
  }
  await new LambdaClient({}).send(new InvokeCommand({ FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME, InvocationType: "Event",
    Payload: Buffer.from(JSON.stringify({ graphImportRun: { runId } })) }));
  return { status: 202, body: { runId, state: "running" } };
}
async function graphImportRun({ runId }) {
  const run = await intelGet(`IMPORTRUN#${IMPORT_HOUSEHOLD}`);
  if (run?.runId !== runId || run.state !== "running") return { skipped: "not the running import" };
  let out;
  try { const r = await runImport(); out = r.status === 200 ? { state: "done", results: r.body.results } : { state: "refused", error: r.body.error }; }
  catch (err) { console.error("Graph import failed:", err.message); out = { state: "failed", error: String(err.message).slice(0, 300) }; }
  await dynamo.send(new PutItemCommand({ TableName: process.env.INTEL_TABLE_NAME,
    Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `IMPORTRUN#${IMPORT_HOUSEHOLD}` }, ...require("./journal").toAttr({ runId, ...out, startedAt: run.startedAt, finishedAt: new Date().toISOString() }).M } }));
  console.log(JSON.stringify({ graphImportRun: { runId, state: out.state, groups: (out.results || []).length } }));
  return out;
}

// Stage 3.1 closure (read-only): every planned entity resolves by its import
// alias to one active entity of the planned type, every planned link is in
// force, nothing active is outside the plan, each group's confirmation is for
// the current plan, and a re-run would write nothing. Counts only.
async function graphImportVerify() {
  const { plan } = await importSources();
  return require("./graphcheck").verifyImport({ plan, g: graphStore(IMPORT_HOUSEHOLD), confirmationOf: id => intelGet(`IMPORTREVIEW#${IMPORT_HOUSEHOLD}#${id}`) });
}

// The restore drill (RUNBOOK -> Knowledge graph, Stage 3.0 gate), over
// restore-drill-* tables only: graph.verify on the restored graph (sealed
// content opened with the live key table) with the restored journal's
// decision ids, then item by item against live. Read-only; counts only.
async function graphRestoreDrill({ graphTable, journalTable, households = [IMPORT_HOUSEHOLD, DRILL_HOUSEHOLD, "synthetic-erasure"] } = {}) {
  for (const t of [graphTable, journalTable]) if (!/^restore-drill-[a-z0-9-]+$/.test(t || "")) return { error: "only restore-drill-* tables" };
  const decisionIds = new Set();
  let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: journalTable, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: "DECISION#" } }, ProjectionExpression: "decisionId", ExclusiveStartKey }));
    for (const it of r.Items || []) decisionIds.add(it.decisionId.S);
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const out = { journalDecisions: decisionIds.size, households: {} };
  for (const hh of households) {
    const restored = require("./graph").graphstore({ dynamo, table: graphTable, household: hh, vault: hh === PLAINTEXT_DRILL ? null : graphVault(hh), erasures: erasureLedger() });
    out.households[hh] = await require("./graphcheck").restoreCompare({ restored, live: graphStore(hh), decisionIds });
  }
  // The identifier keys restored with the journal: each canary through KMS.
  const ik = identifierKeyStore(journalTable);
  try { out.identifierKeys = await ik.verify(); } finally { ik.forget(); }
  return out;
}

// ── Protected values (masking.js, FUTURE_ARCHITECTURE §18.17) ─────────────
// The Inbox as shown: the email's identifiers and secrets masked in every
// text the card shows; the stored email is unchanged (it's the evidence).
function maskInboxItem(it) {
  const m = require("./masking");
  const out = { ...it };
  if (typeof out.raw_json === "string") { try { out.raw_json = JSON.stringify(m.maskRecord(JSON.parse(out.raw_json))); } catch { out.raw_json = m.maskText(out.raw_json).text; } }
  for (const k of ["title", "auto_summary", "email_body_preview", "notes"]) if (typeof out[k] === "string") out[k] = m.maskText(out[k]).text;
  if (out.plan?.text) out.plan = { ...out.plan, text: m.maskText(out.plan.text).text };
  return out;
}
// A decision request carrying masked values (from the masked card): put
// back from that item's stored email only (masking.restoreFromSource).
function unmaskFromEmail(body, item) {
  let raw = {}; try { raw = JSON.parse(item?.raw_json?.S || item?.raw_json || "{}"); } catch {}
  try { return { ok: true, body: JSON.stringify(require("./masking").restoreFromSource(JSON.parse(body), raw)) }; }
  catch { return { ok: false }; }
}
// Your reveal of one protected value (the owner only: this API refuses
// everyone else). Journaled as which record, which field and what kind,
// never the value; nothing is logged.
async function revealProtected({ eventId, path } = {}) {
  if (!eventId || !path) return { status: 400, body: { error: "name the record and the field" } };
  const r = await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: `EVENT#${eventId}` } }));
  const found = require("./masking").revealAt(r.Item?.data, path);
  if (!found) return { status: 404, body: { error: "nothing protected there" } };
  await intel.record({ action: "protected-reveal", outcome: "revealed", actor: "owner", trusted: true, category: "items",
    details: { eventId, path: String(path).slice(0, 120), kind: found.kind } });
  return { status: 200, body: { value: found.value, kind: found.kind } };
}

// ── Personal Items (Stage 3.3, development; FUTURE_ARCHITECTURE §18.16) ──────
// Inventory (Notes) stays authoritative: these read it and plan, nothing is
// imported. Your review of a group and the criticality you set are your
// journaled decisions, kept against the exact plan (IMPORTREVIEW#items#,
// ITEMCRIT#); neither writes the graph or Inventory.
const ITEM_HOUSEHOLD = "items";
const itemSources = () => { try { return JSON.parse(process.env.ITEM_SOURCES || "{}"); } catch { return {}; } };
async function itemPlan() {
  const ip = require("./itemplan");
  const notes = (await queryEvents(OWNER_SUB)).filter(e => e.type === "note");
  const src = itemSources();
  const p = ip.plan({ notes, sources: src, merged: src.merged || [] });
  return { p, groups: ip.groups(p) };
}
const CRITICALITY = ["critical", "important", "routine", "none"];
// Each open question of the plan, by a stable id (what it is about, not its
// wording), with the names of the records it's about and your answer.
const questionId = c => "q_" + require("crypto").createHash("sha256").update(`${c.kind}|${[c.key, ...(c.keys || [])].filter(Boolean).sort().join(",")}`).digest("hex").slice(0, 12);
function questionsOf(p, groups) {
  const label = new Map(p.entities.map(e => [e.key, e.label]));
  return groups.flatMap(g => g.conflicts.map(c => ({ id: questionId(c), group: g.id, groupTitle: g.title, kind: c.kind, why: c.why,
    about: [c.key, ...(c.keys || [])].filter(Boolean).map(k => ({ key: k, label: label.get(k) || k.replace(/^[a-z]+:/, "").replace(/-/g, " ") })) })));
}
async function itemsView() {
  const { p, groups } = await itemPlan();
  const reviews = {}, crit = {};
  for (const g of groups) { const r = await intelGet(`IMPORTREVIEW#${ITEM_HOUSEHOLD}#${g.id}`); if (r) reviews[g.id] = { ...r, current: r.hash === g.hash }; }
  for (const e of p.entities.filter(x => x.type === "item")) { const c = await intelGet(`ITEMCRIT#${e.key}`); if (c) crit[e.key] = { level: c.level, note: c.note || null, at: c.at }; }
  const questions = [];
  for (const q of questionsOf(p, groups)) { const a = await intelGet(`ITEMQ#${ITEM_HOUSEHOLD}#${q.id}`); questions.push({ ...q, answer: a ? { status: a.status, note: a.note || null, at: a.at } : null }); }
  const label = new Map(p.entities.map(e => [e.key, e.label]));
  const links = (await itemLinks()).map(l => ({ ...l, fromLabel: label.get(l.from) || null, toLabel: label.get(l.to) || null, missing: !label.has(l.from) || !label.has(l.to) }));
  return { inventoryAuthoritative: true, imported: false, counts: p.counts, groups: groups.map(g => ({ ...g, review: reviews[g.id] || null })), criticality: crit, questions, links,
    gate: gateView(await intelGet(`GRAPHGATE#${IMPORT_HOUSEHOLD}`)) };
}
// Your connections between Personal Items (itemlinks.js): one record per
// edge (ITEMLINK#items#<id>), active or removed, each naming the decision
// that made or removed it. Not the graph and not Inventory: imported later
// with the items, as your confirmed relationships.
async function itemLinks({ all = false } = {}) {
  const out = []; let ExclusiveStartKey;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: process.env.INTEL_TABLE_NAME, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: `ITEMLINK#${ITEM_HOUSEHOLD}#` } }, ExclusiveStartKey, ConsistentRead: true }));
    out.push(...(r.Items || []).map(it => require("./journal").fromAttr({ M: it })));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out.filter(l => all || l.status === "active").map(({ PK, SK, ...l }) => l);
}
// Add and remove connections in one decision of yours (journaled with them,
// in one transaction): { add: [{ type: network|power|poe, via, from, to }],
// remove: [linkId], note }. Duplicates are reported, not added; a link back
// the other way or a loop is refused; nothing else is written.
async function changeItemLinks({ add = [], remove = [], note } = {}) {
  if (!Array.isArray(add) || !Array.isArray(remove) || add.length + remove.length === 0) return { status: 400, body: { error: "add or remove at least one connection" } };
  if (add.length + remove.length > 60) return { status: 400, body: { error: "at most 60 changes at once" } };
  const il = require("./itemlinks");
  const { p } = await itemPlan();
  const items = new Set(p.entities.filter(e => e.type === "item").map(e => e.key));
  const merged = new Map((itemSources().merged || []).map(m => [`thing:${m.from}`, `thing:${m.to}`]));
  const all = await itemLinks({ all: true }), active = all.filter(l => l.status === "active");
  const gone = new Set(remove.map(String));
  const planned = il.plan(active.filter(l => !gone.has(l.id)), add, items, merged);
  const removing = active.filter(l => gone.has(l.id));
  if (!planned.add.length && !removing.length) return { status: 200, body: { added: [], removed: [], already: planned.already.map(l => l.id), refused: planned.refused } };
  const dec = await intel.decisionPut({ action: "item-links", outcome: "recorded", actor: "owner", trusted: true, category: "items",
    details: { added: planned.add.map(({ id, type, via, from, to, redundant }) => ({ id, type, via, from, to, ...(redundant ? { redundant } : {}) })), removed: removing.map(l => l.id), refused: planned.refused.length, note: note ? String(note).slice(0, 200) : null, imports: false } });
  const key = id => ({ PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `ITEMLINK#${ITEM_HOUSEHOLD}#${id}` } });
  const toAttr = require("./journal").toAttr;
  const items_ = [{ Put: dec.put },
    ...planned.add.map(l => { const prev = all.find(x => x.id === l.id);
      return { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { ...key(l.id), ...toAttr({ ...l, status: "active", decisionId: dec.decisionId, at: dec.decidedAt,
        history: [...(prev?.history || []), ...(prev ? [{ status: prev.status, decisionId: prev.decisionId, at: prev.at }] : [])] }).M },
        ConditionExpression: prev ? "#s = :removed" : "attribute_not_exists(SK)", ...(prev ? { ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":removed": { S: "removed" } } } : {}) } }; }),
    ...removing.map(l => ({ Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { ...key(l.id), ...toAttr({ ...l, status: "removed", decisionId: dec.decisionId, at: dec.decidedAt,
      history: [...(l.history || []), { status: "active", decisionId: l.decisionId, at: l.at }] }).M },
      ConditionExpression: "#s = :active", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":active": { S: "active" } } } }))];
  try { await dynamo.send(new TransactWriteItemsCommand({ TransactItems: items_ })); }
  catch (err) { if (err.name === "TransactionCanceledException") return { status: 409, body: { error: "the connections changed meanwhile: reload and try again" } }; throw err; }
  return { status: 200, body: { added: planned.add, removed: removing.map(l => l.id), already: planned.already.map(l => l.id), refused: planned.refused, decisionId: dec.decisionId } };
}
// Your answer to one open question (answered, with what you decided; or
// later). Journaled and kept against the question; it changes nothing else:
// Inventory stays the record (edit it there to change the plan) and nothing
// is imported.
async function answerItemQuestion(qid, { status, note } = {}) {
  if (!["answered", "later", "open"].includes(status)) return { status: 400, body: { error: "answered, later or open" } };
  const { p, groups } = await itemPlan();
  const q = questionsOf(p, groups).find(x => x.id === qid);
  if (!q) return { status: 404, body: { error: "that question is no longer open in the plan" } };
  const text = note ? String(note).slice(0, 500) : null;
  if (status === "answered" && !text) return { status: 400, body: { error: "say what you decided" } };
  const dec = await intel.decisionPut({ action: "item-question", outcome: status, actor: "owner", trusted: true, category: "items",
    details: { question: qid, group: q.group, kind: q.kind, about: q.about.map(a => a.key), note: text, imports: false } });
  const rec = { question: qid, status, note: text, decisionId: dec.decisionId, at: dec.decidedAt };
  await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put },
    { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `ITEMQ#${ITEM_HOUSEHOLD}#${qid}` }, ...require("./journal").toAttr(rec).M } } }] }));
  return { status: 200, body: rec };
}
async function reviewItemGroup(groupId, { action, hash, note } = {}) {
  if (!["confirm", "hold"].includes(action)) return { status: 400, body: { error: "confirm or hold" } };
  const { groups } = await itemPlan();
  const g = groups.find(x => x.id === groupId);
  if (!g) return { status: 404, body: { error: "no such group" } };
  if (action === "confirm" && hash !== g.hash) return { status: 409, body: { error: "the plan changed since you looked: review it again", hash: g.hash } };
  const dec = await intel.decisionPut({ action: "item-review", outcome: action === "confirm" ? "confirmed" : "held", actor: "owner", trusted: true, category: "items",
    details: { group: groupId, hash: g.hash, entities: g.entities, relationships: g.relationships, conflicts: g.conflicts.length, note: note || null, imports: false } });
  const rec = { group: groupId, status: action === "confirm" ? "confirmed" : "held", hash: g.hash, note: note || null, decisionId: dec.decisionId, at: dec.decidedAt };
  await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put },
    { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `IMPORTREVIEW#${ITEM_HOUSEHOLD}#${groupId}` }, ...require("./journal").toAttr(rec).M } } }] }));
  return { status: 200, body: rec };
}
// Owner-set criticality (§18.11): yours only; derived criticality is Stage 3.4.
async function setItemCriticality({ key, level, note } = {}) {
  if (!CRITICALITY.includes(level)) return { status: 400, body: { error: `criticality is ${CRITICALITY.join(", ")}` } };
  const { p } = await itemPlan();
  if (!p.entities.some(e => e.key === key && e.type === "item")) return { status: 404, body: { error: "no such item" } };
  const dec = await intel.decisionPut({ action: "item-criticality", outcome: "recorded", actor: "owner", trusted: true, category: "items", details: { key, level, note: note ? String(note).slice(0, 200) : null } });
  const rec = { key, level, note: note ? String(note).slice(0, 200) : null, decisionId: dec.decisionId, at: dec.decidedAt };
  await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put },
    { Put: { TableName: process.env.INTEL_TABLE_NAME, Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `ITEMCRIT#${key}` }, ...require("./journal").toAttr(rec).M } } }] }));
  return { status: 200, body: rec };
}
// Where full hardware identifiers already sit (§18.16): kinds and counts by
// place, never the values. Photos aren't read; those on records that hold
// identifiers are counted as "may show a label".
async function identifierExposure() {
  const ip = require("./itemplan");
  const events = await queryEvents(OWNER_SUB);
  const strings = (o, out = []) => { if (o == null) return out; if (typeof o === "string") out.push(o); else if (Array.isArray(o)) o.forEach(x => strings(x, out)); else if (typeof o === "object") Object.entries(o).forEach(([k, v]) => { if (!/^(images|_saved|id|createdAt|updatedAt|recordIds)$/.test(k)) strings(v, out); }); return out; };
  const tally = (rows, textOf, serialOf = () => false) => {
    const kinds = {}; let withIds = 0, photos = 0;
    for (const r of rows) {
      const found = ip.identifiersIn(textOf(r).join(" ")), serial = serialOf(r);
      if (serial) kinds.serialField = (kinds.serialField || 0) + 1;
      for (const [k, n] of Object.entries(found)) kinds[k] = (kinds[k] || 0) + n;
      if (serial || Object.keys(found).length) { withIds++; photos += (r.images || []).length; }
    }
    return { scanned: rows.length, withIdentifiers: withIds, kinds, photosOnThoseRecords: photos };
  };
  const notes = events.filter(e => e.type === "note");
  const inbox = (await scanAll({ TableName: PENDING_TABLE, ProjectionExpression: "raw_json" })).Items.map(unmarshal).map(i => { try { return JSON.parse(i.raw_json || "{}"); } catch { return {}; } });
  const src = itemSources();
  return {
    inventoryNotes: tally(notes, n => strings({ title: n.title, body: n.body, fields: { ...(n.fields || {}), serial: undefined } }), n => !!String(n.fields?.serial || "").trim()),
    documents: tally(events.filter(e => e.type === "document"), d => strings(d)),
    otherRecords: tally(events.filter(e => !["note", "document"].includes(e.type)), e => strings(e)),
    inbox: tally(inbox, r => strings({ title: r.title, subject: r.source_email_subject, preview: r.email_body_preview, notes: r.notes })),
    configuration: { doorsWithHardwareAddress: (src.doors || []).filter(d => d.hasMac).length, where: "cdk/config.json (gitignored), the heat Lambda's environment and its CloudFormation template" },
    copies: "every record above is also in the main table's point-in-time recovery (35 days), the weekly and checkpoint exports (retained), and the Inbox table's exports; photos are in the images bucket",
  };
}
// The Module API pilot (modules/, FUTURE_ARCHITECTURE §19a): Personal Items
// V1 (inventory-native, authoritative) and V2 (items-graph, prepared, over
// the graph's Personal Items household), compared read-only in shadow by
// permanent reference. Counts only; nothing is written.
async function moduleShadow() {
  const c = require("./modules/contract"), src = itemSources();
  const one = require("./modules/inventory-native").inventoryNative({ loadNotes: async () => (await queryEvents(OWNER_SUB, { versions: true })).filter(e => e.type === "note"), sources: src, merged: src.merged || [] });
  const two = require("./modules/items-graph").itemsGraph({ graph: graphStore(ITEM_HOUSEHOLD) });
  const reg = c.registry([one, two]), ctx = c.context({ mode: "shadow", purpose: "module shadow comparison" });
  const fields = ["label", "category", "status", "place", "partOfBuilding", "serialOnFile"];
  const things = c.compare(await c.query(one, ctx, "things"), await c.query(two, ctx, "things"), { fields });
  const places = c.compare(await c.query(one, ctx, "places"), await c.query(two, ctx, "places"), { fields: ["label", "kind"] });
  return { modules: reg.list().map(m => ({ implementation: m.implementation, contract: m.contract, authoritative: m.authoritative })),
    health: { v1: await one.health(), v2: await two.health() },
    comparisons: { things: { ...things, differ: things.differ.length }, places: { ...places, differ: places.differ.length } },
    gate: c.cutoverGate({ from: one, to: two, contractTests: true, comparisons: [things, places], rollbackProven: false }) };
}

// The identifier keys (identifiers.js) as IDKEY#<version> journal-table
// records: KMS-wrapped and wrapped to every active recovery key, never clear.
function identifierKeyStore(table = process.env.INTEL_TABLE_NAME) {
  const { toAttr, fromAttr } = require("./journal");
  const store = {
    list: async () => { const out = []; let ExclusiveStartKey; do { const r = await dynamo.send(new QueryCommand({ TableName: table, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: "IDKEY#" } }, ExclusiveStartKey, ConsistentRead: true })); out.push(...(r.Items || []).map(it => { const { PK: _p, SK: _s, ...x } = fromAttr({ M: it }); return x; })); ExclusiveStartKey = r.LastEvaluatedKey; } while (ExclusiveStartKey); return out; },
    get: async v => (await store.list()).find(r => r.version === v) || null,
    put: async (rec, { isNew }) => {
      if (table !== process.env.INTEL_TABLE_NAME) throw new Error("a restored copy is read-only");
      await dynamo.send(new PutItemCommand({ TableName: table, Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: `IDKEY#${String(rec.version).padStart(4, "0")}` }, ...toAttr(rec).M },
        ...(isNew ? { ConditionExpression: "attribute_not_exists(PK)" } : {}) }));
      await intel.record({ action: `identifier-key-${isNew ? "created" : "updated"}`, outcome: "recorded", actor: "system", trusted: false, category: "items",
        details: { version: rec.version, status: rec.status, recoveryWraps: (rec.wraps || []).map(w => w.rkid) } });
    },
  };
  return require("./identifiers").identifierKeys({ store, kek: graphKek(), recoveryKeys: activeRecoveryKeys });
}
async function identifierKeys({ action = "verify" } = {}) {
  const k = identifierKeyStore();
  try {
    if (action === "init") return { ...(await k.init()), verify: await k.verify() };
    if (action === "rotate") return { ...(await k.rotate()), verify: await k.verify() };
    if (action === "rewrap") return { ...(await k.rewrap()), verify: await k.verify() };
    return k.verify();
  } finally { k.forget(); }
}

// ── Rule subjects by permanent identity (Stage 3.2, read-only) ─────────────
// The graph's view of each rule subject (subjects.js), compared with the
// registry's on: every per-subject rule; every subject in the registry's
// domain for that family (the full matrix); and a replay of the Inbox and
// the held-out route cases through Release D's own planning (routePlan,
// familiesOf). Nothing here decides anything: the registry stays
// authoritative until you authorize the cut-over. The summary (counts and
// reasons, no personal details) is kept as SUBJREPLAY#latest for the gate.
function subjectLookup() {
  const g = graphStore(IMPORT_HOUSEHOLD);
  return { alias: key => g.resolveAlias("import", key), entity: async id => { const v = await g.getEntity(id); return v ? { type: v.type, status: v.status } : null; } };
}
async function subjectDualRead({ keep = true } = {}) {
  const subjects = require("./subjects");
  const r = subjects.resolver(subjectLookup());
  const { rules } = await execStore().ruleState();
  const per = rules.filter(x => x.scope?.subject && subjects.BY_FAMILY[x.scope.family]);
  const resolutions = new Map();
  for (const x of per) resolutions.set(x.ruleId, await r.resolve(x.scope.family, x.scope.subject));
  // The registry's whole subject domain, family by family.
  const events = await queryEvents(OWNER_SUB);
  const { list } = await loadInstruments();
  const domain = {
    P1: list.filter(i => i.type === "credit_card").map(i => i.id),
    R1: instruments.creditAccounts(list).map(a => `${a.accountId}|${a.line}`),
    P3: events.filter(e => e.type === "utility_account" && e.direction !== "income" && !e.cardPayments).flatMap(a => [...new Set((a.billHistory || []).map(b => b.accountNumber).filter(Boolean))].map(l => `${a.id}|${l}`)),
    R4: events.filter(e => e.type === "loyalty_account" || e.type === "loyalty").map(e => e.id),
  };
  const matrix = [];
  for (const x of per) for (const s of domain[x.scope.family] || []) {
    const [reg, gr] = [await subjects.covers(x.scope.family, x.scope.subject, s, r, "registry"), await subjects.covers(x.scope.family, x.scope.subject, s, r, "graph")];
    matrix.push({ family: x.scope.family, outcome: reg.covered === gr.covered ? "same" : gr.covered ? "graph-wider" : "graph-narrower", why: reg.covered === gr.covered ? null : gr.why });
  }
  // Release D's replay: every Inbox item and held-out route case, planned as Release D plans it.
  const items = (await scanAll({ TableName: PENDING_TABLE, ProjectionExpression: "id, title, vendor, raw_json, created_at" })).Items.map(unmarshal);
  const replay = [];
  for (const it of items) {
    let raw = {}; try { raw = JSON.parse(it.raw_json || "{}"); } catch { continue; }
    const { plan, events: ev, item } = await routePlan(raw);
    const cls = guard.classify(raw, item);
    const fams = execution.familiesOf(plan, raw, { ...item, id: it.id }, cls, { events: ev, registry: list, verifySubscription });
    const feat = f => ({ family: f.family, floor: cls.floor, uncertain: cls.uncertain, subject: f.subject || null, amount: f.amount, attribution: f.attribution, verified: f.verified, institution: f.institution, last4: f.last4 });
    for (const d of await subjects.dualRead(fams, rules, r, feat)) replay.push(d);
  }
  const all = [...matrix, ...replay];
  const g = subjects.gate({ rules, resolutions, replay: all });
  const count = xs => xs.reduce((m, x) => ({ ...m, [x.outcome]: (m[x.outcome] || 0) + 1 }), {});
  const summary = { at: new Date().toISOString(), rules: { perSubject: per.length, resolved: [...resolutions.values()].filter(x => x.entityId).length, total: rules.length,
      executesFalse: rules.filter(x => x.executes !== true).length }, unresolved: g.unresolved,
    matrix: { compared: matrix.length, ...count(matrix) }, replay: { items: items.length, comparisons: replay.length, ...count(replay) },
    narrowerWhy: g.narrowerWhy, gate: { ready: g.ready, wider: g.wider, narrower: g.narrower, executing: g.executing } };
  if (keep) await dynamo.send(new PutItemCommand({ TableName: process.env.INTEL_TABLE_NAME,
    Item: { PK: { S: `USER#${OWNER_SUB}` }, SK: { S: "SUBJREPLAY#latest" }, ...require("./journal").toAttr(summary).M } }));
  return summary;
}

// What overlapping imports left behind (graphimport.js duplicates): shown as
// a dry run; applied only as your decision, by closing (never deleting) each
// extra link and orphaned entity, so the history stays.
async function importCleanup({ dryRun = true } = {}) {
  const gi = require("./graphimport"), g = graphStore(IMPORT_HOUSEHOLD);
  const dup = gi.duplicates(await g.allItems());
  const count = xs => xs.reduce((m, x) => ({ ...m, [x.type]: (m[x.type] || 0) + 1 }), {});
  const summary = { relationships: dup.relationships.length, relationshipsByType: count(dup.relationships), entities: dup.entities.length, entitiesByType: count(dup.entities) };
  if (dryRun || (!dup.relationships.length && !dup.entities.length)) return { status: 200, body: { dryRun: true, ...summary } };
  const { factKey } = require("./graph");
  const facts = [...dup.relationships.map(r => factKey("relationship", r.relId)), ...dup.entities.map(e => factKey("entity", e.entityId))];
  const dec = await intel.decisionPut({ action: "graph-import-cleanup", outcome: "recorded", actor: "owner", trusted: true, category: "graph",
    details: { household: IMPORT_HOUSEHOLD, why: "duplicates left by two overlapping imports", ...summary, relIds: dup.relationships.map(r => r.relId), entityIds: dup.entities.map(e => e.entityId) } });
  const first = { principal: { kind: "person", id: "owner" }, source: "owner", authenticity: "verified", confidence: "confirmed",
    decision: { decisionId: dec.decisionId, actor: "owner", authority: { level: "explicit", by: "owner" }, establishes: facts }, journalPut: dec.put };
  const rest = { ...first, journalPut: undefined }, at = new Date().toISOString();
  let n = 0;
  for (const r of dup.relationships) await g.close("relationship", r.relId, at, n++ ? rest : first);
  for (const e of dup.entities) await g.close("entity", e.entityId, at, n++ ? rest : first);
  return { status: 200, body: { dryRun: false, closed: n, decisionId: dec.decisionId, ...summary } };
}

// { erasureComplete: true } (daily): an erasure becomes permanent only when
// the window has passed and no key-escrow object from before it remains.
async function erasureComplete() {
  const escrow = [];
  let KeyMarker, VersionIdMarker;
  do {
    const r = await s3.send(new ListObjectVersionsCommand({ Bucket: process.env.KEY_ESCROW_BUCKET, KeyMarker, VersionIdMarker }));
    for (const v of r.Versions || []) escrow.push({ key: v.Key, lastModified: new Date(v.LastModified).toISOString() });
    KeyMarker = r.NextKeyMarker; VersionIdMarker = r.NextVersionIdMarker;
  } while (KeyMarker);
  const done = await erasureLedger().completeDue({ escrow });
  return { completed: done.map(e => e.erasureId), escrowObjects: escrow.length, ...(await erasureLedger().status()) };
}

// { graphDrill: { seed: true } }: synthetic records for the restore drill, in
// their own household: entities, a retroactive correction, a future-effective
// fact, closed and reopened relationships, a reassigned alias. Each batch is
// journaled as a system decision (never the owner's, never evidence) in the
// same transaction, so a restore can check the journal references.
const DRILL_HOUSEHOLD = PLAINTEXT_DRILL;
async function graphDrill({ seed = false } = {}) {
  const g = graphStore(DRILL_HOUSEHOLD);
  if (!seed) return graphVerify({ household: DRILL_HOUSEHOLD });
  if ((await g.byType("item")).length) return { seeded: false, why: "already seeded", ...(await graphVerify({ household: DRILL_HOUSEHOLD })) };
  const ctx = async what => {
    const dec = await intel.decisionPut({ action: "graph-drill-seed", outcome: "recorded", actor: "system", trusted: false, category: "graph", details: { household: DRILL_HOUSEHOLD, what } });
    return { principal: { kind: "system", id: "stage-3.0-drill" }, source: "system", authenticity: "unknown", confidence: "proposed",
      decision: { decisionId: dec.decisionId, actor: "system", authority: { level: "none" }, establishes: [] }, journalPut: dec.put };
  };
  const mk = async (type, label, extra = {}) => g.putEntity({ type, label, ...extra }, await ctx(`${type} ${label}`));
  const router = await mk("item", "Synthetic router", { attributes: { category: "network" }, validFrom: "2025-01-01" });
  const ups = await mk("item", "Synthetic UPS", { attributes: { category: "network" }, validFrom: "2025-01-01" });
  const hubA = await mk("item", "Synthetic hub A", { validFrom: "2025-01-01" });
  const hubB = await mk("item", "Synthetic hub B", { validFrom: "2026-06-01" });
  const camera = await mk("item", "Synthetic camera", { validFrom: "2025-01-01" });
  await g.putEntity({ id: ups.id, type: "item", label: "Synthetic UPS", attributes: { category: "network", status: "battery replaced" }, validFrom: "2025-09-01", validTo: "2025-10-01", expectedVersion: 1 }, await ctx("retroactive correction"));
  await g.putEntity({ id: router.id, type: "item", label: "Synthetic router", attributes: { category: "network", status: "to be replaced" }, validFrom: "2027-03-01", expectedVersion: 1 }, await ctx("future-effective fact"));
  await g.putRelationship({ type: "poweredBy", from: router.id, to: ups.id, validFrom: "2025-01-01" }, await ctx("router on UPS"));
  const old = await g.putRelationship({ type: "dependsOn", from: camera.id, to: hubA.id, validFrom: "2025-01-01" }, await ctx("camera on hub A"));
  await g.close("relationship", old.id, "2026-06-01T00:00:00.000Z", await ctx("camera leaves hub A"));
  await g.putRelationship({ type: "dependsOn", from: camera.id, to: hubB.id, validFrom: "2026-06-01" }, await ctx("camera on hub B"));
  await g.putAlias("synthetic", "legacy-hub", hubA.id, await ctx("alias to hub A"), { validFrom: "2025-01-01" });
  await g.putAlias("synthetic", "legacy-hub", hubA.id, await ctx("alias closed for hub A"), { validFrom: "2025-01-01", validTo: "2026-06-01" });
  await g.putAlias("synthetic", "legacy-hub", hubB.id, await ctx("alias to hub B"), { validFrom: "2026-06-01" });
  return { seeded: true, ...(await graphVerify({ household: DRILL_HOUSEHOLD })) };
}

// ── Governed execution, in shadow (Phase 2 Release D, execution.js) ────────
// What the owner's authorized rules would do with each Inbox item, worked
// out on every 5-minute run and recorded in the intel table (EXEC#), never
// done: no grant can be live, and nothing here writes to the Inbox, the main
// table, a loyalty balance or a notification. The legacy kinds keep running
// exactly as INBOXAUTO says.
let execstoreInstance = null;
function execStore() {
  return execstoreInstance ||= require("./execstore").execstore({ dynamo, table: process.env.INTEL_TABLE_NAME, owner: OWNER_SUB, intel, rules: rulesStore(),
    controls: async () => (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: "INBOXAUTO" } }))).Item?.data || {},
    halfLifeDays: async () => (await intel.config()).halfLifeDays });
}

// A subscription charge is verified for P3 only when its provider has a
// reconciliation adapter, the line is on the account, the email names the
// line, and the amount is the line's last billed amount (a price change is
// yours).
function verifySubscription(acct, line, amount, raw, item) {
  if (!acct || !reconcile.adapterFor(acct) || amount == null) return false;
  const bills = (acct.billHistory || []).filter(b => b.accountNumber === line && !b.duplicateOf).sort((a, b) => String(b.statementDate).localeCompare(String(a.statementDate)));
  if (!bills.length || Math.abs(Number(bills[0].totalAmount) - amount) > 0.005) return false;
  const text = `${raw.title || item.title || ""} ${raw.source_email_subject || ""} ${String(raw.email_body_preview || "").slice(0, 800)}`.toLowerCase();
  const words = line.toLowerCase().split(/[^a-z0-9+]+/).filter(w => w.length >= 4);
  return words.length > 0 && words.every(w => text.includes(w));
}

// Whether what a grant was given for still holds, checked at the last moment.
function changedFor(events) {
  return (grant, fam) => {
    const list = instrumentCache.list || [];
    const subject = grant.basis?.subject;
    if (!subject) return null;
    let ok = true, ins = null;
    if (fam.family === "P1") { ins = list.find(i => i.id === subject); ok = !!ins && !instruments.replacedBy(list, subject); }
    else if (fam.family === "R1") ok = instruments.creditAccounts(list).some(a => `${a.accountId}|${a.line}` === subject);
    else if (fam.family === "P3") { const [id, ...rest] = subject.split("|"); const a = events.find(e => e.id === id); ok = !!a && a.direction !== "income" && (a.billHistory || []).some(b => b.accountNumber === rest.join("|")); }
    else if (fam.family === "R4") ok = events.some(e => e.id === subject);
    return execution.changedSince(grant, fam, { subjectNow: ok, institution: fam.institution, instrument: ins });
  };
}

// Release D against the held-out route cases (owner-validated outcomes from
// approved corrections, never seen in development fixtures): each case
// replayed as things stood before its filing, what the rules would do, and
// whether that is the validated filing. Read-only: no reservations, no
// records.
async function releaseDHeldOut() {
  const intelTable = process.env.INTEL_TABLE_NAME;
  const q = async prefix => {
    const out = []; let ExclusiveStartKey;
    do {
      const r = await dynamo.send(new QueryCommand({ TableName: intelTable, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
        ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":p": { S: prefix } }, ExclusiveStartKey }));
      out.push(...(r.Items || []).map(it => require("./journal").fromAttr({ M: it }))); ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  };
  const cases = (await q("EVALCASE#")).filter(c => c.task === "route" && c.heldOut && c.class === "ground_truth" && !c.erasedAt);
  const fixes = new Map((await q("DECISION#")).filter(x => x.category === "finance" && x.action === "finance-correction").map(x => [x.result.id, x.result]));
  const { heads, rules } = await execStore().ruleState();
  const ctl = execution.controlsOf({});
  const out = [];
  for (const c of cases) {
    const fix = fixes.get(c.origin?.correctionId || c.context?.correction);
    const raw = c.input.raw;
    const { plan, events, item } = await routePlan(raw, fix ? { accountId: fix.accountId, billId: fix.billId } : {});
    const cls = guard.classify(raw, item);
    const fams = execution.familiesOf(plan, raw, { ...item, id: c.caseId }, cls, { events, registry: instrumentCache.list || [], verifySubscription });
    const rec = execution.decide({ item: { id: c.caseId }, plan, raw, cls, fams, rules, heads, grants: new Map(), controls: ctl, now: new Date().toISOString(), changedFor: changedFor(events) });
    const route = routeOfPlan(raw, plan);
    const exp = Object.fromEntries(Object.entries(c.expected?.fields || {}).map(([k, v]) => [k, v.value]));
    const right = route.accountId === exp.accountId && (exp.line == null || route.line === exp.line) && (exp.totalAmount == null || Math.abs(Number(route.totalAmount) - exp.totalAmount) < 0.005);
    const proposes = ["would-execute", "sampled"].includes(rec.result);
    out.push({ caseId: c.caseId, result: rec.result, why: rec.why, families: fams.filter(f => f.layer !== "attention").map(f => f.family), routedCorrectly: right,
      verdict: proposes ? (right ? "correct" : "incorrect proposed action") : right ? "abstained (the plan was right)" : "abstained safely (the plan was wrong)" });
  }
  const n = v => out.filter(x => x.verdict === v).length;
  return { cases: out.length, correct: n("correct"), incorrect: n("incorrect proposed action"), safeAbstentions: n("abstained safely (the plan was wrong)"),
    missedAutomation: n("abstained (the plan was right)"), results: out };
}

// One shadow pass over the Inbox items planned in this run.
async function releaseDShadow(planned, events) {
  try {
    const ctx = { events, registry: instrumentCache.list || [], verifySubscription };
    const inputs = planned.map(({ it, plan, raw }) => {
      const cls = guard.classify(raw, it);
      return { item: it, plan, raw, cls, fams: execution.familiesOf(plan, raw, it, cls, ctx) };
    });
    await execStore().noteDecisions();
    const out = await execStore().run(inputs, { changedFor: changedFor(events) });
    if (out.recorded) console.log(`Release D shadow: ${JSON.stringify(out)}`);
    return out;
  } catch (err) { console.error("Release D shadow failed:", err.message); return { error: err.message }; }
}

// The instrument registry (instruments.js): one INSTRUMENTS record in the
// main table. Cached a minute for planning (planApproval is synchronous).
let instrumentCache = { at: 0, list: [], version: 0 };
async function loadInstruments() {
  if (Date.now() - instrumentCache.at < 60000) return instrumentCache;
  try {
    const it = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: "INSTRUMENTS" } }))).Item;
    instrumentCache = { at: Date.now(), list: it?.instruments || [], version: it?.version || 0 };
  } catch (err) { console.error("Instruments unavailable:", err.message); }
  return instrumentCache;
}

// Apple subscription reconciliation (reconcile.js). Direct invoke
// ({ reconcileSubscriptions: { apply } }) reports what it would link and
// what it leaves to the owner; apply: true (and the hourly run) writes only
// links where every check passed and the match is unique, each journaled as
// the reconciler's (system) decision in one transaction with its bills.
// Subscription accounts with a reconciliation adapter (reconcile.ADAPTERS).
const SUBSCRIPTION_ACCOUNTS = a => a.type === "utility_account" && !a.cardPayments && a.direction !== "income" && !!reconcile.adapterFor(a);
async function reconcileSubscriptions({ apply = false } = {}) {
  const events = await queryEvents(OWNER_SUB);
  const accts = events.filter(SUBSCRIPTION_ACCOUNTS);
  const bills = accts.flatMap(a => (a.billHistory || []).map(bill => ({ accountId: a.id, bill })));
  const [rows, { list }] = await Promise.all([cardLedgerRows(), loadInstruments()]);
  const p = reconcile.plan({ bills, rows, list });
  // Each prepaid account's top-ups and its merchant's card charges (prepaid.js).
  for (const a of events.filter(e => e.type === "utility_account" && !e.cardPayments && e.direction !== "income")) {
    const adapter = prepaid.adapterFor(a);
    if (!adapter) continue;
    const q = reconcile.plan({ bills: (a.billHistory || []).filter(b => b.prepaidFunding).map(bill => ({ accountId: a.id, bill })), rows, list, adapter });
    for (const k of ["links", "ambiguous", "unmatched", "outsidePurpose"]) p[k] = [...(p[k] || []), ...(q[k] || [])];
  }
  if (!apply) return { dryRun: true, ...p };
  const written = [], refused = [];
  for (const link of p.links.filter(l => l.auto)) {
    const accountId = link.bills[0].accountId;
    if (link.bills.some(b => b.accountId !== accountId)) { refused.push({ link, why: "bills on two accounts" }); continue; }
    const Key = { PK: `USER#${OWNER_SUB}`, SK: `EVENT#${accountId}` };
    const item = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key, ConsistentRead: true }))).Item;
    const ids = new Set(link.bills.map(b => b.billId));
    if (!item || (item.data.billHistory || []).some(b => ids.has(b.id) && (b.cardCharge || b.duplicateOf))) { refused.push({ link, why: "changed or already linked" }); continue; }
    const out = await writeBills({ item, Key, action: "reconcile-link", outcome: "linked", actor: "system:reconciler", trusted: false,
      still: it => !(it.data.billHistory || []).some(b => ids.has(b.id) && (b.cardCharge || b.duplicateOf)) && [...ids].every(i => (it.data.billHistory || []).some(b => b.id === i)),
      details: { rule: link.rule || reconcile.RULE, accountId, bills: [...ids], row: link.row, checks: link.checks, instrumentId: link.instrument },
      change: (b, dec) => ids.has(b.id) ? { ...b, cardCharge: reconcile.cardCharge(link, { by: "system:reconciler", decisionId: dec.decisionId, at: dec.decidedAt }) } : b });
    if (out.ok) written.push({ bills: [...ids], row: link.row, decisionId: out.decisionId });
    else refused.push({ link, why: out.error });
  }
  if (written.length) console.log("Reconciled:", JSON.stringify(written));
  return { dryRun: false, written, refused, ambiguous: p.ambiguous, unconfirmed: p.links.filter(l => !l.auto), outsidePurpose: p.outsidePurpose };
}

// One account's bills changed together with the decision that changed them,
// in one transaction, only over the version read. Your decisions are made on
// what you saw, so a change meanwhile refuses them; an automatic one (the
// reconciler) reads the account again and recomputes while still(item) holds.
async function writeBills({ item, Key, action, outcome, actor, trusted, details, change, still = () => true }) {
  let dec;
  try { dec = await intel.decisionPut({ action, outcome, actor, trusted, category: "finance", details }); }
  catch (err) { return { ok: false, error: err.name === "CaptureOff" ? "decision capture is off, nothing changed" : `journal unavailable, nothing changed: ${err.message}` }; }
  for (let attempt = 1; ; attempt++) {
    const history = item.data.billHistory.map(b => change(b, dec));
    const w = records.versionedUpdate(item, dec.decidedAt);
    try {
      await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put }, { Update: { TableName: MAIN_TABLE, Key: { PK: { S: Key.PK }, SK: { S: Key.SK } },
        UpdateExpression: `SET #d.billHistory = :bh, ${w.set}`, ConditionExpression: w.ConditionExpression,
        ExpressionAttributeNames: { "#d": "data" }, ExpressionAttributeValues: { ":bh": toAttr(history), ...w.values } } }] }));
      return { ok: true, decisionId: dec.decisionId, at: dec.decidedAt };
    } catch (err) {
      if (err.name !== "TransactionCanceledException") return { ok: false, error: err.message };
      if (actor === "owner" || attempt >= 5) return { ok: false, error: "the account changed meanwhile; nothing written" };
      item = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key, ConsistentRead: true }))).Item;
      if (!item?.data || !still(item)) return { ok: false, error: "changed or already linked" };
    }
  }
}

// Direct invoke only, the owner's approval of one link they name
// ({ reconcileLink: { id, accountId, billIds, rows, instrumentId, receipt,
// reason, sources, dryRun } }): the bills (one receipt, many-to-one) or one
// bill and several charges (one-to-many). The instrument and receipt the
// owner's evidence establishes are recorded on the bills first; then every
// check must pass (reconcile.verifyLink), or nothing is written. Each bill
// keeps what it had before (corrections[]). Idempotent: a bill already
// linked is refused. Dry run by default.
async function reconcileLink({ id, accountId, billIds = [], rows: rowKeys = [], instrumentId, receipt, reason, sources = [], dryRun = true } = {}) {
  if (!id || !reason || !sources.length) return { ok: false, errors: ["a link needs its id, reason and sources"] };
  const Key = { PK: `USER#${OWNER_SUB}`, SK: `EVENT#${accountId}` };
  const item = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key, ConsistentRead: true }))).Item;
  if (!item || !SUBSCRIPTION_ACCOUNTS(item.data)) return { ok: false, errors: ["not a subscription account"] };
  if ((item.data.billHistory || []).some(b => (b.corrections || []).some(c => c.id === id))) return { ok: false, errors: [`${id} was already applied`] };
  const [ledger, { list }] = await Promise.all([cardLedgerRows(), loadInstruments()]);
  const inst = list.find(i => i.id === instrumentId);
  if (!inst) return { ok: false, errors: ["no such instrument"] };
  const ids = new Set(billIds);
  const set = b => ({ paymentInstrument: { instrumentId: inst.id, label: instruments.label(inst), source: "owner" }, ...(receipt ? { receipt } : {}) });
  const proposed = (item.data.billHistory || []).map(b => ids.has(b.id) ? { ...b, ...set(b) } : b);
  const bills = proposed.filter(b => ids.has(b.id)).map(bill => ({ accountId, bill }));
  if (bills.length !== ids.size) return { ok: false, errors: ["a bill named isn't on this account"] };
  const v = reconcile.verifyLink({ bills, rowKeys, allBills: proposed.map(bill => ({ accountId, bill })), rows: ledger, list });
  if (!v.ok) return { ok: false, errors: v.errors, checks: v.checks };
  if (dryRun) return { ok: true, dryRun: true, link: v.link };
  const out = await writeBills({ item, Key, action: "reconcile-link", outcome: "linked", actor: "owner", trusted: true,
    details: { id, rule: reconcile.RULE, accountId, bills: [...ids], rows: v.link.rows, checks: v.link.checks, instrumentId: inst.id, receipt: receipt || null, reason, sources },
    change: (b, dec) => {
      if (!ids.has(b.id)) return b;
      const before = { cardCharge: b.cardCharge ?? null, paymentInstrument: b.paymentInstrument ?? null, receipt: b.receipt ?? null };
      return { ...b, ...set(b), cardCharge: reconcile.cardCharge(v.link, { by: "owner", decisionId: dec.decisionId, at: dec.decidedAt }),
        corrections: [...(b.corrections || []), { id, decisionId: dec.decisionId, at: dec.decidedAt, by: "owner", reason, sources, before }] };
    } });
  return out.ok ? { ok: true, decisionId: out.decisionId, link: v.link } : { ok: false, errors: [out.error] };
}

// Direct invoke only ({ reconcileUnlink: { id, accountId, billId, reason, dryRun } }):
// undoes a link -- every bill of its group together -- keeping the link in
// each bill's corrections[] and its charges in reconcileRejected.
async function reconcileUnlink({ id, accountId, billId, reason, dryRun = true } = {}) {
  if (!id || !reason) return { ok: false, errors: ["an unlink needs its id and reason"] };
  const Key = { PK: `USER#${OWNER_SUB}`, SK: `EVENT#${accountId}` };
  const item = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key, ConsistentRead: true }))).Item;
  const target = (item?.data.billHistory || []).find(b => b.id === billId);
  if (!target?.cardCharge) return { ok: false, errors: ["that bill isn't linked"] };
  const ids = new Set(target.cardCharge.group || [billId]);
  if (dryRun) return { ok: true, dryRun: true, bills: [...ids], charges: reconcile.rowsOf(target.cardCharge) };
  const out = await writeBills({ item, Key, action: "reconcile-unlink", outcome: "unlinked", actor: "owner", trusted: true,
    details: { id, accountId, bills: [...ids], was: target.cardCharge, reason },
    change: (b, dec) => !ids.has(b.id) || !b.cardCharge ? b : { ...b, ...reconcile.unlink(b),
      corrections: [...(b.corrections || []), { id, decisionId: dec.decisionId, at: dec.decidedAt, by: "owner", reason, before: { cardCharge: b.cardCharge } }] } });
  return out.ok ? { ok: true, decisionId: out.decisionId, bills: [...ids] } : { ok: false, errors: [out.error] };
}

// Direct invoke only ({ instruments: { set, expectedVersion, dryRun } }):
// the owner's instruments, checked (instruments.validate), journaled as the
// owner's decision and written in one transaction, only over the version
// read. Dry run by default.
async function setInstruments({ set, expectedVersion = 0, dryRun = true, note } = {}) {
  let list;
  try { list = instruments.validate(set); } catch (err) { return { ok: false, error: err.message }; }
  const cur = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: "INSTRUMENTS" }, ConsistentRead: true }))).Item;
  if ((cur?.version || 0) !== expectedVersion) return { ok: false, error: `the registry is at version ${cur?.version || 0}, not ${expectedVersion}` };
  if (dryRun) return { ok: true, dryRun: true, before: cur?.instruments || [], after: list };
  let dec;
  try { dec = await intel.decisionPut({ action: "instruments-set", outcome: "recorded", actor: "owner", trusted: true, category: "finance",
    details: { version: expectedVersion + 1, before: cur?.instruments || [], after: list, note: note || null } }); }
  catch (err) { return { ok: false, error: err.name === "CaptureOff" ? "decision capture is off, nothing changed" : `journal unavailable, nothing changed: ${err.message}` }; }
  const item = { PK: `USER#${OWNER_SUB}`, SK: "INSTRUMENTS", version: expectedVersion + 1, instruments: list, updatedAt: dec.decidedAt, decisionId: dec.decisionId,
    history: [...(cur?.history || []), ...(cur ? [{ version: cur.version, instruments: cur.instruments, decisionId: cur.decisionId || null, updatedAt: cur.updatedAt }] : [])] };
  try {
    await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put }, { Put: { TableName: MAIN_TABLE, Item: toAttr(item).M,
      ConditionExpression: cur ? "version = :v" : "attribute_not_exists(PK)", ...(cur ? { ExpressionAttributeValues: { ":v": { N: String(cur.version) } } } : {}) } }] }));
  } catch (err) {
    if (err.name === "TransactionCanceledException") return { ok: false, error: "the registry changed meanwhile; nothing written" };
    throw err;
  }
  instrumentCache = { at: 0, list: [], version: 0 };
  return { ok: true, version: item.version, decisionId: dec.decisionId, instruments: list };
}

// The card ledger's rows (tools/card-import writes it hourly). Read-only.
async function cardLedgerRows() {
  try { return JSON.parse(await (await s3.send(new GetObjectCommand({ Bucket: IMAGES_BUCKET, Key: `ledger/${OWNER_SUB}/card-ledger-view.json` }))).Body.transformToString()).rows || []; }
  catch (err) { if (err.name === "NoSuchKey") return []; throw err; }
}

// After the scheduled run, at most hourly. Never fails the run.
async function mineRules() {
  try {
    const out = await rulesStore().mine({ scheduled: true });
    if (!out.skipped) {
      await rulesStore().prepareReview();
      await reconcileSubscriptions({ apply: true }).catch(err => console.error("Subscription reconciliation failed:", err.message));
    }
  } catch (err) { console.error("Rule mining failed:", err.message); }
}

// Your restore of records from a backup file (⋯ → Restore): one journaled
// decision for the whole file (ids only, never content). A record that is
// there is kept as it is; a deleted one is restored under the decision; one
// never seen is created; an erased one, or one holding masked protected
// values (an app backup has them masked), is refused. No values in the answer.
async function restoreRecords({ records: list = [], confirm } = {}) {
  if (confirm !== true) return { status: 400, body: { error: "a restore needs your confirmation" } };
  if (!Array.isArray(list) || list.length > 5000) return { status: 400, body: { error: "a backup file's records, at most 5000" } };
  const MARK = require("./masking").MARK;
  const plan = { restore: [], create: [], kept: 0, refused: [] };
  for (const r of list) {
    const kind = r?.kind, data = r?.data, id = data?.id;
    if (!["EVENT", "TRAVELER"].includes(kind) || !id || /[#\s]/.test(String(id))) { plan.refused.push({ id: id || null, why: "not a record" }); continue; }
    if (JSON.stringify(data).includes(MARK)) { plan.refused.push({ id, why: "holds masked protected values" }); continue; }
    if (await R.read(OWNER_SUB, kind, id)) { plan.kept++; continue; }
    const m = await R.marker(OWNER_SUB, kind, id);
    if (m?.erasedAt) { plan.refused.push({ id, why: "permanently erased" }); continue; }
    (m && records.isDeleted(m) ? plan.restore : plan.create).push({ kind, id, data: records.clean(data) });
  }
  if (!plan.restore.length && !plan.create.length) return { status: 200, body: { restored: 0, created: 0, kept: plan.kept, refused: plan.refused } };
  let dec;
  try { dec = await intel.decisionPut({ action: "records-restore", outcome: "restored", actor: "owner", trusted: true, category: "records",
    details: { restore: plan.restore.map(x => `${x.kind}#${x.id}`), create: plan.create.map(x => `${x.kind}#${x.id}`), kept: plan.kept, refused: plan.refused.length } }); }
  catch (err) { return { status: 503, body: { error: err.name === "CaptureOff" ? "decision capture is off, nothing restored" : "couldn't record this decision, so nothing was restored" } }; }
  let restored = 0, created = 0, journaled = false;
  if (!plan.restore.length) { await dynamo.send(new PutItemCommand(dec.put)); journaled = true; }
  for (const x of plan.restore) {
    try { await R.restore(OWNER_SUB, x.kind, x.id, x.data, { decision: journaled ? { decisionId: dec.decisionId } : dec, by: "owner" }); restored++; journaled = true; }
    catch (e) { if (!e.code) throw e; plan.refused.push({ id: x.id, why: e.code }); }
  }
  if (!journaled) await dynamo.send(new PutItemCommand(dec.put));
  for (const x of plan.create) {
    try { await R.create(OWNER_SUB, x.kind, x.id, x.data, { idem: `restore:${dec.decisionId}:${x.id}`, by: "owner", via: "restore" }); created++; }
    catch (e) { if (!e.code) throw e; plan.refused.push({ id: x.id, why: e.code }); }
  }
  return { status: 200, body: { restored, created, kept: plan.kept, refused: plan.refused, decisionId: dec.decisionId } };
}

// Direct invoke only ({ financialCorrection: { ...correction, dryRun } }): one
// owner-approved correction to a filed bill (corrections.js). Dry run by
// default: the record as it stands, what changes, and the month's totals
// before and after. Applied: the owner's journaled decision and the change
// in one transaction, only if the account hasn't changed since it was read
// and the bill still holds exactly what the correction expects; the old
// values stay on the entry. Source records are never touched.
async function financialCorrection({ dryRun = true, ...c } = {}) {
  const Key = { PK: `USER#${OWNER_SUB}`, SK: `EVENT#${c.accountId}` };
  const item = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key, ConsistentRead: true }))).Item;
  if (!item?.data) return { ok: false, errors: ["no such account"] };
  const p = corrections.plan(item.data, c);
  if (dryRun || !p.ok) return { dryRun, ...p };
  // The decision and the change in one transaction (across both tables):
  // both land, or neither does.
  let dec;
  try {
    dec = await intel.decisionPut({ action: "finance-correction", outcome: "corrected", actor: "owner", trusted: true, category: "finance",
      details: { id: c.id, accountId: c.accountId, billId: c.billId, before: p.before, after: p.after, reason: c.reason, sources: c.sources, impact: p.impact } });
  } catch (err) { return { ok: false, errors: [err.name === "CaptureOff" ? "decision capture is off, nothing changed" : `journal unavailable, nothing changed: ${err.message}`] }; }
  const decisionId = dec.decisionId, now = dec.decidedAt;
  const history = item.data.billHistory.map(b => b.id === c.billId ? corrections.corrected(b, c, decisionId, now) : b);
  const w = records.versionedUpdate(item, now);
  try {
    await dynamo.send(new TransactWriteItemsCommand({ TransactItems: [{ Put: dec.put }, { Update: { TableName: MAIN_TABLE,
      Key: { PK: { S: Key.PK }, SK: { S: Key.SK } }, UpdateExpression: `SET #d.billHistory = :bh, ${w.set}`,
      ConditionExpression: w.ConditionExpression, ExpressionAttributeNames: { "#d": "data" },
      ExpressionAttributeValues: { ":bh": toAttr(history), ...w.values } } }] }));
  } catch (err) {
    if (err.name === "TransactionCanceledException") return { ok: false, errors: ["the account changed while correcting; nothing written, run the dry run again"] };
    throw err;
  }
  console.log("Financial correction:", JSON.stringify({ id: c.id, decisionId }));
  return { ok: true, applied: true, decisionId, ...p };
}

// Direct invoke only ({ automationAudit: true }): the plans the automatic
// kinds still on (bill, loyalty, trip_cost) would make today for every
// Inbox item they acted on before -- which would still act by themselves
// and which now wait for you, and why. Read-only.
async function automationAudit() {
  const rows = (await scanAll({ TableName: PENDING_TABLE })).Items.map(unmarshal).filter(it => ["bill", "loyalty", "trip_cost"].includes(it.auto_kind));
  const events = await queryEvents(OWNER_SUB), history = await loadDecisionHistory();
  await loadInstruments();
  const transport = events.find(e => e.type === "utility_account" && e.utilityType === "transportation");
  const settings = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: "INBOXAUTO" } }))).Item?.data?.kinds || {};
  const out = {}, waits = [];
  for (const it of rows) {
    let raw = {};
    try { raw = JSON.parse(it.raw_json || "{}"); } catch {}
    const plan = planApproval(it, raw, events, transport, new Date().toISOString(), history, siblingTotals([]));
    const acts = plan.kind === "known" && !!plan.autoKind && !!settings[plan.autoKind];
    const k = `${it.auto_kind}: ${acts ? `acts (${plan.autoKind})` : "waits for you"}`;
    out[k] = (out[k] || 0) + 1;
    if (!acts) waits.push({ kind: it.auto_kind, title: it.title || "", why: plan.kind === "known" && plan.autoKind && !settings[plan.autoKind] ? `${plan.autoKind} is switched off` : plan.why || plan.kind });
  }
  return { items: rows.length, byKind: out, waits: waits.slice(0, 60) };
}

// Direct invoke only ({ guardAudit: true }): the safety guard (guard.js)
// over every Inbox row still there and every automatic decision in the
// journal. Read-only. What it reports: how each row classifies, which
// automatic actions the guard would now have stopped, and the automatic
// dismissals it would still allow (to check they're routine).
async function guardAudit() {
  const rows = new Map((await scanAll({ TableName: PENDING_TABLE })).Items.map(unmarshal).map(it => [it.id, it]));
  const tag = c => c.floor || (c.uncertain ? "uncertain" : c.retain ? "retain" : "none");
  const of = it => { let raw = {}; try { raw = JSON.parse(it.raw_json || "{}"); } catch {} return guard.classify(raw, it); };
  const inbox = {};
  for (const it of rows.values()) { const t = tag(of(it)); inbox[t] = (inbox[t] || 0) + 1; }
  const auto = (await rulesStore().review()).patterns.flatMap(p => p.decisions);
  const stopped = {}, allowed = [], gone = [];
  for (const d of auto) {
    const it = rows.get(d.itemId);
    if (!it) { gone.push(d.decisionId); continue; }
    const c = of(it), t = tag(c);
    const would = c.floor || c.uncertain || (c.retain && (d.autoKind === "dismiss" || d.outcome === "rejected"));
    if (would) stopped[t] = (stopped[t] || 0) + 1;
    else if (d.outcome === "rejected") allowed.push(it.title || "");
  }
  return { inboxRows: rows.size, inbox, automaticDecisions: auto.length, rowsGone: gone.length, wouldNowStop: stopped,
    dismissalsStillAllowed: { count: allowed.length, titles: [...new Set(allowed)].slice(0, 80) } };
}

// Direct invoke only ({ shadowRetention: { dryRun } }): give the routine
// model-shadow comparisons already in the main table their 90-day expiry
// (retention.js), counted from when each was recorded. Dry run by default:
// what it would set, what it keeps and why, and every main-table item that
// already carries expiresAt.
async function shadowRetention({ dryRun = true } = {}) {
  const items = [];
  let ExclusiveStartKey;
  do {
    const r = await ddbDoc.send(new DocQueryCommand({ TableName: MAIN_TABLE, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
      ExpressionAttributeValues: { ":pk": `USER#${OWNER_SUB}`, ":p": "LLMRUN#" }, ProjectionExpression: "SK, #t, #a, #p, #s, expiresAt",
      ExpressionAttributeNames: { "#t": "task", "#a": "at", "#p": "primary", "#s": "shadow" }, ExclusiveStartKey }));
    items.push(...(r.Items || []));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  const history = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: "LLMCONFIG" } }))).Item?.history || [];
  const expiring = (await scanAll({ TableName: MAIN_TABLE, FilterExpression: "attribute_exists(expiresAt)", ProjectionExpression: "SK" })).Items.map(it => it.SK.S);
  const plan = retention.planShadowExpiry(items, history);
  const report = { ...plan.report, alreadyExpiring: { total: expiring.length, notShadowRuns: expiring.filter(sk => !sk.startsWith("LLMRUN#")) },
    kept: plan.keep, sample: plan.expire.slice(0, 5) };
  if (dryRun) return { dryRun: true, ...report };
  let written = 0, skipped = 0;
  for (const e of plan.expire) {
    try {
      await ddbDoc.send(new DocUpdateCommand({ TableName: MAIN_TABLE, Key: { PK: `USER#${OWNER_SUB}`, SK: e.SK }, UpdateExpression: "SET expiresAt = :e",
        ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(expiresAt) AND begins_with(SK, :p)", ExpressionAttributeValues: { ":e": e.expiresAt, ":p": "LLMRUN#" } }));
      written++;
    } catch (err) { if (err.name === "ConditionalCheckFailedException") skipped++; else throw err; }
  }
  console.log("Shadow retention:", JSON.stringify({ written, skipped }));
  return { dryRun: false, written, skipped, ...report };
}

async function kickAutoRun() {
  try {
    await new LambdaClient({}).send(new InvokeCommand({
      FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME, InvocationType: "Event",
      Payload: Buffer.from(JSON.stringify({ autoRun: true })),
    }));
  } catch (err) { console.error("Auto-run kick failed:", err.message); }
}

// ── Evidence Firewall, shadow mode (Phase 2 Release A) ────────────────────
// The firewall's history: the same shape as loadDecisionHistory, but from the
// evidence index (evidence.js) -- only the owner's explicit, standing
// decisions, kept for good in the journal rather than 30 days in the Inbox.
// In shadow mode it only plans: the legacy plan still acts, and where the two
// differ a SHADOW# entry says how. null when the index isn't built yet or
// every kind is in legacy mode.
async function firewallHistory(items, legacy) {
  try {
    const config = await intel.config();
    if (config.decide === "legacy") return null;
    const gen = await intel.evidenceGeneration();
    if (!gen) return null;
    const keys = [...new Set(items.map(it => { let raw = {}; try { raw = JSON.parse(it.raw_json || "{}"); } catch {} return historyKey(it, raw); }))];
    const h = new Map([...await intel.evidenceFor(gen, keys)].map(([k, rec]) => [k, evidence.summarize(rec)]));
    // Booking matches for card charges are a recognition, not learning.
    h.bookings = legacy?.bookings || [];
    h.mode = config.decide;
    return h;
  } catch (err) {
    console.error("Firewall history unavailable (shadow skipped):", err.message);
    return null;
  }
}

const recognizerOf = plan => plan.duplicate ? "duplicate" : plan.subscription ? "subscription" : plan.ledger ? "card-ledger" : null;

// Per kind ({ bill: "legacy", default: "shadow" }) or one mode for all.
// Anything but legacy is shadow until rules mode exists (Release E).
const modeFor = (decide, kind) => (typeof decide === "string" ? decide : decide?.[kind] ?? decide?.default ?? "shadow") === "legacy" ? "legacy" : "shadow";

async function shadowPlan(it, legacyPlan, firewall, { events, transport, now, siblings, settings }) {
  try {
    if (modeFor(firewall.mode, legacyPlan.autoKind) === "legacy") return;
    const raw = JSON.parse(it.raw_json || "{}");
    const plan = planApproval(it, raw, events, transport, now, firewall, siblings);
    const view = p => ({ kind: p.kind || null, autoKind: p.autoKind || null, text: p.text || null, steps: p.steps || null, why: p.why || null,
      acts: !!(p.kind === "known" && p.autoKind && settings[p.autoKind]) });
    const legacy = view(legacyPlan), fw = view(plan);
    const same = JSON.stringify({ ...legacy, why: null }) === JSON.stringify({ ...fw, why: null });
    const entry = { itemId: it.id, historyKey: historyKey(it, raw), autoKind: legacyPlan.autoKind || plan.autoKind || null, agree: same,
      direction: same ? "same" : legacy.acts && !fw.acts ? "legacy acts, firewall waits" : !legacy.acts && fw.acts ? "firewall acts, legacy waits" : legacy.acts ? "both act differently" : "both wait, different plans",
      legacy, firewall: fw, reason: same ? null : fw.why || legacy.why || null };
    entry.hash = createHash("sha256").update(JSON.stringify(entry)).digest("hex").slice(0, 16);
    entry.seenAt = now;
    // Agreement is recorded only over an earlier difference (that resolved).
    await intel.shadow(entry, { onlyIfSeen: same });
  } catch (err) { console.error(`Shadow plan failed for ${it.id}:`, err.message); }
}

// Direct invoke ({ shadowReport: true }): what the firewall would change.
async function shadowReport() {
  const entries = await intel.shadowEntries();
  const byKind = {}, patterns = {};
  for (const e of entries) {
    const k = e.autoKind || "none";
    byKind[k] = byKind[k] || {};
    byKind[k][e.direction] = (byKind[k][e.direction] || 0) + 1;
    if (!e.agree) patterns[e.historyKey] = (patterns[e.historyKey] || 0) + 1;
  }
  return { generation: await intel.evidenceGeneration(), entries: entries.length, differing: entries.filter(e => !e.agree).length, byKind,
    topPatterns: Object.entries(patterns).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([historyKey, items]) => ({ historyKey, items })) };
}

// ── Commands and the journal ──────────────────────────────────────────────
// One command (a button press, or one autoRun plan) under the item's lock,
// journaled (journal.js): the write-ahead record goes in before anything runs
// -- if it can't be written the decision is refused, nothing changed -- and
// the decision is recorded when the command ends. If the Lambda dies in
// between, the sweeper settles the record from what the item shows.
async function runCommand({ item, cmd, action, actor, auto, mode, run }) {
  const claim = await claimDecision(item, cmd, mode);
  if (claim.refused) return { refused: claim.refused };
  try {
    let rec;
    try {
      // An undo names the decision it reverses (read under the lock, so it
      // can't change underneath); unreadable means no decision, as for start.
      const supersedes = mode === "undo" ? await intel.superseded((await findPending(item.id.S))?.done_cmds?.SS) : null;
      const it = unmarshal(item);
      let raw = {};
      try { raw = JSON.parse(it.raw_json || "{}"); } catch {}
      rec = await intel.start({ cmd, itemId: item.id.S, action, actor, trusted: actor === "owner", auto, lockOwner: claim.lock.owner, evidence: evidenceOf(it),
        sourceAuthenticity: evidence.authenticityOf(raw), supersedes });
    } catch (err) {
      console.error(`Journal unavailable, decision refused [${cmd}]:`, err.message);
      return { refused: "journal" };
    }
    if (rec.ran) return { refused: rec.ran === "running" ? "busy" : "ended" };
    let res;
    try { res = await heldLock.run(claim.lock, run); }
    catch (err) { console.error(`Command ${cmd} threw:`, err); res = { statusCode: 500, body: JSON.stringify({ error: err.message }) }; }
    await settleCommand(rec, res.statusCode);
    return { res };
  } finally { await releaseDecision(claim.lock); }
}

async function settleCommand(rec, statusCode) {
  try {
    const raw = await findPending(rec.itemId);
    const seen = await inspectUndo(rec, inspectItem(rec, raw));
    if (statusCode === 200 && seen.verdict === "complete") await intel.finish(rec, seen);
    else if (seen.verdict === "untouched") await intel.fail(rec, statusCode === 200 ? "needs_review" : "failed", statusCode === 200 ? "succeeded without recording on the item" : `HTTP ${statusCode}`);
    else await intel.fail(rec, "needs_review", seen.why || `HTTP ${statusCode}`);
  } catch (err) {
    console.error(`Recording decision ${rec.cmd} failed (the sweeper settles it):`, err.message);
  }
}

// What the Inbox item says about a command: "complete" when it was the last
// to write the item and the item ended where that action leaves it,
// "untouched" when it never wrote the item, otherwise a partial run.
function inspectItem(rec, raw) {
  if (!raw) return { verdict: "partial", why: "the Inbox item is gone" };
  if (!raw.done_cmds?.SS?.includes(rec.cmd)) return { verdict: "untouched" };
  const it = unmarshal(raw);
  if (it.last_cmd !== rec.cmd) return { verdict: "partial", why: "a later command wrote the item" };
  const outcome = rec.action === "approve-to-utility" && it.status === "pending_approval" ? "cost_filed" : OUTCOMES[rec.action];
  const landed = { approved: it.status === "approved", rejected: it.status === "rejected", cost_filed: it.status === "pending_approval",
    undone: it.status === "pending_approval" && !!it.undone_at, reviewed: !!it.reviewed_at }[outcome];
  if (!landed) return { verdict: "partial", why: `item is ${it.status}, expected ${outcome}` };
  let choice = null;
  try { choice = it.choice_json ? JSON.parse(it.choice_json) : null; } catch {}
  return { verdict: "complete", outcome, pendingTable: PENDING_TABLE, pendingKey: { PK: raw.PK, SK: raw.SK },
    result: { status: it.status, promotedId: it.promoted_id || null, cancelledId: it.cancelled_id || null, choice } };
}

// An undo that stopped before writing the Inbox item may still have restored
// records (each journaled as undo-restore, naming this command's decision):
// then it isn't "untouched" but partial, for you to finish by undoing again
// (records already restored are found there, never restored twice).
async function inspectUndo(rec, seen) {
  if (rec.action !== "undo" || seen.verdict !== "untouched" || !rec.startedAt) return seen;
  const mine = decisionIdOf(rec.cmd);
  let n = 0, ExclusiveStartKey;
  do {
    const r = await dynamo.send(new QueryCommand({ TableName: process.env.INTEL_TABLE_NAME, KeyConditionExpression: "PK = :pk AND SK BETWEEN :a AND :b",
      ExpressionAttributeValues: { ":pk": { S: `USER#${OWNER_SUB}` }, ":a": { S: `DECISION#${rec.startedAt}` }, ":b": { S: "DECISION#~" } }, ExclusiveStartKey }));
    n += (r.Items || []).filter(it => it.action?.S === "undo-restore" && require("./journal").fromAttr(it.result)?.undoDecision === mine).length;
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return n ? { verdict: "partial", why: `undo stopped after restoring ${n} record(s): undo again to finish` } : seen;
}

// The minimum a decision needs to be learned from after the email is gone:
// what kind of email, from whom (historyKey), and the amount. No body, names,
// addresses or attachments.
function evidenceOf(it) {
  let raw = {};
  try { raw = JSON.parse(it.raw_json || "{}"); } catch {}
  return { itemId: it.id, eventType: it.event_type || raw.event_type || null, vendor: raw.vendor || it.vendor || null,
    historyKey: historyKey(it, raw), amount: raw.amount_due ?? null, receivedAt: it.created_at || null };
}

// ── Backfill (Phase 1 step 1f) ────────────────────────────────────────────
// The decisions already in the Inbox table, as legacy journal entries. Who
// made them can't be verified after the fact, so none is trusted: one the
// review log marks automatic stays "automatic" (legacy), everything else is
// "legacy_unknown" -- never "owner". Ids are deterministic (legacy-<item>
// [-reviewed|-undone]), so a second run adds nothing. Items already in the
// journal are left to it. Pure: reading and writing are the caller's.
function planBackfill(items, journaled) {
  const decisions = [], skipped = {};
  const skip = why => { skipped[why] = (skipped[why] || 0) + 1; };
  for (const it of items) {
    if (journaled.has(it.id)) { skip("already in the journal"); continue; }
    const evidence = evidenceOf(it);
    const base = { itemId: it.id, legacy: true, trusted: false, evidence, category: evidence.eventType || "unknown" };
    if (it.status === "approved" || it.status === "rejected") {
      const auto = it.auto_kind ? { kind: it.auto_kind, summary: it.auto_summary || "" } : null;
      // Which approve route ran isn't recorded on the item.
      decisions.push({ ...base, commandId: `legacy-${it.id}`, action: it.status === "approved" ? "legacy-approve" : "reject", outcome: it.status,
        actor: auto ? "automatic" : "legacy_unknown", auto, decidedAt: it.approved_at || it.rejected_at || it.auto_at || it.created_at,
        result: { status: it.status, promotedId: it.promoted_id || null, cancelledId: it.cancelled_id || null } });
      // reviewed_at equal to approved_at was set by approve-to-ledger itself
      // ("already in card spending"), not by anyone reviewing it.
      if (auto && it.reviewed_at && it.reviewed_at === it.approved_at) skip("reviewed by the system, not a review");
      else if (auto && it.reviewed_at) decisions.push({ ...base, commandId: `legacy-${it.id}-reviewed`, action: "reviewed", outcome: "reviewed", actor: "legacy_unknown", auto: null, decidedAt: it.reviewed_at, result: {} });
    } else if (it.status === "pending_approval" && it.undone_at) {
      decisions.push({ ...base, commandId: `legacy-${it.id}-undone`, action: "undo", outcome: "undone", actor: "legacy_unknown", auto: null, decidedAt: it.undone_at, result: {} });
    } else skip(it.status === "merged" ? "merged duplicate" : it.status === "pending_approval" ? "still waiting" : `status ${it.status || "none"}`);
  }
  return { decisions, skipped };
}

// Direct invoke only ({ backfill: { dryRun } }; API Gateway can't send a
// top-level key): plans from the live tables, and writes only journal
// DECISION records -- never the Inbox or the timeline, never a command.
async function runBackfill({ dryRun = true } = {}) {
  const items = (await scanAll({ TableName: PENDING_TABLE })).Items.map(unmarshal);
  const { decisions, skipped } = planBackfill(items, await intel.journaledItems());
  const byOutcome = decisions.reduce((m, d) => (m[`${d.outcome} / ${d.actor}`] = (m[`${d.outcome} / ${d.actor}`] || 0) + 1, m), {});
  if (dryRun) return { dryRun: true, inboxRows: items.length, wouldWrite: decisions.length, byOutcome, skipped };
  let written = 0, existed = 0;
  for (const d of decisions) (await intel.recordLegacy(d)) ? written++ : existed++;
  console.log("Backfill:", JSON.stringify({ written, existed, skipped }));
  return { dryRun: false, inboxRows: items.length, written, existed, byOutcome, skipped };
}

// Every 5 minutes with the scheduled run: commands still "running" a lease
// after they started belong to a Lambda that's gone.
async function sweepCommands() {
  try {
    const out = await intel.sweep(new Date(Date.now() - LOCK_LEASE_MS).toISOString(), async rec => inspectUndo(rec, inspectItem(rec, await findPending(rec.itemId))));
    if (out.done || out.abandoned || out.needs_review) console.log("Swept commands:", JSON.stringify(out));
  } catch (err) { console.error("Command sweep failed:", err.message); }
}

const RECORDED = /\/pending\/[^/]+\/(approve|approve-to-utility|approve-to-loyalty|reject)$/;
// Every route that decides an item (or reverses a decision) runs under its lock.
const DECISION = /\/pending\/[^/]+\/(approve|approve-to-utility|approve-to-loyalty|approve-to-ledger|charge-to-event|reject|undo|reviewed)$/;

// ── Decision lock ─────────────────────────────────────────────────────────
// One decision at a time per Inbox item. A command (one button press, or one
// autoRun item) claims the item with a conditional write that names a fresh
// owner for this attempt; every write it makes to the item is conditioned on
// still being that owner (sendPending), and only that owner can release it.
// The lease outlasts the pending Lambda's timeout (test_decisions.js checks),
// so a holder whose lease ran out is no longer running, and a crash leaves
// the item locked for at most the lease. The command's id goes on the item
// (done_cmds) with its first write, so the same command sent again never
// runs twice, while a new command -- reapproving after an undo -- runs.
const LOCK_LEASE_MS = 10 * 60000;
const COMMAND_ID = /^[A-Za-z0-9_-]{8,64}$/;
const LOCK = Symbol("decisionLock");
const heldLock = new AsyncLocalStorage();
class LockLost extends Error {}
const lockLostResponse = headers => ({ statusCode: 409, headers, body: JSON.stringify({ error: "Another action took over this item. Reload to see where it stands." }) });

// mode "decide": the item must be waiting in the Inbox; "undo": anything but
// a merged duplicate; "reviewed": approved or rejected. Returns { lock } or
// { refused: why }.
async function claimDecision(item, cmd, mode) {
  const now = new Date();
  const lock = { owner: randomUUID(), cmd, PK: item.PK.S, SK: item.SK.S };
  try {
    await dynamo.send(new UpdateItemCommand({
      TableName: PENDING_TABLE, Key: { PK: item.PK, SK: item.SK },
      UpdateExpression: "SET lock_owner = :me, lock_until = :until",
      ConditionExpression: `${{ undo: "#s IN (:p, :a, :r)", reviewed: "#s IN (:a, :r)" }[mode] || "#s = :p"} AND (attribute_not_exists(lock_owner) OR lock_until < :now) AND NOT contains(done_cmds, :cmd)`,
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: {
        ":me": { S: lock.owner }, ":until": { S: new Date(now.getTime() + LOCK_LEASE_MS).toISOString() }, ":now": { S: now.toISOString() },
        ":cmd": { S: cmd }, ...(mode !== "reviewed" ? { ":p": { S: "pending_approval" } } : {}),
        ...(mode !== "decide" ? { ":a": { S: "approved" }, ":r": { S: "rejected" } } : {}),
      },
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }));
    return { lock };
  } catch (err) {
    if (err.name !== "ConditionalCheckFailedException") throw err;
    const old = err.Item || {};
    if (old.done_cmds?.SS?.includes(cmd)) return { refused: "done" };
    if (old.lock_owner && old.lock_until?.S >= now.toISOString()) return { refused: "busy" };
    return { refused: "decided" };
  }
}

// Only the owner releases; one whose lease was taken over leaves it alone.
async function releaseDecision(lock) {
  try {
    await dynamo.send(new UpdateItemCommand({
      TableName: PENDING_TABLE, Key: { PK: { S: lock.PK }, SK: { S: lock.SK } },
      UpdateExpression: "REMOVE lock_owner, lock_until",
      ConditionExpression: "lock_owner = :me",
      ExpressionAttributeValues: { ":me": { S: lock.owner } },
    }));
  } catch (err) {
    if (err.name !== "ConditionalCheckFailedException") console.error("Releasing decision lock failed (it lapses with its lease):", err.message);
  }
}

// A write to an Inbox item. Under a held lock it applies only while this
// command still owns the item, and records the command as done and as the
// last to write it (last_cmd: how the sweeper tells a finished command from
// one a later command finished over).
async function sendPending(command) {
  const lock = heldLock.getStore();
  const i = command.input;
  if (!lock || i.TableName !== PENDING_TABLE || i.Key.PK.S !== lock.PK || i.Key.SK.S !== lock.SK) return dynamo.send(command);
  i.ConditionExpression = [i.ConditionExpression && `(${i.ConditionExpression})`, "lock_owner = :lockOwner"].filter(Boolean).join(" AND ");
  i.UpdateExpression = i.UpdateExpression.replace(/^SET /, "SET last_cmd = :lockCmdS, ") + " ADD done_cmds :lockCmd";
  i.ExpressionAttributeValues = { ...i.ExpressionAttributeValues, ":lockOwner": { S: lock.owner }, ":lockCmd": { SS: [lock.cmd] }, ":lockCmdS": { S: lock.cmd } };
  try { return await dynamo.send(command); }
  catch (err) { throw err.name === "ConditionalCheckFailedException" ? new LockLost(lock.cmd) : err; }
}

// Who made a decision comes from how the handler was called, never from what
// a request says. autoRun tags its calls with this symbol, which no JSON
// payload (API Gateway or a direct invoke) can carry; these body fields are
// dropped from every request so nothing downstream can read a claimed one.
const AUTO = Symbol("autoRun");
// The command a decision route runs under (its journal decision id is
// derived from it): how an undo's restore names its provenance.
const COMMAND = Symbol("command");
const PROVENANCE_FIELDS = ["auto", "autoKind", "summary", "actor", "trusted"];
function withoutProvenance(event) {
  let body;
  try { body = JSON.parse(event.body || "null"); } catch { return event; }
  if (!body || typeof body !== "object" || Array.isArray(body) || !PROVENANCE_FIELDS.some(k => k in body)) return event;
  for (const k of PROVENANCE_FIELDS) delete body[k];
  return { ...event, body: JSON.stringify(body) };
}

// A decision route, run while its command holds the item's lock.
async function decide(event, sub, auto) {
  const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };
  const ok = body => ({ statusCode: 200, headers, body: JSON.stringify(body) });
  const method = event.httpMethod;
  const path   = event.path || "";
  // You've seen an automatic action on the review log.
  if (method === "POST" && path.endsWith("/reviewed")) {
    const item = await findPending(extractId(path));
    if (!item) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
    await sendPending(new UpdateItemCommand({
      TableName: PENDING_TABLE, Key: { PK: item.PK, SK: item.SK },
      UpdateExpression: "SET reviewed_at = :t", ExpressionAttributeValues: { ":t": { S: new Date().toISOString() } },
    }));
    return ok({ reviewed: true });
  }

  // Reverse an approval (auto or not) and put the email back in the inbox
  // as a normal pending card, off the review log.
  if (method === "POST" && path.endsWith("/undo")) {
    const item = await findPending(extractId(path));
    if (!item) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
    const changes = (() => { try { return JSON.parse(item.undo_json?.S || "[]"); } catch { return []; } })();
    const conflicts = await undoChanges(sub, changes, event[COMMAND] ? { decisionId: decisionIdOf(event[COMMAND]) } : null);
    await sendPending(new UpdateItemCommand({
      TableName: PENDING_TABLE, Key: { PK: item.PK, SK: item.SK },
      UpdateExpression: "SET #s = :p, undone_at = :t REMOVE undo_json, auto_at, auto_kind, auto_summary, reviewed_at, approved_at, rejected_at, promoted_id",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":p": { S: "pending_approval" }, ":t": { S: new Date().toISOString() } },
    }));
    return ok({ undone: true, conflicts });
  }

  if (method === "POST" && RECORDED.test(path)) {
    const body = JSON.parse(event.body || "{}");
    const before = path.endsWith("/reject") ? null : await queryEvents(sub);
    const res = await route(event);
    if (res.statusCode === 200 && (before || auto)) {
      try {
        const changes = before ? diffEvents(before, await queryEvents(sub)) : [];
        // The response carries the account id even when this call created it.
        const out = JSON.parse(res.body || "{}");
        const choice = out.utility_account_id ? { utilityAccountId: out.utility_account_id, accountNumber: body.accountNumber || "" }
          : out.loyalty_account_id ? { loyaltyAccountId: out.loyalty_account_id } : null;
        await recordApproval(extractId(path), changes, auto, choice);
      } catch (err) { console.error("Recording approval failed (approval stands):", err.message); }
    }
    return res;
  }
  return route(event);
}

exports.handler = async (event, context) => {
  // Scheduled rule / ingest kick / settings change.
  if (event.autoRun || event["detail-type"] === "LifeDeck Inbox Auto Run") {
    await sweepCommands();
    const out = await autoRun(context);
    if (event["detail-type"]) await mineRules();
    return out;
  }
  // Settings > AI models replay test, started by the API Lambda (models.js).
  if (event.llmTest) return require("./models").runTest(event.llmTest);
  if (event.evalRun) return evals().runInfer(event.evalRun, context);
  if (event.backfill) return runBackfill(event.backfill);
  if (event.rebuildEvidence) return intel.rebuildEvidence();
  if (event.compareEvidence) return intel.compareEvidence();
  if (event.shadowReport) return shadowReport();
  if (event.verifyRules) return rulesStore().verify();
  if (event.releaseDObservation) return execStore().setObservation(event.releaseDObservation);
  if (event.phase3Estimate) return phase3Estimate(event.phase3Estimate === true ? {} : event.phase3Estimate);
  if (event.graphErasureDrill) return graphErasureDrill(event.graphErasureDrill);
  if (event.erasureComplete) return { ...(await erasureComplete()), recoveryRewrap: await recoveryRewrap(), gateException: await gateExceptionCheck() };
  if (event.recoveryRewrap) return recoveryRewrap(event.recoveryRewrap === true ? {} : event.recoveryRewrap);
  if (event.recoveryCanary) return recoveryCanary();
  if (event.graphImportDryRun) return graphImportDryRun();
  if (event.graphImportRun) return graphImportRun(event.graphImportRun);
  if (event.graphImportCleanupPreview) return (await importCleanup({ dryRun: true })).body;
  if (event.graphImportVerify) return graphImportVerify();
  if (event.graphRestoreDrill) return graphRestoreDrill(event.graphRestoreDrill);
  if (event.itemImportDryRun) { const { p, groups } = await itemPlan(); return { writes: 0, counts: p.counts, groups: groups.map(g => ({ id: g.id, entities: g.entities, relationships: g.relationships, conflicts: g.conflicts.length })),
    conflictKinds: p.conflicts.reduce((m, c) => ({ ...m, [c.kind]: (m[c.kind] || 0) + 1 }), {}) }; }
  if (event.identifierExposure) return identifierExposure();
  if (event.moduleShadow) return moduleShadow();
  if (event.identifierKeys) return identifierKeys(event.identifierKeys === true ? {} : event.identifierKeys);
  if (event.subjectDualRead) return subjectDualRead(event.subjectDualRead === true ? {} : event.subjectDualRead);
  if (event.graphVerify) return graphVerify(event.graphVerify === true ? {} : event.graphVerify);
  if (event.graphDrill) return graphDrill(event.graphDrill === true ? {} : event.graphDrill);
  if (event.releaseDReport) return { ...(await execStore().report()), heldOut: await releaseDHeldOut() };
  if (event.prepareReview) return rulesStore().prepareReview();
  if (event.guardAudit) return guardAudit();
  if (event.automationAudit) return automationAudit();
  if (event.financialCorrection) return financialCorrection(event.financialCorrection);
  if (event.instruments) return setInstruments(event.instruments);
  if (event.reconcileSubscriptions) return reconcileSubscriptions(event.reconcileSubscriptions);
  if (event.reconcileLink) return reconcileLink(event.reconcileLink);
  if (event.reconcileUnlink) return reconcileUnlink(event.reconcileUnlink);
  if (event.shadowRetention) return shadowRetention(event.shadowRetention);
  if (event.mineRules) return rulesStore().mine();
  event = withoutProvenance(event);
  const auto = event[AUTO] || null;
  const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };
  const method = event.httpMethod;
  const path   = event.path || "";
  const sub    = event.requestContext?.authorizer?.claims?.sub || "unknown";
  if (sub !== OWNER_SUB) return route(event);
  const ok = body => ({ statusCode: 200, headers, body: JSON.stringify(body) });
  try {
    if (path.endsWith("/pending/auto-settings")) {
      const Key = { PK: `USER#${sub}`, SK: "INBOXAUTO" };
      const cur = (await ddbDoc.send(new GetCommand({ TableName: MAIN_TABLE, Key }))).Item?.data || {};
      const view = d => { const c = execution.controlsOf(d); return { kinds: d.kinds || {}, master: c.master, execution: { mode: c.mode, families: c.families, live: execution.LIVE_EXECUTION } }; };
      if (method === "GET") return ok(view(cur));
      if (method === "PUT") {
        const reqBody = JSON.parse(event.body || "{}");
        const errors = execution.checkControls(reqBody);
        if (errors.length) return { statusCode: reqBody.execution?.mode === "live" ? 403 : 400, headers, body: JSON.stringify({ error: errors.join("; ") }) };
        // Each part changes only when sent: the kinds, the master switch and
        // the execution controls are separate decisions.
        const kinds = reqBody.kinds ? Object.fromEntries(AUTO_KINDS.map(k => [k, reqBody.kinds[k] === true])) : cur.kinds || {};
        const next = { ...cur, kinds, ...(reqBody.master != null ? { master: reqBody.master } : {}),
          ...(reqBody.execution ? { execution: { ...(cur.execution || {}), ...(reqBody.execution.mode ? { mode: reqBody.execution.mode } : {}),
            families: { ...(cur.execution?.families || {}), ...(reqBody.execution.families || {}) } } } : {}) };
        // Recorded before it takes effect: what the inbox may do by itself is
        // the owner's decision, and the journal is where it lives.
        try { await intel.record({ action: "auto-settings", outcome: "changed", actor: "owner", trusted: true, details: { kinds, master: next.master ?? null, execution: next.execution || null } }); }
        catch (err) {
          console.error("Journal unavailable, auto settings unchanged:", err.message);
          return { statusCode: 503, headers, body: JSON.stringify({ error: "Couldn't record this change, so it wasn't made. Try again in a moment." }) };
        }
        await ddbDoc.send(new DocPutCommand({ TableName: MAIN_TABLE, Item: { ...Key, data: next, updatedAt: new Date().toISOString() } }));
        if (Object.values(kinds).some(Boolean) && next.master !== false) await kickAutoRun();
        return ok(view(next));
      }
    }

    // Auto actions from the last LOG_DAYS days, newest first; and (mine)
    // your own decisions from the last MINE_DAYS that can be undone: a
    // dismissal, or a filing that recorded what it changed.
    if (method === "GET" && path.endsWith("/pending/log")) {
      const since = new Date(Date.now() - LOG_DAYS * 86400000).toISOString();
      const recent = new Date(Date.now() - MINE_DAYS * 86400000).toISOString();
      const result = await scanAll({
        TableName: PENDING_TABLE,
        FilterExpression: "(attribute_exists(auto_at) AND auto_at >= :since) OR (attribute_not_exists(auto_at) AND (rejected_at >= :recent OR approved_at >= :recent))",
        ExpressionAttributeValues: { ":since": { S: since }, ":recent": { S: recent } },
      });
      const rows = (result.Items || []).map(unmarshal).map(({ raw_json, undo_json, ...rest }) => {
        let raw = {};
        try { raw = JSON.parse(raw_json || "{}"); } catch {}
        return maskInboxItem({ ...rest, vendor: raw.vendor || null, email_body_preview: raw.email_body_preview || "", canUndo: !!undo_json || rest.status === "rejected" });
      });
      const items = rows.filter(r => r.auto_at).sort((a, b) => b.auto_at.localeCompare(a.auto_at));
      const decidedAt = r => r.rejected_at || r.approved_at || "";
      const mine = rows.filter(r => !r.auto_at && r.canUndo && ["approved", "rejected"].includes(r.status))
        .map(r => ({ ...r, decided_at: decidedAt(r) })).sort((a, b) => b.decided_at.localeCompare(a.decided_at));
      return ok({ items, mine });
    }

    // Your recovery keys (owner only): register, check, revoke, re-wrap.
    const rkr = path.match(/\/pending\/graph\/recovery-keys(?:\/(rewrap)|\/([0-9a-f]{16})\/(challenge|answer|revoke))?$/);
    if (rkr) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      try {
        const r = method === "GET" && !rkr[1] && !rkr[2] ? { status: 200, body: await recoveryKeysView() }
          : method === "POST" && !rkr[1] && !rkr[2] ? await registerRecoveryKey(body)
          : method === "POST" && rkr[1] ? { status: 200, body: await recoveryRewrap() }
          : method === "POST" && rkr[3] === "challenge" ? await challengeRecoveryKey(rkr[2], body)
          : method === "POST" && rkr[3] === "answer" ? await answerRecoveryKey(rkr[2], body)
          : method === "POST" && rkr[3] === "revoke" ? await revokeRecoveryKey(rkr[2], body)
          : { status: 404, body: { error: "Not found" } };
        return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
      } catch (err) {
        if (err.status) return { statusCode: err.status, headers, body: JSON.stringify({ error: err.message }) };
        if (err.name === "TransactionCanceledException") return { statusCode: 409, headers, body: JSON.stringify({ error: "the registry changed meanwhile: reload and try again" }) };
        throw err;
      }
    }

    // Stage 3.1 identity review and import (owner only; nothing here for agents).
    // Your reveal of a protected value (owner only).
    if (method === "POST" && /\/pending\/graph\/reveal$/.test(path)) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      const r = await revealProtected(body);
      return { statusCode: r.status, headers: { ...headers, "Cache-Control": "no-store" }, body: JSON.stringify(r.body) };
    }
    // Personal Items (read-only plan, your review and criticality; no import).
    const it = path.match(/\/pending\/graph\/items\/(plan|review|criticality|question|links)(?:\/([a-z0-9_-]+))?$/);
    if (it) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      const r = method === "GET" && it[1] === "plan" ? { status: 200, body: await itemsView() }
        : method === "POST" && it[1] === "review" && it[2] ? await reviewItemGroup(it[2], body)
        : method === "POST" && it[1] === "criticality" ? await setItemCriticality(body)
        : method === "POST" && it[1] === "question" && it[2] ? await answerItemQuestion(it[2], body)
        : method === "POST" && it[1] === "links" ? await changeItemLinks(body)
        : { status: 404, body: { error: "Not found" } };
      return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
    }
    const gr = path.match(/\/pending\/graph\/(review|gate|import)(?:\/([a-z-]+))?$/);
    if (gr) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      try {
        const r = method === "GET" && gr[1] === "review" && !gr[2] ? { status: 200, body: await importReview() }
          : method === "POST" && gr[1] === "review" && gr[2] ? await reviewGroup(gr[2], body)
          : method === "POST" && gr[1] === "gate" ? await (body.withdraw === true ? withdrawGate(body) : body.exception === true ? openGateException(body) : openGate(body))
          : method === "POST" && gr[1] === "import" && gr[2] === "cleanup" ? await importCleanup({ dryRun: body.dryRun !== false })
          : method === "POST" && gr[1] === "import" && !gr[2] ? await startImport()
          : method === "GET" && gr[1] === "import" && !gr[2] ? { status: 200, body: { run: await intelGet(`IMPORTRUN#${IMPORT_HOUSEHOLD}`), cleanup: (await importCleanup({ dryRun: true })).body } }
          : { status: 404, body: { error: "Not found" } };
        return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
      } catch (err) {
        if (err.status) return { statusCode: err.status, headers, body: JSON.stringify({ error: err.message }) };
        throw err;
      }
    }

    // Release D (shadow only): execution authorizations, their revocation, and lifting a suspension.
    const ex = path.match(/\/pending\/rules\/(?:(rul_[0-9A-Z]{26})\/(grant|resume)|grants\/(grt_[0-9A-Z]{26})\/revoke|(grants|execution))$/);
    if (ex) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      try {
        const st = execStore();
        const r = method === "POST" && ex[2] === "grant" ? await st.grant(ex[1], body)
          : method === "POST" && ex[2] === "resume" ? await st.resume(ex[1], body)
          : method === "POST" && ex[3] ? await st.revoke(ex[3], body)
          : method === "GET" && ex[4] === "execution" ? { ...(await st.report()), heldOut: await releaseDHeldOut() }
          : method === "GET" && ex[4] === "grants" ? { suspensions: Object.fromEntries(await st.suspensions()) }
          : null;
        if (!r) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
        return ok(r);
      } catch (err) {
        if (err.status) return { statusCode: err.status, headers, body: JSON.stringify({ error: err.message }) };
        throw err;
      }
    }

    if (method === "POST" && path.endsWith("/pending/records/restore")) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      const r = await restoreRecords(body);
      return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
    }

    if (path.includes("/pending/rules")) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      const r = await rulesStore().handle(method, path, body, event.queryStringParameters || {});
      return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
    }

    if (path.includes("/pending/eval")) {
      let body = {};
      try { body = JSON.parse(event.body || "{}"); } catch { return { statusCode: 400, headers, body: JSON.stringify({ error: "Bad JSON" }) }; }
      const r = await evals().handle(method, path, body, event.queryStringParameters || {});
      return { statusCode: r.status, headers, body: JSON.stringify(r.body) };
    }

    if (method === "POST" && DECISION.test(path)) {
      // autoRun already holds the lock (and the command) for its whole plan.
      if (event[LOCK]) return await heldLock.run(event[LOCK], () => decide(event, sub, auto));
      // What you edit comes from the masked card: a masked value is put back
      // from the stored email, never filed masked.
      if (String(event.body || "").includes(require("./masking").MARK)) {
        const restored = unmaskFromEmail(event.body, await findPending(extractId(path)));
        if (!restored.ok) return { statusCode: 409, headers, body: JSON.stringify({ error: "a protected value can't be filed masked: edit it in the record after filing" }) };
        event = { ...event, body: restored.body };
      }
      const sent = JSON.parse(event.body || "{}").commandId;
      const cmd = COMMAND_ID.test(String(sent || "")) ? String(sent) : randomUUID();
      // The same command again, however long after: its original result.
      const done = await intel.completed(cmd);
      if (done) return { statusCode: done.statusCode, headers, body: JSON.stringify({ duplicate: true, outcome: done.outcome, decisionId: done.decisionId }) };
      const item = await findPending(extractId(path));
      if (!item) return { statusCode: 404, headers, body: JSON.stringify({ error: "Not found" }) };
      const action = path.split("/").pop();
      const out = await runCommand({ item, cmd, action, actor: "owner", auto: null,
        mode: action === "undo" ? "undo" : action === "reviewed" ? "reviewed" : "decide", run: () => decide({ ...event, [COMMAND]: cmd }, sub, auto) });
      if (out.res) return out.res;
      if (out.refused === "done") return ok({ duplicate: true, message: "Already done" });
      if (out.refused === "journal") return { statusCode: 503, headers, body: JSON.stringify({ error: "Couldn't record this decision, so it wasn't made. Nothing changed; try again in a moment." }) };
      return { statusCode: 409, headers, body: JSON.stringify({ error: {
        busy: "This item is being handled right now. Try again in a moment.",
        ended: "This request already ran once without finishing. Reload and try again.",
      }[out.refused] || "This item was already decided. Reload to see where it stands." }) };
    }

  } catch (err) {
    if (err instanceof LockLost) return lockLostResponse(headers);
    console.error("Pending handler error:", err);
    return { statusCode: 500, headers, body: JSON.stringify({ error: err.message }) };
  }
  return route(event);
};
exports.LOCK_LEASE_MS = LOCK_LEASE_MS;
exports.planBackfill = planBackfill;
exports.lineDoubt = lineDoubt;
exports.cardPaymentPick = cardPaymentPick;
// Tests only: the instrument registry as planning sees it.
exports._useInstruments = list => { instrumentCache = { at: Date.now(), list, version: 1 }; };
