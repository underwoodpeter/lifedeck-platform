import { T } from "../lib/theme";

// ─── WATCHES TAB ──────────────────────────────────────────────────────────────
export function WatchesTab({watches, onAdd, onEdit, onDelete, onToggle, onRunNow}){
  return(
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>AI Watches</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>Checks the web daily · creates events when triggered</div>
        </div>
        <button onClick={onAdd} style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"6px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>+ Watch</button>
      </div>

      {watches.length===0&&(
        <div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:32,marginBottom:12}}>👁</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8}}>No watches yet</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.7,marginBottom:16}}>
            Define a trigger and LifeDeck checks the web daily.<br/>
            When it fires, an event is created automatically.
          </div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",background:T.bgCardAlt,borderRadius:8,padding:"10px 14px",textAlign:"left",marginBottom:16}}>
            Example: "AWS re:Invent 2026 CFP opens"<br/>
            Query: "AWS re:Invent 2026 call for proposals"<br/>
            Trigger: "CFP submissions are open"
          </div>
          <button onClick={onAdd} style={{background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"10px 24px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>+ Add first watch</button>
        </div>
      )}

      {watches.map(w=>{
        const statusColor = w.fired ? T.green : w.active ? T.accent : T.textLight;
        const statusLabel = w.fired ? "✓ fired" : w.active ? "active" : "paused";
        return(
          <div key={w.id} style={{background:T.bgCard,border:`1px solid ${w.fired?T.greenBorder||"#c8e8c0":T.border}`,borderRadius:12,padding:"14px 16px",marginBottom:10}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:8}}>
              <div style={{flex:1,minWidth:0}}>
                <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}>
                  <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text}}>{w.name}</div>
                  <span style={{fontSize:10,background:w.fired?"#eafaf1":w.active?T.accentBg:T.bgCardAlt,color:statusColor,padding:"2px 8px",borderRadius:20,fontFamily:"'DM Mono',monospace",flexShrink:0}}>{statusLabel}</span>
                </div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:2}}>🔍 {w.query}</div>
                <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:2}}>⚡ {w.trigger}</div>
                {w.lastChecked&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:4}}>Last checked {w.lastChecked.slice(0,10)} · {w.lastResult||"no result"}</div>}
                {w.firedEvidence&&<div style={{fontSize:11,color:T.green,fontFamily:"'DM Mono',monospace",marginTop:4}}>✓ {w.firedEvidence}</div>}
              </div>
            </div>
            <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
              <button onClick={()=>onRunNow(w)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.accent,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>▶ Run now</button>
              <button onClick={()=>onToggle(w)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>{w.active?"⏸ Pause":"▶ Resume"}</button>
              {w.fired&&<button onClick={()=>onToggle({...w,fired:false,active:true})} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>↺ Reset</button>}
              <button onClick={()=>onEdit(w)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>
              <button onClick={()=>onDelete(w.id)} style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>delete</button>
            </div>
          </div>
        );
      })}

      <div style={{marginTop:16,fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textAlign:"center",lineHeight:1.6}}>
        Runs daily at 8am UTC · powered by Tavily + Claude<br/>
        Switch to Bedrock web search: set SEARCH_PROVIDER=bedrock when available
      </div>
    </div>
  );
}
