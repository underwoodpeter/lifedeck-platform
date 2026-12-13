// Sample data for the public demo (vite build --mode demo): one fictional
// household -- Robin Hale and Casey Moreno of Larkfield, Oregon (a made-up
// town) -- with made-up records throughout: trips, bills, documents, health,
// equipment and its network and power topology. Nobody here is real, and no
// value is anyone's. Dates are relative to the day the page is opened, so the
// timeline always has something coming up.

const DAY = 86400000;
const iso = d => d.toISOString().slice(0, 10);
const day = n => iso(new Date(Date.now() + n * DAY));
// Same weekday-free trick for "the Nth of a month, k months ago".
const monthDay = (k, dom) => { const t = new Date(); return iso(new Date(t.getFullYear(), t.getMonth() - k, dom)); };
const ago = h => new Date(Date.now() - h * 3600000).toISOString();

const SAM = "t_sam";
const ALEX = "t_alex";
const HOME = "12 Sample Lane, Larkfield, OR";

const travelers = [
  { id: SAM, name: "Robin Hale", dob: "1968-04-14", photoKey: null, photoUrl: null,
    passports: [{ id: "pp_sam", country: "USA", number: "X00000000", expiry: day(1400), imageKey: null, imageUrl: null }], _saved: true },
  { id: ALEX, name: "Casey Moreno", dob: "1970-07-30", photoKey: null, photoUrl: null,
    passports: [{ id: "pp_alex", country: "USA", number: "X00000001", expiry: day(150), imageKey: null, imageUrl: null }], _saved: true },
];

const both = [{ travelerId: SAM, passportId: "pp_sam" }, { travelerId: ALEX, passportId: "pp_alex" }];

// Monthly bills for the last `months` months.
function monthly(months, dom, amount, extra = () => ({})) {
  return Array.from({ length: months }, (_, i) => {
    const k = months - i;
    return { id: `bill_${dom}_${amount}_${k}`, statementDate: monthDay(k, dom), totalAmount: typeof amount === "function" ? amount(k) : amount, ...extra(k) };
  });
}
// Electric: winter and summer peaks, a little noise.
const kwh = k => { const m = new Date(new Date().getFullYear(), new Date().getMonth() - k, 1).getMonth(); return Math.round(520 + 260 * Math.cos((m - 0.5) / 12 * 2 * Math.PI) ** 2 + ((k * 37) % 60)); };

