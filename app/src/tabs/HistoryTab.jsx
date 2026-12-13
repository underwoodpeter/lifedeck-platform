import { useRef, useEffect } from "react";
import { T } from "../lib/theme";
import { findCoveringPolicy, getMissing } from "../lib/travel";
import { buildTimeline } from "../lib/timeline";
import { EventDayCard, HotelCheckoutCard, CruiseDebarkCard, CarRentalReturnCard, FlightArrivalCard, EpisodeLine, ReturnLegLine, ActionDayCard, DayCard } from "../components/cards";

// ─── HISTORY TAB ──────────────────────────────────────────────────────────────
export function HistoryTab({data,onEdit,onViewImage,onToggleAction,onToggleItinerary,onViewPassport,jumpToDate,onJumped,onSaveEvent}){
  const todayStr=new Date().toISOString().slice(0,10);
  const {byDate,sortedDates}=buildTimeline(data.events.filter(e=>!e.draft),todayStr,"history");
  const reversed=[...sortedDates].reverse();
  const dayRefs=useRef({});
  useEffect(()=>{
    if(!jumpToDate) return;
    if(dayRefs.current[jumpToDate]){
      const headerH = document.querySelector('[data-header]')?.offsetHeight || 120;
      const top = dayRefs.current[jumpToDate].getBoundingClientRect().top + window.scrollY - headerH - 8;
      window.scrollTo({top, behavior:"smooth"});
    }
    onJumped?.();
  },[jumpToDate]);
  const renderItems=(items,date)=>items.map((item,idx)=>
    item.kind==="event" ? <EventDayCard key={item.event.id} event={item.event} visas={[]} travelers={data.travelers} coveringPolicy={findCoveringPolicy(data.events,item.event)} onEdit={onEdit} onFlagClick={()=>{}} onAddVisa={()=>{}} onViewVisa={()=>{}} onViewImage={onViewImage} onToggleAction={onToggleAction} onViewPassport={onViewPassport} onToggleItinerary={onToggleItinerary} onSaveEvent={onSaveEvent}/>
    : item.kind==="checkout" ? <HotelCheckoutCard key={`co_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="debark" ? <CruiseDebarkCard key={`db_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="return" ? <CarRentalReturnCard key={`ret_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="arrive" ? <FlightArrivalCard key={`arr_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : item.kind==="episode" ? <EpisodeLine key={`ep_${item.event.id}_${item.drop.ep}`} drop={item.drop} event={item.event} onEdit={onEdit}/>
    : item.kind==="returnLeg" ? <ReturnLegLine key={`rl_${item.event.id}`} event={item.event} onEdit={onEdit}/>
    : <ActionDayCard key={`${item.action.id}_${idx}`} action={item.action} event={item.event} onToggle={onToggleAction} onEditEvent={onEdit} onSaveEvent={onSaveEvent}/>
  );
  if(reversed.length===0) return <div style={{textAlign:"center",padding:"40px 0",color:T.textLight,fontFamily:"'DM Mono',monospace",fontSize:13}}>No history yet.<br/>Events older than 1 day appear here.</div>;
  return(
    <div>
      {reversed.map(date=>{
        const items=byDate[date];
        const dm=items.filter(i=>i.kind==="event").reduce((a,{event:e})=>a+getMissing(e).length,0);
        const yearColor=items.find(i=>i.event)?.event?.yearColor;
        return(
          <div key={date} ref={el=>{dayRefs.current[date]=el;}} style={{opacity:.8}}>
            <DayCard date={date} isToday={false} dm={0} pendingActions={0} yearColor={yearColor}>
              {renderItems(items,date)}
            </DayCard>
          </div>
        );
      })}
    </div>
  );
}
