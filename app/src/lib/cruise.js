import { uid } from "./format";

// Crown & Anchor Society is Royal Caribbean's shared loyalty program --
// points earned on either a Royal Caribbean- or Celebrity-branded cruise
// count toward the same total (confirmed against the user's own account:
// 214 points combined). Matched on the full "Crown & Anchor Society"
// phrase specifically, not just "Crown & Anchor" or "Crown and Anchor" --
// this user has two visually-similar cards (their own vs. their partner's,
// worded slightly differently) and only theirs should show a computed
// total; the other has no comparable points data to sum.
export const CROWN_ANCHOR_CRUISE_LINES = new Set(["royal caribbean international","celebrity cruises"]);
// Royal Caribbean awards 1 Crown & Anchor point per cruise night in a
// standard stateroom (2/night in a suite) -- confirmed against 20 of
// The owner's real past cruises: 17 matched night count exactly, and the 3
// that didn't were either pre-membership (2001, 2008, both 1 point
// regardless of length) or a real, already-recorded exception (an 18-
// night-marketed transpacific crossing that earned 19 points -- it
// crosses the International Date Line, which can add a calendar night
// independent of the marketed cruise length). So this is a sound DEFAULT,
// not a universal rule -- used only to fill in a blank, never to override
// a manually-entered value (which is exactly how that transpacific
// cruise's real 19 stays correct instead of being silently replaced).
// Royal Caribbean Group shareholder onboard credit for one cruise: the tier
// amount from the Crown & Anchor card's obcShort/obcLong/obcThresholdNights
// (RCL's own emails confirm 14+ nights = the long tier), or null when the
// cruise isn't a Royal Caribbean / Celebrity sailing. shareholderObc on the
// cruise is the amount actually applied (from RCL's "{booking} - Shareholder
// On-Board Credit" email) -- empty means not requested yet.
export const isRcgCruise = e => e?.type==="cruise" && /royal caribbean|rccl|celebrity/i.test(e.cruiseLine||"");