const events = [
  // ── Tokyo & Kyoto, three weeks out ───────────────────────────────────────
  { id: "e_fl1", type: "flight", date: day(21), fromCity: "Portland (PDX)", toCity: "Tokyo (HND)", flightNumber: "XX 101", airline: "Example Air",
    confirmation: "DEMO4K", departureTime: "12:40", arrivalTime: "15:55", returnDate: day(22), venueName: "PDX Concourse D", travelerPassports: both,
    bags: [{ weight: 23 }, { weight: 23 }] },
  { id: "e_ht1", type: "hotel", date: day(22), venueName: "Sample Garden Hotel Tokyo", venueAddress: "Chiyoda, Tokyo, Japan",
    bookingAgency: "Example Bookings", confirmation: "BK-55120", roomType: "Twin, garden view", checkInTime: "15:00", checkOutDate: day(26), checkOutTime: "11:00",
    wifiSsid: "Garden-Guest", wifiPassword: "sample-only", notes: "Ask for a high floor." },
  { id: "e_call1", type: "call", date: day(23), callTime: "7:00 PM", withWhom: "Dinner — Example Izakaya", category: "Personal", isPhysical: true,
    venueName: "Example Izakaya", venueAddress: "Shinjuku, Tokyo, Japan", notes: "Reservation for 2." },
  { id: "e_tr1", type: "train", date: day(26), fromCity: "Tokyo", toCity: "Kyoto", trainNumber: "Nozomi 217",
    departureTime: "10:30", arrivalTime: "12:45", venueName: "Tokyo Station", venueAddress: "Tokyo, Japan", travelerPassports: both },
  { id: "e_str1", type: "short_term_rental", date: day(26), venueName: "Higashiyama townhouse", venueAddress: "Higashiyama, Kyoto, Japan",
    bookingAgency: "Example Stays", hostName: "Aiko", confirmation: "HM-DEMO-88", checkInTime: "16:00", checkOutDate: day(30), checkOutTime: "10:00",
    wifiSsid: "Machiya-5G", wifiPassword: "sample-only" },
  { id: "e_car1", type: "car_rental", date: day(28), agency: "Example Rent-a-Car", rentalNumber: "R-DEMO-301", pickupTime: "09:00", returnDate: day(28), dropOffTime: "19:00",
    city: "Kyoto", venueName: "Example Rent-a-Car — Kyoto Station", venueAddress: "Kyoto, Japan", notes: "Day trip to Lake Biwa." },
  { id: "e_fl2", type: "flight", bags: [{ weight: 23 }, { weight: 23 }], date: day(30), fromCity: "Osaka (KIX)", toCity: "Portland (PDX)", flightNumber: "XX 112", airline: "Example Air",
    confirmation: "DEMO4K", departureTime: "17:05", arrivalTime: "10:40", layoverCity: "Seattle (SEA)", venueName: "Kansai Airport", travelerPassports: both },
  { id: "e_pol1", type: "policy", policyCategory: "Travel Insurance", travelerId: SAM, provider: "Example Travel Protect", confirmation: "POL-000123",
    venueName: "Japan trip cover", purchaseDate: day(-5), date: day(21), coverageEnd: day(30), medicalLimit: "100000", evacuationLimit: "500000", cost: "148" },

  // ── Alaska cruise, ~3 months out ────────────────────────────────────────
  { id: "e_cr1", type: "cruise", date: day(95), cruiseLine: "Northbound Cruises", ship: "Aurora Bay", bookingRef: "C-DEMO-7781", cabinNumber: "9214",
    fromCity: "Seattle, Washington", boardingTime: "12:30", portDepartureTime: "16:00", returnCity: "Seattle, Washington", returnDate: day(102), debarkTime: "07:30",
    venueName: "Example Cruise Terminal", travelerIds: [SAM, ALEX], travelerPassports: both, notes: "7 nights: Seattle → Juneau → Skagway → Glacier Bay → Ketchikan → Victoria." },
  { id: "e_fl3", type: "flight", bags: [{ weight: 23 }], date: day(94), fromCity: "Portland (PDX)", toCity: "Seattle (SEA)", flightNumber: "XX 220", airline: "Example Air",
    confirmation: "EXDEMO", departureTime: "09:15", arrivalTime: "10:05", returnDate: day(94), venueName: "PDX Concourse C", travelerPassports: both },

  // ── Day-to-day ──────────────────────────────────────────────────────────
  { id: "e_call2", type: "call", date: day(3), callTime: "10:00 AM", withWhom: "Dr. Park — dental cleaning", category: "Health / Medical", isPhysical: true,
    venueName: "Larkfield Family Dental", venueAddress: "40 Example Ave, Larkfield, OR" },
  { id: "e_call3", type: "call", date: day(6), callTime: "2:00 PM", withWhom: "Financial advisor — annual review", category: "Financial", isPhysical: false,
    callLink: "https://example.com/meet", topic: "Rebalance + Roth conversion" },
  { id: "e_mov1", type: "movie", date: day(9), movieTitle: "The Long Voyage", venueName: "Larkfield Cinema 6", venueAddress: "Larkfield, OR", callTime: "7:15 PM" },
  { id: "e_task1", type: "task", date: day(12), venueName: "Renew Casey's passport (expires in 5 months)", withWhom: "travel.state.gov",
    notes: "Many countries need 6 months' validity — renew before the cruise." },
  { id: "e_hike1", type: "hike", date: day(15), venueName: "Larkfield Ridge Loop", venueAddress: "Larkfield, OR", isLoop: true, distance: "6.2 mi",
    elevationGain: "1,400 ft", estimatedDuration: "3h", difficulty: "Moderate", surface: "Dirt", trailUrl: "https://example.com/trail", parkingNotes: "Arrive before 9am on weekends." },

  // ── Past: the Scottish Highlands last summer ────────────────────────────
  { id: "e_fl4", type: "flight", bags: [{ weight: 23 }, { weight: 23 }], date: day(-120), fromCity: "Portland (PDX)", toCity: "Edinburgh (EDI)", flightNumber: "XX 340", airline: "Example Air",
    confirmation: "SCODMO", departureTime: "18:30", arrivalTime: "13:10", returnDate: day(-119), layoverCity: "Seattle (SEA)", venueName: "PDX Concourse D", travelerPassports: both },
  { id: "e_car2", type: "car_rental", date: day(-119), agency: "Example Car Hire", rentalNumber: "CH-DEMO-12", pickupTime: "14:30", returnDate: day(-112), dropOffTime: "12:00",
    city: "Edinburgh", venueName: "EDI Airport rental centre", venueAddress: "Edinburgh, Scotland" },
  { id: "e_ht2", type: "hotel", date: day(-119), venueName: "Sample Lodge Pitlochry", venueAddress: "Pitlochry, Scotland", confirmation: "RG-DEMO", checkInTime: "15:00",
    checkOutDate: day(-116), checkOutTime: "11:00" },
  { id: "e_hike2", type: "hike", date: day(-117), venueName: "Ben Vrackie", venueAddress: "Pitlochry, Scotland", isLoop: false, trailEnd: "Summit cairn",
    distance: "5.6 mi", elevationGain: "2,300 ft", estimatedDuration: "4h", difficulty: "Strenuous" },
  { id: "e_ht3", type: "short_term_rental", date: day(-116), venueName: "Croft cottage, Isle of Skye", venueAddress: "Isle of Skye, Scotland", bookingAgency: "Example Stays",
    hostName: "Morag", checkInTime: "16:00", checkOutDate: day(-112), checkOutTime: "10:00" },
  { id: "e_fl5", type: "flight", bags: [{ weight: 23 }, { weight: 23 }], date: day(-112), fromCity: "Edinburgh (EDI)", toCity: "Portland (PDX)", flightNumber: "XX 341", airline: "Example Air",
    confirmation: "SCODMO", departureTime: "11:00", arrivalTime: "17:55", layoverCity: "Seattle (SEA)", venueName: "Edinburgh Airport", travelerPassports: both },

  // ── Wallet ──────────────────────────────────────────────────────────────
  { id: "e_doc1", type: "document", docType: "Driver's License", travelerId: SAM, venueName: "Driver's License · Robin Hale", confirmation: "DL0000000",
    issuedBy: "Oregon DMV", venueAddress: `${HOME} 97000`, date: day(-900), checkOutDate: day(560) },
  { id: "e_doc2", type: "document", docType: "Global Entry / TSA", travelerId: SAM, venueName: "Global Entry · Robin Hale", confirmation: "KTN 000000000",
    issuedBy: "CBP", date: day(-1200), checkOutDate: day(620) },
  { id: "e_doc3", type: "document", docType: "Membership Card", travelerId: SAM, venueName: "Example Auto Club", confirmation: "620 000 0000", issuedBy: "Example Auto Club",
    checkOutDate: day(200), cost: "89" },
  { id: "e_doc5", type: "document", docType: "Social Security", travelerId: SAM, venueName: "Social Security Card", confirmation: "000-00-0000", issuedBy: "SSA" },
  { id: "e_doc6", type: "document", docType: "Eyeglass Rx", travelerId: SAM, venueName: "Eyeglass Prescription", issuedBy: "Example Eye Care",
    date: day(-150), checkOutDate: day(580), notes: "OD -1.25 / OS -1.50, add +2.00" },
  { id: "e_doc7", type: "document", docType: "Membership Card", travelerId: SAM, venueName: "Example Warehouse Club", confirmation: "111 000 000 000", issuedBy: "Example Warehouse Club",
    checkOutDate: day(300) },
  { id: "e_pol2", type: "policy", policyCategory: "Health Insurance", travelerId: SAM, provider: "Example Health Plan", confirmation: "MBR-0000000",
    venueName: "Household health plan", date: day(-200), coverageEnd: day(165), cost: "612", notes: "Covers both of us; dental is separate." },
  { id: "e_doc4", type: "document", docType: "Passport", travelerId: ALEX, venueName: "US Passport · Casey Moreno", confirmation: "X00000001", issuedBy: "U.S. Department of State",
    checkOutDate: day(150) },

  // ── Adventure wishlist ──────────────────────────────────────────────────
  { id: "e_wl1", type: "wishlist", venueName: "Dolomites via ferrata", location: "Cortina d'Ampezzo", country: "Italy", activityType: "Via ferrata", rating: "5", difficulty: "B-C",
    accessCost: "Free", selfGuided: true, gearRental: true, nearestAirport: "Venice (VCE)", nearestRail: "Calalzo", nearestCruisePort: "Venice" },
  { id: "e_wl2", type: "wishlist", venueName: "W Trek", location: "Torres del Paine", country: "Chile", activityType: "Multi-day trek", rating: "5",
    difficulty: "Moderate", accessCost: "Park fee + refugios", selfGuided: true, nearestAirport: "Puerto Natales (PNT)" },
  { id: "e_wl3", type: "wishlist", venueName: "Milford Track", location: "Fiordland", country: "New Zealand", activityType: "Multi-day trek", rating: "4", difficulty: "Moderate",
    accessCost: "Hut fees", selfGuided: true, nearestAirport: "Queenstown (ZQN)" },

  // ── Cash flow ───────────────────────────────────────────────────────────
  { id: "e_ua1", type: "utility_account", utilityType: "electric", provider: "Larkfield Electric Co-op", direction: "expense", cashGroup: "Home", accountNumber: "0000-1111",
    venueAddress: HOME, billHistory: monthly(24, 12, k => Math.round(kwh(k) * 0.14 * 100) / 100, k => ({ usageAmount: kwh(k) })) },
  { id: "e_ua2", type: "utility_account", utilityType: "internet", provider: "Cascade Fiber", direction: "expense", cashGroup: "Home", accountNumber: "CF-2002", billHistory: monthly(24, 3, 69.99) },
  { id: "e_ua3", type: "utility_account", utilityType: "streaming", provider: "StreamFlix", direction: "expense", billHistory: monthly(24, 18, 15.49) },
  { id: "e_ua4", type: "utility_account", utilityType: "phone", provider: "Example Mobile", direction: "expense", billHistory: monthly(24, 22, 65) },
  { id: "e_ua5", type: "utility_account", utilityType: "rent", provider: "Garden cottage — rental income", direction: "income", cashGroup: "Income",
    billHistory: monthly(24, 1, 1650, () => ({ accountNumber: "Jordan Tenant" })) },
  { id: "e_ua6", type: "utility_account", utilityType: "membership", provider: "Airline co-brand card annual fee", direction: "expense", cashGroup: "Travel",
    billHistory: [0, 1, 2, 3, 4].map(y => ({ id: `bill_af_${y}`, statementDate: day(-30 - 365 * y), totalAmount: 150 })) },
  { id: "e_ua7", type: "utility_account", utilityType: "transportation", provider: "Transportation", direction: "expense", cashGroup: "Travel",
    billHistory: [
      { id: "bill_t1", statementDate: day(-150), totalAmount: 1584.2, accountNumber: "Airplane", vendor: "Example Air" },
      { id: "bill_t2", statementDate: day(-140), totalAmount: 512.0, accountNumber: "Car rental", vendor: "Example Car Hire" },
      { id: "bill_t3", statementDate: day(-10), totalAmount: 2130.4, accountNumber: "Airplane", vendor: "Example Air" },
    ] },

  // ── Loyalty ─────────────────────────────────────────────────────────────
  { id: "e_la1", type: "loyalty_account", loyaltyType: "airline", provider: "SkyWays Miles", accountNumber: "SW 0000 1234",
    balanceHistory: [{ id: "lb1", date: day(-200), balance: 61200 }, { id: "lb2", date: day(-110), balance: 74850, note: "Scotland trip" }, { id: "lb3", date: day(-15), balance: 80310 }] },
  { id: "e_la2", type: "loyalty_account", loyaltyType: "hotel", provider: "Harbor Hotels Rewards", accountNumber: "HH 555 000",
    balanceHistory: [{ id: "lb4", date: day(-90), balance: 18400 }, { id: "lb5", date: day(-20), balance: 22900 }] },
  { id: "e_la3", type: "loyalty_account", loyaltyType: "cruise", provider: "Northbound Society", accountNumber: "NS 7781",
    balanceHistory: [{ id: "lb6", date: day(-300), balance: 412, note: "Gold" }] },
].map(e => ({ ...e, _saved: true }));

