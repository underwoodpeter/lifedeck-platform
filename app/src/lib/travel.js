import { cruiseNights, dateLineNights, isRcgCruise, shareholderObcTier } from "./cruise";
import { localToday } from "../autopay";
import { money } from "./format";
import { isShow } from "./shows";

export function travelerName(travelers, travelerId){
  return (travelers||[]).find(t=>t.id===travelerId)?.name || "";
}

// venueName and travelerId used to be treated as alternatives (venueName
// wins if set, traveler name only shown when venueName is blank) -- broke
// down for a Membership Card assigned to a specific traveler: two
// "Membership Card · Celebrity Cruise" cards for two different people
// were indistinguishable, since the traveler name never got a chance to
// show once venueName existed. Fixed by combining both -- but ONLY when
// combine=true. For a personal ID document (Passport, Driver's License,
// etc.), the "Name / description" field's own placeholder example ("US
// Passport · Alex Smith") already tells users to bake their name
// into venueName directly, so combine=false there avoids showing
// "Alex J Smith · Alex Smith", the same person twice under two
// slightly different spellings. Callers pass combine=true only for
// docType "Membership Card", where venueName (the program) and the
// traveler are genuinely separate, non-overlapping pieces of information.
export function docDisplayName(venueName, travelers, travelerId, combine){
  const tName = travelerName(travelers, travelerId);
  if(combine && venueName && tName) return `${venueName} · ${tName}`;
  return venueName || tName || "";
}

// A travel insurance policy "covers" an event when the event's date falls
// within the policy's effective-to-expiration window (inclusive). Requires
// both dates to be known -- an incomplete policy (missing coverageEnd)
// can't confidently cover anything, so it's silently skipped rather than
// guessed at.
// Travel bookings only -- a show premiere or a dentist visit that happens
// to fall inside the policy window isn't something it covers.
export const INSURED_TYPES=["flight","train","ferry","bus","cruise","hotel","short_term_rental","car_rental","hike","port_call"];
export function findCoveringPolicy(events, event){
  if(!event?.date||!INSURED_TYPES.includes(event.type)) return null;
  return (events||[]).find(p =>
    p.type==="policy" && p.policyCategory==="Travel Insurance" &&
    p.date && p.coverageEnd &&
    event.date>=p.date && event.date<=p.coverageEnd
  ) || null;
}

// ── AUTO-SUGGESTED ACTIONS (eVisa / trip insurance reminders) ──────────────────
// Deterministic, not AI -- runs on every event save (see save()) and adds any
// applicable reminder that isn't already present (matched by id, so a
// once-added suggestion the user edits or marks done is never duplicated;
// deleting it outright will bring it back on the next save, same as any
// other derived field in this app -- e.g. yearColor).
// Fallback only, used until /settings/travel-rules has loaded (and if it
// ever fails to) -- the real, editable, single source of truth for these
// facts is the DynamoDB record the server reads from too (see pending.js's
// DEFAULT_TRAVEL_RULES). Previously these 4 lists were hardcoded here AND
// independently duplicated server-side in pending.js, with no re-check
// mechanism -- e.g. nothing would ever notice if the EU later required a
// visa for a passport this app still treated as exempt.
export const DEFAULT_TRAVEL_RULES={
  schengenCountries:["austria","belgium","croatia","czechia","czech republic","denmark","estonia",
    "finland","france","germany","greece","hungary","iceland","italy","latvia","liechtenstein","lithuania",
    "luxembourg","malta","netherlands","norway","poland","portugal","slovakia","slovenia","spain","sweden",
    "switzerland"],
  etiasExemptExtra:["ireland","cyprus","romania","bulgaria"],
  ukEtaExemptCountries:["united kingdom","uk","great britain","ireland"],
  ukDestKeywords:["united kingdom","uk","england","scotland","wales","northern ireland","britain","great britain"],
};

