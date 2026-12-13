import { addDays } from "../tenants";
import { fmt } from "./format";

// ─── WATCH LIST ───────────────────────────────────────────────────────────────
// Every movie/show event in one place -- theater tickets and the "add a
// reminder for the show" emails (personal-ai-agent) alike. Grouped into
// coming up (by month), no date yet, and watched/past.
// A show's rollout: premiere `date`, then one episode per week/day after the
// premiere-day batch. finaleDate wins when given; otherwise it's computed.
export function showSchedule(e,todayStr){
  const n=Number(e.episodes)||0, pe=Math.min(Number(e.premiereEpisodes)||1,n||1), cad=e.releaseCadence;
  if(!e.date||(!n&&!e.finaleDate&&!cad)) return null;
  if(Array.isArray(e.dropSchedule)&&e.dropSchedule.length){
    const ds=e.dropSchedule.filter(d=>d?.date).sort((a,b)=>a.date.localeCompare(b.date));
    const finale=e.finaleDate||ds[ds.length-1].date;
    const out=ds.filter(d=>d.date<=todayStr).reduce((t,d)=>t+Math.max(1,Number(d.episodes)||1),0);
    const total=n||ds.reduce((t,d)=>t+Math.max(1,Number(d.episodes)||1),0);
    const label=[`${new Date(ds[0].date+"T12:00:00").toLocaleDateString("en-US",{weekday:"long"})}s weekly`,
      out&&out<total?`ep ${out} of ${total} out`:`${total} eps`, finale!==e.date?`finale ${fmt(finale)}`:null].filter(Boolean).join(" · ");
    return {finale,label,airing:e.date<=todayStr&&finale>=todayStr};
  }
  const step=cad==="daily"?1:cad==="weekly"?7:0;
  const finale=e.finaleDate||(cad==="all"?e.date:n&&step?addDays(e.date,(n-pe)*step):null);
  const day=new Date(e.date+"T12:00:00").toLocaleDateString("en-US",{weekday:"long"});
  const since=Math.floor((new Date(todayStr+"T12:00:00")-new Date(e.date+"T12:00:00"))/864e5);
  const out=since<0?0:cad==="all"?n:step?Math.min(n||Infinity,pe+Math.floor(since/step)):null;
  const label=[cad==="weekly"?`${day}s weekly`:cad==="daily"?"daily":cad==="all"?"all at once":null,
    n?(out&&out<n?`ep ${out} of ${n} out`:`${n} eps`):null,
    finale&&finale!==e.date?`finale ${fmt(finale)}`:null].filter(Boolean).join(" · ");
  return {finale,label,airing:since>=0&&finale&&finale>=todayStr};
}

