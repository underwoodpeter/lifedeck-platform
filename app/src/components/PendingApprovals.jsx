import { useState, useEffect } from "react";
import { isRentIncome, activeTenantNames } from "../tenants";
import { Analyze } from "./Analyze";
import { SuggestionsPanel } from "./suggestions";

// Travel Bookings account segment for a booking (matches transportMode in
// cdk/lambda/pending.js).
const transportMode = (type, vendor) =>
  /\b(uber|lyft|taxi|cab)\b/i.test(vendor || "") ? "Taxi/Uber"
  : ({ flight: "Airplane", bus: "Bus", train: "Train", ferry: "Ferry", car_rental: "Taxi/Uber", cruise: "Cruise" })[type] || "";

// The server's own {error} message (e.g. "No balance extracted from this
// email") instead of a bare "HTTP 400".
const httpError = async res =>
  new Error((await res.json().catch(() => ({})))?.error || `HTTP ${res.status}`);

// Every press of a decision button is its own command: the server runs a
// command once, however many times the request arrives (pending.js lock).
const command = body => JSON.stringify({ ...(body || {}), commandId: crypto.randomUUID() });

// Uses the same T theme as App.jsx — no separate dark palette
const T = {
  bg:        "#e8f0f7",
  bgCard:    "#ffffff",
  bgCardAlt: "#f0f6fc",
  border:    "rgba(30,80,140,0.12)",
  borderMid: "rgba(30,80,140,0.2)",
  text:      "#0f2744",
  textMid:   "#4a6080",
  textLight: "#8aa0ba",
  accent:    "#1a5fb4",
  accentBg:  "rgba(26,95,180,0.08)",
  red:       "#c0392b",
  redBg:     "rgba(192,57,43,0.08)",
  redBorder: "rgba(192,57,43,0.25)",
  green:     "#1e7e4e",
  greenBg:   "rgba(30,126,78,0.07)",
  greenBorder: "rgba(30,126,78,0.25)",
  yellow:    "#d4a017",
  yellowBg:  "rgba(212,160,23,0.1)",
};

const ICONS = {
  flight:            "✈",
  hotel:              "🏨",
  short_term_rental:  "🏠",
  cruise:             "🚢",
  utility_bill:       "⚡",
  loyalty_statement:  "🎫",
  car_rental:         "🚗",
  restaurant:         "🍽",
  call:               "📞",
  movie:              "🎬",
  unknown:            "📋",
};

const TYPE_COLORS = {
  flight:             "#1a5fb4",
  hotel:              "#8b5e3c",
  short_term_rental:  "#a0522d",
  cruise:             "#6a0dad",
  utility_bill:       "#d4a017",
  loyalty_statement:  "#b5860b",
  car_rental:         "#d35400",
  restaurant:         "#2d6a2d",
  call:               "#0a7e6e",
  movie:              "#7b3f9e",
  unknown:            "#4a6080",
};

// Matches App.jsx's own UTILITY_TYPE_LABELS/ICONS -- duplicated locally
// rather than imported, same as this file's own ICONS/TYPE_COLORS above.
const UTILITY_TYPE_LABELS = { electric:"Electric", gas:"Gas", oil:"Oil Heat", water:"Water", internet:"Internet", other:"Other" };
// Kinds the inbox can do by itself once switched on (pending.js AUTO_KINDS).
// Only "recognized" (green) lines ever run automatically, never a guess.
// What your authorized rules would do with this email (Release D, shadow):
// worked out on the server, never done. Shown on each card beside the plan.
const EXEC_TEXT = { "would-execute": "would handle this", sampled: "would handle this, but it's sampled for your review", manual: "would leave this to you",
  "suggest-only": "suggestion only", excluded: "would never handle this", conflict: "disagree: yours", "attention-only": "attention only", off: "switched off" };
function ExecutionLine({ x }) {
  const acting = (x.layers || []).filter(l => !/^A\d$/.test(l.family));
  const attention = (x.layers || []).find(l => /^A\d$/.test(l.family));
  return (
    <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",margin:"6px 0 0",lineHeight:1.5}}>
      🧭 Rules (shadow, nothing done): {acting.map(l=>l.family).join(" + ")||"—"} {EXEC_TEXT[x.result]||x.result}
      {x.why&&x.result!=="would-execute"?` — ${x.why}`:""}
      {attention?.notify?` · ${attention.family}: notify ${attention.notify}`:""}
    </div>
  );
}

const AUTO_KIND_LABELS = {
  update:     "Follow-ups to a booking on file (check-in, receipt, 2nd confirmation)",
  cancel:     "Cancellations that match a booking (removes it)",
  book_draft: "Bookings for a cruise drafted in a plan",
  bill:       "Bills to a recognized account",
  loyalty:    "Loyalty balances/status to a recognized account",
  trip_cost:  "New bookings with a price (timeline + cost)",
  trip:       "New bookings without a price",
  dismiss:    "Dismiss: statement notices with no amount, and emails like ones you rejected twice in a row",
};

const LOYALTY_TYPE_LABELS = { airline:"Airline Miles", hotel:"Hotel Points", other:"Other" };

function getFields(item) {
  const raw = (() => { try { return JSON.parse(item.raw_json || "{}"); } catch { return {}; } })();
  const fields = [];
  if (raw.flight_number)            fields.push({ label: "Flight",     value: raw.flight_number });
  if (raw.origin && raw.destination)fields.push({ label: "Route",      value: `${raw.origin} → ${raw.destination}` });
  if (raw.layover_city)             fields.push({ label: "Via",        value: raw.layover_city });
  if (raw.departure_time)           fields.push({ label: "Departs",    value: fmtDate(raw.departure_time) });
  if (raw.arrival_time)             fields.push({ label: "Arrives",    value: fmtDate(raw.arrival_time) });
  if (raw.hotel_name)               fields.push({ label: raw.event_type === "short_term_rental" ? "Property" : "Hotel", value: raw.hotel_name });
  if (raw.host_name)                fields.push({ label: "Host",       value: raw.host_name });
  if (raw.check_in)                 fields.push({ label: "Check-in",   value: fmtDate(raw.check_in) });
  if (raw.check_out)                fields.push({ label: "Check-out",  value: fmtDate(raw.check_out) });
  if (raw.ship_name)                fields.push({ label: "Ship",       value: raw.ship_name });
  if (raw.cruise_line)              fields.push({ label: "Line",       value: raw.cruise_line });
  if (raw.sail_date)                fields.push({ label: "Sails",      value: fmtDate(raw.sail_date) });
  if (raw.embarkation_port)         fields.push({ label: "Boards at",  value: raw.embarkation_port });
  if (raw.debarkation_port)         fields.push({ label: "Ends at",    value: raw.debarkation_port });
  if (raw.return_date)              fields.push({ label: "Returns",    value: fmtDate(raw.return_date) });
  if (raw.confirmation_number)      fields.push({ label: "Conf #",     value: raw.confirmation_number });
  if (raw.movie_title)              fields.push({ label: "Movie",      value: raw.movie_title });
  if (raw.vendor)                   fields.push({ label: raw.event_type === "movie" ? "Theater" : "Vendor", value: raw.vendor });
  if (raw.amount_due)               fields.push({ label: "Amount",     value: `${raw.currency || "$"}${raw.amount_due}` });
  if (raw.due_date)                 fields.push({ label: "Due",        value: fmtDate(raw.due_date) });
  if (raw.appointment_date)         fields.push({ label: "Date",       value: fmtDate(raw.appointment_date) });
  if (raw.appointment_time)         fields.push({ label: raw.event_type === "movie" ? "Showtime" : "Time", value: raw.appointment_time });
  if (raw.with_whom)                fields.push({ label: "With",       value: raw.with_whom });
  if (raw.category)                 fields.push({ label: "Category",   value: raw.category });
  if (raw.program_name)             fields.push({ label: "Program",    value: raw.program_name });
  if (raw.balance != null)          fields.push({ label: "Balance",    value: Number(raw.balance).toLocaleString() });
  if (raw.statement_date)           fields.push({ label: "Statement",  value: fmtDate(raw.statement_date) });
  if (raw.expiration_date)          fields.push({ label: "Expiring",   value: fmtDate(raw.expiration_date) });
  if (raw.doc_type)                 fields.push({ label: "Doc Type",   value: raw.doc_type });
  if (raw.holder_name)              fields.push({ label: "Holder",     value: raw.holder_name });
  return fields;
}