export function eventDestinationString(event){
  if(event.type==="cruise") return [...(event.visaCountries||[]),event.toCity,event.returnCity].filter(Boolean).join(", ");
  return [event.visaCountry,event.toCountry,event.toCity].filter(Boolean).join(", ").toLowerCase();
}
// null = no travelers assigned yet (unknown nationality -- caller treats
// this as "flag it to be safe" rather than silently skipping the check).
export function assignedPassportCountries(event, travelers){
  const tp=event.travelerPassports||[];
  if(!tp.length) return null;
  const countries=[];
  for(const {travelerId,passportId} of tp){
    const t=(travelers||[]).find(tt=>tt.id===travelerId);
    const pp=t?.passports?.find(p=>p.id===passportId);
    if(pp?.country) countries.push(pp.country.toLowerCase().trim());
  }
  return countries;
}

export function autoSuggestActions(event, travelers, allEvents, rules){
  const suggestions=[];
  if(!["flight","train","ferry","bus","cruise"].includes(event.type) || !event.date) return suggestions;

  rules=rules||DEFAULT_TRAVEL_RULES;
  const etiasExemptSet=new Set([...rules.schengenCountries,...(rules.etiasExemptExtra||[])]);
  const ukEtaExemptSet=new Set(rules.ukEtaExemptCountries);

  const dest=eventDestinationString(event).toLowerCase();
  const passportCountries=assignedPassportCountries(event,travelers);
  const needsCheck=exemptSet=>passportCountries===null || !passportCountries.every(c=>exemptSet.has(c));

  if(dest && rules.schengenCountries.some(c=>dest.includes(c)) && needsCheck(etiasExemptSet)){
    suggestions.push({id:"act_auto_etias",text:"Apply for ETIAS (EU entry authorization) — etiasvisa.com",daysBefore:-14,done:false,auto:true});
  }
  if(dest && rules.ukDestKeywords.some(k=>dest.includes(k)) && needsCheck(ukEtaExemptSet)){
    suggestions.push({id:"act_auto_uk_eta",text:"Apply for UK ETA (electronic travel authorization) — gov.uk/eta",daysBefore:-14,done:false,auto:true});
  }
  // Trip insurance is no longer a per-leg reminder -- see CoverageCard
  // (one medical/evacuation check per trip, computed, clears itself).
  if(event.type==="cruise" && event.checkInOpensDate){
    const sail=new Date(event.date+"T00:00:00"), opens=new Date(event.checkInOpensDate+"T00:00:00");
    const daysBefore=Math.round((opens-sail)/86400000);
    suggestions.push({id:"act_auto_checkin",text:`Complete online check-in${event.ship?` for ${event.ship}`:""}`,daysBefore,done:false,auto:true});
  }
  if(isRcgCruise(event) && !event.draft && event.date>=new Date().toISOString().slice(0,10)){
    const amount=shareholderObcTier(event,allEvents);
    suggestions.push({id:"act_auto_shareholder_obc",
      text:`Request shareholder onboard credit${amount?` ($${amount})`:""}${event.bookingRef?` — booking ${event.bookingRef}`:""}`,
      daysBefore:-21, done:!!event.shareholderObc, auto:true});
  }
  // Celebrity nights only count toward Crown & Anchor if Points Choice is
  // asked to move them -- by 14 days after getting off. Due the day you do.
  if(event.type==="cruise" && /celebrity/i.test(event.cruiseLine||"") && !event.draft && cruiseNights(event)){
    suggestions.push({id:"act_auto_points_choice",
      text:`Request Points Choice transfer to Crown & Anchor (${cruiseNights(event)} nights) — within 14 days`,
      daysBefore:cruiseNights(event)-dateLineNights(event), done:false, auto:true}); // disembark day, by the calendar
  }
  return suggestions;
}

