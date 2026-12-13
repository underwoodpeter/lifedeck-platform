import { isRentIncome, activeTenantNames, deriveTenants, addDays, DEPOSIT_RETURN_DAYS } from "../tenants";
import { useState, useRef } from "react";
import { NUM_FONT, T, UTILITY_TYPE_LABELS, METER_COLOR_CAP, METER_COLORS } from "../lib/theme";
import { fmtMonthYear, uid, fmtMonShort } from "../lib/format";
import { groupBillsByPeriod, findYoyPeriod, CASH_GROUPS, cashGroupOf, resolveHeatingSeason, allHeatingSeasons, impliedMonthPeriod } from "../lib/cashflow";
import { UtilityIcon, Field } from "./shared";
import { uploadImage, extractUtilityBill } from "../api";
import { nextAutoPayDate, ruleFromBill } from "../autopay";

// A per-period chart is misleading for delivery-based utilities like oil --
// billing periods are wildly uneven lengths (18 days vs. 206 days), so a
// bar-per-period chart makes a whole idle summer look like one tiny bar
// next to a normal winter fill. Instead, spread each period's usage (or
// cost, for flat-fee services with no usageAmount) evenly across its days
// and bucket by calendar month, so the chart reads as an actual seasonal
// curve -- comparable across metered utilities of any billing cadence, not
// just oil.
function monthlyDailyAverages(bills){
  const eligible=bills.filter(b=>b.periodStart&&b.periodEnd);

  // Merge bills sharing both the same period AND the same meter
  // (accountNumber) -- the multi-partial-invoice case groupBillsByPeriod
  // exists for -- but deliberately NOT via groupBillsByPeriod itself,
  // whose key ignores accountNumber: two different meters' bills sharing
  // a period (completely normal -- both meters get billed on the same
  // cycle) would get summed into one figure there, losing the per-meter
  // split this function now needs to preserve for UtilityChart's stacked
  // bars. Bills with no accountNumber (the common case -- most accounts
  // have exactly one meter) key on "" and merge together as before.
  const localGroups=new Map();
  for(const b of eligible){
    const key=`${b.periodStart}_${b.periodEnd}_${b.accountNumber||""}`;
    let g=localGroups.get(key);
    if(!g){ g={periodStart:b.periodStart,periodEnd:b.periodEnd,accountNumber:b.accountNumber||"",totalAmount:null,usageAmount:null,usageUnit:null,meteredDollars:0}; localGroups.set(key,g); }
    if(b.totalAmount!=null) g.totalAmount=(g.totalAmount||0)+(Number(b.totalAmount)||0);
    if(b.usageAmount!=null) { g.usageAmount=(g.usageAmount||0)+b.usageAmount; if(b.totalAmount!=null) g.meteredDollars+=b.totalAmount; }
    if(!g.usageUnit&&b.usageUnit) g.usageUnit=b.usageUnit;
  }

  // month -> accountNumber ("" if this account has just one meter) -> {days,amount}
  const monthMap=new Map();
  for(const p of localGroups.values()){
    // Decided PER PERIOD, not once for the whole account -- an account
    // can mix real metered bills (AI-extracted gallons/kWh on recent
    // uploads) with dollar-only entries (e.g. a manual historical
    // backfill with no usage reading at all). Gating this on "does ANY
    // bill in the account have usage data" silently dropped every
    // dollar-only period once a single metered bill existed anywhere in
    // the account's history -- real case: 40 backfilled years-old oil
    // bills (dollars only, no gallons) vanished from the chart entirely
    // because 12 other, more recent bills had real gallon readings.
    const periodMetered=p.usageAmount!=null;
    const total=periodMetered?p.usageAmount:p.totalAmount;
    if(total==null) continue;
    const start=new Date(p.periodStart+"T12:00:00"), end=new Date(p.periodEnd+"T12:00:00");
    const totalDays=Math.round((end-start)/86400000);
    if(totalDays<=0) continue;

    // A billing period almost never lines up with calendar-month
    // boundaries (e.g. periodStart=Jul 1, periodEnd=Aug 3 -- 31 days in
    // July, 2 in August), and the statement itself is dated even later
    // still (after periodEnd). Splitting the bill proportionally across
    // both months' bars used to be technically precise but read as
    // wrong -- a bill that's almost entirely July showed up partly in
    // August. Tally days-per-month within the period instead, and put
    // the WHOLE bill's avg/day on whichever month has the majority of
    // those days -- a few out-of-bounds days from the adjacent month
    // riding along with it is expected and fine.
    const dayCountByMonth=new Map();
    const cur=new Date(start);
    while(cur<end){
      const key=cur.toISOString().slice(0,7);
      dayCountByMonth.set(key,(dayCountByMonth.get(key)||0)+1);
      cur.setDate(cur.getDate()+1);
    }
    let majorityMonth=null,majorityDays=0;
    for(const [key,days] of dayCountByMonth){
      if(days>majorityDays){ majorityDays=days; majorityMonth=key; }
    }
    if(!majorityMonth) continue;

    let monthEntry=monthMap.get(majorityMonth);
    if(!monthEntry){ monthEntry=new Map(); monthMap.set(majorityMonth,monthEntry); }
    // Track both quantities where available, not just whichever one
    // "metered" designates primary -- a metered bill commonly states
    // both a kWh reading AND its dollar cost, and price/kWh (see
    // UtilityChart) needs both together, not just one.
    const entry=monthEntry.get(p.accountNumber)||{days:0,amount:0,usage:0,dollars:0,meteredDollars:0,metered:false,usageUnit:null};
    entry.days+=totalDays; entry.amount+=total;
    if(periodMetered) entry.metered=true;
    // only bills that recorded usage, even when a usage-less bill shares the period
    if(periodMetered) entry.meteredDollars+=p.meteredDollars;
    if(p.usageAmount!=null) entry.usage+=p.usageAmount;
    if(p.totalAmount!=null) entry.dollars+=p.totalAmount;
    if(!entry.usageUnit&&p.usageUnit) entry.usageUnit=p.usageUnit;
    monthEntry.set(p.accountNumber,entry);
  }

  return [...monthMap.entries()]
    .map(([month,byMeter])=>{
      // Stable order (numeric/lexicographic by accountNumber), not
      // insertion order -- color assignment in UtilityChart depends on
      // every month agreeing on which meter is "first", same as the
      // dataviz rule that a series' color must never depend on render
      // order.
      // Day-averaging genuinely earns its keep for METERED usage (kWh/day
      // is a real, comparable rate regardless of billing-cycle length) --
      // but for a dollar-only bill it just turns a recognizable "$184.99
      // charge" into a confusing "$0.51/day" nobody's bill ever states.
      // Monthly bars show the real total for those; only the Yearly view
      // (see yearlyDailyAverages) is deliberately a day-rate, since that's
      // what makes annual-spike accounts comparable year over year.
      const segments=[...byMeter.entries()]
        .map(([accountNumber,{days,amount,usage,dollars,meteredDollars,metered,usageUnit}])=>({
          accountNumber,avgPerDay:metered?amount/days:amount,metered,usageUnit,
          usageAmount:usage>0?usage:null,dollarAmount:dollars>0?dollars:null,meteredDollars,
        }))
        .sort((a,b)=>a.accountNumber.localeCompare(b.accountNumber));
      return {month,segments,total:segments.reduce((s,x)=>s+x.avgPerDay,0),metered:segments.some(s=>s.metered)};
    })
    .sort((a,b)=>a.month.localeCompare(b.month));
}

