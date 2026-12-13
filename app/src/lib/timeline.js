import { findGaps, findTrips } from "../connections";
import { episodeDrops } from "./shows";
import { tripNeedsCover, tripCoverage, isEventLive, flightArrivalDays } from "./travel";

// What the Timeline shows. Draft cruises stay off unless their plan's "Show
// on Timeline" switch is on (Cruise Calendar -> plan card). Shows/streaming
// movies follow the Watch List's "On Timeline" switches; a theater movie
// (has an address) is a real outing and always shows. Any other draft (an
// alternative day plan: Boston or Providence?) shows, badged DRAFT, so the
// options sit side by side until one is picked. Birthdays: travelers (only
// birthdayIds' when given), and Person notes with one.
export function timelineInputs(data, shownPlans=[], mediaOnTimeline=true, birthdayIds=null) {
  const events=data.events.filter(e=>!e.draft||shownPlans.includes(e.draftPlan))
    .filter(e=>e.type!=="movie"||e.venueAddress||(mediaOnTimeline&&!e.hideFromTimeline));
  const people=[...(data.travelers||[]).filter(t=>!birthdayIds||birthdayIds.includes(t.id)).map(t=>({name:t.name,dob:t.dob,traveler:t})),
    ...(birthdayIds?[]:data.events.filter(e=>e.type==="note"&&e.kind==="person"&&e.fields?.birthday).map(n=>({name:n.title,dob:n.fields.birthday,note:n})))];
  return {events,people};
}