// ─── MISSING RULES ────────────────────────────────────────────────────────────
export const MISSING_RULES = {
  flight:     [{field:"flightNumber",label:"Flight #"},{field:"confirmation",label:"Confirmation"},{field:"departureTime",label:"Depart time"},{field:"arrivalTime",label:"Arrive time"},{field:"bags",label:"Baggage",check:v=>!v||v.length===0},{field:"venueName",label:"Airport/Terminal"}],
  car_rental: [{field:"rentalNumber",label:"Rental #"},{field:"agency",label:"Agency"},{field:"pickupTime",label:"Pickup time"},{field:"venueName",label:"Pickup location"},{field:"dropOffTime",label:"Drop-off time"}],
  train:      [{field:"trainNumber",label:"Train #"},{field:"departureTime",label:"Depart time"},{field:"venueName",label:"Station name"}],
  ferry:      [{field:"operator",label:"Operator"},{field:"departureTime",label:"Depart time"},{field:"venueName",label:"Ferry terminal"}],
  cruise:     [{field:"bookingRef",label:"Booking ref"},{field:"ship",label:"Ship name"},{field:"venueName",label:"Port/Terminal"}],
  bus:        [{field:"operator",label:"Operator"},{field:"departureTime",label:"Depart time"},{field:"venueName",label:"Bus station"}],
  // callTime is skipped for category "Account" -- personal-ai-agent maps
  // account/license deadline notices (e.g. "Apple Developer Program license
  // renewal") onto type "call" since they're fundamentally the same dated
  // action-item shape, but there's no actual call to schedule for those, so
  // nudging for a call time on them is a false positive.
  call:       [{field:"callTime",label:"Call time",check:(v,e)=>e.category!=="Account"&&e.category!=="Visit"&&!v},{field:"withWhom",label:"With whom"},{field:"category",label:"Category"}],
  // A streaming show (no theater address) has no showtime to nudge for.
  movie:      [{field:"movieTitle",label:"Movie title"},{field:"venueName",label:"Theater",check:(v,e)=>!v&&!isShow(e)&&!!(e.callTime||e.confirmation||e.venueAddress)},{field:"callTime",label:"Showtime",check:(v,e)=>!v&&!!e.venueAddress}],
  hotel:      [{field:"venueName",label:"Hotel name"},{field:"confirmation",label:"Confirmation #"},{field:"checkInTime",label:"Check-in time"},{field:"checkOutDate",label:"Check-out date"}],
  short_term_rental: [{field:"venueName",label:"Property name"},{field:"confirmation",label:"Confirmation #"},{field:"checkInTime",label:"Check-in time"},{field:"checkOutDate",label:"Check-out date"}],
  document:   [{field:"docType",label:"Document type"},{field:"venueName",label:"Issued by"}],
  policy:     [{field:"provider",label:"Provider"},{field:"policyCategory",label:"Category"}],
  hike:       [{field:"venueName",label:"Trail name"},{field:"venueAddress",label:"Trailhead location"}],
};
// A draft cruise (being considered) has no booking ref, cabin, etc. yet by
// definition -- nothing to flag.
export function getMissing(e) { if(e.draft) return []; return (MISSING_RULES[e.type]||[]).filter(r=>r.check?r.check(e[r.field],e):!e[r.field]); }

// ─── TRAVEL HELP (consulate / emergency info) ──────────────────────────────────
// Event types that represent an actual physical destination worth showing
// consulate/emergency info for -- excludes call/movie/document/policy, which
// aren't "somewhere you are" the way a flight/hotel/cruise stop is.
export const TRAVEL_HELP_EVENT_TYPES=["flight","hotel","short_term_rental","cruise","train","ferry","bus","hike","port_call","car_rental","call"];

export function getEventLocationText(event){
  if(event.type==="call") return event.isPhysical?(event.locationCountry||""):"";
  if(event.type==="cruise") return [event.ship,event.cruiseLine,event.fromCity].filter(Boolean).join(", ");
  if(event.type==="port_call") return event.venueName||"";
  if(["flight","train","ferry","bus"].includes(event.type)) return event.toCity||"";
  return [event.venueName,event.venueAddress].filter(Boolean).join(", ");
}

// Lightweight heuristic, deliberately biased toward showing the help icon
// when uncertain rather than hiding it -- missing it on a real international
// trip is worse than one harmless extra tap on a domestic one. Only hides
// on a clear signal (explicit USA/state abbreviation, or a call's own
// locationCountry field, which is already a reliable explicit value).
export const US_STATE_ABBR=["AL","AK","AZ","AR","CA","CO","CT","DE","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY","DC"];
export function looksLikeUS(event){
  if(event.type==="call") return !event.locationCountry||event.locationCountry==="USA";
  const text=getEventLocationText(event);
  if(!text) return true;
  if(/\b(USA|U\.S\.A\.|United States)\b/i.test(text)) return true;
  const m=text.match(/,\s*([A-Z]{2})\b\s*\d{0,5}\s*$/);
  if(m&&US_STATE_ABBR.includes(m[1])) return true;
  return false;
}