// Same idea as monthlyDailyAverages, but for an account whose real
// charges are annual spikes rather than a monthly cadence (e.g.
// subscriptions billed once a year, each in a different month) --
// per-month bars there read as "$0.90 nothing / $7.97 spike", which
// doesn't show a trend. Bucketing by YEAR and dividing each year's total
// real payments by that year's day count gives a genuine "what am I
// paying per day, averaged over the whole year" figure that's
// comparable year to year -- e.g. does streaming's daily cost keep
// creeping up. Deliberately divides by the YEAR's length, not each
// bill's own (much shorter) period, unlike monthlyDailyAverages -- a
// once-a-year charge spread over its own ~30-day period would overstate
// the true daily rate by ~12x.
function yearlyDailyAverages(bills){
  const eligible=bills.filter(b=>b.periodStart&&b.periodEnd);

  const localGroups=new Map();
  for(const b of eligible){
    const key=`${b.periodStart}_${b.periodEnd}_${b.accountNumber||""}`;
    let g=localGroups.get(key);
    if(!g){ g={periodStart:b.periodStart,periodEnd:b.periodEnd,accountNumber:b.accountNumber||"",totalAmount:null,usageAmount:null,usageUnit:null,meteredDollars:0}; localGroups.set(key,g); }
    if(b.totalAmount!=null) g.totalAmount=(g.totalAmount||0)+(Number(b.totalAmount)||0);
    if(b.usageAmount!=null) { g.usageAmount=(g.usageAmount||0)+b.usageAmount; if(b.totalAmount!=null) g.meteredDollars+=b.totalAmount; }
    if(!g.usageUnit&&b.usageUnit) g.usageUnit=b.usageUnit;
  }

  // year -> accountNumber -> amount actually paid that landed in that year
  const yearMap=new Map();
  for(const p of localGroups.values()){
    // Per-period, same reasoning as monthlyDailyAverages -- see its
    // comment for the real case this fixes (40 dropped dollar-only bills).
    const periodMetered=p.usageAmount!=null;
    const total=periodMetered?p.usageAmount:p.totalAmount;
    if(total==null) continue;
    const start=new Date(p.periodStart+"T12:00:00"), end=new Date(p.periodEnd+"T12:00:00");
    if(end<=start) continue;

    // Majority-year the period's days fall in (mirrors monthlyDailyAverages'
    // majority-month logic, one level coarser) -- only matters for a bill
    // that straddles a year boundary (e.g. a period crossing Dec into
    // Jan); the whole payment counts toward whichever year has more of it.
    const dayCountByYear=new Map();
    const cur=new Date(start);
    while(cur<end){
      const key=String(cur.getFullYear());
      dayCountByYear.set(key,(dayCountByYear.get(key)||0)+1);
      cur.setDate(cur.getDate()+1);
    }
    let majorityYear=null,majorityDays=0;
    for(const [key,days] of dayCountByYear){
      if(days>majorityDays){ majorityDays=days; majorityYear=key; }
    }
    if(!majorityYear) continue;

    let yearEntry=yearMap.get(majorityYear);
    if(!yearEntry) yearMap.set(majorityYear,yearEntry=new Map());
    // Same reasoning as monthlyDailyAverages -- track both quantities,
    // not just whichever one "metered" designates primary, so price/kWh
    // has both to work with.
    const e=yearEntry.get(p.accountNumber)||{amount:0,usage:0,dollars:0,meteredDollars:0,metered:false,usageUnit:null};
    e.amount+=total;
    if(periodMetered) e.metered=true;
    // only bills that recorded usage, even when a usage-less bill shares the period
    if(periodMetered) e.meteredDollars+=p.meteredDollars;
    if(p.usageAmount!=null) e.usage+=p.usageAmount;
    if(p.totalAmount!=null) e.dollars+=p.totalAmount;
    if(!e.usageUnit&&p.usageUnit) e.usageUnit=p.usageUnit;
    yearEntry.set(p.accountNumber,e);
  }

  const isLeap=y=>(y%4===0&&y%100!==0)||y%400===0;
  return [...yearMap.entries()]
    .map(([year,byMeter])=>{
      const daysInYear=isLeap(Number(year))?366:365;
      const segments=[...byMeter.entries()]
        .map(([accountNumber,{amount,usage,dollars,meteredDollars,metered,usageUnit}])=>({
          // Same rule monthlyDailyAverages already applies -- day-averaging
          // only earns its keep for METERED usage; a dollar-only account
          // (rent, subscriptions) should show its real yearly total, same
          // as the Monthly view already does, not a divided-by-365 rate
          // nobody budgets in. Real case: $2,400/mo rent showed as
          // "$71.92" on the Yearly bar instead of the ~$28,700 actually
          // collected that year.
          accountNumber,avgPerDay:metered?amount/daysInYear:amount,metered,usageUnit,
          usageAmount:usage>0?usage:null,dollarAmount:dollars>0?dollars:null,meteredDollars,
        }))
        .sort((a,b)=>a.accountNumber.localeCompare(b.accountNumber));
      return {year,segments,total:segments.reduce((s,x)=>s+x.avgPerDay,0),metered:segments.some(s=>s.metered)};
    })
    .sort((a,b)=>a.year.localeCompare(b.year));
}

// Fills every calendar YEAR between the first real entry and the current
// year with a `missing:true` placeholder -- same reasoning as
// fillMonthGaps, one granularity coarser.
function fillYearGaps(yearlyAsc){
  if(yearlyAsc.length===0) return yearlyAsc;
  const byYear=new Map(yearlyAsc.map(y=>[y.year,y]));
  const first=Number(yearlyAsc[0].year);
  const last=Math.max(Number(yearlyAsc[yearlyAsc.length-1].year), new Date().getFullYear());
  const filled=[];
  for(let y=first;y<=last;y++){
    const key=String(y);
    filled.push(byYear.get(key)||{year:key,segments:[],total:0,missing:true});
  }
  return filled;
}

// Bills-based months are sparse -- a bill-less gap (common for oil, which
// fills sporadically rather than monthly, but possible for any account)
// just doesn't produce an entry. Left as-is, that collapses the x-axis:
// two bars that are actually 3 months apart render adjacent, so the
// visual spacing no longer means "time" at all -- confusing to read.
// Fills every calendar month between the first and last real entry with
// a `missing:true` placeholder so the axis stays true to elapsed time.
function fillMonthGaps(monthlyAsc){
  if(monthlyAsc.length===0) return monthlyAsc;
  const parseYM=s=>{const [y,m]=s.split("-").map(Number); return y*12+(m-1);};
  const toYM=n=>{const y=Math.floor(n/12), m=(n%12)+1; return `${y}-${String(m).padStart(2,"0")}`;};
  const byMonth=new Map(monthlyAsc.map(m=>[m.month,m]));
  const first=parseYM(monthlyAsc[0].month);
  // Extend through the CURRENT month, not just the last bill's majority
  // month -- otherwise a not-yet-arrived/not-yet-added current-month bill
  // makes the chart stop short instead of showing "no bill yet" for the
  // month that's actually in progress right now.
  const now=new Date();
  const last=Math.max(parseYM(monthlyAsc[monthlyAsc.length-1].month), now.getFullYear()*12+now.getMonth());
  const filled=[];
  for(let n=first;n<=last;n++){
    const key=toYM(n);
    filled.push(byMonth.get(key)||{month:key,segments:[],total:0,missing:true});
  }
  return filled;
}

// Which accountNumbers make the cut for their own color slot (top cap-1
// by total contribution across the whole range, not per-month, so
// membership doesn't flicker month to month) vs fold into "Other" -- null
// means every meter keeps its own slot (no folding needed). Shared by
// foldExcessMeters (the chart's monthly segments) and buildMeterColoring
// (a single bill's color dot) so both agree on identical membership.
function meterKeepSet(monthly,cap){
  const totals=new Map();
  monthly.forEach(m=>m.segments.forEach(s=>{
    totals.set(s.accountNumber,(totals.get(s.accountNumber)||0)+s.avgPerDay);
  }));
  if(totals.size<=cap) return null;
  const ranked=[...totals.entries()].sort((a,b)=>b[1]-a[1]).map(([acct])=>acct);
  return new Set(ranked.slice(0,cap-1));
}

// Beyond METER_COLOR_CAP distinct meters/segments, the palette's own rule
// is fold-to-"Other" rather than cycling a color back onto a second,
// unrelated meter (which would make two different things look like the
// same series).
function foldExcessMeters(monthly,cap){
  const keep=meterKeepSet(monthly,cap);
  if(!keep) return monthly;
  return monthly.map(m=>{
    if(m.missing) return m;
    const kept=[];
    let otherSum=0;
    m.segments.forEach(s=>{
      if(keep.has(s.accountNumber)) kept.push(s);
      else otherSum+=s.avgPerDay;
    });
    if(otherSum>0) kept.push({accountNumber:"Other",avgPerDay:otherSum});
    return {...m,segments:kept};
  });
}

// Single source of truth for accountNumber -> color, shared by
// UtilityChart's stacked bars and each BillRow's color dot -- built once
// per render from the same bills list so a bill's dot can never drift out
// of sync with the bar segment it actually contributes to.
function buildMeterColoring(bills,cap){
  const monthly=monthlyDailyAverages(bills);
  const keep=meterKeepSet(monthly,cap);
  const folded=foldExcessMeters(monthly,cap);
  const allMeters=[...new Set(folded.flatMap(m=>m.segments.map(s=>s.accountNumber)))]
    .sort((a,b)=>(a==="Other")-(b==="Other")||a.localeCompare(b));
  const resolveKey=acct=>(keep&&!keep.has(acct))?"Other":acct;
  const colorFor=acct=>{
    const idx=allMeters.indexOf(resolveKey(acct));
    return METER_COLORS[idx<0?0:idx%METER_COLORS.length];
  };
  return {allMeters,colorFor,resolveKey};
}

// Heating-season buckets (July–June, same rule as allHeatingSeasons) for a
// seasonal account's chart, oldest first like the other bucketers -- a
// winter's fills belong together, not split across two calendar years.
function seasonBuckets(bills){
  const map=new Map();
  for(const b of bills){
    const d=b.periodEnd||b.statementDate;
    if(!d) continue;
    const dt=new Date(d+"T12:00:00");
    const startYear=dt.getMonth()>=6?dt.getFullYear():dt.getFullYear()-1;
    let byMeter=map.get(startYear);
    if(!byMeter) map.set(startYear,byMeter=new Map());
    const acct=b.accountNumber||"";
    const seg=byMeter.get(acct)||{accountNumber:acct,avgPerDay:0,metered:false,usageUnit:null,usageAmount:null,dollarAmount:null,meteredDollars:0};
    if(b.totalAmount!=null){ seg.avgPerDay+=b.totalAmount; seg.dollarAmount=(seg.dollarAmount||0)+b.totalAmount; }
    if(b.usageAmount!=null){ seg.usageAmount=(seg.usageAmount||0)+b.usageAmount; if(b.totalAmount!=null) seg.meteredDollars+=b.totalAmount; }
    if(!seg.usageUnit&&b.usageUnit) seg.usageUnit=b.usageUnit;
    byMeter.set(acct,seg);
  }
  if(!map.size) return [];
  const years=[...map.keys()];
  const out=[];
  for(let y=Math.min(...years);y<=Math.max(...years);y++){
    const label=`${String(y).slice(2)}–${String(y+1).slice(2)}`;
    const byMeter=map.get(y);
    if(!byMeter){ out.push({key:`s${y}`,label,missing:true}); continue; }
    const segments=[...byMeter.values()].sort((a,b)=>a.accountNumber.localeCompare(b.accountNumber));
    out.push({key:`s${y}`,label,segments,total:segments.reduce((t,x)=>t+x.avgPerDay,0),metered:false});
  }
  return out;
}