// ─── BUILD TIMELINE ───────────────────────────────────────────────────────────
export function buildTimeline(events, todayStr, mode, coverTargets={med:50000,evac:1000000}, people=[]) {
  const oneDayAgo = new Date(todayStr);
  oneDayAgo.setDate(oneDayAgo.getDate() - 1);
  const oneDayAgoStr = oneDayAgo.toISOString().slice(0, 10);
  const byDate = {};
  const addToDate = (dateStr, item) => { const k=dateStr||"No date"; if(!byDate[k])byDate[k]=[]; byDate[k].push(item); };

  events.forEach(e => {
    // Utility accounts are a standing record (no date, own dedicated tab),
    // not a dated event -- without this they fell into the dateless-event
    // catch-all just below and showed up as a bare, mostly-blank "No date
    // set" timeline card (utility_account has no venueName, so the card
    // rendered with no title at all).
    if(e.type==="utility_account"||e.type==="loyalty_account") return;
    // Same reasoning for membership cards -- a Hertz or AAA number has no
    // date, so it just piled into the same "No date set" bucket as any
    // other undated document. Wallet's Membership view is the intended
    // home. Deliberately scoped to just this docType, NOT the wider
    // isMembershipWalletItem check used elsewhere -- a "policy" with
    // policyCategory Membership/Subscription (e.g. a renewing
    // subscription) can have a real coverageEnd date, and should keep
    // showing as a normal expiry reminder like any other policy.
    if(e.type==="document"&&e.docType==="Membership Card") return;
    // Same again for passports -- now that they're real Document records
    // (see syncPassportDocuments) instead of embedded-only, they'd
    // otherwise show up as dateless "No date set" Timeline cards for the
    // first time. Their home is the traveler popup's dedicated Passports
    // section, not the Timeline.
    if(e.type==="document"&&e.docType==="Passport") return;
    // Wishlist entries are an undated reference list (adventures to maybe
    // do someday, not scheduled plans) -- same dateless-catch-all problem
    // as Passports/Membership Cards above. Their home is the dedicated
    // Wishlist tab.
    if(e.type==="wishlist") return;
    // Notes live in the Notes tab; a reminder from one is its own task.
    if(e.type==="note") return;
    // A show with no premiere date yet (e.g. "Season 2, likely 2027") waits
    // on the Watch List's "No date yet" list until one's announced.
    if(e.type==="movie"&&!e.date) return;
    // Cruise itinerary day children are hidden from the timeline by default —
    // only shown if the parent cruise has showItineraryDays turned on.
    if(e.type==="port_call"){
      const parent=events.find(p=>p.id===e.parentEventId);
      if(!parent?.showItineraryDays) return;
    }
    // Streaming premiere/release: the same one-line style as its episode
    // drops, not a full card (a theater ticket keeps the card).
    if(e.type==="movie"&&!e.venueAddress){
      if(mode==="present"?e.date>=oneDayAgoStr:e.date<oneDayAgoStr) addToDate(e.date,{kind:"episode",drop:{date:e.date,ep:"p",premiere:true},event:e});
      return;
    }
    if(!e.date && mode==="present") { addToDate(e.date, {kind:"event",event:e}); return; }
    if(!e.date) return;
    const live = isEventLive(e, todayStr);
    if(mode==="present") {
      if(e.date >= oneDayAgoStr) {
        addToDate(e.date, {kind:"event",event:e});
      } else if(live) {
        // Hotel/car/cruise with future end date — show at original date
        if(e.type!=="policy" && e.type!=="document") {
          addToDate(e.date, {kind:"event",event:e});
        }
        // Policies/documents: shown via expiry card OR wallet card (handled below)
      }
    }
    if(mode==="history" && e.date < oneDayAgoStr && !live) addToDate(e.date, {kind:"event",event:e});
  });

  // Hotel/rental checkouts + cruise debarkation
  events.filter(e=>(e.type==="hotel"||e.type==="short_term_rental")&&e.checkOutDate).forEach(e=>{
    if(mode==="present"&&e.checkOutDate>=oneDayAgoStr) addToDate(e.checkOutDate,{kind:"checkout",event:e});
    if(mode==="history"&&e.checkOutDate<oneDayAgoStr) addToDate(e.checkOutDate,{kind:"checkout",event:e});
  });
  events.filter(e=>e.type==="cruise"&&e.returnDate).forEach(e=>{
    if(mode==="present"&&e.returnDate>=oneDayAgoStr) addToDate(e.returnDate,{kind:"debark",event:e});
    if(mode==="history"&&e.returnDate<oneDayAgoStr) addToDate(e.returnDate,{kind:"debark",event:e});
  });
  // A flight that lands on a later calendar day (overnight / long-haul) gets
  // an arrival card on that day too, so the destination day isn't empty.
  events.filter(e=>flightArrivalDays(e)>0).forEach(e=>{
    if(mode==="present"&&e.returnDate>=oneDayAgoStr) addToDate(e.returnDate,{kind:"arrive",event:e});
    if(mode==="history"&&e.returnDate<oneDayAgoStr) addToDate(e.returnDate,{kind:"arrive",event:e});
  });
  // Same-day drop-off (an Uber/taxi ride) -- the main card already shows
  // pickup → drop-off, so no second "Return" card for the same trip.
  events.filter(e=>e.type==="car_rental"&&e.returnDate&&e.returnDate!==e.date).forEach(e=>{
    if(mode==="present"&&e.returnDate>=oneDayAgoStr) addToDate(e.returnDate,{kind:"return",event:e});
    if(mode==="history"&&e.returnDate<oneDayAgoStr) addToDate(e.returnDate,{kind:"return",event:e});
  });

  // Expiry cards — only for docs/policies expiring within 90 days
  // Policies with no expiry or far-future expiry surface via traveler popup wallet instead
  if(mode==="present") {
    events.filter(e=>(e.type==="document"||e.type==="policy")).forEach(event=>{
      const exp=event.checkOutDate||event.coverageEnd;
      if(!exp) return; // no expiry — lives in wallet only
      const daysLeft=Math.floor((new Date(exp)-new Date())/86400000);
      if(daysLeft>=0 && daysLeft<=365) addToDate(exp,{kind:"expiry",event}); // only if within a year
    });
  }

  // One medical/evacuation cover line per upcoming trip that needs it --
  // only when something's off; a fully covered trip just shows the shield.
  if(mode==="present") {
    findTrips(events.filter(e=>!e.draft)).filter(t=>t.end>=todayStr&&tripNeedsCover(t)&&tripCoverage(t,events,coverTargets).status!=="ok")
      .forEach(trip=>addToDate(trip.start,{kind:"coverage",trip}));
  }

  // Return leg of a same-day round trip, at its own time.
  events.filter(e=>e.roundTrip&&e.returnDepartureTime&&e.date&&["train","bus","ferry"].includes(e.type)).forEach(e=>{
    if(mode==="present"?e.date>=oneDayAgoStr:e.date<oneDayAgoStr) addToDate(e.date,{kind:"returnLeg",event:e});
  });

  // New-episode lines for shows being watched (computed, see episodeDrops).
  if(mode==="present") {
    events.filter(e=>e.type==="movie"&&!e.watched).forEach(event=>
      [...episodeDrops(event),...(event.watchDate?[{date:event.watchDate,ep:"w",watch:true}]:[])]
        .filter(d=>d.date>=todayStr).forEach(drop=>addToDate(drop.date,{kind:"episode",drop,event})));
  }

  // Gap cards: the transfer between two bookings (connections.js). Up to
  // ~4 months out -- a cruise a year away doesn't need its taxi planned yet.
  if(mode==="present") {
    const until=new Date(todayStr); until.setDate(until.getDate()+120);
    // Draft alternatives (Boston or Providence?) are options, not plans --
    // they don't get "how do I get there" transfer prompts.
    findGaps(events.filter(e=>!e.draft),oneDayAgoStr,until.toISOString().slice(0,10)).forEach(gap=>addToDate(gap.date,{kind:"gap",gap}));
  }

  // Birthdays (travelers, Person notes): the day itself, and a heads-up a
  // week before so one doesn't slip by. Feb 29 falls on Feb 28 off leap years.
  if(mode==="present") {
    const y=+todayStr.slice(0,4);
    people.filter(p=>/^\d{4}-\d{2}-\d{2}$/.test(p.dob||"")).forEach(person=>{
      const md=person.dob.slice(5);
      const on=yr=>md==="02-29"&&!(yr%4===0&&(yr%100!==0||yr%400===0))?`${yr}-02-28`:`${yr}-${md}`;
      const yr=on(y)>=oneDayAgoStr?y:y+1, date=on(yr);
      const born=+person.dob.slice(0,4), age=born>1900&&born<yr?yr-born:null;
      addToDate(date,{kind:"birthday",person,age,date});
      const ahead=new Date(date+"T12:00:00"); ahead.setDate(ahead.getDate()-7);
      const as=ahead.toISOString().slice(0,10);
      if(as>=todayStr) addToDate(as,{kind:"birthday",person,age,date,ahead:true});
    });
  }

  // Action cards
  if(mode==="present") {
    events.forEach(event=>{
      if(!event.date && !(event.checkOutDate||event.coverageEnd)) return;
      const expiryDate = event.checkOutDate||event.coverageEnd;
      const issueDate = event.date;
      const isDocOrPolicy = event.type==="document"||event.type==="policy";
      (event.actions||[]).forEach(action=>{
        // anchorTo: "expiry" | "event" — default expiry for docs/policies, event for others
        const anchor = action.anchorTo || (isDocOrPolicy && expiryDate ? "expiry" : "event");
        const anchorDate = anchor==="expiry" ? (expiryDate||issueDate) : issueDate;
        if(!anchorDate) return;
        const ed=new Date(anchorDate+"T12:00:00");
        const td=new Date(ed); td.setDate(td.getDate()+(action.daysBefore||0));
        const ts=td.toISOString().slice(0,10);
        if(ts>=oneDayAgoStr) addToDate(ts,{kind:"action",action,event});
      });
    });
  }

  const getTime=item=>{
    if(item.kind==="action"||item.kind==="expiry") return"99:99";
    if(item.kind==="gap") return item.gap.sortTime.replace("~","");
    if(item.kind==="coverage") return "00:00";
    if(item.kind==="episode") return "23:00";
    if(item.kind==="birthday") return "00:00";
    // Unknown checkout time defaults earlier than any real transport time
    // (not "11:00") so it doesn't get sorted after a same-day train/flight/
    // etc. that happens to depart before the standard-hotel-policy guess --
    // in the real world you check out before catching that ride, even if
    // we don't know the exact checkout time.
    if(item.kind==="checkout") return item.event.checkOutTime||"00:01";
    if(item.kind==="debark") return item.event.debarkTime||"07:00";
    if(item.kind==="return") return item.event.dropOffTime||"12:00";
    if(item.kind==="arrive") return item.event.arrivalTime||"12:00";
    if(item.kind==="returnLeg") return item.event.returnDepartureTime;
    const e=item.event;
    // "10:30 PM", "17:00", and a bare "10 AM"/"5pm" (typed without minutes).
    const toHHMM=(t,fallback)=>{const m=(t||"").match(/(\d{1,2})(?::(\d{2}))?\s*([AaPp])\.?[Mm]?\b|(\d{1,2}):(\d{2})/);if(!m)return fallback;let h=parseInt(m[1]??m[4]),mn=parseInt(m[2]??m[5]??"0");const ap=(m[3]||"").toUpperCase();if(ap==="P"&&h!==12)h+=12;if(ap==="A"&&h===12)h=0;return`${h.toString().padStart(2,"0")}:${mn.toString().padStart(2,"0")}`;};
    if(e.type==="call"||e.type==="movie") return toHHMM(e.callTime,"99:00");
    // Cover starts with the day, before that day's flights.
    if(e.type==="policy") return "00:00";
    if(e.type==="port_call") return toHHMM(e.arrivalTime||e.departureTime,"12:00");
    if(e.type==="hotel"||e.type==="short_term_rental") return e.bagDropTime||e.checkInTime||"14:00";
    const raw=e.departureTime||e.boardingTime||e.pickupTime||"99:00";
    // Defensive: every other branch here compares plain "HH:MM" strings, so
    // a stray full ISO datetime (AI extraction occasionally emits one
    // despite the schema asking for HH:MM only) sorts wrong against them --
    // e.g. "2026-09-13T16:00:00" sorts AFTER "20:50" as a plain string.
    const isoMatch=raw.match(/T(\d{2}:\d{2})/);
    return isoMatch?isoMatch[1]:raw;
  };
  const sortedDates=Object.keys(byDate).filter(d=>d!=="No date").sort();
  if(byDate["No date"]&&mode==="present") sortedDates.unshift("No date");
  // Same time: something ending (car drop-off, checkout, debark, landing)
  // goes before something starting -- a 16:00 return, the ride from it,
  // then a 16:00 check-in.
  const ENDING_KINDS=["return","checkout","debark","arrive"];
  const endsFirst=item=>ENDING_KINDS.includes(item.kind)?0:item.kind==="gap"?1:2;
  // A check-in can't come before that day's landing: the 15:00 check-in on
  // the day a 16:55 flight lands happens after it (and the ride from the
  // airport), whatever time the hotel opens its doors.
  const STAY=["hotel","short_term_rental"], RIDES=["flight","train","ferry","bus"];
  const landing=(item,d)=>item.kind==="arrive"||item.kind==="debark"?getTime(item)
    :item.kind==="event"&&RIDES.includes(item.event.type)&&/^\d{2}:\d{2}$/.test(item.event.arrivalTime||"")&&(!item.event.returnDate||item.event.returnDate===d)?item.event.arrivalTime:null;
  Object.keys(byDate).forEach(d=>{
    const landed=byDate[d].map(i=>landing(i,d)).filter(Boolean).sort().pop();
    const at=item=>{const t=getTime(item);return landed&&item.kind==="event"&&STAY.includes(item.event.type)&&t<landed?`${landed}~~`:t;};
    byDate[d].sort((a,b)=>at(a).localeCompare(at(b))||endsFirst(a)-endsFirst(b));
  });
  return{byDate,sortedDates};
}
