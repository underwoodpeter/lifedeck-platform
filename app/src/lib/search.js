import { travelerName } from "./travel";

// ─── SEARCH ───────────────────────────────────────────────────────────────────
// Client-side query parsing — no network call, filters live as you type.
// Recognizes: a 4-digit year, a season name, an event-type word; anything left
// over is treated as a free-text keyword matched against venue/city/ship/notes/etc.
export const SEASON_MONTHS = { spring:[3,4,5], summer:[6,7,8], fall:[9,10,11], autumn:[9,10,11], winter:[12,1,2] };
export const SEARCH_TYPE_KEYWORDS = {
  flight:"flight", flights:"flight", flying:"flight", plane:"flight",
  hotel:"hotel", hotels:"hotel", stay:"hotel",
  airbnb:"short_term_rental", vrbo:"short_term_rental", condo:"short_term_rental",
  car:"car_rental", rental:"car_rental",
  train:"train",
  ferry:"ferry",
  cruise:"cruise", cruises:"cruise", ship:"cruise", sailing:"cruise",
  bus:"bus",
  call:"call", appt:"call", appointment:"call",
  movie:"movie", movies:"movie", cinema:"movie", theater:"movie", theatre:"movie",
  hike:"hike", hiking:"hike", trail:"hike",
  document:"document", doc:"document", passport:"document", visa:"document",
  policy:"policy", insurance:"policy",
};
// Filler words that shouldn't become required keywords — "cruise in fall 2027" should
// match on type+season+year alone, not additionally require "in" to appear in a note.
export const SEARCH_STOPWORDS = new Set(["a","an","the","in","on","at","to","for","of","and","or","with","my"]);
export function parseSearchQuery(query){
  const tokens=query.toLowerCase().split(/\s+/).filter(Boolean);
  let type=null, year=null, season=null;
  const keywords=[];
  for(const tok of tokens){
    const c=tok.replace(/[^a-z0-9]/g,"");
    if(!c || SEARCH_STOPWORDS.has(c)) continue;
    if(/^\d{4}$/.test(c) && +c>=1900 && +c<=2100){ year=+c; continue; }
    if(SEASON_MONTHS[c]){ season=c; continue; }
    if(SEARCH_TYPE_KEYWORDS[c]){ type=SEARCH_TYPE_KEYWORDS[c]; continue; }
    keywords.push(c);
  }
  return {type, year, season, keywords};
}
export function eventSearchBlob(e){
  return [e.venueName,e.venueAddress,e.fromCity,e.toCity,e.returnCity,e.ship,e.cruiseLine,
    e.operator,e.agency,e.airline,e.notes,e.docType,e.policyCategory,e.provider,e.category,
    e.withWhom,e.confirmation,e.bookingRef,e.trainNumber,e.flightNumber,e.rentalNumber,e.hostName,e.movieTitle,
    // notes: title, body, tags and kind fields
    e.title,e.body,...(e.tags||[]),...Object.values(e.fields||{}),
    // lab results (Lab Work outcomes) and Medicare EOB procedures
    ...(e.outcomes||[]).flatMap(o=>[o.label,o.evaluation]),
    ...(e.procedures||[]).flatMap(p=>[p.procedure,p.provider])]
    .filter(Boolean).join(" ").toLowerCase();
}
export function searchEvents(query, events){
  const {type,year,season,keywords}=parseSearchQuery(query||"");
  if(!type && !year && !season && keywords.length===0) return [];
  return (events||[]).filter(e=>{
    if(type && e.type!==type) return false;
    const dates=[e.date,e.checkOutDate,e.returnDate,e.coverageEnd].filter(Boolean);
    if(year && !dates.some(d=>d.slice(0,4)===String(year))) return false;
    if(season && !dates.some(d=>SEASON_MONTHS[season].includes(+d.slice(5,7)))) return false;
    if(keywords.length){
      const blob=eventSearchBlob(e);
      if(!keywords.every(k=>blob.includes(k))) return false;
    }
    return true;
  }).sort((a,b)=>(b.date||"").localeCompare(a.date||"")); // newest first, undated last
}
export function searchResultLabel(e, travelers){
  switch(e.type){
    case "flight": return `${e.fromCity||"?"} → ${e.toCity||"?"}${e.layoverCity?` via ${e.layoverCity}`:""}`;
    case "car_rental": return `Car · ${e.agency||"?"}`;
    case "train": return `Train · ${e.fromCity||"?"} → ${e.toCity||"?"}`;
    case "ferry": return `Ferry · ${e.fromCity||"?"} → ${e.toCity||"?"}`;
    case "cruise": return `Cruise · ${e.ship||e.cruiseLine||"?"}`;
    case "bus": return `Bus · ${e.fromCity||"?"} → ${e.toCity||"?"}`;
    case "hotel": return e.venueName||"Hotel";
    case "short_term_rental": return e.venueName||"Rental";
    case "call": return `${e.category||"Call"} · ${e.withWhom||"?"}`;
    case "movie": return e.movieTitle||"Movie";
    case "document": return `${e.docType||"Document"} · ${e.venueName||travelerName(travelers,e.travelerId)||""}`;
    case "policy": return `${e.policyCategory||"Policy"} · ${e.provider||"?"}`;
    case "hike": return e.venueName||"Hike";
    case "port_call": return e.venueName||"At Sea";
    case "note": return `📝 ${e.title||"Note"}`;
    default: return e.venueName||e.type;
  }
}