const currencies = [
  { id: "c_jpy", country: "Japan", currency: "JPY", symbol: "¥", per100USD: 15000 },
  { id: "c_gbp", country: "United Kingdom", currency: "GBP", symbol: "£", per100USD: 79 },
];

// ── Inbox: emails the mail agent "found" ──────────────────────────────────
const pending = [
  { id: "p_bill", event_type: "utility_bill", title: "Your Larkfield Electric Co-op bill is ready", persona: "personal", created_at: ago(3),
    raw_json: JSON.stringify({ event_type: "utility_bill", vendor: "Larkfield Electric Co-op", amount_due: "77.14", due_date: day(18), statement_date: day(-1), raw_confidence: 0.96,
      email_body_preview: "Your statement is ready. Amount due: $77.14 by " + day(18) + "." }),
    plan: { kind: "known", autoKind: "bill", icon: "🧾", text: "Add $77.14 to Larkfield Electric Co-op", button: "Add bill",
      why: "same account as the last 6 emails from this sender", steps: [{ action: "approve-to-utility", body: { utilityAccountId: "e_ua1", accountNumber: "" } }] },
    _demo: { bill: { account: "e_ua1", bill: { id: "bill_new1", statementDate: day(-1), totalAmount: 77.14, usageAmount: 551 } } } },
  { id: "p_flight", event_type: "flight", title: "Example Air booking confirmation — Portland to San Diego", persona: "personal", created_at: ago(9),
    raw_json: JSON.stringify({ event_type: "flight", flight_number: "XX 455", origin: "Portland (PDX)", destination: "San Diego (SAN)",
      departure_time: day(48) + "T08:05", arrival_time: day(48) + "T10:29", confirmation_number: "EXDEM2", vendor: "Example Air", amount_due: "286.40", raw_confidence: 0.93 }),
    plan: { kind: "guess", autoKind: "trip_cost", icon: "✈", text: "Add flight PDX → SAN on the timeline + $286.40 to Transportation", button: "Add both",
      why: "first email from this sender", steps: [{ action: "approve" }] },
    _demo: { event: { id: "e_new_fl", type: "flight", date: day(48), fromCity: "Portland (PDX)", toCity: "San Diego (SAN)", flightNumber: "XX 455", airline: "Example Air",
      confirmation: "EXDEM2", departureTime: "08:05", arrivalTime: "10:29", travelerPassports: [{ travelerId: SAM, passportId: "pp_sam" }] },
      bill: { account: "e_ua7", bill: { id: "bill_new2", statementDate: day(0), totalAmount: 286.4, accountNumber: "Airplane", vendor: "Example Air" } } } },
  { id: "p_loyal", event_type: "loyalty_statement", title: "Your SkyWays Miles statement", persona: "personal", created_at: ago(26),
    raw_json: JSON.stringify({ event_type: "loyalty_statement", program_name: "SkyWays Miles", balance: 81960, statement_date: day(-2), raw_confidence: 0.98 }),
    plan: { kind: "known", autoKind: "loyalty", icon: "🎫", text: "Update SkyWays Miles balance to 81,960", button: "Update",
      why: "matched member number", steps: [{ action: "approve-to-loyalty", body: { loyaltyAccountId: "e_la1" } }] },
    _demo: { balance: { account: "e_la1", entry: { id: "lb_new", date: day(-2), balance: 81960 } } } },
  { id: "p_promo", event_type: "utility_bill", title: "Cascade Fiber: your paperless statement is available", persona: "personal", created_at: ago(30),
    raw_json: JSON.stringify({ event_type: "utility_bill", vendor: "Cascade Fiber", raw_confidence: 0.7, email_body_preview: "Your statement is available online. Log in to view it." }),
    plan: { kind: "known", autoKind: "dismiss", icon: "🚫", text: "Cascade Fiber — statement notice with no amount", button: "Dismiss",
      why: "you rejected the last 2 like this", steps: [{ action: "reject" }] },
    _demo: {} },
].map(p => ({ status: "pending_approval", ...p }));