const parseRaw = item => { try { return JSON.parse(item.raw_json || "{}"); } catch { return {}; } };

// Bookings: both a timeline event and (when priced) a cost.
const TRIP_TYPES = ["flight","hotel","short_term_rental","car_rental","train","ferry","cruise","bus","restaurant","movie","call"];

// An email from AWS itself (Health, billing, security notices).
function isAwsNotice(item) {
  try {
    const r = JSON.parse(item.raw_json || "{}");
    return /amazon web services|\baws\b/i.test(`${r.vendor || ""} ${item.title || ""}`) || /amazonaws\.com|aws\.amazon\.com/i.test(r.source_email_from || "");
  } catch { return false; }
}

// What a card's raw extraction says about it (shared by the card and its
// one-line plan, so the auto runner can plan without rendering).
function itemFacts(item) {
  const confidence = (() => { try { return JSON.parse(item.raw_json||"{}").raw_confidence||0; } catch { return 0; } })();
  const emailPreview = (() => { try { return JSON.parse(item.raw_json||"{}").email_body_preview||""; } catch { return ""; } })();
  const isCancellation = (() => { try { return JSON.parse(item.raw_json||"{}").is_cancellation===true; } catch { return false; } })();
  const procedures = (() => { try { return JSON.parse(item.raw_json||"{}").procedures||[]; } catch { return []; } })();
  // A status-only email ("you've landed Mosaic") has no balance to add.
  const hasBalance = (() => { try { return JSON.parse(item.raw_json||"{}").balance != null; } catch { return false; } })();
  // ...it files a status tier instead, guessed from the title
  // ("JetBlue TrueBlue Mosaic 1 Status — Alex" -> "Mosaic 1").
  const statusGuess = (() => { try {
    const r = JSON.parse(item.raw_json||"{}");
    if (r.balance != null || !/status|tier|elite/i.test(r.title||"")) return "";
    let t = (r.title||"").split(/\s+[—–-]\s+/)[0];
    for (const w of [r.vendor, r.program_name]) if (w) t = t.replace(w, "");
    return t.replace(/\b(status|tier|elite)\b/ig, "").replace(/\s+/g, " ").trim();
  } catch { return ""; } })();
  // A one-off store/vendor receipt (e.g. a Home Depot purchase) has
  // a real amount_due but the classifier correctly doesn't call it a
  // recurring "utility_bill" -- route it through the same Utility/
  // Expense picker as a real utility_bill whenever there's an actual
  // dollar amount to track, not just when event_type says so.
  const amountDue = (() => { try { return JSON.parse(item.raw_json||"{}").amount_due; } catch { return null; } })();
  // "Draft: <plan>" cruises (being considered) -- the price is an
  // advertised fare, not money spent, so no Add to Utility.
  const draftPlan = (() => { try { const r=JSON.parse(item.raw_json||"{}"); return r.is_draft ? (r.draft_plan||"Unsorted drafts") : null; } catch { return null; } })();
  const isExpenseLike = !draftPlan && (item.event_type==="utility_bill" || (item.event_type!=="loyalty_statement" && amountDue!=null));
  // Bookings with a price are both a timeline event and a cost --
  // they get Approve as well as Add to Utility (filed to Travel Bookings
  // by default, card kept until approved). Travel insurance too: the
  // premium is a cost, the policy belongs on the timeline.
  const isTrip = TRIP_TYPES.includes(item.event_type) || item.event_type==="insurance";
  return {confidence, emailPreview, isCancellation, procedures, hasBalance, statusGuess, amountDue, draftPlan, isExpenseLike, isTrip};
}

