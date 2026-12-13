// ── CRUISE CALENDAR ─────────────────────────────────────────────────────────
// A year-by-year view of every upcoming cruise, computed fresh from
// data.events on each render -- there's no separate "generate" step or
// cached snapshot, so it's always exactly as current as the cruise events
// themselves. Reachable from the ⋯ More menu next to Cash Flow.
export const CC_MONTH_NAMES=["January","February","March","April","May","June","July","August","September","October","November","December"];
export const CC_DOW=["S","M","T","W","T","F","S"];
export function ccParseDate(s){ const [y,m,d]=s.split("-").map(Number); return new Date(y,m-1,d); }
export function ccSameDay(a,b){ return a.getFullYear()===b.getFullYear()&&a.getMonth()===b.getMonth()&&a.getDate()===b.getDate(); }
// Short place name for tight cruise rows: city plus a 3-letter country code
// ("Vancouver, British Columbia, Canada" → "Vancouver, CAN"), US ports as
// city plus state ("Miami, Florida, USA" → "Miami, FL"). Display only — the
// stored city is untouched; an unknown country is left as typed.
export const CC_COUNTRY_CODES={japan:"JPN",canada:"CAN",australia:"AUS",argentina:"ARG",china:"CHN","hong kong":"HKG",india:"IND",italy:"ITA",chile:"CHL",indonesia:"IDN",
  england:"GBR","united kingdom":"GBR",uk:"GBR",scotland:"GBR",spain:"ESP",france:"FRA",greece:"GRC",turkey:"TUR",türkiye:"TUR",croatia:"HRV",denmark:"DNK",norway:"NOR",
  sweden:"SWE",finland:"FIN",netherlands:"NLD",germany:"DEU",portugal:"PRT",mexico:"MEX",brazil:"BRA",peru:"PER",ecuador:"ECU",colombia:"COL",panama:"PAN",
  "new zealand":"NZL",singapore:"SGP",malaysia:"MYS",thailand:"THA",vietnam:"VNM",philippines:"PHL",taiwan:"TWN","south korea":"KOR",korea:"KOR",
  "united arab emirates":"UAE",uae:"UAE",egypt:"EGY",israel:"ISR","south africa":"ZAF",namibia:"NAM",iceland:"ISL",ireland:"IRL",malta:"MLT",
  monaco:"MCO",montenegro:"MNE",cyprus:"CYP",bahamas:"BHS",bermuda:"BMU","puerto rico":"PR",fiji:"FJI","french polynesia":"PYF",tahiti:"PYF"};
export const CC_US_STATES={alabama:"AL",alaska:"AK",arizona:"AZ",california:"CA",connecticut:"CT",delaware:"DE",florida:"FL",georgia:"GA",hawaii:"HI",
  louisiana:"LA",maine:"ME",maryland:"MD",massachusetts:"MA","new jersey":"NJ","new york":"NY","north carolina":"NC","south carolina":"SC",
  oregon:"OR",pennsylvania:"PA",texas:"TX",virginia:"VA",washington:"WA"};
export function ccShortPlace(place){
  if(!place) return place;
  const parts=place.split(",").map(p=>p.trim()).filter(Boolean);
  if(parts.length<2) return place;
  const city=parts[0];
  const bare=p=>p.replace(/\s*\(.*?\)/g,"").trim().toLowerCase();
  let last=bare(parts[parts.length-1]);
  if(/^(usa|us|u\.s\.a?\.?|united states)$/.test(last)){
    if(parts.length<3) return city;
    last=bare(parts[parts.length-2]);
  }
  if(CC_US_STATES[last]) return `${city}, ${CC_US_STATES[last]}`;
  if(/^[a-z]{2}$/.test(last)&&Object.values(CC_US_STATES).includes(last.toUpperCase())) return `${city}, ${last.toUpperCase()}`;
  if(last===city.toLowerCase()) return city;
  return CC_COUNTRY_CODES[last]?`${city}, ${CC_COUNTRY_CODES[last]}`:`${city}, ${parts[parts.length-1]}`;
}
export function ccFmtShort(s){ const d=ccParseDate(s); return `${CC_MONTH_NAMES[d.getMonth()].slice(0,3)} ${d.getDate()}`; }
export function ccNights(c){ return Math.round((ccParseDate(c.end)-ccParseDate(c.start))/86400000); }

// Splits one cruise into its full run of week/month-bounded segments, then
// decides which segment carries what text across the WHOLE sailing at
// once: earliest wide-enough segment gets the departure port, latest gets
// the arrival port, one segment in between (if any has room) gets the ship
// name alone -- a departure/arrival segment also carries the ship name as
// a second line whenever it has room for both.
export function ccComputeSegments(c){
  const segs=[];
  let cur=ccParseDate(c.start);
  const end=ccParseDate(c.end);
  while(cur<=end){
    const weekCap=new Date(cur); weekCap.setDate(cur.getDate()+(6-cur.getDay()));
    const monthCap=new Date(cur.getFullYear(),cur.getMonth()+1,0);
    const segEnd=new Date(Math.min(end.getTime(),weekCap.getTime(),monthCap.getTime()));
    segs.push({start:new Date(cur),end:segEnd,span:Math.round((segEnd-cur)/86400000)+1,label:null});
    cur=new Date(segEnd); cur.setDate(cur.getDate()+1);
  }
  const eligible=segs.filter(s=>s.span>=3);
  if(eligible.length===1) eligible[0].label="ship";
  else if(eligible.length>=2){
    eligible[0].label="from";
    eligible[eligible.length-1].label="to";
    const between=eligible.slice(1,-1);
    if(between.length>0) between[0].label="ship";
  }
  return segs;
}
export function ccSegmentAt(segs,date){ return segs.find(s=>date>=s.start&&date<=s.end); }
