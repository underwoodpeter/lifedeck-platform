import { useState } from "react";
import { NUM_FONT, T, METER_COLORS, ICONS } from "../lib/theme";
import { fmt } from "../lib/format";
import { cruiseFinalPayment, crownAnchorProjection, CA_GOAL, cruiseNights, draftFare } from "../lib/cruise";
import { CC_MONTH_NAMES, ccParseDate, ccShortPlace, ccFmtShort, ccNights, ccComputeSegments, CC_DOW, ccSameDay, ccSegmentAt } from "../lib/dates";

function CruiseCalendarMonth({year,monthIdx,cruises,segsByRef,today,onEdit}){
  const first=new Date(year,monthIdx,1);
  const daysInMonth=new Date(year,monthIdx+1,0).getDate();
  const startDow=first.getDay();
  // cruises[] lists booked sailings before drafts, so a day both claim
  // shows the booked one.
  const cruiseForDay=date=>cruises.find(c=>{ const s=ccParseDate(c.start),e=ccParseDate(c.end); return date>=s&&date<=e; });
  const hasAnyCruiseDay=Array.from({length:daysInMonth},(_,i)=>cruiseForDay(new Date(year,monthIdx,i+1))).some(Boolean);

  if(!hasAnyCruiseDay){
    return (
      <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"9px 12px",opacity:.5}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,display:"flex",justifyContent:"space-between"}}>
          {CC_MONTH_NAMES[monthIdx]}<small style={{fontSize:10,fontWeight:400,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{year}</small>
        </div>
      </div>
    );
  }

  const cells=[];
  for(let i=0;i<startDow;i++) cells.push(<div key={`b${i}`} style={{visibility:"hidden",aspectRatio:1}}/>);

  let d=1;
  while(d<=daysInMonth){
    const date=new Date(year,monthIdx,d);
    const c=cruiseForDay(date);
    if(!c){
      const isToday=ccSameDay(date,today);
      cells.push(
        <div key={d} style={{aspectRatio:1,display:"flex",alignItems:"center",justifyContent:"center",fontSize:10,borderRadius:4,color:T.textMid,boxShadow:isToday?`0 0 0 1.5px ${T.accent} inset`:"none"}}>{d}</div>
      );
      d++;
      continue;
    }
    const segs=segsByRef.get(c.ref);
    const seg=ccSegmentAt(segs,date);
    // A day can belong to two sailings: the turnaround day of back-to-back
    // cruises, or a draft overlapping another. The earlier-listed one has
    // already drawn it, so start this bar at d -- starting at its own segment
    // start would overflow the week row, wrap, and shift every later day
    // out of its weekday column.
    const runStart=Math.max(seg.start.getDate(),d), runEnd=seg.end.getDate(), span=runEnd-runStart+1;
    const nums=[];
    for(let k=runStart;k<=runEnd;k++){
      const dt=new Date(year,monthIdx,k);
      const isCap=ccSameDay(dt,ccParseDate(c.start))||ccSameDay(dt,ccParseDate(c.end));
      const isToday=ccSameDay(dt,today);
      nums.push(
        <span key={k} style={{flex:1,textAlign:"center",position:"relative",boxShadow:isCap?"0 0 0 1.2px rgba(255,255,255,.65) inset":isToday?`0 0 0 1.3px ${T.accent} inset`:"none",borderRadius:isCap||isToday?3:0}}>{k}</span>
      );
    }
    let label=null, subLabel=null;
    if(span<3){ /* clipped too short for text */ }
    else if(seg.label==="from"){ label=c.from; subLabel=c.ship; }
    else if(seg.label==="to"){ label=c.to; subLabel=c.ship; }
    else if(seg.label==="ship"){ label=c.ship; }
    const route=c.from===c.to?`Roundtrip from ${c.from}`:`${c.from} → ${c.to}`;
    const title=`${c.ship} · ${route} · ${ccFmtShort(c.start)}–${ccFmtShort(c.end)}, ${ccParseDate(c.end).getFullYear()} · ${ccNights(c)} nights`;
    cells.push(
      <div key={d} onClick={onEdit?()=>onEdit(c.event):undefined} title={c.draft?`DRAFT (${c.plan}) · ${title}`:c.past?`SAILED · ${title}`:title} style={{gridColumn:`span ${span}`,background:c.draft?`repeating-linear-gradient(135deg,${c.color}99 0 6px,${c.color}66 6px 12px)`:c.color,outline:c.draft?`1.5px dashed ${c.color}`:"none",outlineOffset:-1.5,opacity:c.past?.5:1,cursor:onEdit?"pointer":"default",borderRadius:5,padding:"3px 6px 4px",minHeight:30,display:"flex",flexDirection:"column",justifyContent:"center",gap:2,color:"#fff",overflow:"hidden"}}>
        <div style={{display:"flex",justifyContent:"space-between",fontSize:9,fontWeight:700,lineHeight:1,fontFamily:"'DM Mono',monospace"}}>{nums}</div>
        {label&&<div style={{fontSize:8,fontWeight:600,letterSpacing:".01em",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",opacity:.96,fontFamily:"'DM Mono',monospace"}}>{label}</div>}
        {subLabel&&<div style={{fontSize:8,fontWeight:500,letterSpacing:".01em",whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis",opacity:.78,fontStyle:"italic",fontFamily:"'DM Mono',monospace"}}>{subLabel}</div>}
      </div>
    );
    d=runEnd+1;
  }

  return (
    <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 12px 14px",boxShadow:"0 1px 4px rgba(15,39,68,.06)"}}>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"baseline"}}>
        {CC_MONTH_NAMES[monthIdx]}<small style={{fontSize:10,fontWeight:400,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{year}</small>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",marginBottom:3}}>
        {CC_DOW.map((l,i)=><span key={i} style={{fontSize:8.5,textAlign:"center",color:T.textLight,letterSpacing:".04em"}}>{l}</span>)}
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(7,1fr)",gap:2}}>{cells}</div>
    </div>
  );
}

// One draft plan ("Pacific 2028"): its cruises in order with the gaps and
// overlaps between them, the "Show on Timeline" switch, and removal of one,
// some (Select), expired, or all of them. Confirmations are inline rows,
// not confirm() dialogs.
function DraftPlanCard({plan,drafts,extras=[],fixed=[],booked,todayStr,shown,onToggleShow,onDeleteEvents,onAddDraft,onEdit}){
  const [selecting,setSelecting]=useState(false);
  const [selected,setSelected]=useState([]);
  const [confirm,setConfirm]=useState(null); // {ids,label}
  const nights=drafts.reduce((s,e)=>s+(cruiseNights(e)||0),0);
  const fares=drafts.map(draftFare);
  const farePP=fares.length>0&&fares.every(f=>f!=null)?fares.reduce((a,b)=>a+b,0):null;
  const expired=drafts.filter(e=>e.date<todayStr);
  const ask=(ids,label)=>setConfirm({ids,label});
  const chip={background:T.bgCard,border:`1px solid ${T.borderMid}`,color:T.textMid,borderRadius:20,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"};
  // Sharing just the turnaround day (one ends where the next begins) is a
  // back-to-back, not an overlap.
  const overlapWith=e=>e.returnDate&&booked.find(b=>b.start<e.returnDate&&b.end>e.date);
  const SAME_DAY_ORDER={flight:0,train:0,bus:0,ferry:0,cruise:1};
  // Booked sailings inside the plan's dates are its fixed points: listed
  // (not removable) so the drafts read as getting to, between and home from
  // them. Same for anything filed under the plan but no longer a draft.
  const endOf=e=>e.returnDate||e.checkOutDate||e.date;
  const own=[...drafts,...extras];
  const lo=own.reduce((m,e)=>!m||e.date<m?e.date:m,""), hi=own.reduce((m,e)=>endOf(e)>m?endOf(e):m,"");
  const anchors=booked.filter(b=>b.start<=hi&&b.end>=lo).map(b=>b.event);
  // Same day, a car left where a ferry/flight/bus leaves from (parked at
  // the terminal) comes before it; any other car (picked up on arrival) after.
  const town=x=>String(x||"").split(",")[0].replace(/\(.*\)/,"").trim().toLowerCase();
  const pool=[...own,...anchors,...fixed];
  const rank=e=>e.type!=="car_rental"?(SAME_DAY_ORDER[e.type]??2)
    :pool.some(l=>l.date===e.date&&SAME_DAY_ORDER[l.type]===0&&town(e.city)&&town(l.fromCity)===town(e.city))?-1:2;
  const items=pool.sort((a,b)=>a.date.localeCompare(b.date)||rank(a)-rank(b));
  const sailings=items.filter(e=>e.type==="cruise");
  const shipOf=e=>e.ship||e.shipName||e.cruiseLine||"cruise";
  // Each other leg hangs off the nearer sailing: days before the next one
  // sails, or days after the last one got in.
  const hookOf=e=>{
    const prev=[...sailings].reverse().find(c=>c.returnDate&&c.returnDate<=e.date);
    const next=sailings.find(c=>c.date>=e.date);
    const days=(a,b)=>Math.round((new Date(b)-new Date(a))/86400000);
    const before=next&&days(e.date,next.date), after=prev&&days(prev.returnDate,e.date);
    if(next&&(!prev||before<=after)) return `↳ ${before?`${before}d before`:"day"} ${shipOf(next)} sails from ${ccShortPlace(next.fromCity)||"port"}`;
    if(prev) return `↳ ${after?`${after}d after`:"day"} ${shipOf(prev)} gets to ${ccShortPlace(prev.returnCity||prev.toCity)||"port"}`;
    return null;
  };

  return(
    <div style={{border:`1.5px dashed ${T.yellow}`,background:T.yellowBg,borderRadius:12,padding:"12px 14px",marginBottom:14}}>
      <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
        <div style={{flex:1,minWidth:160}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:14,color:T.text}}>📝 {plan}</div>
          <div style={{fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:2}}>
            {drafts.length} cruise{drafts.length===1?"":"s"}{anchors.length?` + ${anchors.length} booked`:""}{extras.length?` + ${extras.length} other`:""} · {nights} nights{farePP!=null?` · $${farePP.toLocaleString()} pp · $${(farePP*2).toLocaleString()} for 2 (advertised)`:""}
          </div>
        </div>
        <label style={{display:"flex",alignItems:"center",gap:6,fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
          <input type="checkbox" checked={shown} onChange={onToggleShow} style={{accentColor:T.yellow,width:15,height:15}}/>
          Show on Timeline
        </label>
      </div>

      <div style={{marginTop:10,display:"flex",flexDirection:"column",gap:4}}>
        {items.map((e,idx)=>{
          if(e.type!=="cruise") return(
            <div key={e.id} style={{display:"flex",alignItems:"center",gap:8,marginLeft:22,background:T.bgCard,border:`1px dashed ${T.border}`,borderLeft:`3px solid ${T.borderMid}`,borderRadius:8,padding:"6px 10px",opacity:e.date<todayStr?.5:1}}>
              {selecting&&e.draft&&<input type="checkbox" checked={selected.includes(e.id)} onChange={()=>setSelected(s=>s.includes(e.id)?s.filter(x=>x!==e.id):[...s,e.id])} style={{width:15,height:15}}/>}
              <div onClick={()=>onEdit?.(e)} style={{flex:1,minWidth:0,cursor:"pointer"}}>
                <div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:T.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                  {ICONS[e.type]||"•"} {ccFmtShort(e.date)}{(e.checkOutDate||e.returnDate)?`–${ccFmtShort(e.checkOutDate||e.returnDate)}`:""} · {e.venueName||(e.fromCity&&e.toCity?`${e.fromCity} → ${e.toCity}`:e.fromCity||e.type)}
                </div>
                {hookOf(e)&&<div style={{fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{hookOf(e)}{e.draft?"":" · in plan"}</div>}
                {(e.cost||e.notes)&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{[e.cost,e.notes].filter(Boolean).join(" · ")}</div>}
              </div>
              {!selecting&&e.draft&&<button onClick={()=>ask([e.id],`Remove ${e.venueName||"this draft"}?`)} title="Remove this draft" style={{...chip,padding:"2px 7px"}}>✕</button>}
            </div>
          );
          // Gap/overlap note only between two cruises with nothing else
          // planned in between (a side trip there already fills the gap).
          const next=items[idx+1]?.type==="cruise"?items[idx+1]:null;
          const between=next&&e.returnDate?Math.round((new Date(next.date)-new Date(e.returnDate))/86400000):null;
          const clash=e.draft&&overlapWith(e);
          return(
            <div key={e.id}>
              <div style={{display:"flex",alignItems:"center",gap:8,background:T.bgCard,border:e.draft?`1px solid ${T.border}`:`1.5px solid ${T.text}`,borderRadius:8,padding:"6px 10px",opacity:e.date<todayStr?.5:1}}>
                {selecting&&e.draft&&<input type="checkbox" checked={selected.includes(e.id)} onChange={()=>setSelected(s=>s.includes(e.id)?s.filter(x=>x!==e.id):[...s,e.id])} style={{width:15,height:15}}/>}
                <div onClick={()=>onEdit?.(e)} style={{flex:1,minWidth:0,cursor:"pointer"}}>
                  <div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:T.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                    {ICONS.cruise} {ccFmtShort(e.date)}–{e.returnDate?ccFmtShort(e.returnDate):"?"} · {ccShortPlace(e.fromCity)||"?"} → {ccShortPlace(e.returnCity||e.toCity)||"?"}
                  </div>
                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>
                    {e.draft?"":"✅ booked · "}{shipOf(e)} · {cruiseNights(e)??"?"}n{e.draft&&draftFare(e)!=null?` · $${draftFare(e).toLocaleString()} pp`:""}{e.draft&&e.date<todayStr?" · expired":""}
                  </div>
                  {!e.returnDate&&<div style={{fontSize:10,color:T.red,fontFamily:"'DM Mono',monospace"}}>⚠️ no end date — tap to add it (not on the calendar until then)</div>}
                  {clash&&<div style={{fontSize:10,color:T.red,fontFamily:"'DM Mono',monospace"}}>⚠️ overlaps your booked {clash.ship} ({ccFmtShort(clash.start)}–{ccFmtShort(clash.end)})</div>}
                </div>
                {!selecting&&e.draft&&<button onClick={()=>ask([e.id],`Remove ${e.ship||"this draft"}?`)} title="Remove this draft" style={{...chip,padding:"2px 7px"}}>✕</button>}
              </div>
              {between!=null&&between!==0&&(
                <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:between<0?T.red:T.textMid,padding:"3px 10px"}}>
                  {between<0?`⚠️ next cruise starts ${-between} day${between===-1?"":"s"} before this one ends`:`⇢ ${between} night${between===1?"":"s"} in ${e.returnCity||e.toCity||"port"} — hotel needed`}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {confirm?(
        <div style={{marginTop:10,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:8,padding:"7px 10px"}}>
          <span style={{flex:1,fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace"}}>{confirm.label}</span>
          <button onClick={()=>{onDeleteEvents(confirm.ids);setConfirm(null);setSelecting(false);setSelected([]);}} style={{...chip,background:T.red,color:"#fff",border:"none"}}>Remove</button>
          <button onClick={()=>setConfirm(null)} style={chip}>Cancel</button>
        </div>
      ):(
        <div style={{marginTop:10,display:"flex",gap:6,flexWrap:"wrap"}}>
          {onAddDraft&&<button onClick={()=>onAddDraft(plan)} style={chip}>+ cruise</button>}
          {selecting?(<>
            <button disabled={!selected.length} onClick={()=>ask(selected,`Remove ${selected.length} draft${selected.length===1?"":"s"} from ${plan}?`)} style={{...chip,color:selected.length?T.red:T.textLight}}>Remove selected ({selected.length})</button>
            <button onClick={()=>{setSelecting(false);setSelected([]);}} style={chip}>Done</button>
          </>):(
            <button onClick={()=>setSelecting(true)} style={chip}>Select</button>
          )}
          {expired.length>0&&<button onClick={()=>ask(expired.map(e=>e.id),`Remove ${expired.length} expired draft${expired.length===1?"":"s"}?`)} style={chip}>Remove expired ({expired.length})</button>}
          <button onClick={()=>ask([...drafts,...extras].map(e=>e.id),`Delete ${plan} and its ${drafts.length+extras.length} draft${drafts.length+extras.length===1?"":"s"}?`)} style={{...chip,color:T.red}}>Delete plan</button>
        </div>
      )}
    </div>
  );
}

// Cost per night of every booked sailing with a price, one dot each at its
// sail date: solid = sailed, hollow = still to come. The fare is the whole
// booking (usually the cabin for two), so it's per cabin, not per person.
function CruiseCostChart({events,todayStr,onEdit}){
  const [hover,setHover]=useState(null);
  const pts=(events||[]).filter(e=>e.type==="cruise"&&!e.draft&&e.date&&e.returnDate).map(e=>{
    const cost=parseFloat(String(e.cost||"").replace(/[^0-9.]/g,""));
    const nights=ccNights({start:e.date,end:e.returnDate});
    return cost>0&&nights>0?{e,cost,nights,perNight:cost/nights,t:ccParseDate(e.date).getTime(),past:e.returnDate<todayStr}:null;
  }).filter(Boolean).sort((a,b)=>a.t-b.t);
  if(pts.length<2) return null;
  const fmt=n=>`$${Math.round(n).toLocaleString("en-US")}`;
  const avg=list=>list.reduce((s,p)=>s+p.cost,0)/list.reduce((s,p)=>s+p.nights,0);
  const sailed=pts.filter(p=>p.past), ahead=pts.filter(p=>!p.past);
  const W=640,H=180,L=44,R=12,Tp=10,B=22;
  const t0=pts[0].t,t1=pts[pts.length-1].t,span=Math.max(t1-t0,1);
  const yMax=Math.max(...pts.map(p=>p.perNight))*1.1;
  // Newest on the left, oldest on the right.
  const x=t=>L+(t1-t)/span*(W-L-R), y=v=>Tp+(1-v/yMax)*(H-Tp-B);
  const step=yMax>600?200:yMax>300?100:50;
  const ticks=[]; for(let v=0;v<=yMax;v+=step) ticks.push(v);
  const y0=new Date(t0).getFullYear(), y1=new Date(t1).getFullYear();
  const yearStep=Math.ceil((y1-y0+1)/8);
  const years=[]; for(let yr=y0;yr<=y1;yr+=yearStep) years.push(yr);
  const all=avg(pts);
  const h=hover!=null?pts[hover]:null;
  const stat=(v,l)=>(
    <div style={{textAlign:"right"}}>
      <div style={{...NUM_FONT,fontSize:16,color:T.text,lineHeight:1}}>{v}</div>
      <div style={{fontSize:9,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,marginTop:3}}>{l}</div>
    </div>
  );
  return(
    <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"12px 14px",marginBottom:18}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:12,flexWrap:"wrap",marginBottom:8}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>Cost per night</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>Fare ÷ nights, per cabin · ● sailed ○ booked</div>
        </div>
        <div style={{display:"flex",gap:16}}>
          {sailed.length>0&&stat(fmt(avg(sailed)),"Sailed avg")}
          {ahead.length>0&&stat(fmt(avg(ahead)),"Booked avg")}
          {stat(fmt(all),"Overall")}
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{width:"100%",height:"auto",display:"block"}} onMouseLeave={()=>setHover(null)}>
        {ticks.map(v=><g key={v}>
          <line x1={L} x2={W-R} y1={y(v)} y2={y(v)} stroke={T.border} strokeWidth="1"/>
          <text x={L-6} y={y(v)+3} textAnchor="end" fontSize="9" fill={T.textLight} fontFamily="DM Mono, monospace">${v}</text>
        </g>)}
        <line x1={L} x2={W-R} y1={y(all)} y2={y(all)} stroke={T.accent} strokeWidth="1" strokeDasharray="4 4" opacity=".6"/>
        {years.map(yr=>{ const t=new Date(yr,0,1).getTime(); return t>=t0-1&&t<=t1?<text key={yr} x={x(t)} y={H-6} textAnchor="middle" fontSize="9" fill={T.textLight} fontFamily="DM Mono, monospace">{yr}</text>:null; })}
        <polyline points={pts.map(p=>`${x(p.t)},${y(p.perNight)}`).join(" ")} fill="none" stroke={T.borderMid} strokeWidth="1"/>
        {pts.map((p,i)=>(
          <circle key={p.e.id} cx={x(p.t)} cy={y(p.perNight)} r={hover===i?6:4.5}
            fill={p.past?T.accent:T.bgCard} stroke={T.accent} strokeWidth="1.8" style={{cursor:onEdit?"pointer":"default"}}
            onMouseEnter={()=>setHover(i)} onClick={()=>{ if(hover===i&&onEdit) onEdit(p.e); else setHover(i); }}/>
        ))}
      </svg>
      <div style={{minHeight:30,fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid,marginTop:4,lineHeight:1.4}}>
        {h?<>
          <span style={{color:T.text,fontWeight:700}}>{fmt(h.perNight)}/night</span> · {h.e.ship||h.e.cruiseLine||"Cruise"} · {ccFmtShort(h.e.date)}, {ccParseDate(h.e.date).getFullYear()} · {h.nights} nights · {fmt(h.cost)}
          {Number(h.e.shareholderObc)>0&&<span style={{color:T.textLight}}> · {fmt((h.cost-Number(h.e.shareholderObc))/h.nights)}/night after ${h.e.shareholderObc} shareholder credit</span>}
          {onEdit&&<span style={{color:T.textLight}}> · tap again to open</span>}
        </>:<span style={{color:T.textLight}}>Tap a dot for the sailing · dashed line = overall average</span>}
      </div>
    </div>
  );
}

// Crown & Anchor points, sailing by sailing, with a running total per traveler
// (like the "Cruising" sheet). The × is per cruise (caMultiplier on the event):
// 2 for a solo/suite or a double-points deal; blank goes back to the default.
function CaPointsTable({proj,todayStr,open,onToggle,onSaveEvent}){
  const byId=new Map();
  proj.forEach(p=>[...p.history,...p.steps].forEach(st=>{ if(!byId.has(st.e.id)) byId.set(st.e.id,st); }));
  const rows=[...byId.values()].sort((a,b)=>a.end.localeCompare(b.end));
  const stepOf=(p,id)=>p.history.find(x=>x.e.id===id)||p.steps.find(x=>x.e.id===id);
  // Where each traveler's app balance sits in the list (after the last sailing ending on or before it).
  const asOf=proj.map(p=>p.asOf).filter(Boolean).sort().pop();
  const startOf=p=>p.history.length?p.history[0].pts-p.history[0].add:p.start;
  // One line per sailing: end date (year headings carry the year) | port |
  // nights | × | one running total per traveler. minmax(0,1fr) lets long port
  // names ellipsize instead of widening the card.
  const cols=`46px minmax(0,1fr) 20px 36px ${proj.map(()=>"40px").join(" ")}`;
  const cell={fontFamily:"'DM Mono',monospace",fontSize:12,whiteSpace:"nowrap"};
  const total={textAlign:"right",fontSize:13,fontVariantNumeric:"tabular-nums"};
  const setMult=(e,v)=>{
    const next=v.trim()===""?null:Number(v);
    if(next!==null&&!(next>=0)) return;
    if((e.caMultiplier??null)===next) return;
    onSaveEvent?.({...e,caMultiplier:next});
  };
  return (
    <div style={{margin:"6px 0 14px"}}>
      <button onClick={onToggle} style={{background:open?T.accentBg:T.bgCardAlt,border:`1px solid ${T.border}`,color:open?T.accent:T.textMid,borderRadius:20,padding:"3px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>
        ⚓ Points by sailing {open?"▴":"▾"}</button>
      {open&&<div style={{marginTop:8,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"8px 10px"}}>
        <div style={{display:"grid",gridTemplateColumns:cols,gap:6,paddingBottom:4,borderBottom:`1px solid ${T.border}`,fontSize:9,letterSpacing:".06em",textTransform:"uppercase",color:T.textLight,fontWeight:700}}>
          <span>Ends</span><span>From</span><span style={{textAlign:"right"}}>N</span><span style={{textAlign:"center"}}>×</span>
          {proj.map(p=><span key={p.id} style={{textAlign:"right",overflow:"hidden",textOverflow:"ellipsis"}}>{p.name}</span>)}
        </div>
        <div style={{display:"grid",gridTemplateColumns:cols,gap:6,padding:"4px 0",color:T.textLight,...cell}}>
          <span/><span style={{overflow:"hidden",textOverflow:"ellipsis"}}>Earlier / bonus</span><span/><span/>
          {proj.map(p=><span key={p.id} style={total} title={p.asOf?"worked back from the app balance":"estimated"}>{startOf(p)}{p.asOf?"":"~"}</span>)}
        </div>
        {rows.map((st,i)=>{const e=st.e, past=st.end<=todayStr, set=e.caMultiplier!=null&&e.caMultiplier!=="";
          const marker=asOf&&st.end>asOf&&(i===0||rows[i-1].end<=asOf);
          const yr=st.end.slice(0,4), newYear=i===0||rows[i-1].end.slice(0,4)!==yr;
          return <div key={e.id} style={{display:"contents"}}>
          {newYear&&<div style={{display:"flex",alignItems:"center",gap:8,margin:"8px 0 2px",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:12,color:T.textMid}}>
            {yr}<div style={{flex:1,height:1,background:T.border}}/></div>}
          {marker&&<div style={{display:"grid",gridTemplateColumns:cols,gap:6,padding:"4px 0",margin:"2px 0",borderTop:`1px dashed ${T.accent}`,borderBottom:`1px dashed ${T.accent}`,color:T.accent,...cell}}>
            <span>{ccFmtShort(asOf)}</span><span>App balance</span><span/><span/>
            {proj.map(p=><span key={p.id} style={{...total,fontWeight:700}}>{p.asOf?p.start:""}</span>)}
          </div>}
          <div style={{display:"grid",gridTemplateColumns:cols,gap:6,padding:"4px 0",alignItems:"center",borderBottom:`1px solid ${T.border}`,opacity:past?.6:1,...cell}}>
            <span style={{color:T.textLight}}>{ccFmtShort(st.end)}</span>
            <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",color:T.text}} title={`${e.ship||e.cruiseLine||""}${st.transfer?" · Celebrity, via Points Choice":""}`}>{(e.fromCity||"").split(",")[0]||e.ship||"Cruise"}{st.transfer?" ·PC":""}</span>
            <span style={{textAlign:"right",color:T.textMid}}>{st.nights}</span>
            <input key={`${e.id}:${e.caMultiplier??""}`} defaultValue={set?e.caMultiplier:""} placeholder={String(+st.mult.toFixed(2))}
              inputMode="decimal" disabled={!onSaveEvent} aria-label={`Points multiplier, ${(e.fromCity||"").split(",")[0]}`}
              onBlur={ev=>setMult(e,ev.target.value)} onKeyDown={ev=>{ if(ev.key==="Enter") ev.target.blur(); }}
              style={{width:"100%",boxSizing:"border-box",textAlign:"center",fontFamily:"'DM Mono',monospace",fontSize:13,fontWeight:set?700:400,color:set?T.accent:T.textMid,background:T.bgCardAlt,border:`1px solid ${set?T.accent:T.border}`,borderRadius:6,padding:"4px 0"}}/>
            {proj.map(p=>{const mine=stepOf(p,e.id), crossed=mine&&mine.pts>=CA_GOAL&&mine.pts-mine.add<CA_GOAL;
              return <span key={p.id} style={{...total,fontWeight:crossed?700:400,color:crossed?T.green:mine?T.text:T.textLight}}>{mine?mine.pts:"–"}</span>;})}
          </div></div>;})}
        <div style={{marginTop:6,fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>
          × = points per night for that sailing (tap to change); blank uses the posted points or 1/night. N = nights. ·PC = Celebrity via Points Choice. Green = reaches {CA_GOAL}.
        </div>
      </div>}
    </div>
  );
}

export function CruiseCalendarTab({events,travelers,shownPlans=[],onToggleShowPlan,onDeleteEvents,onAddDraft,onEdit,onSaveEvent}){
  // "Show past" is a per-browser view preference, so localStorage is enough.
  const [showPast,setShowPast]=useState(()=>{ try{ return localStorage.getItem("tripdeck_cc_show_past")==="1"; }catch{ return false; } });
  const toggleShowPast=()=>setShowPast(v=>{ try{ localStorage.setItem("tripdeck_cc_show_past",v?"0":"1"); }catch{ /* ignore */ } return !v; });
  const today=new Date(); today.setHours(0,0,0,0);
  const todayStr=today.toISOString().slice(0,10);
  // Summary rows whose port list is expanded, by cruise id.
  const [portsOpen,setPortsOpen]=useState([]);
  const [caOpen,setCaOpen]=useState(false);
  const portCallsOf=id=>events.filter(e=>e.type==="port_call"&&e.parentEventId===id).sort((a,b)=>(a.date||"").localeCompare(b.date||""));

  const toCal=(e,i)=>({
    ref:e.id,
    ship:e.ship||e.cruiseLine||"Cruise",
    from:ccShortPlace(e.fromCity)||e.venueName||"?",
    to:ccShortPlace(e.returnCity||e.toCity||e.fromCity)||e.venueName||"?",
    start:e.date,
    end:e.returnDate,
    color:METER_COLORS[i%METER_COLORS.length],
    draft:!!e.draft, plan:e.draftPlan, event:e,
  });
  const upcoming=(events||[]).filter(e=>e.type==="cruise"&&e.date&&e.returnDate)
    .sort((a,b)=>a.date.localeCompare(b.date));
  const booked=upcoming.filter(e=>!e.draft&&e.returnDate>=todayStr).map(toCal);
  // Sailings already finished -- only drawn when "Show past" is on.
  const pastEvents=upcoming.filter(e=>!e.draft&&e.returnDate<todayStr);
  const past=showPast?pastEvents.map((e,i)=>({...toCal(e,booked.length+i),past:true})):[];
  // All drafts, expired ones and ones with no end date too -- the plan card
  // lists every one (a draft missing its end date used to vanish entirely);
  // only the calendar grid needs both dates.
  const draftEvents=(events||[]).filter(e=>e.type==="cruise"&&e.draft&&e.date).sort((a,b)=>a.date.localeCompare(b.date));
  const cruises=[...booked,...past,...draftEvents.filter(e=>e.returnDate&&e.returnDate>=todayStr).map((e,i)=>toCal(e,booked.length+past.length+i))];
  const draftExtras=(events||[]).filter(e=>e.type!=="cruise"&&e.draft&&e.date).sort((a,b)=>a.date.localeCompare(b.date));
  const plans=[...new Set([...draftEvents,...draftExtras].map(e=>e.draftPlan||"Unsorted drafts"))].sort();

  if(cruises.length===0&&plans.length===0&&pastEvents.length===0){
    return (
      <div style={{padding:"0 0 40px"}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text,marginBottom:14}}>Cruise Calendar</div>
        <div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:32,marginBottom:12}}>🚢</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8}}>No upcoming cruises</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.7}}>Book one and it'll show up here automatically.<br/>Considering one? Email it with the subject "Draft: plan name", or</div>
          {onAddDraft&&<button onClick={()=>onAddDraft()} style={{marginTop:12,background:T.yellowBg,border:`1px dashed ${T.yellow}`,color:T.yellow,borderRadius:8,padding:"6px 14px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>📝 + Draft cruise</button>}
        </div>
      </div>
    );
  }

  const segsByRef=new Map(cruises.map(c=>[c.ref,ccComputeSegments(c)]));
  const caProj=crownAnchorProjection(events,travelers,todayStr), caHits=caProj.filter(p=>p.hit);
  const years=[...new Set(cruises.flatMap(c=>[ccParseDate(c.start).getFullYear(),ccParseDate(c.end).getFullYear()]))].sort();
  const totalNights=booked.reduce((s,c)=>s+ccNights(c),0);
  const pastNights=past.reduce((s,c)=>s+ccNights(c),0);

  // Summary lists each sailing once, under the month (and year) it departs.
  const yearCount=y=>cruises.filter(c=>ccParseDate(c.start).getFullYear()===y).length;
  const summaryYears=years.filter(y=>yearCount(y)>0);

  return (
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:16,flexWrap:"wrap",marginBottom:18}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Cruise Calendar</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{showPast?"Every booked sailing, past (faded) and upcoming":"Every booked sailing from today forward"}{draftEvents.length?` · plus ${draftEvents.length} draft${draftEvents.length===1?"":"s"} (dashed)`:""}</div>
          {pastEvents.length>0&&(
            <label style={{display:"inline-flex",alignItems:"center",gap:6,marginTop:8,fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
              <input type="checkbox" checked={showPast} onChange={toggleShowPast} style={{accentColor:T.accent,margin:0}}/>
              Show past cruises ({pastEvents.length})
            </label>
          )}
        </div>
        <div style={{display:"flex",gap:20}}>
          {showPast&&past.length>0&&(
            <div style={{textAlign:"right",opacity:.6}}>
              <div style={{...NUM_FONT,fontSize:20,color:T.text,lineHeight:1}}>{past.length}<span style={{fontSize:11,fontWeight:600,color:T.textLight}}> · {pastNights}n</span></div>
              <div style={{fontSize:9,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,marginTop:3}}>Sailed</div>
            </div>
          )}
          <div style={{textAlign:"right"}}>
            <div style={{...NUM_FONT,fontSize:20,color:T.text,lineHeight:1}}>{booked.length}</div>
            <div style={{fontSize:9,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,marginTop:3}}>Sailings</div>
          </div>
          <div style={{textAlign:"right"}}>
            <div style={{...NUM_FONT,fontSize:20,color:T.text,lineHeight:1}}>{totalNights}</div>
            <div style={{fontSize:9,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,marginTop:3}}>Nights at sea</div>
          </div>
        </div>
      </div>

      {caProj.map(p=>(
        <div key={p.id} style={{display:"flex",justifyContent:"space-between",gap:10,fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4}}>
          <span>⚓ <b style={{color:T.text}}>{p.name}</b> {p.now} → {p.booked} booked</span>
          <span style={{color:p.hit?T.green:T.textLight}}>{p.hit?`${CA_GOAL} after ${fmt(p.hit.end)}`:`${CA_GOAL-p.booked} short of ${CA_GOAL}`}</span>
        </div>))}
      {caProj.length>0&&<CaPointsTable proj={caProj} todayStr={todayStr} open={caOpen} onToggle={()=>setCaOpen(o=>!o)} onSaveEvent={onSaveEvent}/>}
      <CruiseCostChart events={events} todayStr={todayStr} onEdit={onEdit}/>

      {/* Draft plans -- cruises being considered, grouped by plan */}
      {plans.map(plan=>(
        <DraftPlanCard key={plan} plan={plan} drafts={draftEvents.filter(e=>(e.draftPlan||"Unsorted drafts")===plan)}
          extras={draftExtras.filter(e=>(e.draftPlan||"Unsorted drafts")===plan)}
          fixed={(events||[]).filter(e=>!e.draft&&e.type!=="cruise"&&e.draftPlan===plan&&e.date)}
          booked={booked} todayStr={todayStr} shown={shownPlans.includes(plan)}
          onToggleShow={()=>onToggleShowPlan(plan)} onDeleteEvents={onDeleteEvents} onAddDraft={onAddDraft} onEdit={onEdit}/>
      ))}
      {onAddDraft&&(
        <button onClick={()=>onAddDraft()} style={{marginBottom:18,background:"transparent",border:`1px dashed ${T.yellow}`,color:T.yellow,borderRadius:8,padding:"5px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>📝 + Draft cruise</button>
      )}

      {/* Summaries -- all years, one line per sailing under its start month */}
      {summaryYears.map(year=>{
        const rows=[];
        for(let m=0;m<12;m++){
          const starting=cruises.filter(c=>{ const s=ccParseDate(c.start); return s.getFullYear()===year&&s.getMonth()===m; })
            .sort((a,b)=>a.start.localeCompare(b.start));
          starting.forEach(c=>rows.push({m,c}));
        }
        return (
          <div key={year} style={{marginBottom:18}}>
            <div style={{display:"flex",alignItems:"baseline",gap:10,marginBottom:8}}>
              <span style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>{year}</span>
              <span style={{fontSize:10,color:T.textLight}}>{yearCount(year)} sailing{yearCount(year)===1?"":"s"}</span>
              <div style={{flex:1,height:1,background:T.border}}/>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:1,background:T.border,border:`1px solid ${T.border}`,borderRadius:10,overflow:"hidden"}}>
              {rows.map((r,i)=>(
                <div key={i} onClick={onEdit?()=>onEdit(r.c.event):undefined} title={onEdit?"Edit this cruise":undefined} style={{cursor:onEdit?"pointer":"default",display:"grid",gridTemplateColumns:"40px 1fr auto",gap:10,alignItems:"baseline",background:r.c.draft?T.yellowBg:T.bgCard,padding:"7px 12px",opacity:r.c.draft?.75:r.c.past?.55:1,fontStyle:r.c.draft?"italic":"normal"}}>
                  <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:11,color:T.accent,textTransform:"uppercase"}}>{CC_MONTH_NAMES[r.m].slice(0,3)}</span>
                  <span style={{minWidth:0,fontFamily:"'DM Mono',monospace"}}>
                    <span style={{display:"block",fontSize:12,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                      <span style={{color:T.green,fontWeight:600}}>{r.c.from}</span>
                      <span style={{color:T.textLight,margin:"0 5px"}}>→</span>
                      <span style={{color:T.red,fontWeight:600}}>{r.c.to}</span>
                    </span>
                    {r.c.ship&&<span style={{display:"block",fontSize:10.5,color:T.textMid,marginTop:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>🚢 {r.c.ship}</span>}
                    {!r.c.draft&&(()=>{const n=portCallsOf(r.c.ref).filter(p=>p.venueName!=="At Sea").length, open=portsOpen.includes(r.c.ref);
                      return <button onClick={e=>{e.stopPropagation();setPortsOpen(o=>open?o.filter(x=>x!==r.c.ref):[...o,r.c.ref]);}}
                        style={{marginTop:5,background:open?T.accentBg:T.bgCardAlt,border:`1px solid ${T.border}`,color:open?T.accent:T.textMid,borderRadius:20,padding:"2px 10px",fontFamily:"'DM Mono',monospace",fontSize:10,cursor:"pointer",fontStyle:"normal"}}>
                        ⚓ {n?`${n} port${n===1?"":"s"}`:"Ports"} {open?"▴":"▾"}</button>;})()}
                  </span>
                  <span style={{fontSize:11.5,fontWeight:700,color:T.text,whiteSpace:"nowrap",fontFamily:"'DM Mono',monospace",textAlign:"right"}}>{r.c.draft?"📝 ":r.c.past?"✓ ":""}{ccFmtShort(r.c.start)}–{ccFmtShort(r.c.end)}
                    {!r.c.draft&&!r.c.past&&(()=>{const fp=cruiseFinalPayment(r.c.event); if(!fp) return null;
                      const left=Math.round((ccParseDate(fp.date)-ccParseDate(todayStr))/864e5);
                      return <span style={{display:"block",fontSize:10,fontWeight:400,marginTop:2,color:fp.paid||fp.autopay?T.green:left>=0&&left<=30?T.orange:T.textLight}}>
                        {fp.paid?"✓ paid":`💳 ${fp.estimated?"~":""}${ccFmtShort(fp.date)}${fp.autopay?" auto":left<0?" passed":""}`}</span>;})()}
                    {caHits.filter(p=>p.hit.e.id===r.c.ref).map(p=><span key={p.id} style={{display:"block",fontSize:10,fontWeight:600,marginTop:2,color:T.green}}>⚓ {p.name} {CA_GOAL}</span>)}
                  </span>
                  {portsOpen.includes(r.c.ref)&&(()=>{const calls=portCallsOf(r.c.ref);
                    return <div onClick={e=>e.stopPropagation()} style={{gridColumn:"1 / -1",cursor:"default",fontFamily:"'DM Mono',monospace",fontSize:11,borderTop:`1px dashed ${T.border}`,paddingTop:6}}>
                      {calls.length?calls.map(pc=>{const sea=pc.venueName==="At Sea";
                        return <div key={pc.id} style={{display:"grid",gridTemplateColumns:"52px 1fr auto",gap:8,padding:"2px 0",color:sea?T.textLight:T.text}}>
                          <span style={{color:T.textLight}}>{ccFmtShort(pc.date)}</span>
                          <span style={{minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{sea?"🌊 At sea":pc.venueName}</span>
                          <span style={{color:T.textLight,whiteSpace:"nowrap"}}>{[pc.arrivalTime,pc.departureTime].filter(Boolean).join("–")}</span>
                        </div>;})
                        :<div style={{color:T.textLight}}>No itinerary yet — open the cruise and tap 🌐 Find itinerary online.</div>}
                    </div>;})()}
                </div>
              ))}
            </div>
          </div>
        );
      })}

      <div style={{marginTop:26,paddingTop:18,borderTop:`1px solid ${T.border}`,marginBottom:14,fontSize:10,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,fontWeight:700}}>Calendar detail</div>

      {years.map(year=>(
        <div key={year} style={{marginBottom:24}}>
          <div style={{display:"flex",alignItems:"baseline",gap:10,marginBottom:14}}>
            <span style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>{year}</span>
            <div style={{flex:1,height:1,background:T.border}}/>
          </div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(230px,1fr))",gap:12,alignItems:"start"}}>
            {Array.from({length:12},(_,m)=>(
              <CruiseCalendarMonth key={m} year={year} monthIdx={m} cruises={cruises} segsByRef={segsByRef} today={today} onEdit={onEdit}/>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