// "Black Panther III'" == "Black Panther 3", "x men" == "X-Men".
export const ROMAN={ii:"2",iii:"3",iv:"4",v:"5",vi:"6",vii:"7",viii:"8",ix:"9"};
export function titleKey(t){
  return String(t||"").toLowerCase().replace(/['’]/g,"").split(/[^a-z0-9]+/).filter(Boolean)
    .map((w,i,a)=>i===a.length-1&&ROMAN[w]&&a.length>1?ROMAN[w]:w).join("");
}

// "Slow Horses. season 9" -> 9; "Foundation S4" -> 4; no season -> null.
export function seasonOf(t){
  const m=String(t||"").match(/\b(?:season|series|s)\s*(\d+)\b/i);
  return m?Number(m[1]):null;
}
// The show's name without its season, for grouping seasons together.
export const showName=t=>String(t||"").replace(/[\s.,:–-]*\b(?:season|series|s)\s*\d+\b.*$/i,"").trim();

// A TV show rather than a theater movie: it has a release schedule.
export function isShow(e){ return !!(e.episodes||e.releaseCadence||e.finaleDate); }

// The lookup sometimes names the premiere only in its summary ("Season 2
// premieres January 14, 2027 on Netflix") and leaves premiereDate empty --
// take the first full date written there.
// "No premiere date announced" / "no confirmed date" in a lookup's summary.
const UNANNOUNCED=/\b(no|not|un)\s?(official )?(premiere |release )?(date )?(yet )?(been )?(announced|confirmed|dated)\b/i;
const MONTHS=["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
export function withSummaryDate(info){
  // A summary saying no date is announced only names other dates (the UK
  // airing, a past season) -- The War Between the Land and the Sea took
  // BBC One's Dec 7, 2025 as its Disney+ premiere.
  if(!info||info.premiereDate||!info.summary||UNANNOUNCED.test(info.summary)) return info;
  const s=info.summary, iso=s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  const md=s.match(/\b([A-Z][a-z]{2,8})\.? (\d{1,2}),? (\d{4})\b/), dm=s.match(/\b(\d{1,2}) ([A-Z][a-z]{2,8}),? (\d{4})\b/);
  const [mon,day,yr]=md?[md[1],md[2],md[3]]:dm?[dm[2],dm[1],dm[3]]:[];
  const m=mon&&MONTHS.indexOf(mon.slice(0,3).toLowerCase());
  const d=iso?iso[0]:m>=0?`${yr}-${String(m+1).padStart(2,"0")}-${day.padStart(2,"0")}`:null;
  return d?{...info,premiereDate:d}:info;
}

// /ai/show-info's answer merged onto a show event: the schedule fields take
// the looked-up values, anything the user typed elsewhere is kept.
export function applyShowInfo(e,info,replace=false){
  // A tap on 🔍 is a fresh answer (e.g. title changed to "Season 4"): its
  // schedule replaces the old season's outright instead of filling blanks.
  if(replace) return {...e,
    movieTitle:info.title&&info.season&&!/season/i.test(info.title)?`${info.title} Season ${info.season}`:info.title||e.movieTitle,
    date:info.premiereDate||"",
    venueName:info.service||e.venueName||null,
    callTime:info.releaseTime||null,
    episodes:info.episodes??null, premiereEpisodes:info.premiereEpisodes??null,
    releaseCadence:info.releaseCadence||null, finaleDate:info.finaleDate||null,
    dropSchedule:Array.isArray(info.dropSchedule)&&info.dropSchedule.length?info.dropSchedule:null,
    notes:info.summary||e.notes||null,
  };
  // A season you named stays named: the lookup may answer with the bare
  // show title, which would fold "Slow Horses season 8" into "Slow Horses".
  // A lookup that says no date is announced clears a guessed one (Pluribus
  // Season 2 came in as Nov 1 and showed "out now").
  const unannounced=!info.premiereDate&&UNANNOUNCED.test(info.summary||"");
  return {...e,
    movieTitle:seasonOf(e.movieTitle)!=null?e.movieTitle:info.title||e.movieTitle,
    date:info.premiereDate||(unannounced?"":e.date),
    venueName:e.venueName||info.service||null,
    callTime:e.callTime||info.releaseTime||null,
    episodes:info.episodes??e.episodes??null,
    premiereEpisodes:info.premiereEpisodes??e.premiereEpisodes??null,
    releaseCadence:info.releaseCadence||e.releaseCadence||null,
    finaleDate:info.finaleDate||e.finaleDate||null,
    dropSchedule:Array.isArray(info.dropSchedule)&&info.dropSchedule.length?info.dropSchedule:e.dropSchedule||null,
    notes:e.notes||info.summary||null,
  };
}

// Each drop after the premiere (the premiere is the event itself):
// [{date, ep, finale}]. Weekly/daily only; with no episode count, runs
// to finaleDate.
export function episodeDrops(e){
  // Irregular schedule (2 eps a week, then 1): the explicit per-date list.
  // Its first entry is the premiere, which has its own line.
  if(Array.isArray(e.dropSchedule)&&e.dropSchedule.length){
    let ep=0;
    const out=e.dropSchedule.filter(d=>d?.date).sort((a,b)=>a.date.localeCompare(b.date)).map(d=>{
      const k=Math.max(1,Number(d.episodes)||1), from=ep+1; ep+=k;
      return {date:d.date,ep:k>1?`${from}–${ep}`:String(from)};
    }).slice(1);
    if(out.length) out[out.length-1].finale=true;
    return out;
  }
  const step=e.releaseCadence==="daily"?1:e.releaseCadence==="weekly"?7:0;
  if(!e.date||!step) return [];
  const n=Number(e.episodes)||0, pe=Math.min(Number(e.premiereEpisodes)||1,n||1);
  const out=[];
  for(let k=1;k<=(n?n-pe:400);k++){
    const date=addDays(e.date,k*step);
    if(e.finaleDate&&date>e.finaleDate) break;
    if(!n&&!e.finaleDate) break;
    out.push({date,ep:pe+k});
  }
  if(out.length) out[out.length-1].finale=true;
  return out;
}

// Just the Eastern time out of "6:00 PM PT / 9:00 PM ET"; anything else as-is.
// A Pacific-only time is shifted +3h.
export const etTime=t=>{
  const parts=String(t||"").split("/").map(x=>x.trim());
  const et=parts.find(x=>/\bE[SD]?T\b/.test(x)); if(et) return et;
  const m=parts[0].match(/^(\d{1,2}):(\d{2})\s*(AM|PM)\s*P[SD]?T$/i); if(!m) return t;
  const h24=(Number(m[1])%12+(m[3].toUpperCase()==="PM"?12:0)+3)%24;
  return `${h24%12||12}:${m[2]} ${h24<12?"AM":"PM"} ET`;
};