// ─── ACTION HELPERS ───────────────────────────────────────────────────────────
// Returns actions that are due (triggerDate <= today) and not done
export function getDueActions(events) {
  const today = new Date();
  today.setHours(0,0,0,0);
  const due = [];
  events.forEach(event => {
    if (!event.date) return;
    (event.actions||[]).forEach(action => {
      const eventDate = new Date(event.date + "T12:00:00");
      const triggerDate = new Date(eventDate);
      // negative daysBefore = before event, positive = after event
      // e.g. -3 = 3 days before, +3 = 3 days after, 0 = day of
      triggerDate.setDate(triggerDate.getDate() + (action.daysBefore||0));
      triggerDate.setHours(0,0,0,0);
      if (triggerDate <= today) {
        due.push({ action, event, triggerDate });
      }
    });
  });
  return due.sort((a,b)=>a.triggerDate-b.triggerDate);
}

// Returns matched visa object or null — works for single country
export function matchVisa(country, visas) {
  if(!country) return null;
  return visas.find(v=>v.country?.toLowerCase()===country.toLowerCase()) || null;
}
// Countries a US passport needs a visa, e-visa or ETA for (tourist stay).
// Schengen's ETIAS and the UK ETA are reminders of their own (autoSuggestActions).
export const US_VISA_REQUIRED=new Set(["egypt","vietnam","australia","new zealand","india","china","brazil","cambodia",
  "sri lanka","kenya","tanzania","russia","myanmar","bhutan","nepal","laos","papua new guinea","bangladesh","pakistan"]);
// For an event, returns list of {country, visa|null} for all required visas
export function getEventVisaRequirements(event, visas) {
  const countries = [];
  // A finished trip needs no visa -- past cruises list port countries too.
  if((event.returnDate||event.date||"9999") < localToday()) return [];
  // Single visa (flight, train, ferry, bus)
  if(event.visaRequired && event.visaCountry) countries.push(event.visaCountry);
  // Multiple visas (cruise): visaCountries is the cruise's port-country list,
  // so only a port that needs a visa/e-visa/ETA on a US passport (or one
  // you've already filed a visa for) gets a badge -- Greece or Aruba don't.
  if(event.visaCountries && Array.isArray(event.visaCountries)) {
    event.visaCountries.forEach(c=>{
      if(!c || countries.includes(c)) return;
      if(US_VISA_REQUIRED.has(c.toLowerCase().trim()) || matchVisa(c, visas||[])) countries.push(c);
    });
  }
  return countries.map(c=>({ country:c, visa: matchVisa(c, visas) }));
}
export function visaIsMissing(event, visas) {
  return getEventVisaRequirements(event, visas).some(r=>!r.visa);
}
export function getTravelerMissing(t) {
  const out=[];
  if(!t.dob)   out.push({field:"dob",label:"Date of birth"});
  if(!t.photoKey) out.push({field:"photo",label:"Photo"});
  (t.passports||[]).forEach(pp=>{
    const tag=(t.passports||[]).length>1?` (${pp.country})`:"";
    if(!pp.number)   out.push({field:`passport_number_${pp.id}`,label:`Passport #${tag}`,passportId:pp.id});
    if(!pp.expiry)   out.push({field:`passport_expiry_${pp.id}`,label:`Expiry${tag}`,passportId:pp.id});
    if(!pp.imageKey||!pp.imageUrl) out.push({field:`passport_image_${pp.id}`,label:`Scan${tag}`,passportId:pp.id});
  });
  return out;
}