const log = [
  { id: "p_log1", title: "StreamFlix receipt", auto_summary: "🤖 Added $15.49 to StreamFlix", auto_at: ago(20), canUndo: true },
  { id: "p_log2", title: "Sample Garden Hotel Tokyo — booking update", auto_summary: "🤖 Updated Sample Garden Hotel Tokyo: room type", auto_at: ago(50), canUndo: true },
];

const watches = [
  { id: "w1", name: "Aurora Bay price drop", query: "Northbound Cruises Aurora Bay Alaska 7 night price", trigger: "price below what we paid",
    frequency: "weekly", active: true, lastChecked: ago(30), lastResult: "No change — still $1,649 pp.", eventTemplate: { type: "call", category: "Action", withWhom: "Call Northbound to reprice", venueName: "" } },
  { id: "w2", name: "Kyoto autumn colours forecast", query: "Kyoto autumn foliage forecast peak dates", trigger: "peak dates announced",
    frequency: "weekly", active: true, lastChecked: ago(60), lastResult: "Not announced yet.", eventTemplate: { type: "call", category: "Action", withWhom: "Plan the Kyoto temple day", venueName: "" } },
];

export function seed() {
  return {
    data: { events, travelers, currencies },
    pending, log, watches,
    settings: { selfTravelerId: SAM, mediaOnTimeline: true, coverMedicalTarget: 50000, coverEvacTarget: 1000000, pendingApprovalEscalationHours: 48, actionOverdueEscalationHours: 48 },
    autoKinds: { update: true, cancel: true, bill: false, loyalty: false, dismiss: false },
  };
}
