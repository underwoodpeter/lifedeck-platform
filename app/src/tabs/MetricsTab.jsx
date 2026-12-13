import { useState } from "react";
import { NUM_FONT, T } from "../lib/theme";
import { fmt } from "../lib/format";
import { cruiseNights, crownAnchorProjection, stayEnd, CA_GOAL } from "../lib/cruise";
import { INSURED_TYPES, findCoveringPolicy, looksLikeUS, getDueActions, getEventVisaRequirements } from "../lib/travel";
import { ccParseDate } from "../lib/dates";
import { isRetirementDraw, isTravelCredit, cashGroupOf, rentalGroupOf } from "../lib/cashflow";
import { TRIP_TYPES, STAY_TYPES, metricsCost, eventCountries, metricsTitle } from "../lib/trips";

// Money tile: what pays for what, year to date. One bar per kind of cost on
// one scale -- non-travel first, then each other property, then travel --
// filled in that order by income (Social Security, rent, app...), with
// whatever income is left moving on to the next bar and the 401(k) covering
// the rest of each.
const FUND_COLORS=["#1a5fb4","#1e7e4e","#0e7490","#8b5e3c"];
function FundingChart({bars,sources,draws}){
  const money=n=>`$${Math.round(n).toLocaleString("en-US")}`;
  const k=n=>n>=1000?`$${(n/1000).toFixed(n>=10000?0:1)}k`:money(n);
  // A bar may be several parts stacked in one column (the other properties),
  // each funded in turn and labelled with its own name.
  bars=bars.map(b=>b.parts?{...b,parts:b.parts.filter(p=>p.cost>0),cost:b.parts.reduce((t,p)=>t+p.cost,0)}:b).filter(b=>b.cost>0);
  if(!bars.length) return null;
  const pool=sources.map((x,i)=>({...x,left:x.amt,color:FUND_COLORS[i%FUND_COLORS.length]}));
  const fund=(b,bi)=>{
    let room=b.cost; const segs=[];
    pool.forEach(x=>{const used=Math.min(x.left,room); if(used>0){ x.left-=used; room-=used;
      segs.push({label:bi===0?x.label:`${x.label} left over`,amt:used,color:bi===0?x.color:"#6d4c9e"}); }});
    if(room>0){ segs.push({label:"401(k)",amt:room,color:T.orange,draw:true}); }
    // Several left-over sources on a later bar read as one.
    const merged=[]; segs.forEach(sg=>{const m=merged.find(x=>x.color===sg.color&&!sg.draw&&bi>0); if(m) m.amt+=sg.amt; else merged.push(bi>0&&!sg.draw?{...sg,label:"Income left over"}:sg);});
    return merged;
  };
  const filled=bars.map((b,n)=>({...b,segs:b.parts
    ? b.parts.flatMap((p,j)=>fund(p,n+j).map((sg,i)=>({...sg,part:i===0?p.label:null})))
    : fund(b,n)}));
  const needed=filled.reduce((t,b)=>t+b.segs.filter(sg=>sg.draw).reduce((u,sg)=>u+sg.amt,0),0);
  const max=Math.max(...bars.map(b=>b.cost),1);
  const H=200, top=22, W=320, gap=12, bw=Math.min(96,(W-gap*(bars.length-1))/bars.length), x0=(W-bars.length*bw-gap*(bars.length-1))/2;
  const scale=v=>v/max*H, fits=h=>h>=24&&bw>=56;
  const stack=(segs,x)=>{let y=top+H; return segs.map((sg,i)=>{const h=scale(sg.amt); y-=h; return(
    <g key={i}>
      <rect x={x} y={y} width={bw} height={Math.max(h,0.5)} fill={sg.color} opacity={sg.draw?0.85:1}/>
      {sg.draw&&<rect x={x} y={y} width={bw} height={h} fill="url(#fundHatch)"/>}
      {sg.part&&i>0&&<line x1={x} x2={x+bw} y1={y+h} y2={y+h} stroke="#fff" strokeWidth="2"/>}
      {fits(h)&&<text x={x+bw/2} y={y+h/2-1} textAnchor="middle" fontSize="9" fill="#fff" fontFamily="'DM Mono',monospace">{sg.label}</text>}
      {fits(h)&&<text x={x+bw/2} y={y+h/2+10} textAnchor="middle" fontSize="10" fill="#fff" fontWeight="700" fontFamily="'DM Mono',monospace">{k(sg.amt)}</text>}
    </g>);});};
  const legend=[]; filled.forEach(b=>b.segs.forEach(sg=>{ if(!fits(scale(sg.amt))&&!legend.some(l=>l.label===sg.label)) legend.push(sg); }));
  return(
    <div style={{marginBottom:12,borderBottom:`1px solid ${T.border}`,paddingBottom:10}}>
      <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:4}}>What pays for what</div>
      <svg viewBox={`0 0 ${W} ${top+H+22}`} style={{width:"100%",display:"block"}}>
        <defs><pattern id="fundHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="#fff" strokeWidth="1.5" opacity=".35"/></pattern></defs>
        <line x1="0" x2={W} y1={top+H} y2={top+H} stroke={T.border}/>
        {filled.map((b,i)=>{const x=x0+i*(bw+gap); return(
          <g key={b.label}>
            {stack(b.segs,x)}
            <text x={x+bw/2} y={top+H-scale(b.cost)-6} textAnchor="middle" fontSize="11" fontWeight="700" fill={T.text} fontFamily="'DM Mono',monospace">{k(b.cost)}</text>
            <text x={x+bw/2} y={top+H+14} textAnchor="middle" fontSize="10" fill={T.textMid} fontFamily="'DM Mono',monospace">{b.label}</text>
          </g>);})}
      </svg>
      {filled.filter(b=>b.parts).map(b=><div key={b.label} style={{fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:2}}>
        {b.label}: {b.parts.map(p=>`${p.label} ${k(p.cost)}`).join(" · ")}</div>)}
      {legend.length>0&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>
        {legend.map(sg=><span key={sg.label} style={{marginRight:10,whiteSpace:"nowrap"}}><span style={{display:"inline-block",width:8,height:8,background:sg.color,marginRight:4,borderRadius:2}}/>{sg.label}</span>)}
      </div>}
      <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:6}}>
        401(k) needed <b style={{color:T.orange}}>{money(needed)}</b>
        {draws>0&&<> · drawn <b style={{color:T.text}}>{money(draws)}</b> <span style={{color:draws>=needed?T.green:T.red}}>({draws>=needed?"+":"−"}{money(Math.abs(draws-needed))} {draws>=needed?"more than needed":"short"})</span></>}
      </div>
    </div>
  );
}
// One Metrics tile; tapping it opens the events behind its number.
function MetricsTile({id,title,children,detail,alert,open,onToggle}){
  return(
    <div onClick={()=>detail&&onToggle(open===id?null:id)} style={{background:T.bgCard,border:`1px solid ${alert?T.red:T.border}`,borderRadius:12,padding:14,marginBottom:12,cursor:detail?"pointer":"default"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",marginBottom:6}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>{title}</div>
        {detail&&<span style={{fontSize:10,color:T.textLight}}>{open===id?"▾":"▸"}</span>}
      </div>
      {children}
      {open===id&&detail&&<div style={{marginTop:10}}>{detail}</div>}
    </div>
  );
}
// Traveler sees the travel tiles, Investor the money one (Overview: all).
export function MetricsTab({data,visas,pendingCount,onEdit,onOpenInbox,rcl={},persona}){
  const travel=persona!=="investor", finance=persona!=="traveler";
  const [open,setOpen]=useState(null);
  const [nightsYear,setNightsYear]=useState(null);
  const now=new Date();
  const todayStr=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
  const yr=now.getFullYear();
  const live=(data.events||[]).filter(e=>!e.draft&&!e.draftPlan&&e.date);
  const trips=live.filter(e=>TRIP_TYPES.has(e.type));
  const dayMs=864e5, parse=s=>ccParseDate(s);

  // Nights away: union of every stay's nights, bucketed by year (a hotel
  // the night before a cruise isn't counted twice).
  const nightsByYear={}, nightEvents={}, seen=new Set();
  trips.filter(e=>STAY_TYPES.has(e.type)&&stayEnd(e)>e.date).forEach(e=>{
    for(let t=parse(e.date).getTime(), end=parse(stayEnd(e)).getTime(); t<end; t+=dayMs){
      const d=new Date(t), key=d.toDateString(), y=d.getFullYear();
      (nightEvents[y]=nightEvents[y]||new Set()).add(e);
      if(seen.has(key)) continue;
      seen.add(key); nightsByYear[y]=(nightsByYear[y]||0)+1;
    }
  });
  const cruiseNightsYear=y=>trips.filter(e=>e.type==="cruise"&&e.date.startsWith(String(y))).reduce((s,e)=>s+(cruiseNights(e)||0),0);
  const flightsYear=y=>trips.filter(e=>e.type==="flight"&&e.date.startsWith(String(y))).reduce((s,e)=>s+(e.returnDate?2:1),0);

  // Trips still to come (or under way), for readiness below.
  const upcoming=trips.filter(e=>(stayEnd(e)||e.date)>=todayStr).sort((a,b)=>a.date.localeCompare(b.date));

  // Readiness: passports valid 6 months past the last booked trip home,
  // visas still to file, overdue to-dos, inbox backlog.
  const lastHome=upcoming.reduce((m,e)=>{const d=stayEnd(e)||e.returnDate||e.date;return d>m?d:m;},todayStr);
  const sixAfter=new Date(parse(lastHome).getTime()+183*dayMs);
  const passports=(data.travelers||[]).flatMap(t=>(t.passports||[]).map(pp=>({t,pp})));
  const ppBad=passports.filter(({pp})=>!pp.expiry||new Date(pp.expiry+"T12:00:00")<sixAfter);
  const visaRows=upcoming.flatMap(e=>getEventVisaRequirements(e,visas).map(r=>({...r,e})));
  const visaMissing=visaRows.filter(r=>!r.visa);
  const overdue=getDueActions(live).filter(x=>!x.action.done&&x.triggerDate<parse(todayStr));
  // Travel insurance: the policy in force (or next), and trips abroad in the
  // next 90 days that no policy covers.
  const policies=(data.events||[]).filter(p=>p.type==="policy"&&p.policyCategory==="Travel Insurance"&&p.date&&p.coverageEnd);
  const policyNow=policies.find(p=>p.date<=todayStr&&p.coverageEnd>=todayStr);
  const policyNext=policies.filter(p=>p.date>todayStr).sort((a,b)=>a.date.localeCompare(b.date))[0];
  const soon=new Date(parse(todayStr).getTime()+90*dayMs).toISOString().slice(0,10);
  const uninsured=upcoming.filter(e=>e.date>=todayStr&&e.date<=soon&&INSURED_TYPES.includes(e.type)&&!looksLikeUS(e)&&!findCoveringPolicy(data.events,e));
  const daysLeft=d=>Math.round((parse(d)-parse(todayStr))/dayMs);
  const problems=ppBad.length+visaMissing.length+overdue.length+uninsured.length;

  // Countries: cruise ports plus every trip's address/city, been vs. new
  // ones still to come. firstC keeps the earliest trip to each country.
  const pastC=new Map(), futureC=new Map(), shipC=new Set();
  [...trips].sort((a,b)=>a.date.localeCompare(b.date)).forEach(e=>{
    const done=e.date<todayStr;
    eventCountries(e).forEach(c=>{
      if(done){ if(!pastC.has(c)) pastC.set(c,e); if(e.type==="cruise") shipC.add(c); }
      else if(!futureC.has(c)) futureC.set(c,e);
    });
  });
  const newC=[...futureC.entries()].filter(([c])=>!pastC.has(c));

  // Money, year to date, split the way it's lived: everyday living (gross
  // Social Security against what it pays for -- Medicare and withholding are
  // their own bills), the rental property on its own with improvements apart,
  // each other property separately, then travel and the 401(k) draws that
  // cover the gap. Card payments and travel credits aren't cash in or out.
  const rentalGroup=rentalGroupOf((data.events||[]).filter(e=>e.type==="utility_account"));
  const fin={living:{income:0,expense:0,groups:{},sources:{}},rental:{income:0,expense:0,improve:0,groups:{}},props:{},travel:0,draws:0};
  (data.events||[]).filter(e=>e.type==="utility_account"&&!e.cardPayments&&!isTravelCredit(e)).forEach(a=>{
    const amt=(a.billHistory||[]).filter(b=>b.statementDate?.startsWith(String(yr))&&b.statementDate<=todayStr)
      .reduce((t,b)=>t+(Number(b.totalAmount)||0),0);
    if(!amt) return;
    const inc=a.direction==="income", g=cashGroupOf(a), name=a.provider||"Other";
    if(inc&&isRetirementDraw(a)) fin.draws+=amt;
    else if(g==="Travel") fin.travel+=inc?0:amt;
    else if(g===rentalGroup){
      if(inc) fin.rental.income+=amt;
      else if(/improvement|depreciab/i.test(name)) fin.rental.improve+=amt;
      else { fin.rental.expense+=amt; fin.rental.groups[name]=(fin.rental.groups[name]||0)+amt; }
    }
    else if(g==="Other Properties"){ const k=name.replace(/\s*maintenance$/i,""); fin.props[k]=(fin.props[k]||0)+(inc?-amt:amt); }
    else if(inc){ fin.living.income+=amt; fin.living.sources[name]=(fin.living.sources[name]||0)+amt; }
    else { fin.living.expense+=amt; fin.living.groups[g]=(fin.living.groups[g]||0)+amt; }
  });
  const livingNet=fin.living.income-fin.living.expense, rentalNet=fin.rental.income-fin.rental.expense;
  const propsTotal=Object.values(fin.props).reduce((a,b)=>a+b,0);
  const allNet=livingNet+rentalNet-fin.rental.improve-propsTotal-fin.travel;

  // Money: travel spend by trip year, cruise cost per night, onboard credit.
  const spendYear=y=>trips.filter(e=>e.date.startsWith(String(y))).reduce((s,e)=>s+metricsCost(e),0);
  const cruisesYear=y=>trips.filter(e=>e.type==="cruise"&&e.date.startsWith(String(y)));
  const perNight=y=>{const c=cruisesYear(y).filter(e=>metricsCost(e)>0&&cruiseNights(e)>0);
    const n=c.reduce((s,e)=>s+cruiseNights(e),0); return n?c.reduce((s,e)=>s+metricsCost(e),0)/n:null;};
  const obc=e=>(Number(e.bookingObc)||0)+(Number(e.shareholderObc)||0);
  const obcAll=trips.filter(e=>e.type==="cruise"&&obc(e)>0);
  const obcYears=[...new Set(trips.filter(e=>e.type==="cruise"&&obc(e)>0).map(e=>+e.date.slice(0,4)))].sort((a,b)=>b-a);

  const money=n=>`$${Math.round(n).toLocaleString("en-US")}`;
  const signed=n=>`${n<0?"−":"+"}${money(Math.abs(n))}`;
  const small={fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace"};
  // One money line: name, income − costs = net (green/red).
  const line=(name,incLabel,inc,cost,net,lead)=>(
    <div key={name} style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8,padding:lead?"0 0 6px":"6px 0",borderTop:lead?"none":`1px solid ${T.border}`}}>
      <div style={{minWidth:0}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:lead?13:12,color:T.text}}>{name}</div>
        <div style={{...small,fontSize:10,color:T.textLight}}>{inc!=null?`${money(inc)} ${incLabel} − ${money(cost)}`:`${money(cost)} spent`}</div>
      </div>
      <div style={{...NUM_FONT,fontSize:lead?22:15,color:net<0?T.red:T.green,flexShrink:0}}>{signed(net)}</div>
    </div>
  );
  const cap={fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"};
  const big=(v,c)=><div style={{...NUM_FONT,fontSize:26,color:c||T.text,lineHeight:1.1}}>{v}</div>;
  const delta=(a,b,by)=>b?<span style={{color:a>=b?T.green:T.textLight}}> {a>=b?"▲":"▼"} vs {b} in {by}</span>:null;
  const caProj=crownAnchorProjection(data.events,data.travelers,todayStr);
  const row=(e,extra)=>(
    <div key={e.id+(extra||"")} onClick={ev=>{ev.stopPropagation();onEdit(e);}} style={{display:"flex",justifyContent:"space-between",gap:8,padding:"5px 0",borderTop:`1px solid ${T.border}`,cursor:"pointer",...small}}>
      <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{metricsTitle(e)}</span>
      <span style={{flexShrink:0,color:T.textLight}}>{extra||e.date}</span>
    </div>
  );
  // Year strip, newest on the left.
  const lastYr=Math.max(yr+1,...Object.keys(nightsByYear).map(Number));
  const years=[]; for(let y=lastYr;y>=yr-4;y--) years.push(y);
  const sy=nightsYear||yr;
  const maxN=Math.max(1,...years.map(y=>nightsByYear[y]||0));

  return(
    <div>
      {travel&&<MetricsTile open={open} onToggle={setOpen} id="ready" title="✅ Readiness" alert={problems>0} detail={(problems||pendingCount)?<>
        {ppBad.map(({t,pp})=><div key={pp.id} style={{...small,color:T.red,padding:"5px 0",borderTop:`1px solid ${T.border}`}}>🛂 {t.name.split(" ")[0]}'s {pp.country} passport {pp.expiry?`expires ${pp.expiry}`:"has no expiry"} -- needs to last to {sixAfter.toISOString().slice(0,10)}</div>)}
        {visaMissing.map(r=>row(r.e,`${r.country} visa`))}
        {uninsured.map(e=>row(e,"no travel insurance"))}
        {overdue.map(x=>row(x.event,x.action.text||"to-do"))}
        {pendingCount>0&&<div onClick={ev=>{ev.stopPropagation();onOpenInbox();}} style={{...small,padding:"5px 0",borderTop:`1px solid ${T.border}`,color:T.accent,cursor:"pointer"}}>📥 {pendingCount} waiting in Inbox →</div>}
      </>:null}>
        {problems===0?<>{big("All set",T.green)}<div style={small}>Passports, visas, insurance and to-dos are in order{pendingCount?` · ${pendingCount} in Inbox`:""}</div></>:
        <div style={{display:"flex",gap:10}}>
          {[["Passports",ppBad.length],["Visas",visaMissing.length],["Uninsured",uninsured.length],["Overdue",overdue.length],["Inbox",pendingCount]].map(([l,n])=>(
            <div key={l} style={{flex:1,minWidth:0}}><div style={{...cap,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{l}</div>{big(n,n&&l!=="Inbox"?T.red:T.text)}</div>
          ))}
        </div>}
        <div onClick={ev=>{const p=policyNow||policyNext; if(p){ev.stopPropagation();onEdit(p);}}} style={{...small,marginTop:8,cursor:policyNow||policyNext?"pointer":"default"}}>
          🛡 {policyNow?<>Travel insurance: <b style={{color:T.text}}>{policyNow.provider||"policy"}</b> · expires {policyNow.coverageEnd} <span style={{color:daysLeft(policyNow.coverageEnd)<=14?T.orange:T.green}}>({daysLeft(policyNow.coverageEnd)} days)</span></>
            :<span style={{color:T.orange}}>No travel insurance in force</span>}
          {policyNext&&<span style={{color:T.textLight}}> · next: {policyNext.provider||"policy"} from {policyNext.date}</span>}
        </div>
        {passports.length>0&&<div style={{...small,marginTop:6,color:T.textLight}}>Passports checked to 6 months past your last trip home ({lastHome})</div>}
      </MetricsTile>}

      {travel&&<MetricsTile open={open} onToggle={setOpen} id="nights" title="🌙 Nights away" detail={<>
        <div style={{...cap,marginBottom:4}}>{sy} · {nightsByYear[sy]||0} nights</div>
        {[...(nightEvents[sy]||[])].sort((a,b)=>b.date.localeCompare(a.date)).map(e=>row(e))}
      </>}>
        <div style={{display:"flex",gap:10}}>
          <div style={{flex:1}}><div style={cap}>{sy} nights{sy>yr?" (booked)":""}</div>{big(nightsByYear[sy]||0)}</div>
          <div style={{flex:1}}><div style={cap}>Cruise nights</div>{big(cruiseNightsYear(sy))}</div>
          <div style={{flex:1}}><div style={cap}>Flights</div>{big(flightsYear(sy))}</div>
        </div>
        <div style={small}>{delta(nightsByYear[sy]||0,nightsByYear[sy-1]||0,sy-1)}</div>
        <div style={{display:"flex",gap:6,alignItems:"flex-end",height:56,marginTop:10}}>
          {years.map(y=>{const n=nightsByYear[y]||0;return(
            <div key={y} onClick={ev=>{ev.stopPropagation();setNightsYear(y);}} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"flex-end",height:"100%",cursor:"pointer"}}>
              <div style={{fontSize:9,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>{n||""}</div>
              <div style={{width:"70%",height:`${Math.max(n?4:1,n/maxN*34)}px`,background:y>yr?"transparent":y===sy?T.accent:T.border,border:y>yr?`1px dashed ${T.accent}`:"none",borderRadius:3}}/>
              <div style={{fontSize:9,color:y===sy?T.accent:T.textLight,fontWeight:y===sy?700:400,fontFamily:"'DM Mono',monospace",marginTop:2}}>{y}</div>
            </div>);})}
        </div>
      </MetricsTile>}

      {travel&&<MetricsTile open={open} onToggle={setOpen} id="countries" title="🌍 Countries" detail={<>
        {newC.length>0&&<div style={{...cap,marginBottom:4}}>New, coming up</div>}
        {newC.map(([c,e])=>row(e,c))}
        {pastC.size>0&&<div style={{...cap,margin:"10px 0 4px"}}>Been to · first trip</div>}
        {[...pastC.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([c,e])=>row(e,`${c} · ${e.date.slice(0,4)}`))}
      </>}>
        <div style={{display:"flex",gap:10}}>
          <div style={{flex:1}}><div style={cap}>Total countries</div>{big(pastC.size)}</div>
          <div style={{flex:1}}><div style={cap}>By ship</div>{big(shipC.size)}</div>
          <div style={{flex:1}}><div style={cap}>New coming up</div>{big(newC.length,newC.length?T.accent:T.text)}</div>
        </div>
        <div style={{...small,color:T.textLight,marginTop:4}}>From trip addresses and cruise port lists</div>
      </MetricsTile>}

      {finance&&<MetricsTile open={open} onToggle={setOpen} id="home" title={`🏠 Money · ${yr} to date`} alert={livingNet<0} detail={<>
        <div style={{...cap,marginBottom:4}}>Living costs</div>
        {Object.entries(fin.living.groups).sort((a,b)=>b[1]-a[1]).map(([g,v])=>(
          <div key={g} style={{display:"flex",justifyContent:"space-between",padding:"4px 0",borderTop:`1px solid ${T.border}`,...small}}><span>{g}</span><span>{money(v)}</span></div>))}
        <div style={{...cap,margin:"10px 0 4px"}}>{rentalGroup} rental costs</div>
        {Object.entries(fin.rental.groups).sort((a,b)=>b[1]-a[1]).map(([g,v])=>(
          <div key={g} style={{display:"flex",justifyContent:"space-between",padding:"4px 0",borderTop:`1px solid ${T.border}`,...small}}><span>{g}</span><span>{money(v)}</span></div>))}
        <div style={{display:"flex",justifyContent:"space-between",padding:"8px 0 0",borderTop:`1px solid ${T.border}`,...small}}>
          <span>All in, after travel and improvements</span><span style={{color:allNet<0?T.red:T.green,fontWeight:700}}>{signed(allNet)}</span></div>
        {fin.draws>0&&<div style={{...small,color:T.textLight,marginTop:4}}>Covered by 401(k) draws of {money(fin.draws)}</div>}
      </>}>
        <FundingChart draws={fin.draws} bars={[{label:"Non-travel",cost:fin.living.expense+fin.rental.expense+fin.rental.improve},
            {label:"Properties",parts:Object.entries(fin.props).sort((a,b)=>b[1]-a[1]).map(([k,v])=>({label:k,cost:v}))},{label:"Travel",cost:fin.travel}]}
          sources={[
            ...Object.entries(fin.living.sources).sort((a,b)=>b[1]-a[1]).map(([k,v])=>({label:/social security/i.test(k)?"Social Security":/app/i.test(k)?"App":k,amt:v})),
            {label:"Rental",amt:fin.rental.income},
          ].filter(x=>x.amt>0)}/>
        {line("Living","Social Security + other income",fin.living.income,fin.living.expense,livingNet,true)}
        {(fin.rental.income||fin.rental.expense)>0&&line(`${rentalGroup} rental`,"rent",fin.rental.income,fin.rental.expense,rentalNet)}
        {fin.rental.improve>0&&line(`${rentalGroup} improvements`,null,null,fin.rental.improve,-fin.rental.improve)}
        {Object.entries(fin.props).map(([k,v])=>line(k,null,null,v,-v))}
        {fin.travel>0&&line("Travel",null,null,fin.travel,-fin.travel)}
        {fin.draws>0&&<div style={{...small,marginTop:8}}>401(k) draws <b style={{color:T.text}}>{money(fin.draws)}</b> <span style={{color:T.textLight}}>· not counted as income</span></div>}

      </MetricsTile>}

      {travel&&<MetricsTile open={open} onToggle={setOpen} id="spend" title="💵 Travel spend" detail={[yr+1,yr,yr-1,yr-2].map(y=>{const s=spendYear(y),p=perNight(y);return s?(
        <div key={y} style={{display:"flex",justifyContent:"space-between",padding:"5px 0",borderTop:`1px solid ${T.border}`,...small}}>
          <span>{y}</span><span>{money(s)}{p?` · cruise ${money(p)}/night`:""}</span>
        </div>):null;})}>
        <div style={{display:"flex",gap:10}}>
          <div style={{flex:1}}><div style={cap}>{yr} trips</div>{big(money(spendYear(yr)))}</div>
          <div style={{flex:1}}><div style={cap}>Cruise / night</div>{big(perNight(yr)?money(perNight(yr)):"—")}</div>
        </div>
        <div style={{...small,color:T.textLight,marginTop:4}}>Booked cost by trip date · cruise fare is per cabin</div>
      </MetricsTile>}

      {travel&&<MetricsTile open={open} onToggle={setOpen} id="obc" title="💳 Onboard credit" detail={obcYears.map(y=>(
        <div key={y}>
          <div style={{...cap,margin:"8px 0 4px",display:"flex",justifyContent:"space-between"}}><span>{y}</span><span>{money(cruisesYear(y).reduce((t,e)=>t+obc(e),0))}</span></div>
          {cruisesYear(y).filter(e=>obc(e)>0).map(e=>row(e,`${money(Number(e.bookingObc)||0)} + ${money(Number(e.shareholderObc)||0)} = ${money(obc(e))}`))}
        </div>))}>
        {obcYears.length?<>{big(money(obcAll.reduce((t,e)=>t+obc(e),0)))}
          <div style={small}>{money(obcAll.reduce((t,e)=>t+(Number(e.bookingObc)||0),0))} booking · {money(obcAll.reduce((t,e)=>t+(Number(e.shareholderObc)||0),0))} shareholder · {obcAll.length} cruises</div></>
        :<div style={small}>No onboard credit recorded yet.</div>}
        {rcl.shares>0&&rcl.cost>0&&(()=>{
          // The shareholder credit is what holding the RCL shares buys: set
          // it against what the shares cost.
          const basis=rcl.shares*rcl.cost, sh=obcAll.reduce((t,e)=>t+(Number(e.shareholderObc)||0),0);
          const used=obcAll.filter(e=>(stayEnd(e)||e.date)<todayStr).reduce((t,e)=>t+(Number(e.shareholderObc)||0),0);
          return <div style={{...small,marginTop:8,paddingTop:8,borderTop:`1px solid ${T.border}`}}>
            📈 RCL cost basis <b style={{color:T.text}}>{money(basis)}</b> <span style={{color:T.textLight}}>({rcl.shares} × ${rcl.cost.toFixed(2)})</span>
            <div>Shareholder credit {money(sh)} = <b style={{color:sh>=basis?T.green:T.text}}>{(sh/basis*100).toFixed(0)}%</b> of basis <span style={{color:T.textLight}}>· {money(used)} used so far</span></div>
          </div>;})()}
      </MetricsTile>}

      {travel&&caProj.length>0&&<MetricsTile open={open} onToggle={setOpen} id="crown" title="⚓ Crown & Anchor" detail={caProj.map(p=>(
        <div key={p.id}>
          <div style={{...cap,margin:"8px 0 4px"}}>{p.name}</div>
          {[...p.steps].reverse().map(st=>row(st.e,`+${st.add}${st.transfer?" via Points Choice":""} → ${st.pts}${st.end>todayStr?" (booked)":""}`))}
          {p.asOf&&<div style={{...small,padding:"5px 0",borderTop:`1px solid ${T.border}`,color:T.textLight}}>{p.start} points on the card as of {p.asOf}</div>}
        </div>))}>
        {caProj.map(p=>(
          <div key={p.id} style={{marginBottom:8}}>
            <div style={{...small,display:"flex",justifyContent:"space-between"}}>
              <span><b style={{color:T.text}}>{p.name}</b> {p.now} now → {p.booked} booked</span>
              <span style={{color:p.hit?T.green:T.textLight}}>{p.hit?`${CA_GOAL} after ${fmt(p.hit.end)}`:`${CA_GOAL-p.booked} short`}</span>
            </div>
            <div style={{position:"relative",height:6,background:T.border,borderRadius:3,marginTop:4,overflow:"hidden"}}>
              <div style={{position:"absolute",left:0,top:0,bottom:0,width:`${Math.min(100,p.booked/CA_GOAL*100)}%`,background:`${T.accent}55`}}/>
              <div style={{position:"absolute",left:0,top:0,bottom:0,width:`${Math.min(100,p.now/CA_GOAL*100)}%`,background:T.accent}}/>
            </div>
            {p.hit&&<div style={{...small,marginTop:3,color:T.textLight}}>{p.rebook.length?`Rebook as solo cabins before final payment: ${p.rebook.map(metricsTitle).join(", ")}`:"No booked cruise has its final payment after that"}</div>}
          </div>))}
        <div style={{...small,color:T.textLight}}>{CA_GOAL} points: a solo cabin at 125% of fare, earning double points. Celebrity sailings counted at 1 a night through Points Choice — request the transfer within 14 days of getting off.</div>
      </MetricsTile>}
    </div>
  );
}