function UtilityChart({bills,defaultYearly,seasonal}){
  // "Monthly" reads fine for an account with a real monthly cadence
  // (Eversource, Verizon) but is the wrong granularity for one whose real
  // charges are once-a-year spikes each landing in a different month
  // (real case: a 5-service Streaming account, monthly bars alternating
  // between ~$0.90 and a lone ~$8 spike) -- "Yearly" divides each year's
  // total real payments by that year's day count instead, showing a
  // trend (is the daily cost creeping up year over year) rather than a
  // spike calendar. Defaults to Monthly since that's still correct for
  // most accounts; the account itself doesn't know which reads better --
  // except a seasonal (oil) account, which DOES know: a handful of fills
  // a year spread across a multi-year history means Monthly's ~80+ bars
  // are almost all empty gap-fill placeholders with the real bars
  // scattered off the edge of the scrollable area (real case: 40 oil
  // bills spanning 2019-2026 read as "missing bills" because only a few
  // of ~84 monthly bars were real and most weren't on screen without
  // scrolling). Yearly still toggleable either way.
  // A seasonal (oil) account gets heating seasons instead of calendar years.
  const [granularity,setGranularity]=useState(seasonal?"season":defaultYearly?"year":"month");
  // Newest first (left edge) -- the underlying averaging functions stay
  // chronological (ascending), this just reverses for display. Color
  // assignment below is built separately from the unreversed, unfolded
  // bills so it's identical to whatever UtilityAccountDetail computed for
  // the bill-row dots, regardless of which granularity is showing.
  const rawBuckets=granularity==="season"
    ? foldExcessMeters(seasonBuckets(bills),METER_COLOR_CAP).reverse()
    : granularity==="year"
    ? foldExcessMeters(fillYearGaps(yearlyDailyAverages(bills)),METER_COLOR_CAP).reverse().map(b=>({...b,key:b.year,label:b.year}))
    : foldExcessMeters(fillMonthGaps(monthlyDailyAverages(bills)),METER_COLOR_CAP).reverse().map(b=>({...b,key:b.month,label:fmtMonShort(b.month)}));
  // An account whose older bills carry only dollars and newer ones also
  // carry usage (real case: heating oil, gallons only on 2024+ fills) would
  // otherwise put gallons/day bars next to dollar bars on one scale. When
  // the buckets mix the two, every bar is dollars; usage and $/unit stay
  // as the small lines under the bars that have them.
  const real=rawBuckets.filter(b=>!b.missing);
  const dollarMode=real.some(b=>b.metered)&&real.some(b=>!b.metered);
  const buckets=dollarMode
    ? rawBuckets.map(b=>{
        if(b.missing) return b;
        const segments=b.segments.map(s=>({...s,avgPerDay:s.dollarAmount||0}));
        return {...b,segments,total:segments.reduce((t,x)=>t+x.avgPerDay,0),metered:false};
      })
    : rawBuckets;
  const max=Math.max(1,...buckets.map(m=>m.total));
  // Whether to reserve the taller layout (kWh/price lines below each bar)
  // -- per-bucket now, not account-wide, so a pure-dollar year in a mixed
  // account doesn't carry the extra blank height a metered year needs.
  const anyMetered=buckets.some(b=>!b.missing&&b.segments.some(s=>s.usageAmount));

  // Fixed, global meter->color assignment across every month, not
  // recomputed per-bar -- otherwise a meter with a gap month could shift
  // color between bars. Also the exact same assignment BillRow's color
  // dots use (see buildMeterColoring) so chart and list never disagree.
  const {allMeters,colorFor}=buildMeterColoring(bills,METER_COLOR_CAP);
  const multiMeter=allMeters.length>1;

  return(
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
        {multiMeter?(
          <div style={{display:"flex",gap:12,paddingLeft:2,flexWrap:"wrap"}}>
            {allMeters.map((acct,i)=>(
              <div key={acct} style={{display:"flex",alignItems:"center",gap:5}}>
                <div style={{width:8,height:8,borderRadius:2,background:colorFor(acct)}}/>
                <span style={{fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>({String.fromCharCode(65+i)}) {acct||"(unlabeled meter)"}</span>
              </div>
            ))}
          </div>
        ):<div/>}
        <div style={{display:"flex",background:T.bgCardAlt,borderRadius:8,padding:2,flexShrink:0}}>
          {[["month","Monthly"],seasonal?["season","Seasons"]:["year","Yearly"]].map(([val,label])=>(
            <button key={val} onClick={()=>setGranularity(val)} style={{
              background:granularity===val?T.bgCard:"none",
              border:"none",borderRadius:6,padding:"4px 9px",cursor:"pointer",
              fontFamily:"'DM Mono',monospace",fontSize:10,fontWeight:granularity===val?700:400,
              color:granularity===val?T.text:T.textLight,
              boxShadow:granularity===val?"0 1px 3px rgba(15,39,68,.12)":"none",
            }}>{label}</button>
          ))}
        </div>
      </div>
      {/* height has ~20px of headroom above the tallest possible column
          (92px bar + value label + month label + gaps) on purpose --
          overflow-x:auto here forces the browser to also compute
          overflow-y as auto (CSS pairs the two axes; a lone axis can't
          stay "visible"), so any column taller than this box gets its top
          silently clipped instead of just overflowing visibly. Setting
          overflow-y:visible explicitly doesn't override that -- the
          computed-value transform applies to "visible" either way -- so
          the box just has to be tall enough that nothing ever reaches
          its edge. Taller for a metered account, which adds a kWh line
          and a $/kWh line below the date label that a dollar-only
          account never renders. */}
      <div style={{display:"flex",alignItems:"flex-end",gap:8,height:anyMetered?196:150,padding:"8px 2px 4px",overflowX:"auto"}}>
        {buckets.map(m=>{
          if(m.missing){
            // No bill's majority landed here -- a faint dashed outline at
            // floor height, distinct from a real (however small) value,
            // with no number above it (there's nothing to report, not a
            // zero) so it can't be misread as "spent $0 this period".
            return(
              <div key={m.key} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4,minWidth:30,flexShrink:0}}>
                <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>—</div>
                <div style={{width:18,height:4,borderRadius:"3px 3px 0 0",border:`1px dashed ${T.borderMid}`,boxSizing:"border-box"}}/>
                <div style={{fontSize:8,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{m.label}</div>
                {anyMetered&&<><div style={{fontSize:8,visibility:"hidden"}}>–</div><div style={{fontSize:8,visibility:"hidden"}}>–</div></>}
              </div>
            );
          }
          const totalH=max>0?Math.max(4,Math.round((m.total/max)*92)):4;
          // Real kWh and $/kWh for this whole bar (summed across its
          // segments, e.g. both Eversource meters) -- independent of
          // whichever quantity avgPerDay/m.total represents above, so
          // this reads correctly whether the bar's headline number is a
          // day-rate (Yearly) or a raw total (Monthly, see
          // monthlyDailyAverages).
          const barUsage=m.segments.reduce((s,x)=>s+(x.usageAmount||0),0);
          // Price from only the bills that recorded usage -- dividing the
          // whole period's dollars by a partial usage total overstates it.
          const barDollars=m.segments.reduce((s,x)=>s+(x.meteredDollars||0),0);
          const pricePerUnit=barUsage>0&&barDollars>0?barDollars/barUsage:null;
          const rawUnit=m.segments.find(x=>x.usageUnit)?.usageUnit||"kWh";
          const unit=/^gal/i.test(rawUnit)?"gal":rawUnit;
          return(
            <div key={m.key} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4,minWidth:30,flexShrink:0}}>
              <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{m.metered?`${m.total.toFixed(1)} ${unit}/day`:m.total>=1000?`$${Math.round(m.total).toLocaleString()}`:`$${m.total.toFixed(2)}`}</div>
              <div style={{width:18,height:totalH,borderRadius:"3px 3px 0 0",overflow:"hidden",display:"flex",flexDirection:"column-reverse"}}>
                {m.segments.map((s,i)=>{
                  // Each segment's share of this bar's total height,
                  // proportional to its own avgPerDay -- not to the
                  // grand max, so segments within one bar always sum to
                  // that bar's full height.
                  const segH=m.total>0?Math.max(1,Math.round((s.avgPerDay/m.total)*totalH)):0;
                  return(
                    <div key={s.accountNumber} style={{
                      width:"100%",height:segH,background:colorFor(s.accountNumber),
                      // 2px surface gap between stacked segments (not on
                      // the last/bottom one, which sits flush on the
                      // baseline) -- keeps each meter's contribution
                      // visually distinct rather than reading as one
                      // solid block.
                      borderTop:i<m.segments.length-1?`2px solid ${T.bgCard}`:"none",
                    }}/>
                  );
                })}
              </div>
              <div style={{fontSize:8,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{m.label}</div>
              {/* Always reserve both lines when any bar has them: columns
                  bottom-align, so a column without them would otherwise
                  sit its bar lower than its neighbours' baseline. */}
              {anyMetered&&<div style={{fontSize:8,color:T.textMid,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap",visibility:barUsage>0?"visible":"hidden"}}>{barUsage>0?`${barUsage.toFixed(0)} ${unit}`:"–"}</div>}
              {anyMetered&&<div style={{fontSize:8,color:T.textMid,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap",visibility:pricePerUnit!=null?"visible":"hidden"}}>{pricePerUnit!=null?`$${pricePerUnit.toFixed(3)}/${unit}`:"–"}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AddUtilityAccountDrawer({onClose,onCreate}){
  const [utilityType,setUtilityType]=useState("electric");
  const [provider,setProvider]=useState("");
  const [direction,setDirection]=useState("expense");
  const canCreate=provider.trim().length>0;
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:18}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>+ Account</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:10}}>
          <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>This account tracks</label>
          <div style={{display:"flex",background:T.bgCardAlt,borderRadius:8,padding:2}}>
            {[["expense","Money out"],["income","Money in"]].map(([val,label])=>(
              <button key={val} onClick={()=>setDirection(val)} style={{
                flex:1,background:direction===val?T.bgCard:"none",
                border:"none",borderRadius:6,padding:"7px 0",cursor:"pointer",
                fontFamily:"'DM Mono',monospace",fontSize:12,fontWeight:direction===val?700:400,
                color:direction===val?T.text:T.textLight,
                boxShadow:direction===val?"0 1px 3px rgba(15,39,68,.12)":"none",
              }}>{label}</button>
            ))}
          </div>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:10}}>
          <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Type</label>
          <select value={utilityType} onChange={e=>setUtilityType(e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
            {Object.keys(UTILITY_TYPE_LABELS).map(t=><option key={t} value={t}>{UTILITY_TYPE_LABELS[t]}</option>)}
          </select>
        </div>
        <Field label="Provider name" value={provider} onChange={setProvider} placeholder="Eversource" autoFocus/>
        <button onClick={()=>canCreate&&onCreate(utilityType,provider.trim(),direction)} disabled={!canCreate} style={{marginTop:20,width:"100%",background:canCreate?T.accent:T.borderMid,color:"#fff",border:"none",borderRadius:10,padding:"13px 0",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,cursor:canCreate?"pointer":"default"}}>Create</button>
      </div>
    </div>
  );
}

// The rate breakdown can run 15-18 lines on an electric bill with a
// mid-period rate change, which buried every other bill in the list below
// it. Collapsed behind a toggle by default (own component so each row's
// expanded state is independent) -- the summary line above it already
// carries the numbers most useful for a quick scan.
function BillRow({b,account,accounts,dotColor,onDeleteBill,onViewImage,onUpdateBill}){
  const [expanded,setExpanded]=useState(false);
  // Inline re-file: which segment (meter / vendor / tenant) this bill
  // belongs to within the account, or a different account altogether.
  const [editing,setEditing]=useState(null);
  const segments=[...new Set((account.billHistory||[]).map(x=>(x.accountNumber||"").trim()).filter(Boolean))].sort();
  const otherAccounts=(accounts||[]).filter(a=>a.id!==account.id).map(a=>({id:a.id,label:a.provider||UTILITY_TYPE_LABELS[a.utilityType]||"Account"})).sort((x,y)=>x.label.localeCompare(y.label));
  const effRate=(b.usageAmount&&b.totalAmount!=null)?(b.totalAmount/b.usageAmount):null;
  const days=(b.periodStart&&b.periodEnd)?Math.round((new Date(b.periodEnd+"T12:00:00")-new Date(b.periodStart+"T12:00:00"))/86400000):null;
  const perDay=(days&&b.usageAmount!=null)?b.usageAmount/days:null;
  const rateLines=b.rateComponents||[];
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
        <div style={{display:"flex",alignItems:"center",gap:6,minWidth:0}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text}}>{b.statementDate||"—"}</div>
          {/* Only ever set on accounts with more than one meter (see
              UtilityChart's stacked bars) -- a single-meter account's
              bills never carry this, so nothing shows here for them. */}
          {b.accountNumber&&(
            <span style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:20,padding:"1px 6px",whiteSpace:"nowrap"}}>
              {dotColor&&<span style={{width:7,height:7,borderRadius:2,background:dotColor,flexShrink:0}}/>}
              {b.accountNumber}
            </span>
          )}
          {/* The vendor behind a generic segment (Airplane -> Icelandair). */}
          {b.vendor&&b.vendor!==b.accountNumber&&<span style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{b.vendor}</span>}
        </div>
        <div style={{display:"flex",alignItems:"center",gap:6}}>
          {b.autoPay&&<span title="Added by auto-pay" style={{fontSize:9,color:T.accent,fontFamily:"'DM Mono',monospace",background:T.accentBg,border:`1px solid ${T.borderMid}`,borderRadius:20,padding:"1px 7px",whiteSpace:"nowrap"}}>↻ auto</span>}
          {b.prepaidFunding&&<span title={b.cardCharge?"Prepaid funding; the card's charge is linked to it and counted once, here":"Prepaid funding; its card charge isn't confirmed yet: card spending marks a matching charge as unresolved (counted once, here) or as a possible duplicate"} style={{fontSize:9,color:b.cardCharge?T.accent:T.orange,fontFamily:"'DM Mono',monospace",background:b.cardCharge?T.accentBg:T.orangeBg,border:`1px solid ${T.borderMid}`,borderRadius:20,padding:"1px 7px",whiteSpace:"nowrap"}}>{b.cardCharge?"top-up · card linked":"top-up · card unresolved"}</span>}
          {b.paid&&<span style={{fontSize:9,color:T.green,fontFamily:"'DM Mono',monospace",background:`${T.green}15`,border:`1px solid ${T.green}40`,borderRadius:20,padding:"1px 7px",whiteSpace:"nowrap"}}>✓ paid</span>}
          {b.totalAmount!=null&&<div style={{fontFamily:"'DM Mono',monospace",fontSize:13,color:T.text}}>${Number(b.totalAmount).toFixed(2)}</div>}
        </div>
      </div>
      <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:3}}>
        {b.periodStart&&b.periodEnd?`${b.periodStart} → ${b.periodEnd}`:""}
        {days!=null?` · ${days}d`:""}
        {b.usageAmount!=null?` · ${b.usageAmount} ${b.usageUnit||""}`:""}
        {perDay!=null?` · ${perDay.toFixed(1)} ${b.usageUnit||"unit"}/day`:""}
        {effRate!=null?` · $${effRate.toFixed(4)}/${b.usageUnit||"unit"}`:""}
        {/* dueDate/paymentUrl only exist on bills routed here from the Inbox
            (see pending.js's approve-to-utility) -- a manually-uploaded bill
            via AddBillDrawer never sets these. */}
        {b.dueDate?` · due ${b.dueDate}`:""}
        {b.travelingDuringPeriod!=null?(b.travelingDuringPeriod?" · ✈ traveling":" · 🏠 home"):""}
      </div>
      {/* e.g. the original £/€ amount and rate when the Inbox converted a
          foreign-currency bill to USD (pending.js convertBillToUsd). */}
      {(b.notes||b.side)&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:4,lineHeight:1.4}}>{b.side&&<span style={{color:T.accent,fontWeight:600}}>{b.side==="Shared"?"Shared":`${b.side} side`}{b.notes?" · ":""}</span>}{b.notes}</div>}
      {rateLines.length>0&&(
        <button onClick={()=>setExpanded(x=>!x)} style={{display:"flex",alignItems:"center",gap:4,background:"none",border:"none",color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0,marginTop:6}}>
          <span style={{transform:expanded?"rotate(180deg)":"none",display:"inline-block",transition:"transform .15s"}}>▾</span>
          {expanded?"Hide":`${rateLines.length} rate line${rateLines.length===1?"":"s"}`}
        </button>
      )}
      {expanded&&rateLines.length>0&&(
        <div style={{marginTop:4,fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",lineHeight:1.6}}>
          {rateLines.map((rc,i)=><div key={i}>{rc.label||"Rate"}: {rc.quantity??"—"} {rc.unit||""} @ {rc.ratePerUnit!=null?`$${rc.ratePerUnit}`:"—"} = {rc.amount!=null?`$${(+rc.amount).toFixed(2)}`:"—"}</div>)}
        </div>
      )}
      <div style={{display:"flex",gap:10,marginTop:6,alignItems:"center"}}>
        {b.sourceImageUrl&&<button onClick={()=>onViewImage(b.sourceImageUrl,`${account.provider||"Bill"} · ${b.statementDate||""}`)} style={{background:"none",border:"none",color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0}}>🖼 view bill</button>}
        {b.paymentUrl&&<a href={b.paymentUrl} target="_blank" rel="noopener noreferrer" style={{color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",textDecoration:"none"}}>Pay Now →</a>}
        {onUpdateBill&&<button onClick={()=>setEditing(e=>e?null:{segment:b.accountNumber||"",accountId:account.id,amount:b.totalAmount!=null?String(b.totalAmount):"",date:b.statementDate||""})} style={{marginLeft:"auto",background:"none",border:"none",color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0}}>{editing?"cancel":"edit"}</button>}
        <button onClick={()=>onDeleteBill(b.id)} style={{marginLeft:onUpdateBill?0:"auto",background:"none",border:"none",color:T.red,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0}}>delete</button>
      </div>
      {editing&&(
        <div style={{display:"flex",flexDirection:"column",gap:8,marginTop:8,paddingTop:8,borderTop:`1px solid ${T.border}`}}>
          <div style={{display:"flex",gap:8}}>
            <label style={{flex:1,display:"flex",flexDirection:"column",gap:4,fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Amount
              <input inputMode="decimal" value={editing.amount} onChange={e=>setEditing(ed=>({...ed,amount:e.target.value}))}
                style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",textTransform:"none",letterSpacing:0}}/>
            </label>
            <label style={{flex:1,display:"flex",flexDirection:"column",gap:4,fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Date
              <input type="date" value={editing.date} onChange={e=>setEditing(ed=>({...ed,date:e.target.value}))}
                style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"5px 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",textTransform:"none",letterSpacing:0}}/>
            </label>
          </div>
          <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Account</div>
          <select value={editing.accountId} onChange={e=>setEditing(ed=>({...ed,accountId:e.target.value}))}
            style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}>
            <option value={account.id}>{account.provider||UTILITY_TYPE_LABELS[account.utilityType]} (this account)</option>
            {otherAccounts.map(a=><option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
          <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Meter / segment</div>
          {editing.accountId===account.id&&segments.length>0&&(
            <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
              {segments.map(sg=>(
                <button key={sg} onClick={()=>setEditing(ed=>({...ed,segment:sg}))}
                  style={{background:editing.segment===sg?T.accent:T.accentBg,color:editing.segment===sg?"#fff":T.accent,border:`1px solid ${T.borderMid}`,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>{sg}</button>
              ))}
            </div>
          )}
          <input value={editing.segment} onChange={e=>setEditing(ed=>({...ed,segment:e.target.value}))} placeholder="Or type a new one (blank = none)"
            style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
          <button onClick={()=>{const amt=parseFloat(String(editing.amount).replace(/[$,]/g,""));onUpdateBill({...b,accountNumber:editing.segment.trim()||null,totalAmount:Number.isFinite(amt)?amt:b.totalAmount,statementDate:editing.date||b.statementDate},editing.accountId);setEditing(null);}}
            style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"7px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>
            {editing.accountId===account.id?"Save":"Move bill"}
          </button>
        </div>
      )}
    </div>
  );
}

// Editor for splitTemplate on income accounts -- what comes out of each
// deposit before it lands, and which expense account each piece belongs to.
const WEEKDAYS=["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const ORDINALS=["1st","2nd","3rd","4th"];
function DeductionsSection({account,accounts,onSave,onUpdate}){
  const saved=account.splitTemplate?.deductions||[];
  const [open,setOpen]=useState(false);
  const [rows,setRows]=useState(saved);
  const targets=accounts.filter(a=>a.id!==account.id&&a.direction!=="income").map(a=>({id:a.id,label:a.provider||UTILITY_TYPE_LABELS[a.utilityType]||"Account"})).sort((a,b)=>a.label.localeCompare(b.label));
  const updRow=(i,f,v)=>setRows(r=>r.map((x,idx)=>idx===i?{...x,[f]:v}:x));
  const total=saved.reduce((s,d)=>s+(parseFloat(d.amount)||0),0);
  const inputStyle={background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",minWidth:0};
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:"8px 14px",margin:"10px 0 14px"}}>
      <button onClick={()=>{setRows(saved);setOpen(o=>!o);}} style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",background:"none",border:"none",padding:"4px 0",cursor:"pointer"}}>
        <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Deductions{saved.length?` · ${saved.length} · $${total.toFixed(2)}/payment`:""}{account.depositSchedule?.week?` · ${ORDINALS[account.depositSchedule.week-1]} ${WEEKDAYS[account.depositSchedule.weekday].slice(0,3)}`:""}</span>
        <span style={{fontSize:10,color:T.textLight}}>{open?"▴":"▾"}</span>
      </button>
      {!open&&saved.length===0&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",paddingBottom:4}}>Taken out before deposit? Add them so each payment records the gross and files the rest as expenses.</div>}
      {open&&(
        <div style={{display:"flex",flexDirection:"column",gap:8,padding:"6px 0 8px"}}>
          {rows.map((d,i)=>(
            <div key={d.id} style={{display:"grid",gridTemplateColumns:"1.3fr .8fr 1.2fr auto",gap:6,alignItems:"center"}}>
              <input value={d.label} onChange={e=>updRow(i,"label",e.target.value)} placeholder="Medicare Part B" style={inputStyle}/>
              <input value={d.amount} onChange={e=>updRow(i,"amount",e.target.value)} placeholder="0.00" inputMode="decimal" style={inputStyle}/>
              <select value={d.accountId||""} onChange={e=>updRow(i,"accountId",e.target.value)} style={inputStyle}>
                <option value="">Goes to…</option>
                {targets.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
              <button onClick={()=>setRows(r=>r.filter((_,idx)=>idx!==i))} style={{background:"none",border:"none",color:T.red,cursor:"pointer",fontSize:14}}>✕</button>
            </div>
          ))}
          <button onClick={()=>setRows(r=>[...r,{id:"ded_"+uid(),label:"",amount:"",accountId:""}])} style={{alignSelf:"flex-start",background:"none",border:"none",padding:0,fontSize:11,color:T.accent,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>+ Add deduction</button>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Applies to new payments only. Gross = deposit + these.</div>
          {/* A bank's amount-less "deposit received" alert for this account
              number, landing up to 3 days before this day, files here at the
              usual deposit (pending.js usualDepositPick). */}
          <div style={{display:"grid",gridTemplateColumns:"auto 1fr auto 1fr 1.3fr",gap:6,alignItems:"center",marginTop:4}}>
            <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Paid into ··</span>
            <input value={account.depositAlertAccount||""} onChange={e=>onUpdate({depositAlertAccount:e.target.value.replace(/\D/g,"").slice(-4)})} placeholder="1234" inputMode="numeric" style={inputStyle}/>
            <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>on the</span>
            <select value={account.depositSchedule?.week||""} onChange={e=>onUpdate({depositSchedule:e.target.value?{week:Number(e.target.value),weekday:account.depositSchedule?.weekday??3}:null})} style={inputStyle}>
              <option value="">—</option>
              {ORDINALS.map((o,i)=><option key={o} value={i+1}>{o}</option>)}
            </select>
            <select value={account.depositSchedule?.weekday??""} disabled={!account.depositSchedule?.week} onChange={e=>onUpdate({depositSchedule:{...account.depositSchedule,weekday:Number(e.target.value)}})} style={inputStyle}>
              {WEEKDAYS.map((w,i)=><option key={w} value={i}>{w}</option>)}
            </select>
          </div>
          <button onClick={()=>{onSave({deductions:rows.filter(d=>d.label.trim()).map(d=>({...d,label:d.label.trim(),amount:parseFloat(d.amount)||0}))});setOpen(false);}}
            style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"8px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>Save deductions</button>
        </div>
      )}
    </div>
  );
}

// Roster view for income rent accounts -- names + begin/end come from rent
// history (see tenants.js); tapping a row edits the overrides rent history
// can't know (exact move-in/out, security deposit). Setting a move-out is
// what creates the deposit-return Task (handleSaveTenant in App).
// Charges that repeat on their own (see autopay.js): one row per rule, with
// its next date; "edit" changes the amount/cadence for charges from then on
// (a charge already added is edited on its own bill row below).
// A prepaid account's automatic replenishment, as you confirmed it from the
// provider's notices (pending.js, prepaid.js): read-only here; each change
// keeps the one before. Top-ups are the cost; what the balance pays for is
// never counted again.
function ReplenishSection({account}){
  const r=account.replenish;
  if(!r) return null;
  const usd=n=>`$${Number(n).toLocaleString("en-US",{minimumFractionDigits:Number(n)%1?2:0,maximumFractionDigits:2})}`;
  const day=d=>d?new Date(d+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"}):null;
  const row=(k,v)=>v==null||v===""?null:<div key={k} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:11,fontFamily:"'DM Mono',monospace",padding:"4px 0",borderBottom:`1px solid ${T.border}`}}><span style={{color:T.textMid}}>{k}</span><span style={{color:T.text,textAlign:"right"}}>{v}</span></div>;
  const last=(r.history||[]).at(-1);
  const changed=r.previousAmount!=null&&r.amount!=null&&r.previousAmount!==r.amount?`${usd(r.previousAmount)} → ${usd(r.amount)}`:null;
  const src=r.source||{};
  return (
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",margin:"0 0 14px"}}>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:6}}>Prepaid · automatic replenishment</div>
      {row("Top-up amount",r.amount!=null?usd(r.amount):null)}
      {row("Changed",changed)}
      {row("Tops up when the balance is below",(r.threshold??r.below)!=null?usd(r.threshold??r.below):r.thresholdPercent!=null?`${r.thresholdPercent}% of the top-up`:null)}
      {row("Reviewed by the provider",r.reviewEveryDays?`every ${r.reviewEveryDays} days`:null)}
      {row("Effective",day(r.effectiveDate))}
      {row("Last review period",r.reviewPeriod?`${day(r.reviewPeriod.from)} – ${day(r.reviewPeriod.to)}`:null)}
      {row("Average use then",r.averageUsage!=null?`${usd(r.averageUsage)} a month`:null)}
      {row("Account",r.accountLast4?`··${r.accountLast4}`:null)}
      {row("From",src.confirmedAt?`their notice${src.receivedAt?` of ${day(String(src.receivedAt).slice(0,10))}`:""}, confirmed ${day(String(src.confirmedAt).slice(0,10))}`:typeof src==="string"?src:null)}
      {last&&row("Before",[last.amount!=null&&usd(last.amount),last.threshold!=null&&`below ${usd(last.threshold)}`].filter(Boolean).join(" · ")||null)}
      {(account.prepaidActivity||[]).length>0&&row("Activity kept",`${account.prepaidActivity.length} statement${account.prepaidActivity.length>1?"s":""}, latest ${day(account.prepaidActivity.at(-1).date)}${account.prepaidActivity.at(-1).amount!=null?` (${usd(account.prepaidActivity.at(-1).amount)})`:""}`)}
      <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:6,lineHeight:1.4}}>Top-ups are the cost; what the balance pays for (tolls) is kept as a record, never counted again.</div>
    </div>
  );
}

function AutoPaySection({account,onUpdate}){
  const rules=account.autoPay||[];
  const [draft,setDraft]=useState(null);
  const bills=[...(account.billHistory||[])].sort((a,b)=>(b.statementDate||"").localeCompare(a.statementDate||""));
  const segments=[...new Set(bills.map(x=>(x.accountNumber||"").trim()).filter(Boolean))].sort();
  const startNew=()=>setDraft({...ruleFromBill(bills[0]),amount:bills[0]?.totalAmount!=null?String(bills[0].totalAmount):"",isNew:true});
  const pickSegment=sg=>{const last=bills.find(b=>(b.accountNumber||"").trim()===sg);setDraft(d=>({...d,segment:sg,...(d.isNew&&last?{amount:String(last.totalAmount??""),day:Number(last.statementDate.slice(8,10))}:{})}));};
  const saveDraft=()=>{
    const amt=parseFloat(String(draft.amount).replace(/[$,]/g,""));
    const {isNew,...rule}={...draft,segment:draft.segment.trim(),merchant:(draft.merchant||"").trim()||undefined,amount:Number.isFinite(amt)?amt:0,day:Math.min(31,Math.max(1,Number(draft.day)||1))};
    onUpdate({autoPay:isNew?[...rules,rule]:rules.map(r=>r.id===rule.id?rule:r)});
    setDraft(null);
  };
  const lbl={fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"};
  const inp={background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"};
  const pill=on=>({background:on?T.accent:T.accentBg,color:on?"#fff":T.accent,border:`1px solid ${T.borderMid}`,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"});
  const link={background:"none",border:"none",color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0};
  return(
    <div style={{margin:"6px 0 12px"}}>
      <div style={{...lbl,fontSize:10,marginBottom:6}}>Auto-pay</div>
      {rules.map(r=>{
        const next=nextAutoPayDate(account,r);
        return draft?.id===r.id?null:(
          <div key={r.id} style={{display:"flex",alignItems:"center",gap:8,padding:"7px 10px",background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,marginBottom:6,opacity:r.paused?.55:1}}>
            <span style={{color:T.accent}}>↻</span>
            <div style={{flex:1,minWidth:0,fontSize:11,fontFamily:"'DM Mono',monospace",color:T.text}}>
              {r.segment||account.provider} · ${Number(r.amount).toFixed(2)} every {r.every}
              <div style={{fontSize:10,color:T.textLight}}>{r.paused?"paused":next?`next ${next}`:"starts after the first bill"}{r.merchant?` · card shows ${r.merchant}`:""}</div>
            </div>
            <button onClick={()=>setDraft({...r,amount:String(r.amount)})} style={link}>edit</button>
            <button onClick={()=>onUpdate({autoPay:rules.map(x=>x.id===r.id?{...x,paused:!x.paused}:x)})} style={link}>{r.paused?"resume":"pause"}</button>
          </div>
        );
      })}
      {draft?(
        <div style={{display:"flex",flexDirection:"column",gap:8,padding:10,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,marginBottom:6}}>
          {segments.length>0&&<>
            <div style={lbl}>Charge</div>
            <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
              {segments.map(sg=><button key={sg} onClick={()=>pickSegment(sg)} style={pill(draft.segment===sg)}>{sg}</button>)}
            </div>
          </>}
          <div style={{display:"flex",gap:8}}>
            <label style={{...lbl,flex:1,display:"flex",flexDirection:"column",gap:4}}>Amount
              <input inputMode="decimal" value={draft.amount} onChange={e=>setDraft(d=>({...d,amount:e.target.value}))} style={inp}/>
            </label>
            <label style={{...lbl,flex:1,display:"flex",flexDirection:"column",gap:4}}>Day of month
              <input inputMode="numeric" value={draft.day} onChange={e=>setDraft(d=>({...d,day:e.target.value}))} style={inp}/>
            </label>
          </div>
          <label style={{...lbl,display:"flex",flexDirection:"column",gap:4}}>Card shows (if not {draft.segment||account.provider})
            <input value={draft.merchant||""} placeholder={draft.segment||account.provider} onChange={e=>setDraft(d=>({...d,merchant:e.target.value}))} style={inp}/>
          </label>
          <div style={{display:"flex",gap:6}}>
            {["month","year"].map(ev=><button key={ev} onClick={()=>setDraft(d=>({...d,every:ev}))} style={pill(draft.every===ev)}>every {ev}</button>)}
          </div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.4}}>Adds the charge on its date, following the last {draft.segment||"bill"} on file. A card alert from {draft.merchant||draft.segment||account.provider} for this amount, near this day, is this charge. Change one month's amount on its bill below.</div>
          <div style={{display:"flex",gap:8}}>
            <button onClick={saveDraft} style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"8px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>Save</button>
            {!draft.isNew&&<button onClick={()=>{onUpdate({autoPay:rules.filter(x=>x.id!==draft.id)});setDraft(null);}} style={{flex:1,background:T.redBg,color:T.red,border:`1px solid ${T.redBorder}`,borderRadius:8,padding:"8px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>Stop auto-pay</button>}
            <button onClick={()=>setDraft(null)} style={{flex:1,background:T.bgCard,color:T.textMid,border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>Cancel</button>
          </div>
        </div>
      ):(
        <button onClick={startNew} style={{width:"100%",background:T.accentBg,color:T.accent,border:`1px dashed ${T.borderMid}`,borderRadius:10,padding:"8px 0",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>↻ Repeat a charge automatically</button>
      )}
    </div>
  );
}

function TenantsSection({account,onSaveTenant}){
  const tenants=deriveTenants(account);
  const [showPast,setShowPast]=useState(false);
  const [editingName,setEditingName]=useState(null);
  const [draft,setDraft]=useState(null);
  const current=tenants.filter(t=>t.current), past=tenants.filter(t=>!t.current);
  const fmt=d=>d?fmtMonthYear(d):"?";
  const startEdit=t=>{
    setEditingName(t.name);
    setDraft({moveIn:(account.tenants||{})[t.name]?.moveIn||"",moveOut:t.moveOut||"",depositAmount:t.depositAmount??"",depositAccount:t.depositAccount||""});
  };
  const row=t=>(
    <div key={t.name} style={{borderBottom:`1px solid ${T.border}`}}>
      <div onClick={()=>editingName===t.name?setEditingName(null):startEdit(t)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"8px 0",cursor:"pointer",gap:8}}>
        <div style={{minWidth:0}}>
          <div style={{fontFamily:"-apple-system,BlinkMacSystemFont,sans-serif",fontWeight:700,fontSize:13,color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{t.name}</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:1}}>{fmt(t.moveIn)} – {t.end?fmt(t.end):"Current"}{t.moveOut&&t.current?` (leaving ${t.moveOut})`:""}</div>
        </div>
        <div style={{textAlign:"right",flexShrink:0,fontSize:11,fontFamily:"'DM Mono',monospace",color:t.depositAmount?T.text:T.textLight}}>
          {t.depositAmount?`$${parseFloat(t.depositAmount).toFixed(2)} dep.`:"no deposit"}
        </div>
      </div>
      {editingName===t.name&&draft&&(
        <div style={{display:"flex",flexDirection:"column",gap:8,padding:"4px 0 12px"}}>
          <div style={{display:"flex",gap:10}}>
            <Field label={`Move-in (rent: ${t.firstRent||"none"})`} value={draft.moveIn} onChange={v=>setDraft(d=>({...d,moveIn:v}))} type="date"/>
            <Field label="Move-out" value={draft.moveOut} onChange={v=>setDraft(d=>({...d,moveOut:v}))} type="date"/>
          </div>
          <div style={{display:"flex",gap:10}}>
            <Field label="Security deposit ($)" value={String(draft.depositAmount)} onChange={v=>setDraft(d=>({...d,depositAmount:v}))} placeholder="500.00"/>
            <Field label="Held in account" value={draft.depositAccount} onChange={v=>setDraft(d=>({...d,depositAccount:v}))} placeholder="...7834"/>
          </div>
          {draft.moveOut&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Saving adds a “Return security deposit” task due {addDays(draft.moveOut,DEPOSIT_RETURN_DAYS)}.</div>}
          <div style={{display:"flex",gap:8}}>
            <button onClick={()=>{onSaveTenant(t.name,{moveIn:draft.moveIn||null,moveOut:draft.moveOut||null,depositAmount:draft.depositAmount===""?null:parseFloat(draft.depositAmount),depositAccount:draft.depositAccount||null});setEditingName(null);}}
              style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"8px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>Save</button>
            <button onClick={()=>setEditingName(null)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,padding:"8px 14px",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
  if(!tenants.length) return null;
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:"8px 14px",margin:"10px 0 14px"}}>
      <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",padding:"4px 0"}}>Tenants</div>
      {current.map(row)}
      {past.length>0&&(
        <button onClick={()=>setShowPast(s=>!s)} style={{background:"none",border:"none",padding:"8px 0 4px",fontSize:11,color:T.accent,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
          {showPast?"Hide":"Show"} past tenants ({past.length})
        </button>
      )}
      {showPast&&past.map(row)}
    </div>
  );
}

export function UtilityAccountDetail({account,accounts,onClose,onAddBill,onDeleteBill,onDeleteAccount,onViewImage,onSaveTenant,onSaveSplitTemplate,onUpdateBill,onUpdate}){
  const [editing,setEditing]=useState(false);
  const [editName,setEditName]=useState("");
  const [editGroup,setEditGroup]=useState("");
  const bills=[...(account.billHistory||[])].sort((a,b)=>(b.statementDate||"").localeCompare(a.statementDate||""));
  const periods=groupBillsByPeriod(bills).sort((a,b)=>(b.statementDate||"").localeCompare(a.statementDate||""));
  const latest=periods[0],prev=periods[1];
  const delta=latest&&prev&&latest.totalAmount!=null&&prev.totalAmount!=null?latest.totalAmount-prev.totalAmount:null;
  const yoyPeriod=latest?findYoyPeriod(periods,latest):null;
  const yoyDelta=latest&&yoyPeriod&&latest.totalAmount!=null&&yoyPeriod.totalAmount!=null?latest.totalAmount-yoyPeriod.totalAmount:null;
  // Lifetime sum across every bill on file -- the "latest + delta" figure
  // above answers "what's the current rate," but for a long-running
  // account (6 years of rent, many tenants) that tells you nothing about
  // total performance. Generic to every account type, not just rent --
  // equally meaningful as "lifetime spent on electric" for a utility.
  const lifetimeTotal=bills.reduce((s,b)=>s+(b.totalAmount||0),0);
  // Same assignment UtilityChart uses for its stacked bars -- computed
  // once here and handed to every BillRow's dot so a bill always shows
  // the exact color of the segment it contributes to in the chart above.
  const {colorFor:meterColorFor}=buildMeterColoring(bills,METER_COLOR_CAP);
  const isSeasonal=account.utilityType==="oil";
  const resolvedSeason=isSeasonal?resolveHeatingSeason(bills,new Date().toISOString().slice(0,10)):null;
  const seasonRange=resolvedSeason?.range||null;
  const season=resolvedSeason?.season||null;
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"88vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div style={{display:"flex",alignItems:"center",gap:8,minWidth:0}}>
            <UtilityIcon account={account}/>
            <div style={{minWidth:0}}>
              <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{account.provider||UTILITY_TYPE_LABELS[account.utilityType]}</div>
              {account.accountNumber&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Acct {account.accountNumber}</div>}
            </div>
          </div>
          <div style={{display:"flex",gap:20,flexShrink:0}}>
            {onUpdate&&!editing&&<button onClick={()=>{setEditName(account.provider||"");setEditGroup(cashGroupOf(account));setEditing(true);}} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,height:36,padding:"0 14px",cursor:"pointer",fontSize:12,fontFamily:"'DM Mono',monospace"}}>✎ Edit</button>}
            <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:36,height:36,cursor:"pointer",fontSize:14,flexShrink:0}}>✕</button>
          </div>
        </div>

        {editing&&(
          <div style={{margin:"12px 0",padding:12,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10}}>
            <Field label="Name" value={editName} onChange={setEditName}/>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",margin:"8px 0 4px"}}>Group</div>
            <input list="cash-groups" value={editGroup} onChange={e=>setEditGroup(e.target.value)} style={{width:"100%",boxSizing:"border-box",padding:"9px 10px",border:`1px solid ${T.borderMid}`,borderRadius:8,fontSize:14,fontFamily:"'DM Mono',monospace",background:T.bgCard,color:T.text}}/>
            <datalist id="cash-groups">{[...new Set([...CASH_GROUPS,...(accounts||[]).map(cashGroupOf)])].map(g=><option key={g} value={g}/>)}</datalist>
            <div style={{display:"flex",gap:8,marginTop:10}}>
              <button onClick={()=>{onUpdate({provider:editName.trim()||account.provider,cashGroup:editGroup.trim()||null});setEditing(false);}} style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"9px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Save</button>
              <button onClick={()=>setEditing(false)} style={{flex:1,background:T.bgCard,color:T.textMid,border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Cancel</button>
            </div>
          </div>
        )}

        {/* An income account paid into its own savings account (Apple ->
            360 Money Market): the bank's interest is kept beside the
            deposits, never counted as their income -- deposits + interest
            is what the bank shows as the balance. */}
        {account.interestHistory?.length>0&&(()=>{
          const fmt=n=>"$"+n.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
          const interest=account.interestHistory.reduce((s,i)=>s+(i.amount||0),0);
          const last=[...account.interestHistory].sort((a,b)=>(b.date||"").localeCompare(a.date||""))[0];
          return(
            <div style={{margin:"12px 0 4px",padding:"10px 12px",background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text}}>
              <div style={{display:"flex",justifyContent:"space-between",fontWeight:700}}><span>{account.interestAccount||"Account"} balance</span><span>{fmt(lifetimeTotal+interest)}</span></div>
              <div style={{display:"flex",justifyContent:"space-between",color:T.textMid,marginTop:3}}><span>Deposits · {bills.length}</span><span>{fmt(lifetimeTotal)}</span></div>
              <div style={{display:"flex",justifyContent:"space-between",color:T.textMid,marginTop:2}}><span>Interest earned{last?.date?` · thru ${last.date}`:""}</span><span>{fmt(interest)}</span></div>
            </div>
          );
        })()}

        {isSeasonal?(
          <div style={{margin:"12px 0 2px"}}>
            <div style={{...NUM_FONT,fontSize:24,color:T.text}}>${season.totalAmount.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
            <div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textLight}}>
              {season.count>0?`${season.count} fill${season.count===1?"":"s"}`:"No fills yet"}
              {season.usageAmount>0?` · ${season.usageAmount.toFixed(1)} ${season.usageUnit||""}`:""}
              {" "}· {seasonRange.label} heating season
            </div>
            {lifetimeTotal>0&&<div style={{fontSize:11,fontWeight:700,color:T.text,fontFamily:"'DM Mono',monospace",marginTop:2}}>${lifetimeTotal.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} all-time · {bills.length} bill{bills.length===1?"":"s"}</div>}
          </div>
        ):latest&&latest.totalAmount!=null&&(
          <div style={{margin:"12px 0 2px"}}>
            <div style={{...NUM_FONT,fontSize:24,color:T.text}}>${latest.totalAmount.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
            {delta!=null&&<div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:delta>0?T.red:T.green}}>{delta>0?"▲":"▼"} ${Math.abs(delta).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} vs prior month</div>}
            {yoyDelta!=null&&<div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:yoyDelta>0?T.red:T.green}}>{yoyDelta>0?"▲":"▼"} ${Math.abs(yoyDelta).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} vs {fmtMonthYear(yoyPeriod.periodStart||yoyPeriod.statementDate)}</div>}
            {lifetimeTotal>0&&<div style={{fontSize:11,fontWeight:700,color:T.text,fontFamily:"'DM Mono',monospace",marginTop:2}}>${lifetimeTotal.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} all-time · {bills.length} bill{bills.length===1?"":"s"}</div>}
          </div>
        )}

        {bills.length>0
          ?<UtilityChart bills={bills} defaultYearly={isSeasonal} seasonal={isSeasonal}/>
          :<div style={{textAlign:"center",padding:"20px 0",color:T.textLight,fontSize:11,fontFamily:"'DM Mono',monospace"}}>No bills yet</div>
        }

        {isSeasonal&&bills.length>0&&(
          <div style={{marginTop:6,marginBottom:16}}>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:6}}>By heating season</div>
            {allHeatingSeasons(bills).map(s=>(
              <div key={s.startYear} style={{display:"flex",justifyContent:"space-between",alignItems:"center",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid,padding:"6px 0",borderBottom:`1px solid ${T.border}`}}>
                <span>{s.label}</span>
                <span style={{color:T.text}}>${s.totalAmount.toFixed(2)}<span style={{color:T.textLight}}>{s.usageAmount>0?` · ${s.usageAmount.toFixed(1)} ${s.usageUnit||""}`:""} · {s.count} fill{s.count===1?"":"s"}</span></span>
              </div>
            ))}
          </div>
        )}

        {isRentIncome(account)&&<TenantsSection account={account} onSaveTenant={onSaveTenant}/>}
        {account.direction==="income"&&!isRentIncome(account)&&<DeductionsSection account={account} accounts={accounts} onSave={onSaveSplitTemplate} onUpdate={onUpdate}/>}

        <ReplenishSection account={account}/>
        {onUpdate&&!isRentIncome(account)&&!isSeasonal&&<AutoPaySection account={account} onUpdate={onUpdate}/>}

        <button onClick={onAddBill} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer",margin:"6px 0 16px"}}>+ Add bill</button>

        {bills.map(b=><BillRow key={b.id} b={b} account={account} accounts={accounts} dotColor={b.accountNumber?meterColorFor(b.accountNumber):null} onDeleteBill={onDeleteBill} onViewImage={onViewImage} onUpdateBill={onUpdateBill}/>)}

        <button onClick={onDeleteAccount} style={{width:"100%",background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:10,padding:"10px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer",marginTop:8}}>Delete account</button>
      </div>
    </div>
  );
}

export function AddBillDrawer({account,onClose,onSave}){
  const [uploading,setUploading]=useState(false);
  const [extracting,setExtracting]=useState(false);
  const [error,setError]=useState(null);
  const [draft,setDraft]=useState(null);
  const [sourceImg,setSourceImg]=useState(null);
  const fileRef=useRef();
  // Rent income accounts file each payment under the tenant's name (the
  // per-bill accountNumber the Tenants roster is derived from) -- default
  // to the sole current tenant, or offer the current ones to pick from.
  const isRent=isRentIncome(account);
  const tenantNames=isRent?activeTenantNames(account):[];
  const defaultTenant=tenantNames.length===1?tenantNames[0]:"";

  const handlePick=async(file)=>{
    if(!file)return;
    setError(null);
    setUploading(true);
    const billId="bill_"+uid();
    try{
      const{s3Key,downloadUrl}=await uploadImage(account.id,`bill_${billId}`,file);
      setSourceImg({s3Key,downloadUrl});
      setUploading(false);
      setExtracting(true);
      const{fields,parseFailed}=await extractUtilityBill([s3Key],account.utilityType);
      // Brokerage/bank screenshots show money leaving the source account as
      // negative ("-$16,000.00 NORMAL DISTR") -- on an income account that's
      // money coming in, so store it positive like every other entry.
      if(account.direction==="income"){
        const abs=v=>typeof v==="number"?Math.abs(v):(typeof v==="string"&&/^-\s*\$?\d/.test(v)?v.replace(/^-\s*/,""):v);
        fields.totalAmount=abs(fields.totalAmount);
        if(Array.isArray(fields.rateComponents)) fields.rateComponents=fields.rateComponents.map(rc=>({...rc,amount:abs(rc.amount)}));
      }
      if(parseFailed) setError("AI couldn't fully read this bill (response was cut off) — check the fields below and fill in anything missing manually.");
      setDraft({
        id:billId,
        // Only meaningful once an account actually has bills from more
        // than one meter/account under it (see UtilityChart) -- extracted
        // regardless, since there's no way to know that in advance, but
        // harmless/unused for a single-meter account.
        accountNumber:(isRent?"":fields.accountNumber)||defaultTenant,
        statementDate:fields.statementDate||"",
        // Pre-fill with the implied calendar month right away (editable
        // below) when the bill itself has no stated period, rather than
        // leaving these blank and only defaulting silently on save.
        ...(fields.periodStart&&fields.periodEnd
          ? {periodStart:fields.periodStart,periodEnd:fields.periodEnd}
          : fields.statementDate
          ? {periodStart:impliedMonthPeriod(fields.statementDate).start,periodEnd:impliedMonthPeriod(fields.statementDate).end}
          : {periodStart:"",periodEnd:""}),
        totalAmount:fields.totalAmount??"",
        usageAmount:fields.usageAmount??"",
        usageUnit:fields.usageUnit||"",
        rateComponents:Array.isArray(fields.rateComponents)?fields.rateComponents.map(rc=>({label:rc.label||"",quantity:rc.quantity??"",unit:rc.unit||"",ratePerUnit:rc.ratePerUnit??"",amount:rc.amount??""})):[],
        travelingDuringPeriod:false,
      });
    } catch(e){
      console.error("Bill extraction failed:",e);
      setError("Couldn't read that file automatically — enter the details below manually.");
      setDraft(d=>d||{id:billId,accountNumber:defaultTenant,statementDate:"",periodStart:"",periodEnd:"",totalAmount:"",usageAmount:"",usageUnit:"",rateComponents:[],travelingDuringPeriod:false});
    }
    setUploading(false);
    setExtracting(false);
  };

  const upd=(f,v)=>setDraft(d=>({...d,[f]:v}));
  const updRate=(i,f,v)=>setDraft(d=>{const rc=[...d.rateComponents];rc[i]={...rc[i],[f]:v};return{...d,rateComponents:rc};});
  const addRate=()=>setDraft(d=>({...d,rateComponents:[...d.rateComponents,{label:"",quantity:"",unit:"",ratePerUnit:"",amount:""}]}));
  const removeRate=i=>setDraft(d=>({...d,rateComponents:d.rateComponents.filter((_,idx)=>idx!==i)}));

  const canSave=draft&&draft.statementDate&&draft.totalAmount!=="";

  const handleSave=()=>{
    if(!canSave)return;
    const num=v=>v===""||v==null?null:parseFloat(v);
    const implied=(!draft.periodStart||!draft.periodEnd)&&draft.statementDate ? impliedMonthPeriod(draft.statementDate) : null;
    onSave({
      ...draft,
      periodStart:draft.periodStart||implied?.start||"",
      periodEnd:draft.periodEnd||implied?.end||"",
      accountNumber:draft.accountNumber||null,
      totalAmount:account.direction==="income"?Math.abs(num(draft.totalAmount)??0):(num(draft.totalAmount)??0),
      usageAmount:num(draft.usageAmount),
      usageUnit:draft.usageUnit||null,
      rateComponents:draft.rateComponents.map(rc=>({...rc,quantity:num(rc.quantity),ratePerUnit:num(rc.ratePerUnit),amount:num(rc.amount)})),
      sourceImageKey:sourceImg?.s3Key||null,
      sourceImageUrl:sourceImg?.downloadUrl||null,
    });
  };

  return(
    <div style={{position:"fixed",inset:0,zIndex:250,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"90vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>+ Add bill · {account.provider}</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>

        {!draft&&(
          <div onClick={()=>!uploading&&!extracting&&fileRef.current.click()} style={{border:`1.5px dashed ${T.borderMid}`,borderRadius:12,padding:"30px 16px",textAlign:"center",cursor:uploading||extracting?"default":"pointer",background:T.bgCardAlt}}>
            {uploading?"Uploading…":extracting?"Reading bill…":(
              <>
                <div style={{fontSize:28,marginBottom:8}}>📄</div>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>Upload bill PDF or photo</div>
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:4}}>AI reads the amount, usage, and rates automatically</div>
              </>
            )}
          </div>
        )}
        <input ref={fileRef} type="file" accept="application/pdf,image/*" style={{display:"none"}} onChange={e=>handlePick(e.target.files[0])}/>

        {error&&<div style={{marginTop:10,fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace"}}>{error}</div>}

        {draft&&(
          <div style={{marginTop:16,display:"flex",flexDirection:"column",gap:10}}>
            {sourceImg?.downloadUrl&&<img src={sourceImg.downloadUrl} alt="Bill" style={{width:"100%",maxHeight:140,objectFit:"contain",borderRadius:8,border:`1px solid ${T.border}`,background:"#fff"}}/>}
            <div style={{display:"flex",gap:10}}>
              <Field label="Statement date" value={draft.statementDate} onChange={v=>upd("statementDate",v)} type="date"/>
              <Field label="Total amount ($)" value={String(draft.totalAmount)} onChange={v=>upd("totalAmount",v)} placeholder="123.45"/>
            </div>
            {isRent?(<>
              <Field label="Tenant" value={draft.accountNumber} onChange={v=>upd("accountNumber",v)} placeholder="Tenant name"/>
              {tenantNames.length>1&&(
                <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:-4}}>
                  {tenantNames.map(n=>(
                    <button key={n} onClick={()=>upd("accountNumber",n)} style={{background:draft.accountNumber===n?T.accent:T.accentBg,color:draft.accountNumber===n?"#fff":T.accent,border:`1px solid ${T.borderMid}`,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>{n}</button>
                  ))}
                </div>
              )}
            </>):(
              <Field label="Account number (optional)" value={draft.accountNumber} onChange={v=>upd("accountNumber",v)} placeholder="e.g. 5697 889 9045"/>
            )}
            <div style={{display:"flex",gap:10}}>
              <Field label="Period start" value={draft.periodStart} onChange={v=>upd("periodStart",v)} type="date"/>
              <Field label="Period end" value={draft.periodEnd} onChange={v=>upd("periodEnd",v)} type="date"/>
            </div>
            <div style={{display:"flex",gap:10}}>
              <Field label="Usage amount" value={String(draft.usageAmount)} onChange={v=>upd("usageAmount",v)} placeholder="1600"/>
              <Field label="Usage unit" value={draft.usageUnit} onChange={v=>upd("usageUnit",v)} placeholder="kWh"/>
            </div>

            {/* Only shown on accounts with a contractual tenant-pays-overage
                split (account.splitWithTenant) -- the split fraction
                depends on whether the owner was home or traveling during
                the billing period, so that has to be recorded per bill.
                No threshold/overage math yet -- just capturing the flag
                until the actual contract dollar amount is known. */}
            {account.splitWithTenant&&(
              <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
                <input type="checkbox" id="billTraveling" checked={!!draft.travelingDuringPeriod} onChange={e=>upd("travelingDuringPeriod",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
                <label htmlFor="billTraveling" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>I was traveling during this billing period</label>
              </div>
            )}

            <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text}}>Rate breakdown</div>
                <button onClick={addRate} style={{background:"none",border:"none",color:T.accent,fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>+ line</button>
              </div>
              {draft.rateComponents.length===0&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No rate lines (flat-fee service)</div>}
              {draft.rateComponents.map((rc,i)=>(
                <div key={i} style={{display:"flex",gap:6,alignItems:"center",marginBottom:6,flexWrap:"wrap"}}>
                  <input value={rc.label} onChange={e=>updRate(i,"label",e.target.value)} placeholder="Supply" style={{width:70,background:"#fff",border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 6px",fontFamily:"'DM Mono',monospace",fontSize:11}}/>
                  <input value={rc.quantity} onChange={e=>updRate(i,"quantity",e.target.value)} placeholder="qty" style={{width:55,background:"#fff",border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 6px",fontFamily:"'DM Mono',monospace",fontSize:11}}/>
                  <input value={rc.unit} onChange={e=>updRate(i,"unit",e.target.value)} placeholder="kWh" style={{width:45,background:"#fff",border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 6px",fontFamily:"'DM Mono',monospace",fontSize:11}}/>
                  <input value={rc.ratePerUnit} onChange={e=>updRate(i,"ratePerUnit",e.target.value)} placeholder="rate" style={{width:55,background:"#fff",border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 6px",fontFamily:"'DM Mono',monospace",fontSize:11}}/>
                  <input value={rc.amount} onChange={e=>updRate(i,"amount",e.target.value)} placeholder="amt" style={{width:55,background:"#fff",border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 6px",fontFamily:"'DM Mono',monospace",fontSize:11}}/>
                  <button onClick={()=>removeRate(i)} style={{background:"none",border:"none",color:T.red,fontSize:13,cursor:"pointer",padding:0}}>✕</button>
                </div>
              ))}
            </div>

            <button onClick={handleSave} disabled={!canSave} style={{width:"100%",background:canSave?T.accent:T.borderMid,color:"#fff",border:"none",borderRadius:10,padding:"12px 0",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:14,cursor:canSave?"pointer":"default",marginTop:4}}>Save bill</button>
          </div>
        )}
      </div>
    </div>
  );
}