// ─── TRAVEL MEDICAL COVER ─────────────────────────────────────────────────────
// One check per trip (connections.js findTrips) that leaves the US or
// includes a cruise: is there a Travel Insurance policy spanning the whole
// trip with at least the owner's standard -- settings.coverMedicalTarget
// ($50K) and coverEvacTarget ($1M)? Medicare doesn't pay abroad, and a
// ship's medical center / evacuation off a ship needs its own cover even
// from a US port. Trip cost itself is self-insured, so cancellation etc.
// isn't checked. Computed every render; only a "skip" is stored (on the
// trip's first event), so buying a policy clears it with nothing to undo.
export const US_AIRPORTS=new Set("BOS MHT PSM PWM PVD BDL ALB BTV LOG JFK LGA EWR PHL BWI DCA IAD CLT RDU ATL MCO TPA FLL MIA PBI RSW JAX MSY IAH HOU DFW AUS SAT ORD MDW DTW MSP STL BNA DEN PHX LAS SLC SEA PDX SFO OAK SJC LAX SAN SNA HNL ANC".split(" "));
export function legInUS(e){
  if(["flight","train","bus","ferry"].includes(e.type)){
    return [e.fromCity,e.toCity].every(c=>{
      const code=(String(c||"").match(/\(([A-Z]{3})\)|^([A-Z]{3})$/)||[]).slice(1).find(Boolean);
      return code?US_AIRPORTS.has(code):looksLikeUS({...e,type:"bus",toCity:c});
    });
  }
  return looksLikeUS(e);
}
export function tripNeedsCover(trip){ return trip.events.some(e=>e.type==="cruise"||!legInUS(e)); }
export function tripCoverage(trip,allEvents,targets){
  const num=v=>{ const n=Number(String(v??"").replace(/[^\d.]/g,"")); return n>0?n:null; };
  const covering=(allEvents||[]).filter(p=>p.type==="policy"&&p.policyCategory==="Travel Insurance"&&p.date&&
    p.date<=trip.start&&(!p.coverageEnd||p.coverageEnd>=trip.end));
  if(!covering.length){
    const partial=(allEvents||[]).find(p=>p.type==="policy"&&p.policyCategory==="Travel Insurance"&&p.date&&p.coverageEnd&&p.date<=trip.end&&p.coverageEnd>=trip.start);
    return {status:"none",partial};
  }
  const best=covering.map(p=>({p,med:num(p.medicalLimit),evac:num(p.evacuationLimit)}))
    .sort((a,b)=>(b.evac||0)-(a.evac||0)||(b.med||0)-(a.med||0))[0];
  if(best.med==null||best.evac==null) return {status:"unknown",...best};
  const short=[best.med<targets.med&&`medical ${money(best.med)} (want ${money(targets.med)})`,best.evac<targets.evac&&`evacuation ${money(best.evac)} (want ${money(targets.evac)})`].filter(Boolean);
  return {status:short.length?"low":"ok",short,...best};
}

// ─── IS EVENT LIVE ────────────────────────────────────────────────────────────
export function isEventLive(event, todayStr) {
  if(!event.date) return false;
  if(event.date >= todayStr) return true;
  if(event.checkOutDate && event.checkOutDate >= todayStr) return true;
  if(event.returnDate && event.returnDate >= todayStr) return true;
  if(event.coverageEnd && event.coverageEnd >= todayStr) return true;
  // Policies/documents with no expiry date are always live (Medicare, Global
  // Entry, etc) -- but an Invoice is a one-time bill, not an indefinite-
  // validity document, so it shouldn't be trapped "live" forever just
  // because it was never given a due date.
  if((event.type==="policy"||event.type==="document") && event.docType!=="Invoice" && !event.coverageEnd && !event.checkOutDate) return true;
  return false;
}

// " (+1d)" when a flight lands on a later calendar day than it leaves
// (returnDate is the arrival date for a flight; empty = same day).
// Some older flights carry the whole trip's return date in returnDate (10-63
// days out) -- only 1-2 days later (overnight, or westbound across the date
// line) is a real landing day.
export function flightArrivalDays(e){
  if(e?.type!=="flight"||!e.returnDate||!e.date||e.returnDate<=e.date) return 0;
  const days=Math.round((new Date(e.returnDate+"T00:00:00")-new Date(e.date+"T00:00:00"))/86400000);
  return days<=2?days:0;
}
export function flightArrivalDayTag(e){
  const days=flightArrivalDays(e);
  return days?` (+${days}d)`:"";
}
