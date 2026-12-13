import { useState } from "react";
import { T, TYPE_COLORS } from "../lib/theme";

// ─── WISHLIST TAB ─────────────────────────────────────────────────────────────
export function WishlistTab({items,onEdit,onAdd}){
  const [query,setQuery]=useState("");
  const [selfGuidedOnly,setSelfGuidedOnly]=useState(false);

  const q=query.trim().toLowerCase();
  const filtered=items.filter(i=>{
    if(selfGuidedOnly&&!i.selfGuided) return false;
    if(!q) return true;
    return [i.venueName,i.location,i.country,i.activityType,i.notes].some(f=>(f||"").toLowerCase().includes(q));
  });

  const byCountry=new Map();
  filtered.forEach(i=>{
    const key=i.country||"Unsorted";
    if(!byCountry.has(key)) byCountry.set(key,[]);
    byCountry.get(key).push(i);
  });
  const countries=[...byCountry.keys()].sort((a,b)=>a.localeCompare(b));
  countries.forEach(c=>byCountry.get(c).sort((a,b)=>(a.countryRank||99)-(b.countryRank||99)));

  // At the top and the bottom of the list, so it's at hand on a long one.
  const addBtn=mt=>(
    <button onClick={onAdd} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"12px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,cursor:"pointer",marginTop:mt,marginBottom:mt?0:14}}>+ Add adventure</button>
  );

  return(
    <div>
      {addBtn(0)}
      <div style={{display:"flex",gap:8,marginBottom:14}}>
        <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search name, location, type..."
          style={{flex:1,background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}/>
        <button onClick={()=>setSelfGuidedOnly(s=>!s)} style={{background:selfGuidedOnly?T.accentBg:T.bgCardAlt,border:`1px solid ${selfGuidedOnly?T.accent:T.border}`,color:selfGuidedOnly?T.accent:T.textMid,borderRadius:8,padding:"0 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",whiteSpace:"nowrap"}}>self-guided</button>
      </div>

      {filtered.length===0&&(
        <div style={{textAlign:"center",padding:"40px 0",color:T.textLight,fontFamily:"'DM Mono',monospace",fontSize:12}}>
          {items.length===0?"No adventures saved yet":"No matches"}
        </div>
      )}

      {countries.map(country=>(
        <div key={country} style={{marginBottom:18}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:13,color:T.textMid,marginBottom:8}}>
            {country} <span style={{color:T.textLight,fontWeight:400}}>({byCountry.get(country).length})</span>
          </div>
          {byCountry.get(country).map(item=>(
            <div key={item.id} onClick={()=>onEdit(item)} style={{background:T.bgCard,border:`1px solid ${T.border}`,borderLeft:`3px solid ${TYPE_COLORS.wishlist}`,borderRadius:10,padding:"12px 14px",marginBottom:8,cursor:"pointer",boxShadow:"0 1px 4px rgba(15,39,68,.06)"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text}}>{item.venueName||"Untitled"}</div>
                {item.rating&&<div style={{fontSize:11,color:"#c9a227",whiteSpace:"nowrap",fontFamily:"'DM Mono',monospace"}}>{"★".repeat(Math.round(item.rating))}</div>}
              </div>
              <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{item.location}{item.activityType?` · ${item.activityType}`:""}</div>
              <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:8}}>
                {item.difficulty&&<span style={{fontSize:10,background:T.bgCardAlt,color:T.textMid,padding:"2px 8px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${T.border}`}}>{item.difficulty}</span>}
                {item.accessCost&&<span style={{fontSize:10,background:T.bgCardAlt,color:T.textMid,padding:"2px 8px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${T.border}`}}>{item.accessCost}</span>}
                {item.selfGuided&&<span style={{fontSize:10,background:T.accentBg,color:T.accent,padding:"2px 8px",borderRadius:20,fontFamily:"'DM Mono',monospace"}}>self-guided</span>}
                {item.gearRental&&<span style={{fontSize:10,background:T.accentBg,color:T.accent,padding:"2px 8px",borderRadius:20,fontFamily:"'DM Mono',monospace"}}>gear rental</span>}
              </div>
              {item.notes&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:8,lineHeight:1.4}}>{item.notes}</div>}
            </div>
          ))}
        </div>
      ))}

      {addBtn(4)}
    </div>
  );
}
