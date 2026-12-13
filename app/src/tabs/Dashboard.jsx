import { homeFrom, TRANSFER_MODES, modeById, transferTask, directionsUrl } from "../connections";
import { useRef, useEffect, useState } from "react";
import { T, EVENT_LABELS } from "../lib/theme";
import { fmt, money } from "../lib/format";
import { findCoveringPolicy, getMissing, getTravelerMissing, docDisplayName, tripCoverage } from "../lib/travel";
import { buildTimeline, timelineInputs } from "../lib/timeline";
import { EventDayCard, HotelCheckoutCard, CruiseDebarkCard, CarRentalReturnCard, FlightArrivalCard, EpisodeLine, BirthdayLine, ReturnLegLine, ActionDayCard, DayCard, ImageGalleryPopup } from "../components/cards";
import { localToday } from "../autopay";
import { getTransferHelp } from "../api";

function CoverageCard({trip,allEvents,targets,onSaveEvent,onEdit}){
  const c=tripCoverage(trip,allEvents,targets);
  const skipped=trip.first.coverageSkipped;
  const label=[...new Set(trip.events.filter(e=>e.type==="cruise").map(e=>e.ship).filter(Boolean))].join(" + ")
    ||trip.events.map(e=>e.toCity||e.hotelName||e.venueName).filter(Boolean).slice(0,2).join(", ");
  const range=`${fmt(trip.start)} – ${fmt(trip.end)}`;
  const chip={background:T.bgCard,border:`1px solid ${T.borderMid}`,color:T.textMid,borderRadius:20,padding:"2px 8px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"};
  const tone=c.status==="ok"?T.green:skipped?T.textLight:c.status==="unknown"?T.yellow:T.red;
  const msg=c.status==="ok"?`✓ ${c.p.provider||c.p.venueName||"Travel insurance"} · medical ${money(c.med)} / evac ${money(c.evac)}`
    :c.status==="unknown"?`${c.p.provider||"Policy"} covers these dates — add its medical & evacuation limits`
    :c.status==="low"?`⚠ ${c.p.provider||"Policy"}: ${c.short.join(", ")}`
    :skipped?"Self-insured for this trip"
    :c.partial?`⚠ ${c.partial.provider||"Policy"} ends ${fmt(c.partial.coverageEnd)} — trip runs to ${fmt(trip.end)}`
    :`⚠ No medical/evacuation cover — want ${money(targets.med)} / ${money(targets.evac)}`;
  return(
    <div style={{border:`1px solid ${tone}40`,background:`${tone}0d`,borderRadius:10,padding:"7px 12px",marginBottom:6,display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <span>🛡</span>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{label} · {range}</div>
        <div style={{fontSize:11,color:tone,fontFamily:"'DM Mono',monospace"}}>{msg}</div>
      </div>
      {(c.status==="unknown"||c.status==="low")&&<button onClick={()=>onEdit(c.p)} style={chip}>edit policy</button>}
      {c.status==="none"&&(skipped
        ?<button onClick={()=>onSaveEvent({...trip.first,coverageSkipped:false})} style={chip}>undo</button>
        :<button onClick={()=>onSaveEvent({...trip.first,coverageSkipped:true})} style={chip}>Skip this trip</button>)}
    </div>
  );
}

// ─── GAP CARD ─────────────────────────────────────────────────────────────────
// "How are you getting from A to B" between two bookings (see connections.js
// findGaps), plus its timing warnings. Computed, never stored -- the answer
// is saved on gap.ownerEvent.connections[gap.key], and a mode that needs
// booking also adds a day-before task to that event's actions.
// Travel Bookings segment a paid transfer files under (same names the inbox uses).
const GAP_COST_SEGMENT={taxi:"Taxi/Uber",shuttle:"Taxi/Uber",carhire:"Rental",train:"Train",coach:"Bus",flight:"Airplane"};

function GapCard({gap,home,onSaveEvent,transport,placeNotes}){
  const tips=placeNotesFor(placeNotes,gap.fromPlace,gap.toPlace,gap.fromAddress,gap.toAddress);
  const answer=gap.answer||{};
  const [open,setOpen]=useState(false);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState(null);
  const [costDraft,setCostDraft]=useState(null);
  const owner=gap.ownerEvent;
  const segment=GAP_COST_SEGMENT[answer.mode];
  // What the transfer cost, filed to Travel Bookings as one bill per gap
  // (fixed id, so re-entering replaces it rather than adding another).
  const saveCost=()=>{
    const amount=parseFloat(String(costDraft).replace(/[^0-9.]/g,""));
    setCostDraft(null);
    if(!transport||!segment||!(amount>=0)) return;
    const billId=`bill_conn_${gap.key}`;
    const others=(transport.billHistory||[]).filter(b=>b.id!==billId);
    const [y,m]=gap.date.split("-").map(Number);
    const last=new Date(y,m,0).getDate();
    const bill={id:billId,statementDate:gap.date,periodStart:`${gap.date.slice(0,8)}01`,periodEnd:`${gap.date.slice(0,8)}${last}`,
      totalAmount:amount,accountNumber:segment,vendor:`${gap.fromPlace} → ${gap.toPlace}`,rateComponents:[]};
    onSaveEvent({...transport,billHistory:amount>0?[...others,bill]:others});
    save({cost:amount>0?amount:null});
  };

  const save=(patch,task)=>{
    const connections={...(owner.connections||{}),[gap.key]:{...answer,...patch}};
    const taskId=`conn_${gap.key}`;
    let actions=(owner.actions||[]).filter(a=>a.id!==taskId);
    if(task) actions=[...actions,task];
    onSaveEvent({...owner,connections,actions});
  };
  // No "book it the day before" task for a transfer that's today or past.
  const pick=modeId=>{ save({mode:modeId,handled:true}, gap.date>localToday()?transferTask(gap,modeId):null); setOpen(false); };
  const suggest=async()=>{
    setLoading(true); setError(null);
    try{
      const res=await getTransferHelp({
        from:gap.fromPlace, to:gap.toPlace,
        fromAddress:gap.fromEvent?gap.fromAddress:home?.area,
        toAddress:gap.toEvent?gap.toAddress:home?.area,
        when:`${gap.date} ${gap.sortTime.replace("~","")}`,
        travelers:Math.max(1,(owner.travelerPassports||[]).length),
      });
      save({suggestion:res.suggestion,suggestedAt:res.suggestedAt});
      setOpen(true);
    }catch(e){
      console.error("Transfer suggestion failed:",e);
      setError("Couldn't look this up right now — try again in a moment.");
    }
    setLoading(false);
  };

  const chip={background:T.bgCard,border:`1px solid ${T.borderMid}`,color:T.textMid,borderRadius:20,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"};
  const mode=modeById(answer.mode);
  const sug=answer.suggestion;
  const handled=answer.handled&&!open;
  const mapUrl=directionsUrl(gap,home,answer.mode);

  return(
    <div style={{border:`1.5px dashed ${handled?"rgba(30,126,78,.3)":T.borderMid}`,borderRadius:10,padding:"9px 12px",marginBottom:6,background:handled?"#f8fdf9":"transparent"}}>
      <div style={{display:"flex",alignItems:"center",gap:8}}>
        <span style={{fontSize:14}}>{mode?mode.icon:"🧭"}</span>
        <div style={{flex:1,minWidth:0,fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
          {gap.fromPlace} → {gap.toPlace}
          {mode&&<span style={{color:T.green}}> · {mode.label}</span>}
          {!mode&&answer.handled&&<span style={{color:T.green}}> · ✓</span>}
        </div>
        {mapUrl&&<a href={mapUrl} target="_blank" rel="noopener noreferrer" style={{...chip,padding:"2px 8px",color:T.accent,textDecoration:"none",whiteSpace:"nowrap"}}>📍 Directions</a>}
        {handled&&segment&&transport&&costDraft===null&&<button onClick={()=>setCostDraft(answer.cost?String(answer.cost):"")} style={{...chip,padding:"2px 8px",color:answer.cost?T.green:T.accent}}>{answer.cost?`$${answer.cost}`:"+ $"}</button>}
        {handled&&<button onClick={()=>setOpen(true)} style={{...chip,padding:"2px 8px"}}>change</button>}
      </div>
      {costDraft!==null&&(
        <div style={{display:"flex",gap:5,alignItems:"center",marginTop:6}}>
          <input autoFocus inputMode="decimal" value={costDraft} onChange={e=>setCostDraft(e.target.value)} onKeyDown={e=>{if(e.key==="Enter")saveCost();}} placeholder="cost $"
            style={{width:90,background:"#fff",border:`1px solid ${T.border}`,borderRadius:6,padding:"4px 8px",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.text}}/>
          <button onClick={saveCost} style={{...chip,color:T.accent}}>Save to {segment}</button>
          <button onClick={()=>setCostDraft(null)} style={chip}>cancel</button>
        </div>
      )}
      {gap.warnings.map(w=>(
        <div key={w} style={{fontSize:10,color:T.yellow,fontFamily:"'DM Mono',monospace",marginTop:5}}>{w}</div>
      ))}
      {tips.map(n=>(
        <div key={n.id} style={{fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:5,whiteSpace:"pre-wrap"}}>📌 {n.place}: {n.notes}</div>
      ))}
      {!handled&&(<>
        {gap.needsTransfer&&(
          <div style={{display:"flex",flexWrap:"wrap",gap:5,marginTop:8}}>
            {TRANSFER_MODES.map(m=>(
              <button key={m.id} onClick={()=>pick(m.id)} style={{...chip,...(answer.mode===m.id?{background:T.accentBg,color:T.accent}:{})}}>{m.icon} {m.label}</button>
            ))}
          </div>
        )}
        <div style={{display:"flex",gap:5,marginTop:6}}>
          <button onClick={()=>{save({handled:true});setOpen(false);}} style={chip}>{gap.needsTransfer?"✓ Handled":"✓ Got it"}</button>
          {gap.needsTransfer&&(
            <button onClick={sug?()=>setOpen(o=>!o):suggest} disabled={loading} style={{...chip,color:T.accent}}>
              {loading?"Looking up…":sug?(open?"Hide suggestion":"✨ Suggestion"):"✨ Suggest"}
            </button>
          )}
        </div>
      </>)}
      {error&&<div style={{fontSize:10,color:T.red,fontFamily:"'DM Mono',monospace",marginTop:6}}>{error}</div>}
      {open&&sug&&(
        <div style={{marginTop:8,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px"}}>
          {sug.distance&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:6}}>{sug.distance}</div>}
          {(sug.options||[]).map((o,i)=>{
            const om=modeById(o.mode);
            return(
              <div key={i} onClick={om?()=>pick(om.id):undefined} style={{display:"flex",gap:8,padding:"5px 0",borderTop:i?`1px solid ${T.border}`:"none",cursor:om?"pointer":"default"}}>
                <span>{om?.icon||"•"}</span>
                <div style={{flex:1,fontSize:11,fontFamily:"'DM Mono',monospace",color:T.text}}>
                  {o.summary}
                  <div style={{fontSize:10,color:T.textLight}}>{[o.duration,o.cost].filter(Boolean).join(" · ")}</div>
                </div>
              </div>
            );
          })}
          {sug.recommended&&<div style={{fontSize:10,color:T.accent,fontFamily:"'DM Mono',monospace",marginTop:6}}>👉 {sug.recommended}</div>}
          {sug.tip&&<div style={{fontSize:10,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:4}}>💡 {sug.tip}</div>}
          <div style={{display:"flex",justifyContent:"space-between",marginTop:6}}>
            <span style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>tap an option to choose it</span>
            <button onClick={suggest} disabled={loading} style={{...chip,padding:"1px 7px",fontSize:9}}>{loading?"…":"🔄 refresh"}</button>
          </div>
        </div>
      )}
    </div>
  );
}

function ExpiryDayCard({event, travelers, onEdit, onViewImage}){
  const exp=event.checkOutDate||event.coverageEnd;
  const daysLeft=exp?Math.floor((new Date(exp)-new Date())/86400000):null;
  const warn=daysLeft!==null&&daysLeft<14;
  const images=(event.images||[]).filter(i=>i.downloadUrl);
  const [galleryOpen,setGalleryOpen]=useState(false);
  return(
    <div style={{background:warn?T.redBg:T.yellowBg,border:`1.5px solid ${warn?T.redBorder:"rgba(212,160,23,.3)"}`,borderRadius:10,padding:"10px 14px",marginBottom:6,display:"flex",alignItems:"center",gap:10}}>
      <span style={{fontSize:16}}>{warn?"⚠️":"📅"}</span>
      <div style={{flex:1}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:warn?T.red:T.text}}>
          {event.docType||event.policyCategory||"Document"} expires · {docDisplayName(event.venueName,travelers,event.travelerId,event.type==="policy"||event.docType==="Membership Card")||event.provider||""}
        </div>
        <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>
          {daysLeft!==null?`${daysLeft} days left`:exp}
        </div>
      </div>
      <div style={{display:"flex",gap:6,alignItems:"center"}}>
        {images.length>0&&(
          <button onClick={()=>setGalleryOpen(true)} style={{background:T.bgCard,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:12,cursor:"pointer"}}>
            🖼{images.length>1&&<span style={{fontSize:10,fontFamily:"'DM Mono',monospace"}}>{images.length}</span>}
          </button>
        )}
        <button onClick={()=>onEdit(event)} style={{background:T.bgCard,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>
      </div>
      {galleryOpen&&images.length>0&&<ImageGalleryPopup images={images} onClose={()=>setGalleryOpen(false)}/>}
    </div>
  );
}

// ─── DASHBOARD ────────────────────────────────────────────────────────────────
export function Dashboard({data,onEdit,onFlagClick,onAddEvent,onViewImage,onViewPassport,onToggleAction,onToggleItinerary,onQuickAdd,jumpToDate,onJumped,onSaveEvent,selfTravelerId,shownPlans=[],coverTargets={med:50000,evac:1000000},mediaOnTimeline=true,placeNotes=[],birthdayIds=null}){
  const todayRef=useRef(null);
  const dayRefs=useRef({});
  const todayStr=new Date().toISOString().slice(0,10);
  useEffect(()=>{
    if(todayRef.current){
      const headerH = document.querySelector('[data-header]')?.offsetHeight || 120;
      const top = todayRef.current.getBoundingClientRect().top + window.scrollY - headerH - 8;
      window.scrollTo({top, behavior:"instant"});
    }
  },[]);
  useEffect(()=>{
    if(!jumpToDate) return;
    if(dayRefs.current[jumpToDate]){
      const headerH = document.querySelector('[data-header]')?.offsetHeight || 120;
      const top = dayRefs.current[jumpToDate].getBoundingClientRect().top + window.scrollY - headerH - 8;
      window.scrollTo({top, behavior:"smooth"});
    }
    onJumped?.();
  },[jumpToDate]);
  const {events:timelineEvents,people}=timelineInputs(data,shownPlans,mediaOnTimeline,birthdayIds);
  const {byDate,sortedDates}=buildTimeline(timelineEvents,todayStr,"present",coverTargets,people);
  const home=homeFrom(data.events,selfTravelerId);
  // Count missing fields only on events actually rendered on this tab (past-
  // dated events with a missing field don't show here at all -- buildTimeline's
  // "present" mode excludes them -- so counting from the full data.events list
  // inflated this banner with fields the user could never find/tap on Timeline,
  // only over on History).
  const visibleEventIds=new Set(Object.values(byDate).flat().filter(i=>i.kind==="event").map(i=>i.event.id));
  const totalMissing=data.events.filter(e=>visibleEventIds.has(e.id)).reduce((a,e)=>a+getMissing(e).length,0)+data.travelers.reduce((a,t)=>a+getTravelerMissing(t).length,0);
  // Banner tap opens the soonest gap straight in the editor, field focused.
  const firstMissing=(()=>{
    const ev=data.events.filter(e=>visibleEventIds.has(e.id)&&getMissing(e).length).sort((a,b)=>(a.date||"9").localeCompare(b.date||"9"))[0];
    if(ev) return {obj:ev,m:getMissing(ev)[0],label:`${EVENT_LABELS[ev.type]||ev.type}${ev.date?` · ${fmt(ev.date)}`:""} — ${getMissing(ev)[0].label}`};
    const tr=data.travelers.find(t=>getTravelerMissing(t).length);
    return tr?{obj:tr,m:getTravelerMissing(tr)[0],label:`${tr.name} — ${getTravelerMissing(tr)[0].label}`}:null;
  })();

  const renderItems=(items,date)=>items.map((item,idx)=>
    item.kind==="event"&&item.event.draft ? (
      <div key={item.event.id} style={{position:"relative",opacity:.6,outline:`1.5px dashed ${T.yellow}`,outlineOffset:-1,borderRadius:12,marginBottom:6}}>
        <div style={{position:"absolute",top:6,right:8,zIndex:1,fontSize:9,background:T.yellowBg,color:T.yellow,padding:"1px 6px",borderRadius:20,fontFamily:"'DM Mono',monospace"}}>📝 DRAFT · {item.event.draftPlan}</div>
        <EventDayCard event={item.event} visas={[]} travelers={data.travelers} coveringPolicy={null} onEdit={onEdit} onFlagClick={onFlagClick} onAddVisa={()=>{}} onViewVisa={()=>{}} onViewImage={onViewImage} onToggleAction={onToggleAction} onViewPassport={onViewPassport} onToggleItinerary={onToggleItinerary} onSaveEvent={onSaveEvent}/>
      </div>
    )
    : item.kind==="event" ? <EventDayCard key={item.event.id} event={item.event} visas={[]} travelers={data.travelers} coveringPolicy={findCoveringPolicy(data.events,item.event)} onEdit={onEdit} onFlagClick={onFlagClick} onAddVisa={()=>{}} onViewVisa={()=>{}} onViewImage={onViewImage} onToggleAction={onToggleAction} onViewPassport={onViewPassport} onToggleItinerary={onToggleItinerary} onSaveEvent={onSaveEvent}/>
    : item.kind==="checkout" ? <HotelCheckoutCard key={`co_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="debark" ? <CruiseDebarkCard key={`db_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="return" ? <CarRentalReturnCard key={`ret_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="arrive" ? <FlightArrivalCard key={`arr_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="expiry" ? <ExpiryDayCard key={`exp_${item.event.id}`} event={item.event} travelers={data.travelers} onEdit={onEdit} onViewImage={onViewImage}/>
    : item.kind==="gap" ? <GapCard key={`gap_${item.gap.key}`} gap={item.gap} home={home} onSaveEvent={onSaveEvent} placeNotes={placeNotes} transport={data.events.find(e=>e.type==="utility_account"&&e.utilityType==="transportation")}/>
    : item.kind==="episode" ? <EpisodeLine key={`ep_${item.event.id}_${item.drop.ep}`} drop={item.drop} event={item.event} onEdit={onEdit}/>
    : item.kind==="birthday" ? <BirthdayLine key={`bd_${item.person.name}_${item.ahead?"a":"d"}`} {...item} onOpen={item.person.note?()=>onEdit(item.person.note):null}/>
    : item.kind==="returnLeg" ? <ReturnLegLine key={`rl_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="coverage" ? <CoverageCard key={`cov_${item.trip.first.id}`} trip={item.trip} allEvents={data.events} targets={coverTargets} onSaveEvent={onSaveEvent} onEdit={onEdit}/>
    : <ActionDayCard key={`${item.action.id}_${idx}`} action={item.action} event={item.event} onToggle={onToggleAction} onEditEvent={onEdit} onQuickAdd={onQuickAdd} onSaveEvent={onSaveEvent}/>
  );

  return(
    <div>
      {totalMissing>0&&<div onClick={()=>firstMissing&&onFlagClick(firstMissing.obj,firstMissing.m)} style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:10,padding:"10px 14px",marginBottom:14,display:"flex",alignItems:"center",gap:10,cursor:firstMissing?"pointer":"default"}}><span style={{fontSize:16}}>⚠️</span><div style={{flex:1,minWidth:0}}><div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.red}}>{totalMissing} {totalMissing===1?"field":"fields"} missing</div><div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{firstMissing?`Tap to fill: ${firstMissing.label}`:"Tap red tags to fill in"}</div></div>{firstMissing&&<span style={{color:T.red,fontSize:16}}>›</span>}</div>}
      {sortedDates.map(date=>{
        const items=byDate[date];
        const isToday=date===todayStr;
        const isPast=date<todayStr&&date!=="No date";
        const dm=items.filter(i=>i.kind==="event").reduce((a,{event:e})=>a+getMissing(e).length,0);
        const pendingActions=items.filter(i=>i.kind==="action"&&!i.action.done).length;
        const yearColor=items.find(i=>i.event)?.event?.yearColor;
        return(
          <div key={date} ref={el=>{dayRefs.current[date]=el;if(isToday)todayRef.current=el;}} style={{opacity:isPast?.75:1}}>
            <DayCard date={date} isToday={isToday} dm={dm} pendingActions={pendingActions} yearColor={yearColor}>
              {renderItems(items,date)}
            </DayCard>
          </div>
        );
      })}
      {data.events.length===0&&<div style={{textAlign:"center",padding:"40px 0",color:T.textLight,fontFamily:"'DM Mono',monospace",fontSize:13}}>No events yet.<br/><br/><button onClick={onAddEvent} style={{marginTop:8,background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"10px 24px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,cursor:"pointer"}}>+ Add first event</button></div>}
    </div>
  );
}


// ─── TRAVELERS TAB ────────────────────────────────────────────────────────────
// ─── PLACE NOTES ──────────────────────────────────────────────────────────────
// Your own tips for a place ("Galveston: take the cruise shuttle to the
// airport, rent the car there"), kept in settings.placeNotes =
// [{id, place, notes}]. A note also shows on any transfer card that starts
// or ends at that place (placeNotesFor).
function placeNotesFor(notes, ...texts){
  const hay=texts.filter(Boolean).join(" ").toLowerCase();
  return (notes||[]).filter(n=>n.place&&n.notes&&hay.includes(n.place.trim().toLowerCase()));
}