// A store order (Amazon, Home Depot...) is filed by what it was for: a
// place's upkeep or improvement (asking which side of a rented duplex),
// another place's maintenance, household, or travel. The card importer then
// links the card charge to the filed order instead of guessing.
const STORE = /\b(amazon|amzn|home depot|lowe'?s|walmart|target|costco|ace hardware|wayfair|ikea|best buy|harbor freight|tractor supply)\b/i;
// A return isn't an order -- filing it would add a second charge; its plan
// takes it off the order's account instead (pending.js storeReturnPick).
const isStoreOrder = (item, raw) => !TRIP_TYPES.includes(item.event_type) && item.event_type !== "utility_bill" &&
  raw.amount_due != null && STORE.test(`${raw.vendor || ""} ${raw.source_email_from || ""}`) &&
  !/\breturn/i.test(`${item.title || ""} ${raw.source_email_subject || ""}`);
const SIDES = ["Renter", "Shared", "Landlord"];
function fileUnderOptions(accounts) {
  const exp = (accounts || []).filter(a => a.direction !== "income" && !a.cardPayments);
  const find = re => exp.find(a => re.test((a.provider || "").trim()));
  const out = [];
  const home = find(/^card spending$/i);
  if (home) out.push({ key: "home", label: "Household", icon: "🧺", account: home });
  for (const m of exp.filter(a => /\bmaintenance\b/i.test(a.provider || ""))) {
    const place = (m.provider || "").replace(/\s*maintenance\s*/i, "").trim() || m.cashGroup || "Home";
    const imp = exp.find(a => /improvement/i.test(a.provider || "") && (a.cashGroup === m.cashGroup || (a.provider || "").startsWith(place)));
    if (imp) {
      out.push({ key: m.id, label: `${place} upkeep`, icon: "🔧", account: m, side: true });
      out.push({ key: imp.id, label: `${place} improvement`, icon: "🏗", account: imp, side: true });
    } else out.push({ key: m.id, label: place, icon: "🏠", account: m });
  }
  // A person's own Lifestyle account ("Sam's Devices") -- gadgets and gear.
  for (const p of exp.filter(a => a.cashGroup === "Lifestyle" && /\w's\b/.test(a.provider || "")))
    out.push({ key: p.id, label: p.provider, icon: "👤", account: p });
  const travel = find(/^travel spending$/i);
  if (travel) out.push({ key: "travel", label: "Travel", icon: "✈️", account: travel });
  return out;
}

function fmtMoney(n) { return n==null ? "—" : `$${Number(n).toFixed(2)}`; }

function fmtDate(d) {
  if (!d) return "—";
  try {
    // Bare YYYY-MM-DD strings parse as UTC midnight — anchor to noon so a
    // negative UTC-offset timezone doesn't roll the displayed date back a day.
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T12:00:00` : d;
    return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  }
  catch { return d; }
}

function fmtAge(d) {
  if (!d) return "";
  try {
    const diff = (Date.now() - new Date(d)) / 1000;
    if (diff < 60)    return "just now";
    if (diff < 3600)  return `${Math.floor(diff/60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff/3600)}h ago`;
    return new Date(d).toLocaleDateString();
  } catch { return ""; }
}

// Where a loyalty statement can be filed: a loyalty_account (points
// programs like Delta or Qantas), or a Membership Card document (cruise
// clubs live there -- Crown & Anchor, Celebrity Captain's Club -- since
// the card is also what the traveler panel shows). Alphabetical within
// each group; the number's last 4 tells two same-named cards apart
// (each traveler has their own Celebrity card).
function loyaltyTargets(loyaltyAccounts, membershipCards){
  const accounts=(loyaltyAccounts||[]).map(a=>{
    const name=a.provider||LOYALTY_TYPE_LABELS[a.loyaltyType]||"Loyalty account";
    return {id:a.id, group:"Loyalty accounts", name, label:name, number:a.accountNumber};
  });
  const cards=(membershipCards||[]).map(d=>{
    const name=d.venueName||"Membership card";
    const last4=String(d.confirmation||"").replace(/\s/g,"").slice(-4);
    return {id:d.id, group:"Membership cards", name, label:last4?`${name} ··${last4}`:name, number:d.confirmation};
  });
  const byLabel=(x,y)=>x.label.localeCompare(y.label,undefined,{sensitivity:"base"});
  return [...accounts.sort(byLabel), ...cards.sort(byLabel)];
}

export default function PendingApprovals({ apiUrl, getAuthHeader, utilityAccounts, loyaltyAccounts, membershipCards, onApproved, onChanged }) {
  const [items,   setItems]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState(null);
  const [busy,    setBusy]    = useState({});
  // Per-card "add to utility account" picker state, keyed by pending item id
  // -- open/closed, which account is selected ("" = show picker unresolved,
  // "_new" = show the new-account fields), and the new-account draft.
  const [utilityPicker, setUtilityPicker] = useState({});
  // Same shape as utilityPicker, for loyalty_statement cards -> loyalty accounts.
  const [loyaltyPicker, setLoyaltyPicker] = useState({});
  // Per-card "show more" toggle for the source email preview, keyed by
  // pending item id -- lets a reviewer sanity-check a classification (e.g.
  // "Fidelity" landing under "utility bill") without leaving the app.
  const [showPreview, setShowPreview] = useState({});
  // Trip cards whose cost was already filed to a Cash Flow account
  // (id -> account name), so the card can show it and still offer Approve.
  const [costFiled, setCostFiled] = useState({});
  // File under: the option waiting for its side (Renter / Shared / Landlord).
  const [fileSide, setFileSide] = useState({});
  const fileOpts = fileUnderOptions(utilityAccounts);
  // Cards opened past their one-line summary to the full fields/pickers.
  const [details, setDetails] = useState({});
  // Auto actions: which kinds run by themselves, the review log of what
  // they did, and the panel toggles.
  const [autoKinds, setAutoKinds] = useState(null);
  const [showAuto, setShowAuto] = useState(false);
  const [autoCtl, setAutoCtl] = useState(null);
  const [log, setLog] = useState([]);
  // Your own decisions from the last 7 days that can be undone (folded).
  const [mine, setMine] = useState([]);
  const [mineOpen, setMineOpen] = useState(false);
  const [showReviewed, setShowReviewed] = useState(false);
  // The auto log starts folded to its header ("8 to review") so the emails
  // still waiting on you are what the Inbox opens on.
  const [logOpen, setLogOpen] = useState(false);
  const [logBusy, setLogBusy] = useState({});

  // Every segment/property label already typed into any bill, across every
  // utility account -- offered as a datalist on the picker's segment field
  // so "Elm St"/"Maple Ave"/etc. can be reused by picking it instead of
  // retyping (and risking "Elm St" vs "elm st" drift), while still
  // allowing a brand-new label to be typed freehand.
  const knownSegments = [...new Set(
    (utilityAccounts||[]).flatMap(a => (a.billHistory||[]).map(b => (b.accountNumber||"").trim()).filter(Boolean))
  )].sort();

  // Rent income accounts (e.g. "Elm St Rental") file each payment under the
  // tenant's name -- default to the sole current tenant, or offer chips for
  // each current one when there are several.
  const rentTenants = accountId => {
    const a = (utilityAccounts||[]).find(x => x.id === accountId);
    return isRentIncome(a) ? activeTenantNames(a) : [];
  };
  const tenantDefault = accountId => {
    const names = rentTenants(accountId);
    return names.length === 1 ? names[0] : "";
  };

  // Starting state of a card's "Add to Utility" picker (the server's
  // pending.js utilityPick makes the same choice for the one-line plan).
  const utilityDefault = item => {
    const raw=parseRaw(item);
    const isTrip=TRIP_TYPES.includes(item.event_type);
    const vendor=raw.vendor||"";
    // Prefer an existing account whose provider name matches the
    // bill's extracted vendor (case-insensitive, either direction
    // as a substring, e.g. "Eversource" vs "Eversource Energy")
    // over just grabbing whichever account happens to be first.
    const vendorLower=vendor.trim().toLowerCase();
    const nameMatches=p=>p && (p===vendorLower || p.includes(vendorLower) || vendorLower.includes(p));
    // A bill is never filed to an income account by name ("Enterprise
    // Rental" must not land in the rent account "Rental").
    const match=vendorLower ? (utilityAccounts||[]).find(a=>a.direction!=="income"&&nameMatches((a.provider||"").trim().toLowerCase())) : null;
    // Category accounts (e.g. "Internet") file each bill under
    // the vendor's name as its segment, so a vendor that isn't
    // the account's own name still lands in the right account --
    // and keeps filing under that same vendor segment.
    const segMatch=!match&&vendorLower ? (()=>{
      for(const a of utilityAccounts||[]){
        const seg=(a.billHistory||[]).map(b=>(b.accountNumber||"").trim()).find(sg=>nameMatches(sg.toLowerCase()));
        if(seg) return {account:a,segment:seg};
      }
      return null;
    })() : null;
    // Stays go to the Travel "Housing" account (by vendor segment), every
    // other booking to Travel Bookings (by mode).
    const isStay=item.event_type==="hotel"||item.event_type==="short_term_rental";
    const housing = isStay ? (utilityAccounts||[]).find(a=>/^(housing|lodging)$/i.test((a.provider||"").trim())) : null;
    // Only travel files to Travel Bookings -- a priced call, meal or movie never does.
    const transportation = isTrip&&!housing&&["flight","car_rental","train","ferry","cruise","bus"].includes(item.event_type) ? (utilityAccounts||[]).find(a=>a.utilityType==="transportation") : null;
    // No match -> no guess: "Choose account…" until picked (the
    // old fallback, the first account, filed everything
    // unrecognized under Verizon).
    const accountId = housing?.id || transportation?.id || match?.id || segMatch?.account.id || (utilityAccounts?.length ? "" : "_new");
    // The server plan's account wins: it reuses where you filed the last
    // email like this one.
    const planned=item.plan?.steps?.find(st=>st.action==="approve-to-utility")?.body;
    if(planned && (utilityAccounts||[]).some(a=>a.id===planned.utilityAccountId))
      return { accountId: planned.utilityAccountId, provider: vendor, utilityType: "other", accountNumber: planned.accountNumber||"" };
    return {
      accountId,
      provider: vendor,
      utilityType: "other",
      // Travel Bookings charts by mode (Airplane/Bus/Train/Taxi·Uber),
      // not by vendor -- the vendor is kept on the bill as `vendor`.
      accountNumber: (transportation && accountId===transportation.id ? transportMode(item.event_type, vendor) : "") || tenantDefault(accountId) || segMatch?.segment || raw.account_number || (isTrip ? vendor : ""),
    };
  };

  const loyaltyDefault = (item, hasBalance, statusGuess) => {
    const raw=parseRaw(item);
    const program=raw.program_name||"";
    // Member number first (the statement's account_number vs
    // an account's accountNumber or a membership card's
    // number), then the same provider-name heuristic as the
    // utility picker above (case-insensitive substring either
    // way, against program then vendor).
    const targets=loyaltyTargets(loyaltyAccounts, membershipCards);
    const digits=v=>String(v||"").replace(/\D/g,"");
    const acct=digits(raw.account_number);
    const byNumber=acct.length>=6 ? targets.find(t=>digits(t.number)===acct) : null;
    const byName=[program,raw.vendor].map(n=>(n||"").trim().toLowerCase()).filter(Boolean).reduce((found,n)=>found||targets.find(t=>{
      const p=t.name.trim().toLowerCase();
      return p && (p===n || p.includes(n) || n.includes(p));
    }),null);
    const plannedId=item.plan?.steps?.find(st=>st.action==="approve-to-loyalty")?.body?.loyaltyAccountId;
    const match=(plannedId && targets.find(t=>t.id===plannedId)) || byNumber || byName;
    return {
      accountId: match?.id || (targets.length ? targets[0].id : "_new"),
      provider: program,
      loyaltyType: "airline",
      statusTier: hasBalance ? "" : statusGuess,
    };
  };

  // The one-line summary of what approving does and the button that does it
  // come from the server (pending.js planApproval) -- the same plan the
  // scheduled auto run uses. kind: "known" (recognized), "guess" (yellow,
  // never auto), "manual" (no plan -- full card).
  const planFor = item => {
    const p=item.plan;
    if(!p||p.kind==="manual") return {kind:"manual"};
    return {...p, run: async x => {
      for(const st of p.steps||[]){
        // "Add both": a cost already filed from Details isn't filed again.
        if(st.body?.keepPending&&costFiled[item.id]) continue;
        const body={...(st.body||{}),...(x||{})};
        const ok = st.action==="approve-to-utility" ? await addToUtility(item.id,body,"account")
          : st.action==="approve-to-loyalty" ? await addToLoyalty(item.id,body)
          : await act(item.id,st.action,st.body?body:x);
        if(!ok) return;
      }
    }};
  };

  const load = async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`${apiUrl}/pending`, { headers: await getAuthHeader() });
      if (!res.ok) throw await httpError(res);
      const data = await res.json();
      setItems(data.items || []);
      // Resync the tab badge (App.jsx's own separate /pending fetch, set
      // once at initial app load) to whatever this component's own load
      // just found -- otherwise the badge only ever updates after an
      // approve/reject click made *in this mounted instance*, and drifts
      // stale the moment pending items change any other way (a direct
      // backend fix, another session, an agent-side auto-resolve).
      if (onChanged) onChanged();
    } catch(e) { setError(e.message); }
    finally { setLoading(false); }
  };

  const loadLog = async () => {
    try {
      const res = await fetch(`${apiUrl}/pending/log`, { headers: await getAuthHeader() });
      if (res.ok) { const out = await res.json(); setLog(out.items || []); setMine(out.mine || []); }
    } catch { /* the log is extra -- the inbox works without it */ }
  };

  useEffect(() => {
    load(); loadLog();
    (async () => {
      try {
        const res = await fetch(`${apiUrl}/pending/auto-settings`, { headers: await getAuthHeader() });
        const body = res.ok ? await res.json() : {};
        setAutoKinds(body.kinds || {});
        setAutoCtl(body.execution ? { master: body.master !== false, execution: body.execution } : null);
      } catch { setAutoKinds({}); }
    })();
  }, []);

  const saveAutoKinds = async kinds => {
    setAutoKinds(kinds);
    try {
      const res = await fetch(`${apiUrl}/pending/auto-settings`, { method: "PUT", headers: await getAuthHeader(), body: JSON.stringify({ kinds }) });
      if (!res.ok) throw await httpError(res);
      // Switching a kind on runs it on the server now; pick up the result.
      if (Object.values(kinds).some(Boolean)) [8000, 30000].forEach(ms => setTimeout(() => { load(); loadLog(); }, ms));
    } catch(e) { setError(e.message); }
  };

  // The master switch and the rules' execution mode: each saved on its own.
  const saveCtl = async change => {
    try {
      const res = await fetch(`${apiUrl}/pending/auto-settings`, { method: "PUT", headers: await getAuthHeader(), body: JSON.stringify(change) });
      if (!res.ok) throw await httpError(res);
      const body = await res.json();
      setAutoCtl({ master: body.master !== false, execution: body.execution });
    } catch(e) { setError(e.message); }
  };

  const logAction = async (id, action) => {
    setLogBusy(b => ({ ...b, [id]: action }));
    try {
      const res = await fetch(`${apiUrl}/pending/${id}/${action}`, { method: "POST", headers: await getAuthHeader(), body: command() });
      if (res.status === 409) { load(); loadLog(); }
      if (!res.ok) throw await httpError(res);
      const out = await res.json();
      if (out.conflicts?.length) setError(`Undone, but kept newer edits: ${out.conflicts.join("; ")}`);
      if (action === "undo") { load(); if (onApproved) onApproved(); }
      await loadLog();
    } catch(e) { setError(e.message); }
    finally { setLogBusy(b => ({ ...b, [id]: null })); }
  };

  // `extra` = the plan step's body. Whether a decision was automatic is the
  // server's to know (pending.js autoRun), never something sent from here.
  const act = async (id, action, extra) => {
    setBusy(b => ({ ...b, [id]: action }));
    try {
      const res = await fetch(`${apiUrl}/pending/${id}/${action}`, {
        method: "POST",
        headers: await getAuthHeader(),
        body: command(extra),
      });
      if (res.status === 409) load();
      if (!res.ok) throw await httpError(res);
      setTimeout(() => {
        setItems(prev => prev.filter(i => i.id !== id));
        if (action === "approve" && onApproved) onApproved();
        if (onChanged) onChanged();
      }, 300);
      return true;
    } catch(e) {
      setError(e.message);
      setBusy(b => ({ ...b, [id]: null }));
      return false;
    }
  };

  // Same shape as act(), but posts a body (which account, or new-account
  // fields) and always resolves as an approval on success -- there's no
  // separate "add to utility" status, it's just a different destination
  // for the same underlying event.
  const addToUtility = async (id, body, accountLabel) => {
    setBusy(b => ({ ...b, [id]: "utility" }));
    try {
      const res = await fetch(`${apiUrl}/pending/${id}/approve-to-utility`, {
        method: "POST",
        headers: await getAuthHeader(),
        body: command(body),
      });
      if (res.status === 409) load();
      if (!res.ok) throw await httpError(res);
      // A trip booking (bus/flight/hotel...) is BOTH a cost and an event:
      // filing the cost leaves the card in place so it can still be
      // approved onto the timeline (server skips marking it approved).
      if (body.keepPending) {
        setCostFiled(c => ({ ...c, [id]: accountLabel || "account" }));
        setUtilityPicker(p => { const n = { ...p }; delete n[id]; return n; });
        setBusy(b => ({ ...b, [id]: null }));
        if (onApproved) onApproved();
        return true;
      }
      setTimeout(() => {
        setItems(prev => prev.filter(i => i.id !== id));
        setUtilityPicker(p => { const n = { ...p }; delete n[id]; return n; });
        if (onApproved) onApproved();
        if (onChanged) onChanged();
      }, 300);
      return true;
    } catch(e) {
      setError(e.message);
      setBusy(b => ({ ...b, [id]: null }));
      return false;
    }
  };

  // Same pattern as addToUtility, for loyalty_statement cards.
  const addToLoyalty = async (id, body) => {
    setBusy(b => ({ ...b, [id]: "loyalty" }));
    try {
      const res = await fetch(`${apiUrl}/pending/${id}/approve-to-loyalty`, {
        method: "POST",
        headers: await getAuthHeader(),
        body: command(body),
      });
      if (res.status === 409) load();
      if (!res.ok) throw await httpError(res);
      setTimeout(() => {
        setItems(prev => prev.filter(i => i.id !== id));
        setLoyaltyPicker(p => { const n = { ...p }; delete n[id]; return n; });
        if (onApproved) onApproved();
        if (onChanged) onChanged();
      }, 300);
      return true;
    } catch(e) {
      setError(e.message);
      setBusy(b => ({ ...b, [id]: null }));
      return false;
    }
  };

  const pending = items.filter(i => i.status === "pending_approval");

  return (
    <div style={{paddingBottom:40}}>
      {/* Header */}
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:16}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>
          📥 Inbox
        </div>
        {pending.length>0&&(
          <span style={{background:T.accentBg,color:T.accent,border:`1px solid ${T.borderMid}`,borderRadius:20,fontSize:10,fontFamily:"'DM Mono',monospace",padding:"2px 9px"}}>
            {pending.length} pending
          </span>
        )}
        <button onClick={()=>setShowAuto(s=>!s)} style={{marginLeft:"auto",background:showAuto?T.accentBg:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 10px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
          🤖 auto{autoKinds&&Object.values(autoKinds).some(Boolean)?` · ${Object.values(autoKinds).filter(Boolean).length} on`:""}
        </button>
        <button onClick={()=>{load();loadLog();}} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 10px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>↻ refresh</button>
      </div>

      {/* Auto switches */}
      {showAuto&&autoKinds&&(
        <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 14px",marginBottom:12}}>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:8}}>Do these by themselves (only recognized emails, never guesses) — each lands in the review log with Undo</div>
          {Object.entries(AUTO_KIND_LABELS).map(([k,label])=>(
            <label key={k} style={{display:"flex",alignItems:"center",gap:8,fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",padding:"4px 0",cursor:"pointer"}}>
              <input type="checkbox" checked={!!autoKinds[k]} onChange={e=>saveAutoKinds({...autoKinds,[k]:e.target.checked})}/>
              {label}
            </label>
          ))}
          {autoCtl&&<>
            <label style={{display:"flex",alignItems:"center",gap:8,fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",padding:"8px 0 4px",marginTop:6,borderTop:`1px solid ${T.border}`,cursor:"pointer"}}>
              <input type="checkbox" checked={autoCtl.master} onChange={e=>saveCtl({master:e.target.checked})}/>
              Master switch: when off, nothing above runs by itself (your choices are kept)
            </label>
            <label style={{display:"flex",alignItems:"center",gap:8,fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",padding:"4px 0"}}>
              Your rules (Release D):
              <select value={autoCtl.execution.mode} onChange={e=>saveCtl({execution:{mode:e.target.value}})} style={{fontSize:11,fontFamily:"'DM Mono',monospace"}}>
                <option value="shadow">shadow: work out what they would do, do nothing</option>
                <option value="off">off: everything waits for you</option>
              </select>
            </label>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Rules never act by themselves yet: live execution needs a separate authorization (Release E).</div>
          </>}
        </div>
      )}

      {/* Rules LifeDeck suggests from your decisions, and the one-time
          re-authorization review (suggestions.jsx). Suggestion-only. */}
      <SuggestionsPanel utilityAccounts={utilityAccounts} loyaltyAccounts={loyaltyAccounts} membershipCards={membershipCards} />

      {/* Review log: what auto did, newest first */}
      {(()=>{
        const toReview=log.filter(l=>!l.reviewed_at);
        const reviewed=log.filter(l=>l.reviewed_at);
        const shown=!logOpen?[]:showReviewed?log:toReview;
        if(!log.length) return null;
        return (
          <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderLeft:`3px solid ${T.green}`,borderRadius:10,padding:"10px 14px",marginBottom:12}}>
            <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:shown.length?8:0}}>
              <button onClick={()=>setLogOpen(o=>!o)} style={{display:"flex",alignItems:"center",gap:6,background:"none",border:"none",padding:0,cursor:"pointer",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>
                🤖 Done automatically
                <span style={{fontSize:10,color:T.textLight,transform:logOpen?"rotate(180deg)":"none",display:"inline-block",transition:"transform .15s"}}>▾</span>
              </button>
              {toReview.length>0&&<span style={{background:T.greenBg,color:T.green,border:`1px solid ${T.greenBorder}`,borderRadius:20,fontSize:10,fontFamily:"'DM Mono',monospace",padding:"1px 8px"}}>{toReview.length} to review</span>}
              {toReview.length>1&&(
                <button onClick={async()=>{for(const l of toReview) await logAction(l.id,"reviewed");}}
                  style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 10px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>✓ all OK</button>
              )}
              {logOpen&&reviewed.length>0&&(
                <button onClick={()=>setShowReviewed(s=>!s)} style={{marginLeft:"auto",background:"none",border:"none",color:T.textLight,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
                  {showReviewed?"hide reviewed":`show ${reviewed.length} reviewed (${30} days)`}
                </button>
              )}
            </div>
            {shown.map(l=>(
              <div key={l.id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",padding:"6px 0",borderTop:`1px solid ${T.border}`,opacity:l.reviewed_at?0.6:1}}>
                <div style={{flex:1,minWidth:200}}>
                  <div style={{fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",lineHeight:1.4}}>{l.auto_summary||l.title}</div>
                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{l.title} · {fmtAge(l.auto_at)}{l.reviewed_at?" · ✓ reviewed":""}</div>
                </div>
                {!l.reviewed_at&&(
                  <button onClick={()=>logAction(l.id,"reviewed")} disabled={!!logBusy[l.id]}
                    style={{background:T.greenBg,border:`1px solid ${T.greenBorder}`,color:T.green,borderRadius:7,padding:"4px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",fontWeight:700}}>OK</button>
                )}
                {l.canUndo&&(
                  <button onClick={()=>logAction(l.id,"undo")} disabled={!!logBusy[l.id]}
                    style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
                    {logBusy[l.id]==="undo"?"⏳":"↶ Undo"}
                  </button>
                )}
              </div>
            ))}
          </div>
        );
      })()}

      {/* Your recent decisions: Undo puts the email back in the inbox */}
      {mine.length>0&&(
        <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderLeft:`3px solid ${T.textLight}`,borderRadius:10,padding:"10px 14px",marginBottom:12}}>
          <button onClick={()=>setMineOpen(o=>!o)} style={{display:"flex",alignItems:"center",gap:6,background:"none",border:"none",padding:0,cursor:"pointer",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>
            ↩ Your recent decisions
            <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",fontWeight:400}}>({mine.length}, 7 days)</span>
            <span style={{fontSize:10,color:T.textLight,transform:mineOpen?"rotate(180deg)":"none",display:"inline-block",transition:"transform .15s"}}>▾</span>
          </button>
          {mineOpen&&mine.map(l=>(
            <div key={l.id} style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",padding:"6px 0",borderTop:`1px solid ${T.border}`,marginTop:8}}>
              <div style={{flex:1,minWidth:200}}>
                <div style={{fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",lineHeight:1.4}}>{l.title}</div>
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{l.status==="rejected"?"dismissed":"filed"} · {fmtAge(l.decided_at)}</div>
              </div>
              <button onClick={()=>logAction(l.id,"undo")} disabled={!!logBusy[l.id]}
                style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
                {logBusy[l.id]==="undo"?"⏳":"↶ Undo"}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Error */}
      {error&&(
        <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:8,padding:"10px 14px",fontSize:12,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
          ⚠ {error}
        </div>
      )}

      {/* Loading */}
      {loading&&(
        <div style={{textAlign:"center",padding:"40px 0",color:T.textLight,fontFamily:"'DM Mono',monospace",fontSize:12}}>
          fetching pending events…
        </div>
      )}

      {/* Empty */}
      {!loading&&pending.length===0&&!error&&(
        <div style={{textAlign:"center",padding:"40px 0",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:28,marginBottom:10}}>📭</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>All clear</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No pending events from the agent</div>
        </div>
      )}

      {/* Pending cards */}
      {!loading&&pending.map(item=>{
        const fields = getFields(item);
        const state  = busy[item.id];
        const picker = utilityPicker[item.id];
        const pickerTenants = picker ? rentTenants(picker.accountId) : [];
        const loyaltyPickerState = loyaltyPicker[item.id];
        const {confidence, emailPreview, isCancellation, procedures, hasBalance, statusGuess, draftPlan, isExpenseLike, isTrip} = itemFacts(item);
        const previewOpen = !!showPreview[item.id];
        const color  = TYPE_COLORS[item.event_type] || T.textLight;
        const plan = planFor(item);
        // No plan -> the full card, as before; otherwise the summary line
        // until Details is opened.
        const open = plan.kind==="manual" || !!details[item.id];
        const toggleDetails = () => setDetails(d=>({...d,[item.id]:!d[item.id]}));

        return(
          <div key={item.id} style={{
            background:T.bgCard,
            border:`1px solid ${T.border}`,
            borderLeft:`3px solid ${color}`,
            borderRadius:10,
            padding:"12px 14px",
            marginBottom:10,
            opacity: state ? 0.6 : 1,
            transition:"opacity .2s",
          }}>
            {/* Title row */}
            <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}>
              <span style={{fontSize:18}}>{ICONS[item.event_type]||"📋"}</span>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{item.title}</div>
                <div style={{display:"flex",gap:6,marginTop:3,flexWrap:"wrap"}}>
                  <span style={{fontSize:10,background:`${color}15`,color,padding:"1px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${color}30`}}>
                    {(item.event_type||"").replace("_"," ")}
                  </span>
                  <span style={{fontSize:10,background:T.bgCardAlt,color:T.textMid,padding:"1px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${T.border}`}}>
                    {item.persona}
                  </span>
                  {draftPlan&&(
                    <span style={{fontSize:10,background:T.yellowBg,color:T.yellow,padding:"1px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:"1px dashed rgba(212,160,23,.5)"}}>
                      📝 draft · {draftPlan}
                    </span>
                  )}
                  <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginLeft:"auto"}}>{fmtAge(item.created_at)}</span>
                </div>
              </div>
            </div>

            {/* One-line summary of what the button does */}
            {plan.kind!=="manual"&&(
              <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:open?12:0}}>
                <div style={{flex:1,minWidth:200,display:"flex",alignItems:"baseline",gap:7,
                  background:plan.kind==="known"?T.greenBg:T.yellowBg,
                  border:plan.kind==="known"?`1px solid ${T.greenBorder}`:"1px dashed rgba(212,160,23,.55)",
                  borderRadius:7,padding:"7px 10px",fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",lineHeight:1.4}}>
                  <span>{plan.icon}</span>
                  <span>{plan.kind==="guess"&&<strong style={{color:T.yellow}}>Guess: </strong>}{plan.text}
                    {plan.why&&<span style={{display:"block",fontSize:10,color:T.textLight,marginTop:2}}>{plan.why}</span>}</span>
                </div>
                {/* A recognized kind that isn't on auto yet: one tap to let it
                    run by itself from now on (this card still waits for its button). */}
                {plan.kind==="known"&&plan.autoKind&&autoKinds&&!autoKinds[plan.autoKind]&&(
                  <button onClick={()=>saveAutoKinds({...autoKinds,[plan.autoKind]:true})}
                    title={`Do "${AUTO_KIND_LABELS[plan.autoKind]}" automatically from now on (review log + Undo)`}
                    style={{background:T.bgCardAlt,border:`1px dashed ${T.borderMid}`,color:T.textMid,borderRadius:7,padding:"5px 10px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
                    🤖 auto from now on
                  </button>
                )}
                <button onClick={toggleDetails}
                  style={{background:open?T.accentBg:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"5px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
                  {open?"▴ Less":"▾ Details"}
                </button>
                {!open&&(
                  <button onClick={()=>act(item.id,"reject")} disabled={!!state}
                    style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"5px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:state?"not-allowed":"pointer",opacity:state?0.5:1}}>
                    Reject
                  </button>
                )}
                <button onClick={()=>plan.run()} disabled={!!state}
                  style={{background:state?T.green:plan.kind==="known"?T.green:T.greenBg,border:`1px solid ${T.greenBorder}`,color:state||plan.kind==="known"?"#fff":T.green,borderRadius:7,padding:"5px 14px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:state?"not-allowed":"pointer",fontWeight:700,minWidth:90}}>
                  {state ? "⏳ Working…" : `${plan.button} →`}
                </button>
              </div>
            )}
            {item.execution&&<ExecutionLine x={item.execution}/>}

            {open&&(<>
            {/* Cancellation warning -- approving this deletes the matching existing
                event instead of creating a new one (see pending.js's is_cancellation
                handling); surfaced here so that's clear before the user clicks Approve,
                not discovered after the fact. */}
            {isCancellation&&(
              <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"7px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",marginBottom:10,lineHeight:1.4}}>
                ⚠ Cancellation detected — approving will <strong>delete</strong> the matching existing event, not create a new one. If no match is found, nothing will be created.
              </div>
            )}

            {/* Itemized procedures (Medicare Summary Notice / EOB) -- the whole
                point of extracting these as structured data instead of a notes
                paragraph is so a reviewer can actually see the billed/approved/
                paid/patient-responsibility breakdown here before approving,
                rather than it being buried in "Show email" (which is usually
                empty anyway for a PDF-only attachment with no email body). */}
            {procedures.length>0&&(
              <div style={{border:`1px solid ${T.border}`,borderRadius:7,marginBottom:12,overflow:"hidden"}}>
                <div style={{overflowX:"auto"}}>
                  <table style={{width:"100%",borderCollapse:"collapse",fontSize:11,fontFamily:"'DM Mono',monospace"}}>
                    <thead>
                      <tr style={{background:T.bgCardAlt}}>
                        {["Date","Provider","Procedure","Billed","Approved","Paid","You Owe"].map(h=>(
                          <th key={h} style={{textAlign:h==="Date"||h==="Provider"||h==="Procedure"?"left":"right",padding:"5px 8px",color:T.textLight,fontSize:9,textTransform:"uppercase",letterSpacing:".06em",whiteSpace:"nowrap"}}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {procedures.map((p,i)=>(
                        <tr key={i} style={{borderTop:`1px solid ${T.border}`}}>
                          <td style={{padding:"5px 8px",color:T.textMid,whiteSpace:"nowrap"}}>{fmtDate(p.date)}</td>
                          <td style={{padding:"5px 8px",color:T.text}}>{p.provider||"—"}</td>
                          <td style={{padding:"5px 8px",color:T.text}}>{p.procedure||"—"}</td>
                          <td style={{padding:"5px 8px",color:T.textMid,textAlign:"right",whiteSpace:"nowrap"}}>{fmtMoney(p.billed)}</td>
                          <td style={{padding:"5px 8px",color:T.textMid,textAlign:"right",whiteSpace:"nowrap"}}>{fmtMoney(p.approved)}</td>
                          <td style={{padding:"5px 8px",color:T.textMid,textAlign:"right",whiteSpace:"nowrap"}}>{fmtMoney(p.paid)}</td>
                          <td style={{padding:"5px 8px",color:T.text,textAlign:"right",fontWeight:600,whiteSpace:"nowrap"}}>{fmtMoney(p.patient_responsibility)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Fields grid */}
            {fields.length>0&&(
              <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(130px,1fr))",gap:6,marginBottom:12}}>
                {fields.map(f=>(
                  <div key={f.label} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:6,padding:"6px 9px"}}>
                    <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:2}}>{f.label}</div>
                    <div style={{fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",fontWeight:500}}>{f.value}</div>
                  </div>
                ))}
              </div>
            )}

            {/* An AWS notice (Health, billing, security): 🔍 Analyze looks up
                what it's about in the account and writes a plan. */}
            {isAwsNotice(item)&&<div style={{marginBottom:10}}><Analyze request={{topic:"pending",pendingId:item.id,eventType:item.event_type}} /></div>}

            {/* Confidence + actions */}
            <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
              <div style={{flex:1,display:"flex",alignItems:"center",gap:6,minWidth:120}}>
                <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>confidence</span>
                <div style={{width:60,height:4,background:T.border,borderRadius:2,overflow:"hidden"}}>
                  <div style={{height:"100%",width:`${Math.round(confidence*100)}%`,background:confidence>0.8?T.green:confidence>0.5?T.yellow:T.red,borderRadius:2}}/>
                </div>
                <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{Math.round(confidence*100)}%</span>
              </div>
              {costFiled[item.id]&&(
                <span style={{fontSize:11,color:T.green,fontFamily:"'DM Mono',monospace",fontWeight:700,alignSelf:"center"}}>✓ cost filed to {costFiled[item.id]}</span>
              )}
              {isExpenseLike&&!costFiled[item.id]&&(
                <button
                  onClick={()=>setUtilityPicker(p=>({...p,[item.id]: p[item.id] ? null : utilityDefault(item)}))}
                  disabled={!!state}
                  style={{background:picker?T.accent:T.accentBg,border:`1px solid ${T.borderMid}`,color:picker?"#fff":T.accent,borderRadius:7,padding:"5px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:state?"not-allowed":"pointer",fontWeight:700}}>
                  {picker?"Cancel":"⚡ Add to Utility"}
                </button>
              )}
              {item.event_type==="loyalty_statement"&&(hasBalance||statusGuess)&&(
                <button
                  onClick={()=>setLoyaltyPicker(p=>({...p,[item.id]: p[item.id] ? null : loyaltyDefault(item, hasBalance, statusGuess)}))}
                  disabled={!!state}
                  style={{background:loyaltyPickerState?T.accent:T.accentBg,border:`1px solid ${T.borderMid}`,color:loyaltyPickerState?"#fff":T.accent,borderRadius:7,padding:"5px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:state?"not-allowed":"pointer",fontWeight:700}}>
                  {loyaltyPickerState?"Cancel":"🎫 Add to Loyalty"}
                </button>
              )}
              {emailPreview&&(
                <button onClick={()=>setShowPreview(p=>({...p,[item.id]:!p[item.id]}))}
                  style={{background:previewOpen?T.accentBg:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"5px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
                  {previewOpen?"▴ Hide email":"▾ Show email"}
                </button>
              )}
              <button onClick={()=>act(item.id,"reject")} disabled={!!state}
                style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"5px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:state?"not-allowed":"pointer",opacity:state?0.5:1}}>
                Reject
              </button>
              {/* utility_bill/loyalty_statement have a dedicated picker
                  ("Add to Utility"/"Add to Loyalty") that's strictly better
                  than the generic approve path -- that path just dumps the
                  cost/balance into a standalone Document card's notes
                  string instead of an actual tracked account/history, so
                  plain Approve is a confusing worse option to leave sitting
                  right next to the real one for these two types. */}
              {/* ...except a Medicare Summary Notice / EOB, which can carry an
                  amount_due yet still needs plain Approve: that's the path
                  that files its procedures[] into Medical History. */}
              {(!isExpenseLike || procedures.length>0 || isTrip) && (
                <button onClick={()=>act(item.id,"approve")} disabled={!!state}
                  style={{background:state==="approve"?T.green:T.greenBg,border:`1px solid ${T.greenBorder}`,color:state==="approve"?"#fff":T.green,borderRadius:7,padding:"5px 14px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:state?"not-allowed":"pointer",fontWeight:700,minWidth:90,transition:"all .2s"}}>
                  {state==="approve" ? "⏳ Mapping…" : "Approve →"}
                </button>
              )}
            </div>

            {/* Source email preview — only when toggled open */}
            {previewOpen&&emailPreview&&(
              <div style={{marginTop:10,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px",maxHeight:220,overflowY:"auto"}}>
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:6}}>Source email</div>
                <div style={{fontSize:11,color:T.text,fontFamily:"'DM Mono',monospace",whiteSpace:"pre-wrap",lineHeight:1.5}}>{emailPreview}</div>
              </div>
            )}

            {/* File under -- a store order, by what it was for. */}
            {isStoreOrder(item, parseRaw(item)) && fileOpts.length > 0 && !costFiled[item.id] && (() => {
              const raw = parseRaw(item), wait = fileOpts.find(o => o.key === fileSide[item.id]);
              const what = (item.title || "").split(" — ").slice(1).join(" — ") || raw.title || "";
              const file = (o, side) => addToUtility(item.id, { utilityAccountId: o.account.id, accountNumber: raw.vendor || "",
                notes: [what, raw.confirmation_number && `order ${raw.confirmation_number}`].filter(Boolean).join(" · "), ...(side && { side }) }, o.label);
              const b = on => ({ background: on ? T.accent : T.bgCardAlt, border: `1px solid ${on ? T.accent : T.border}`, color: on ? "#fff" : T.text, borderRadius: 7, padding: "5px 10px", fontSize: 11, fontFamily: "'DM Mono',monospace", cursor: state ? "not-allowed" : "pointer" });
              return (
                <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span style={{ fontSize: 10, color: T.textLight, fontFamily: "'DM Mono',monospace", textTransform: "uppercase", letterSpacing: ".08em" }}>File under</span>
                    {fileOpts.map(o => <button key={o.key} disabled={!!state} style={b(wait?.key === o.key)}
                      onClick={() => o.side ? setFileSide(f => ({ ...f, [item.id]: f[item.id] === o.key ? null : o.key })) : file(o)}>{o.icon} {o.label}</button>)}
                  </div>
                  {wait && <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <span style={{ fontSize: 10, color: T.textLight, fontFamily: "'DM Mono',monospace" }}>Which side?</span>
                    {SIDES.map(sd => <button key={sd} disabled={!!state} style={b(false)} onClick={() => file(wait, sd)}>{sd}</button>)}
                  </div>}
                </div>);
            })()}

            {/* Utility/expense account picker — utility_bill cards, and any
                other card with a real amount_due (see isExpenseLike above),
                only when toggled open */}
            {picker&&(
              <div style={{marginTop:10,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px"}}>
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:6}}>Add this bill to</div>
                <select
                  value={picker.accountId}
                  onChange={e=>{const accountId=e.target.value;setUtilityPicker(p=>({...p,[item.id]:{...picker,accountId,accountNumber:tenantDefault(accountId)||picker.accountNumber}}));}}
                  style={{width:"100%",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:8}}>
                  {!picker.accountId&&<option value="" disabled>Choose account…</option>}
                  <option value="_new">+ New utility account…</option>
                  {(utilityAccounts||[])
                    // Group first ("Elm St · Maintenance") -- names are short
                    // inside their Cash Flow group, but this list mixes groups.
                    .map(a=>{const name=a.provider||UTILITY_TYPE_LABELS[a.utilityType]||"Utility account";return{id:a.id,label:a.cashGroup&&!name.toLowerCase().startsWith(a.cashGroup.toLowerCase())?`${a.cashGroup} · ${name}`:name};})
                    .sort((a,b)=>a.label.localeCompare(b.label,undefined,{sensitivity:"base"}))
                    .map(a=><option key={a.id} value={a.id}>{a.label}</option>)}
                </select>
                {picker.accountId==="_new"&&(
                  <div style={{display:"flex",gap:8,marginBottom:8}}>
                    <input
                      value={picker.provider}
                      onChange={e=>setUtilityPicker(p=>({...p,[item.id]:{...picker,provider:e.target.value}}))}
                      placeholder="Provider name (e.g. Verizon)"
                      style={{flex:1,background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
                    <select
                      value={picker.utilityType}
                      onChange={e=>setUtilityPicker(p=>({...p,[item.id]:{...picker,utilityType:e.target.value}}))}
                      style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}>
                      {Object.entries(UTILITY_TYPE_LABELS).map(([k,label])=><option key={k} value={k}>{label}</option>)}
                    </select>
                  </div>
                )}
                {/* Only matters once an account holds more than one
                    stacked segment (see accountNumber in pending.js) --
                    most bills never state a member/account number
                    extraction could find, so this is the only way to
                    give one, e.g. "HPHC" and "Cigna" both filed under one
                    "Medical" account. */}
                <input
                  value={picker.accountNumber}
                  onChange={e=>setUtilityPicker(p=>({...p,[item.id]:{...picker,accountNumber:e.target.value}}))}
                  placeholder={pickerTenants.length?"Tenant name":"Segment/property label (optional, e.g. HPHC or Elm St) — leave blank to decide later"}
                  list={`segments-${item.id}`}
                  style={{width:"100%",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:8,boxSizing:"border-box"}}/>
                {pickerTenants.length>1&&(
                  <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>
                    {pickerTenants.map(n=>(
                      <button key={n} onClick={()=>setUtilityPicker(p=>({...p,[item.id]:{...picker,accountNumber:n}}))}
                        style={{background:picker.accountNumber===n?T.accent:T.accentBg,color:picker.accountNumber===n?"#fff":T.accent,border:`1px solid ${T.borderMid}`,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>{n}</button>
                    ))}
                  </div>
                )}
                {knownSegments.length>0&&(
                  <datalist id={`segments-${item.id}`}>
                    {knownSegments.map(s=><option key={s} value={s}/>)}
                  </datalist>
                )}
                <button
                  onClick={()=>addToUtility(item.id, {
                    ...(picker.accountId==="_new"
                      ? {utilityType:picker.utilityType, provider:picker.provider.trim()}
                      : {utilityAccountId:picker.accountId}),
                    accountNumber:picker.accountNumber.trim(),
                    ...(isTrip ? {keepPending:true} : {}),
                  }, picker.accountId==="_new" ? picker.provider.trim() : (utilityAccounts||[]).find(a=>a.id===picker.accountId)?.provider)}
                  disabled={!!state||!picker.accountId||(picker.accountId==="_new"&&!picker.provider.trim())}
                  style={{width:"100%",background:state==="utility"?T.green:T.greenBg,border:`1px solid ${T.greenBorder}`,color:state==="utility"?"#fff":T.green,borderRadius:7,padding:"7px 0",fontSize:12,fontFamily:"'DM Mono',monospace",fontWeight:700,cursor:(state||!picker.accountId||(picker.accountId==="_new"&&!picker.provider.trim()))?"not-allowed":"pointer"}}>
                  {state==="utility" ? "⏳ Adding…" : "Add bill →"}
                </button>
              </div>
            )}

            {/* Loyalty account picker — only for loyalty_statement cards, only when toggled open */}
            {loyaltyPickerState&&(
              <div style={{marginTop:10,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px"}}>
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:6}}>{hasBalance?"Add this balance to":"Add this status to"}</div>
                {!hasBalance&&(
                  <input
                    value={loyaltyPickerState.statusTier||""}
                    onChange={e=>setLoyaltyPicker(p=>({...p,[item.id]:{...loyaltyPickerState,statusTier:e.target.value}}))}
                    placeholder="Status (e.g. Mosaic 1)"
                    style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:8}}/>
                )}
                <select
                  value={loyaltyPickerState.accountId}
                  onChange={e=>setLoyaltyPicker(p=>({...p,[item.id]:{...loyaltyPickerState,accountId:e.target.value}}))}
                  style={{width:"100%",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:8}}>
                  {["Loyalty accounts","Membership cards"].map(group=>{
                    const opts=loyaltyTargets(loyaltyAccounts, membershipCards).filter(t=>t.group===group);
                    return opts.length>0&&(
                      <optgroup key={group} label={group}>
                        {opts.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
                      </optgroup>
                    );
                  })}
                  <option value="_new">+ New loyalty account…</option>
                </select>
                {loyaltyPickerState.accountId==="_new"&&(
                  <div style={{display:"flex",gap:8,marginBottom:8}}>
                    <input
                      value={loyaltyPickerState.provider}
                      onChange={e=>setLoyaltyPicker(p=>({...p,[item.id]:{...loyaltyPickerState,provider:e.target.value}}))}
                      placeholder="Program name (e.g. AAdvantage)"
                      style={{flex:1,background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
                    <select
                      value={loyaltyPickerState.loyaltyType}
                      onChange={e=>setLoyaltyPicker(p=>({...p,[item.id]:{...loyaltyPickerState,loyaltyType:e.target.value}}))}
                      style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"7px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}>
                      {Object.entries(LOYALTY_TYPE_LABELS).map(([k,label])=><option key={k} value={k}>{label}</option>)}
                    </select>
                  </div>
                )}
                <button
                  onClick={()=>addToLoyalty(item.id, {
                    ...(loyaltyPickerState.accountId==="_new"
                      ? {loyaltyType:loyaltyPickerState.loyaltyType, provider:loyaltyPickerState.provider.trim()}
                      : {loyaltyAccountId:loyaltyPickerState.accountId}),
                    ...(hasBalance ? {} : {statusTier:(loyaltyPickerState.statusTier||"").trim()}),
                  })}
                  disabled={!!state||(loyaltyPickerState.accountId==="_new"&&!loyaltyPickerState.provider.trim())||(!hasBalance&&!(loyaltyPickerState.statusTier||"").trim())}
                  style={{width:"100%",background:state==="loyalty"?T.green:T.greenBg,border:`1px solid ${T.greenBorder}`,color:state==="loyalty"?"#fff":T.green,borderRadius:7,padding:"7px 0",fontSize:12,fontFamily:"'DM Mono',monospace",fontWeight:700,cursor:(state||(loyaltyPickerState.accountId==="_new"&&!loyaltyPickerState.provider.trim()))?"not-allowed":"pointer"}}>
                  {state==="loyalty" ? "⏳ Adding…" : hasBalance ? "Add balance →" : "Add status →"}
                </button>
              </div>
            )}
            </>)}
          </div>
        );
      })}
    </div>
  );
}
