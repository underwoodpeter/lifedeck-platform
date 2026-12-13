import { useState } from "react";
import { NUM_FONT, T } from "../lib/theme";
import { fmt, fmtMonthYear } from "../lib/format";
import { showSchedule, showName, seasonOf } from "../lib/shows";
import { ShowLookupButton } from "../components/shared";

export function WatchListTab({events,onEdit,onSaveEvent,onAdd,onTimeline=true,onToggleTimeline}){
  const todayStr=new Date().toLocaleDateString("en-CA");
  const media=(events||[]).filter(e=>e.type==="movie");
  const lastDate=e=>[showSchedule(e,todayStr)?.finale||e.date,e.watchDate].filter(Boolean).sort().pop();
  const key=e=>e.watchDate||e.date;
  // Something you added stays "to watch" until you mark it watched, even
  // once it's out -- only a theater ticket is over when its date passes.
  const done=e=>e.watched||(e.venueAddress&&lastDate(e)&&lastDate(e)<todayStr);
  const upcoming=media.filter(e=>key(e)>=todayStr&&!done(e)).sort((a,b)=>(key(a)+(a.callTime||"")).localeCompare(key(b)+(b.callTime||"")));
  const outNow=media.filter(e=>key(e)&&key(e)<todayStr&&!done(e)).sort((a,b)=>key(b).localeCompare(key(a)));
  // A to z by show, then its seasons in order (the bare name -- its next season -- first).
  const t=e=>e.movieTitle||e.title||"";
  const undated=media.filter(e=>!key(e)&&!e.watched).sort((a,b)=>showName(t(a)).localeCompare(showName(t(b)),undefined,{sensitivity:"base",numeric:true})||(seasonOf(t(a))??0)-(seasonOf(t(b))??0));
  const past=media.filter(done).sort((a,b)=>(b.date||"").localeCompare(a.date||""));
  const [showPast,setShowPast]=useState(false);
  const daysTo=d=>Math.round((new Date(d+"T12:00:00")-new Date(todayStr+"T12:00:00"))/864e5);
  const mono={fontFamily:"'DM Mono',monospace"};
  const chip={background:T.bgCard,border:`1px solid ${T.borderMid}`,color:T.textMid,borderRadius:20,padding:"2px 9px",fontSize:10,...mono,cursor:"pointer"};
  const Row=({e})=>{
    const d=key(e)?daysTo(key(e)):null;
    const sch=showSchedule(e,todayStr);
    const when=d==null?"date TBD":sch?.airing&&!e.watchDate?"airing now":d===0?"today":d===1?"tomorrow":d>0?`in ${d} days`:"out now";
    return(
      <div style={{display:"flex",alignItems:"center",gap:"6px 10px",flexWrap:"wrap",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"9px 12px",marginBottom:6,opacity:done(e)?.6:1}}>
        <span style={{fontSize:18}}>🎬</span>
        <div style={{flex:"1 1 180px",minWidth:0,cursor:"pointer"}} onClick={()=>onEdit(e)}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>{e.movieTitle||e.title||"Untitled"}</div>
          <div style={{fontSize:10,color:T.textLight,...mono,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
            {[!e.date&&e.venueName==="In theaters"?"In the works":e.venueName,e.date&&fmt(e.date),e.callTime,e.notes].filter(Boolean).join(" · ")}
          </div>
          {sch?.label&&<div style={{fontSize:10,color:T.textMid,...mono}}>📺 {sch.label}</div>}
          {e.watchDate&&<div style={{fontSize:10,color:T.green,...mono}}>🍿 watching {fmt(e.watchDate)}{e.date&&e.date!==e.watchDate?` · out ${fmt(e.date)}`:""}</div>}
        </div>
        <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",justifyContent:"flex-end",marginLeft:"auto"}}>
          {when&&!done(e)&&<span style={{fontSize:10,color:d!=null&&d<=7?T.green:T.textMid,...mono,whiteSpace:"nowrap"}}>{when}</span>}
          {!e.venueAddress&&!done(e)&&(!e.date||(e.episodes&&!e.releaseCadence))&&<ShowLookupButton event={e} onResult={onSaveEvent} label="🔍 look up"/>}
          {onTimeline&&!e.venueAddress&&!done(e)&&<label title="Show on the Timeline" style={{display:"inline-flex",alignItems:"center",gap:4,fontSize:10,color:T.textMid,...mono,cursor:"pointer",whiteSpace:"nowrap"}}>
            <input type="checkbox" checked={!e.hideFromTimeline} onChange={()=>onSaveEvent({...e,hideFromTimeline:!e.hideFromTimeline})}/>timeline
          </label>}
          <button onClick={()=>onSaveEvent({...e,watched:!e.watched})} style={{...chip,whiteSpace:"nowrap"}}>{e.watched?"✓ watched":"mark watched"}</button>
        </div>
      </div>
    );
  };
  const months=[...new Set(upcoming.map(e=>key(e).slice(0,7)))];
  const Head=({children})=><div style={{fontSize:9,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,margin:"14px 0 6px",...mono}}>{children}</div>;
  return(
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:16,flexWrap:"wrap",marginBottom:8}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Watch List</div>
          <div style={{fontSize:10,color:T.textLight,...mono,marginTop:2}}>Shows & movies · email a screenshot with "remind me" in the subject</div>
        </div>
        <div style={{display:"flex",gap:20,alignItems:"flex-end"}}>
          <div style={{textAlign:"right"}}>
            <div style={{...NUM_FONT,fontSize:20,color:T.text,lineHeight:1}}>{upcoming.length+outNow.length+undated.length}</div>
            <div style={{fontSize:9,letterSpacing:".08em",textTransform:"uppercase",color:T.textLight,marginTop:3}}>To watch</div>
          </div>
          {onToggleTimeline&&<label style={{display:"inline-flex",alignItems:"center",gap:5,fontSize:10,color:onTimeline?T.green:T.textLight,...mono,cursor:"pointer",whiteSpace:"nowrap"}}>
            <input type="checkbox" checked={onTimeline} onChange={onToggleTimeline}/>On Timeline
          </label>}
          <button onClick={onAdd} style={chip}>+ Add</button>
        </div>
      </div>
      {media.length===0&&<div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14,fontSize:11,color:T.textLight,...mono}}>Nothing yet.</div>}
      {outNow.length>0&&<><Head>Out now — ready to watch</Head>{outNow.map(e=><Row key={e.id} e={e}/>)}</>}
      {months.map(m=>(
        <div key={m}>
          <Head>{fmtMonthYear(m+"-01")}</Head>
          {upcoming.filter(e=>key(e).startsWith(m)).map(e=><Row key={e.id} e={e}/>)}
        </div>
      ))}
      {undated.length>0&&<><Head>No date yet</Head>{undated.map(e=><Row key={e.id} e={e}/>)}</>}
      {past.length>0&&<>
        <button onClick={()=>setShowPast(v=>!v)} style={{...chip,marginTop:14}}>{showPast?"Hide":"Show"} watched ({past.length})</button>
        {showPast&&<div style={{marginTop:8}}>{past.map(e=><Row key={e.id} e={e}/>)}</div>}
      </>}
    </div>
  );
}