// Pre-filled email to the line's special-needs desk asking for our standing
// food requests, in the subject format they ask for:
// "Special Needs Request – [Reservation number] – [Ship] – [Sail date]".
export const DIETARY_REQUESTS = ["Raspberries","Blueberries","Unsweetened (no sugar) soy milk","Pumpkin seeds"];
export function dietaryRequestMailto(event, travelers=[]){
  const to = /celebrity/i.test(event.cruiseLine||"") ? "special_needs@celebrity.com" : /royal caribbean|rccl/i.test(event.cruiseLine||"") ? "special_needs@rccl.com" : "";
  const ship = event.ship||event.shipName||event.cruiseLine||"";
  const sail = event.date ? new Date(event.date+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"}) : "";
  const guests = (event.travelerIds||[]).map(id=>travelers.find(t=>t.id===id)).filter(Boolean);
  const names = guests.map(t=>t.name).filter(Boolean);
  const phone = guests.find(t=>t.phone)?.phone || "";
  const subject = ["Special Needs Request", event.bookingRef, ship, sail].filter(Boolean).join(" – ");
  const body = [
    "Hello,","",
    `We would like to request the following foods be available for us during our cruise:`,"",
    ...DIETARY_REQUESTS.map(r=>`• ${r}`),"",
    `Guest name(s): ${names.join(", ")}`,
    `Reservation number: ${event.bookingRef||""}`,
    `Ship: ${ship}`,
    `Sail date: ${sail}`,
    `Phone: ${phone}`,
    `Country of residence: United States`,"",
    "Thank you,",
    names[0]||"",
  ].join("\n");
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
export function shareholderObcTier(cruise, allEvents){
  if(!isRcgCruise(cruise)) return null;
  const card=(allEvents||[]).find(d=>d.type==="document" && /crown.{1,5}anchor/i.test(d.venueName||"") && (d.obcShort!=null||d.obcLong!=null));
  const nights=cruiseNights(cruise);
  if(!card || nights==null) return null;
  const threshold=Number(card.obcThresholdNights)||14;
  return nights>=threshold ? Number(card.obcLong||0) : Number(card.obcShort||0);
}
// Crossing the International Date Line eastbound repeats a calendar day (one
// more night aboard than the dates show); westbound skips one.
export function dateLineNights(e){ return e.dateLine==="east"?1:e.dateLine==="west"?-1:0; }
export function cruiseNights(e){
  if(!e.date || !e.returnDate) return null;
  return Math.round((new Date(e.returnDate+"T00:00:00")-new Date(e.date+"T00:00:00"))/86400000)+dateLineNights(e);
}

// Final payment on a cruise: the date typed in, else the payment-due
// reminder, else "Amount due by" / an autopay date in the notes, else the
// lines' usual deadline (90 days out, 120 for 14+ nights) marked estimated.
export function cruiseFinalPayment(e){
  if(e.type!=="cruise"||!e.date) return null;
  const notes=e.notes||"";
  const act=(e.actions||[]).find(a=>a.id==="act_payment_due");
  const iso=s=>s&&s.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  const ap=notes.match(/auto[\s-]?pay[^.]*?scheduled for (\d{1,2})\/(\d{1,2})\/(\d{2,4})/i);
  const autoDate=ap?`${ap[3].length===2?"20"+ap[3]:ap[3]}-${ap[1].padStart(2,"0")}-${ap[2].padStart(2,"0")}`:null;
  const known=iso(e.finalPaymentDate)||iso(act?.text?.match(/due \d{4}-\d{2}-\d{2}/)?.[0])
    ||iso(notes.match(/(?:amount|balance|payment)\s+due\s+(?:by\s+)?\d{4}-\d{2}-\d{2}/i)?.[0])||autoDate;
  const paid=!!act?.done||/paid in full|fully paid|total (?:cruise )?fare paid/i.test(notes);
  let date=known, estimated=false;
  if(!date){
    const d=new Date(e.date+"T12:00:00"); d.setDate(d.getDate()-((cruiseNights(e)||0)>=14?120:90));
    date=d.toISOString().slice(0,10); estimated=true;
  }
  return {date,estimated,paid,autopay:!!autoDate};
}

// Returns {earned, booked}, not a bare number -- earned is completed
// cruises (what the points total used to mean on its own), booked is
// points already assigned to a future cruise that hasn't sailed yet, so
// the trajectory ("what do I have vs. what's coming") is visible instead
// of only the historical total.
export function crownAnchorPointsTotal(doc, events){
  const v=(doc.venueName||"").toLowerCase();
  if(!(v.includes("crown & anchor")||v.includes("crown and anchor"))) return null;
  const today = new Date().toISOString().slice(0,10);
  // A cruise with no travelerIds set at all (legacy data, or a single-traveler
  // household) counts toward every Crown & Anchor card -- once a cruise
  // states who was actually on it, only cards for those specific travelers
  // count it (real case: a spouse joined partway through the owner's cruising
  // history, so her total excludes his three oldest cruises).
  const eligible = e => !e.draft && e.type==="cruise" && e.cruiseLine && CROWN_ANCHOR_CRUISE_LINES.has(e.cruiseLine.toLowerCase())
    && e.date && (e.loyaltyPoints!=null || cruiseNights(e)!=null)
    && (!e.travelerIds || e.travelerIds.length===0 || (doc.travelerId && e.travelerIds.includes(doc.travelerId)));
  const pointsOf = e => e.loyaltyPoints!=null ? Number(e.loyaltyPoints) : cruiseNights(e);
  const earned = (events||[]).filter(e=>eligible(e)&&e.date<=today).reduce((s,e)=>s+pointsOf(e),0) + Number(doc.pointsAdjustment||0);
  const booked = (events||[]).filter(e=>eligible(e)&&e.date>today).reduce((s,e)=>s+pointsOf(e),0);
  return { earned, booked };
}
// Any other membership card (Celebrity Captain's Club, Oceania Club...):
// tier and the latest statement balance filed from the Inbox, ahead of
// whatever notes the card already had.
export function membershipBalanceNote(doc){
  if(doc.docType!=="Membership Card") return null;
  const latest=[...(doc.balanceHistory||[])].filter(b=>b.balance!=null).sort((a,b)=>(a.date||"").localeCompare(b.date||"")).pop();
  if(!latest && !doc.loyaltyTier) return null;
  const parts=[doc.loyaltyTier, latest&&`${Number(latest.balance).toLocaleString()} pts as of ${latest.date}`, doc.notes].filter(Boolean);
  return parts.join(" · ");
}
// Royal Caribbean shareholder Onboard Credit -- a tiered benefit (a shorter
// cruise earns less OBC than a longer one) that used to live only as a
// note I was told once and had no stored, editable home: obcShort/obcLong/
// obcThresholdNights are plain fields on the same Crown & Anchor document
// record above, so the tier rule itself (and its one ambiguous edge, the
// exactly-15-night boundary) is something the owner can see and correct here,
// not something that only exists in an assistant's memory of a past
// conversation.
export function shareholderObcForNextCruise(doc, events){
  const v=(doc.venueName||"").toLowerCase();
  if(!(v.includes("crown & anchor")||v.includes("crown and anchor"))) return null;
  if(doc.obcShort==null && doc.obcLong==null) return null;
  const today = new Date().toISOString().slice(0,10);
  const threshold = Number(doc.obcThresholdNights)||15;
  const next = (events||[]).filter(e=>
    !e.draft && e.type==="cruise" && e.cruiseLine && CROWN_ANCHOR_CRUISE_LINES.has(e.cruiseLine.toLowerCase())
    && e.date && e.date>=today && e.returnDate
    && (!e.travelerIds || e.travelerIds.length===0 || (doc.travelerId && e.travelerIds.includes(doc.travelerId)))
  ).sort((a,b)=>a.date.localeCompare(b.date))[0];
  if(!next) return null;
  const nights = cruiseNights(next);
  const amount = nights>=threshold ? Number(doc.obcLong||0) : Number(doc.obcShort||0);
  return { amount, nights, ship: next.ship, date: next.date };
}
// Same earned/booked split as crownAnchorPointsTotal, but in dollars --
// every completed eligible cruise's OBC tier summed (earned) vs. every
// booked-but-not-sailed one (booked, i.e. the projected addition once
// those cruises actually happen). shareholderObcForNextCruise above stays
// focused on just the next sailing for the "here's what's coming" callout;
// this is the cumulative total across all of them.
export function shareholderObcTotals(doc, events){
  const v=(doc.venueName||"").toLowerCase();
  if(!(v.includes("crown & anchor")||v.includes("crown and anchor"))) return null;
  if(doc.obcShort==null && doc.obcLong==null) return null;
  const today = new Date().toISOString().slice(0,10);
  const threshold = Number(doc.obcThresholdNights)||15;
  const eligible = e => !e.draft && e.type==="cruise" && e.cruiseLine && CROWN_ANCHOR_CRUISE_LINES.has(e.cruiseLine.toLowerCase())
    && e.date && e.returnDate
    && (!e.travelerIds || e.travelerIds.length===0 || (doc.travelerId && e.travelerIds.includes(doc.travelerId)));
  const obcOf = e => (cruiseNights(e)>=threshold ? Number(doc.obcLong||0) : Number(doc.obcShort||0));
  const earned = (events||[]).filter(e=>eligible(e)&&e.date<=today).reduce((s,e)=>s+obcOf(e),0);
  const booked = (events||[]).filter(e=>eligible(e)&&e.date>today).reduce((s,e)=>s+obcOf(e),0);
  return { earned, booked };
}
// Turns itineraryDays (from either /ai/fill-from-images or /ai/find-itinerary)
// into port_call child events for a cruise. Embarkation/debarkation days are
// skipped — the cruise card and debarkation card already show that info, so a
// port_call for those same two days would just duplicate it.
export function buildItineraryChildren(parentId, shipName, itineraryDays, embarkDate, debarkDate, cruiseLine){
  return (itineraryDays||[])
    .filter(day=>day.date!==embarkDate && day.date!==debarkDate)
    .map(day=>({
      id: "e_"+uid(),
      type: "port_call",
      parentEventId: parentId,
      shipName,
      cruiseLine: cruiseLine||null,
      date: day.date,
      venueName: day.location || "At Sea",
      arrivalTime: day.arrivalTime || null,
      departureTime: day.departureTime || null,
      _saved: true,
    }));
}

export function stayEnd(e){ return e.type==="cruise"?e.returnDate:(e.checkOutDate||e.checkOut||e.returnDate); }
// Advertised per-person fare on a draft ("$1,357 pp (advertised)") -> 1357.
export const draftFare=e=>{ const m=String(e.cost||"").replace(/,/g,"").match(/[\d.]+/); return m?Number(m[0]):null; };

// Crown & Anchor: each traveler's points cruise by cruise (Royal Caribbean
// only), projected through what's booked, against the 340 at which a solo
// cabin is 125% of fare -- and which booked cruises still have their final
// payment after that, so could be rebooked as two cabins. A balance read off
// the app (pointsBalance as of pointsAsOf) is the starting point when set;
// otherwise cruise points plus the card's adjustment. Upcoming Celebrity
// sailings count too, at the 1 point a night Points Choice transfers an
// inside cabin across for (request it within 14 days of getting off).
export const CA_GOAL=340;
export function crownAnchorProjection(events,travelers,todayStr){
  const booked=e=>e.type==="cruise"&&!e.draft&&!e.draftPlan&&e.date;
  const rcl=e=>booked(e)&&/royal caribbean|rccl/i.test(e.cruiseLine||"");
  const celebAny=e=>booked(e)&&/celebrity/i.test(e.cruiseLine||"");
  const celeb=e=>celebAny(e)&&(stayEnd(e)||e.date)>todayStr;
  return (events||[]).filter(d=>d.docType==="Membership Card"&&/crown/i.test(d.venueName||"")).map(doc=>{
    const t=(travelers||[]).find(x=>x.id===doc.travelerId);
    const asOf=doc.pointsBalance!=null&&doc.pointsBalance!==""&&doc.pointsAsOf?doc.pointsAsOf:null;
    const start=asOf?Number(doc.pointsBalance):Number(doc.pointsAdjustment)||0;
    const all=(events||[]).filter(e=>(rcl(e)||celebAny(e))&&(!e.travelerIds?.length||e.travelerIds.includes(doc.travelerId)))
      .map(e=>{
        // caMultiplier (set per cruise on the Cruise Calendar points table) wins;
        // otherwise posted loyaltyPoints, otherwise 1 point a night. Celebrity counts
        // via Points Choice: a night a point until it's past and in the balance,
        // after which only posted points count.
        const end=stayEnd(e)||e.date, nights=cruiseNights(e)||0, mult=e.caMultiplier!=null&&e.caMultiplier!==""?Number(e.caMultiplier):null;
        const posted=e.loyaltyPoints!=null&&e.loyaltyPoints!==""?Number(e.loyaltyPoints):null;
        const add=mult!=null?Math.round(nights*mult):posted!=null&&!celeb(e)?posted:celebAny(e)?(end>(asOf||todayStr)?nights:0):nights;
        return {e,end,nights,add,mult:mult??(nights?add/nights:1),transfer:celebAny(e)};
      }).sort((a,b)=>a.end.localeCompare(b.end));
    // Projection counts forward from the balance; with a balance read off the
    // app, earlier sailings (history) run backward from it, so their totals
    // match what the app showed after each one.
    const steps=all.filter(st=>asOf?st.end>asOf:!celebAny(st.e)||celeb(st.e));
    steps.forEach((st,i)=>{st.pts=(i?steps[i-1].pts:start)+st.add;});
    const history=asOf?all.filter(st=>st.end<=asOf):[];
    for(let i=history.length-1;i>=0;i--) history[i].pts=i===history.length-1?start:history[i+1].pts-history[i+1].add;
    const now=steps.filter(st=>st.end<=todayStr).pop()?.pts??start;
    const booked=steps.length?steps[steps.length-1].pts:start;
    const hit=steps.find(st=>st.pts>=CA_GOAL);
    const rebook=hit?(events||[]).filter(e=>(rcl(e)||celeb(e))&&e.date>todayStr&&cruiseFinalPayment(e)?.date>hit.end):[];
    return {id:doc.id,name:(t?.name||doc.confirmation||"").split(" ")[0],start,asOf,now,booked,hit,steps,history,rebook};
  });
}
