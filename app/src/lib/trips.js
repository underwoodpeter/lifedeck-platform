import { ICONS } from "./theme";
import { US_STATE_ABBR } from "./travel";

// Page views rolled up per adventure (index + every day page), each row
// tappable to show which of its pages were read -- the flat top-N list
// only ever surfaced adventure index pages, since a day page's few
// visits each never made the cutoff.
// Systems: Bedrock (Claude) spend this month, from Cost Explorer. The
// backend refreshes it every Sunday; this just shows the latest snapshot.
// ─── METRICS TAB ──────────────────────────────────────────────────────────────
// The journey at a glance, worked out in the browser from events already
// loaded -- no API of its own. Each tile opens the events behind its number.
export const TRIP_TYPES=new Set(["flight","hotel","cruise","train","car_rental","short_term_rental","bus","ferry"]);
export const STAY_TYPES=new Set(["hotel","cruise","short_term_rental"]);
export function metricsCost(e){
  const s=String(e.cost||"");
  if(/point|pts|miles/i.test(s)) return 0;
  const m=s.replace(/,/g,"").match(/\d+(\.\d+)?/);
  return m?Number(m[0]):0;
}
// Countries a US passport holder would name, for matching anywhere in a trip's
// free-text address/city; two-letter codes only count as an address's last part.
export const KNOWN_COUNTRIES=["Argentina","Antigua & Barbuda","Aruba","Australia","Austria","Bahamas","Barbados","Belgium","Belize","Bermuda","Brazil","British Virgin Islands","Cambodia","Canada","Chile","China","Colombia","Costa Rica","Croatia","Curaçao","Cyprus","Czech Republic","Denmark","Dominica","Dominican Republic","Ecuador","Egypt","Estonia","Fiji","Finland","France","French Polynesia","Germany","Greece","Grenada","Guatemala","Honduras","Hong Kong","Hungary","Iceland","India","Indonesia","Ireland","Israel","Italy","Jamaica","Japan","Jordan","Kenya","Latvia","Lithuania","Luxembourg","Malaysia","Malta","Mexico","Monaco","Montenegro","Morocco","Netherlands","New Caledonia","New Zealand","Norway","Oman","Panama","Peru","Philippines","Poland","Portugal","Puerto Rico","Qatar","Singapore","Slovakia","Slovenia","South Africa","South Korea","Spain","Sri Lanka","St. Kitts & Nevis","St. Lucia","St. Maarten","St. Vincent","Sweden","Switzerland","Taiwan","Tanzania","Thailand","Trinidad & Tobago","Turkey","Türkiye","Turks & Caicos","United Arab Emirates","United Kingdom","United States","Uruguay","Vanuatu","Vietnam"];
export const COUNTRY_ALIASES={"usa":"United States","us":"United States","u.s.":"United States","united states of america":"United States","uk":"United Kingdom","gb":"United Kingdom","england":"United Kingdom","scotland":"United Kingdom","wales":"United Kingdom","czechia":"Czech Republic","türkiye":"Turkey","uae":"United Arab Emirates","korea":"South Korea",
  "nz":"New Zealand","au":"Australia","dk":"Denmark","it":"Italy","sg":"Singapore","nl":"Netherlands","is":"Iceland","de":"Germany","fr":"France","es":"Spain","pt":"Portugal","ch":"Switzerland","jp":"Japan","ca":"Canada","mx":"Mexico","gr":"Greece","ie":"Ireland","at":"Austria","be":"Belgium","no":"Norway","se":"Sweden","cz":"Czech Republic","id":"Indonesia","my":"Malaysia","th":"Thailand","vn":"Vietnam","kr":"South Korea","hk":"Hong Kong",
  "british columbia":"Canada","ontario":"Canada","quebec":"Canada","nova scotia":"Canada","new brunswick":"Canada","alberta":"Canada","alaska":"United States","hawaii":"United States","florida":"United States"};
export const CA_PROVINCES=["BC","ON","QC","NS","NB","AB","PE","NL"];
export const COUNTRY_RE=new RegExp(`\\b(${[...KNOWN_COUNTRIES,"Scotland","England","Wales","Czechia","USA"].map(c=>c.replace(/[.&]/g,m=>"\\"+m)).join("|")})\\b`,"gi");
export const canonCountry=c=>{ const k=c.trim().toLowerCase(); return COUNTRY_ALIASES[k]||KNOWN_COUNTRIES.find(x=>x.toLowerCase()===k)||null; };
export function placeCountries(text){
  const out=new Set();
  if(!text) return out;
  (text.match(COUNTRY_RE)||[]).forEach(c=>{const k=canonCountry(c); if(k) out.add(k);});
  // "…, HI 96746, US" / "…, Copenhagen, DK" / "Springfield, IL 62701"
  const parts=text.split(",").map(x=>x.replace(/[\d-]+/g,"").trim()).filter(Boolean);
  const last=parts[parts.length-1]||"";
  if(/^[A-Z]{2}$/.test(last)&&COUNTRY_ALIASES[last.toLowerCase()]&&!US_STATE_ABBR.includes(last)) out.add(COUNTRY_ALIASES[last.toLowerCase()]);
  if(parts.slice(1).some(x=>US_STATE_ABBR.includes(x.split(" ")[0])&&x.length<=3)) out.add("United States");
  if(CA_PROVINCES.includes(text.trim().split(/[\s,]+/).pop())) out.add("Canada");   // "Victoria BC"
  parts.forEach(x=>{const k=COUNTRY_ALIASES[x.toLowerCase()]; if(k&&x.length>3) out.add(k);});   // "…, British Columbia"
  return out;
}
export function eventCountries(e){
  const out=new Set();
  if(e.type==="cruise"){
    (e.visaCountries||[]).forEach(c=>c&&out.add(canonCountry(c)||c.trim()));
    (e.itineraryPorts||[]).forEach(p=>{
      const parts=String(typeof p==="string"?p:(p?.port||p?.name||"")).split(",");
      const c=parts.length>1&&canonCountry(parts[parts.length-1]);
      if(c) out.add(c); else placeCountries(parts.join(",")).forEach(x=>out.add(x));
    });
  } else {
    [e.toCity,e.city,e.venueAddress].forEach(t=>placeCountries(t).forEach(c=>out.add(c)));
  }
  return [...out].filter(c=>c&&!/^at sea$/i.test(c));
}
export function metricsTitle(e){
  return [ICONS[e.type]||"•", e.ship||e.hotelName||e.venueName||[e.fromCity,e.toCity].filter(Boolean).join(" → ")||e.type].join(" ");
}
