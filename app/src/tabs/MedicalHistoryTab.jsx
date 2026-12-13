import { useState } from "react";
import { T } from "../lib/theme";
import { fmt } from "../lib/format";

function medicalRecordsOf(events){
  return (events||[]).filter(e=>e.type==="document"&&e.docType==="Medical Record").sort((a,b)=>(b.date||"").localeCompare(a.date||""));
}
// Moved here from the traveler popup -- one tappable row per record.
function MedicalRecordsList({records,onEdit}){
  if(!records.length) return null;
  return(
    <div style={{marginBottom:14}}>
      <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".06em",marginBottom:6}}>Medical records</div>
      {records.map(r=>(
        <div key={r.id} onClick={()=>onEdit(r)} style={{display:"flex",justifyContent:"space-between",gap:10,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"8px 12px",marginBottom:6,cursor:"pointer"}}>
          <span style={{fontSize:12,color:T.text,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>📄 {r.venueName||r.issuedBy||"Medical record"}</span>
          <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{r.date?fmt(r.date):""}{(r.images||[]).length?` · ${(r.images||[]).length} file${(r.images||[]).length===1?"":"s"}`:""}</span>
        </div>
      ))}
    </div>
  );
}

function medicalDocsOf(events){
  return (events||[]).filter(e=>e.type==="document"&&e.docType==="Medicare Summary Notice / EOB"&&(e.procedures||[]).length);
}
function medicalProceduresFlat(docs){
  const rows=[];
  docs.forEach(doc=>(doc.procedures||[]).forEach(p=>rows.push({...p, eventId:doc.id, statementDate:doc.date})));
  return rows.sort((a,b)=>(b.date||b.statementDate||"").localeCompare(a.date||a.statementDate||""));
}
function medicalProviders(rows){
  const seen=new Set();
  rows.forEach(r=>{ if(r.provider) seen.add(r.provider); });
  return [...seen].sort();
}
function medicalMoneyFmt(n){ return n==null||n===""?"—":`$${Number(n).toFixed(2)}`; }
function medicalDateShort(d){
  if(!d) return "—";
  try{ const dt=new Date(`${d}T12:00:00`); return dt.toLocaleDateString("en-US",{month:"short",day:"numeric"}); }
  catch{ return d; }
}

// One-line collapsed summary (date · provider · procedure · billed, all
// ellipsis-truncated to fit a phone width) that expands in place into the
// full provider/procedure text plus the billed/approved/paid/you-owe grid
// -- a fixed-column table doesn't fit a phone screen without horizontal
// scroll, and procedure descriptions are long enough that wrapping them
// inline makes every row several lines tall. This keeps the list scannable
// at a glance, full detail one tap away.
function MedicalHistoryRow({r,onOpenStatement}){
  const [open,setOpen]=useState(false);
  return(
    <div style={{borderBottom:`1px solid ${T.border}`}}>
      <div onClick={()=>setOpen(o=>!o)} style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",cursor:"pointer"}}>
        <span style={{flexShrink:0,width:38,fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{medicalDateShort(r.date||r.statementDate)}</span>
        <span style={{flex:"1 1 0",minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",fontSize:11,color:T.text,fontFamily:"'DM Mono',monospace"}}>{r.procedure||"—"}</span>
        <span style={{flexShrink:0,fontSize:11,fontWeight:600,color:T.text,fontFamily:"'DM Mono',monospace",fontVariantNumeric:"tabular-nums"}}>{medicalMoneyFmt(r.billed)}</span>
        <span style={{flexShrink:0,fontSize:9,color:T.textLight}}>{open?"▴":"▾"}</span>
      </div>
      {open&&(
        <div style={{padding:"0 10px 12px 10px"}}>
          <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",lineHeight:1.5,marginBottom:8}}>{r.provider||"—"}</div>
          <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:6,marginBottom:8}}>
            {[["Billed",r.billed,T.textMid],["Approved",r.approved,T.textMid],["Paid",r.paid,T.textMid],["You Owe",r.patientResponsibility,T.text]].map(([lbl,val,color])=>(
              <div key={lbl} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 7px"}}>
                <div style={{fontSize:8,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".05em",marginBottom:2}}>{lbl}</div>
                <div style={{fontSize:11,fontWeight:600,color,fontFamily:"'DM Mono',monospace"}}>{medicalMoneyFmt(val)}</div>
              </div>
            ))}
          </div>
          {onOpenStatement&&(
            <button onClick={onOpenStatement} style={{background:"none",border:"none",color:T.accent,fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",padding:0}}>Edit statement →</button>
          )}
        </div>
      )}
    </div>
  );
}

export function MedicalHistoryTab({events,onEdit}){
  const [providerFilter,setProviderFilter]=useState(null);
  const docs=medicalDocsOf(events);
  const records=medicalRecordsOf(events);
  const allRows=medicalProceduresFlat(docs);
  const providers=medicalProviders(allRows);
  const rows=providerFilter?allRows.filter(r=>r.provider===providerFilter):allRows;

  const totals=rows.reduce((acc,r)=>({
    billed:acc.billed+(Number(r.billed)||0),
    approved:acc.approved+(Number(r.approved)||0),
    paid:acc.paid+(Number(r.paid)||0),
    patientResponsibility:acc.patientResponsibility+(Number(r.patientResponsibility)||0),
  }),{billed:0,approved:0,paid:0,patientResponsibility:0});

  if(docs.length===0){
    return(
      <div style={{padding:"0 0 40px"}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text,marginBottom:14}}>Medical History</div>
        <MedicalRecordsList records={records} onEdit={onEdit}/>
        <div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:32,marginBottom:12}}>🏥</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8}}>No procedures on file yet</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.7}}>Approving a Medicare Summary Notice / EOB from the Inbox populates this automatically, or add one manually as a Document (type "Medicare Summary Notice / EOB").</div>
        </div>
      </div>
    );
  }

  return(
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:16,flexWrap:"wrap",marginBottom:14}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Medical History</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{docs.length} statement{docs.length===1?"":"s"} · {allRows.length} procedure{allRows.length===1?"":"s"}</div>
        </div>
      </div>

      <MedicalRecordsList records={records} onEdit={onEdit}/>

      <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:8,marginBottom:14}}>
        {[["Billed",totals.billed,T.text],["Approved",totals.approved,T.text],["Paid",totals.paid,T.text],["You Owe",totals.patientResponsibility,T.red]].map(([lbl,val,color])=>(
          <div key={lbl} style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"9px 10px"}}>
            <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".06em",marginBottom:3}}>{lbl}</div>
            <div style={{fontSize:14,fontWeight:700,color,fontFamily:"'DM Mono',monospace"}}>${val.toFixed(2)}</div>
          </div>
        ))}
      </div>

      {providers.length>1&&(
        <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:4}}>
          <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Provider</label>
          <select value={providerFilter||""} onChange={e=>setProviderFilter(e.target.value||null)}
            style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none",marginBottom:12}}>
            <option value="">All providers ({allRows.length})</option>
            {providers.map(p=><option key={p} value={p}>{p}</option>)}
          </select>
        </div>
      )}

      <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14,overflow:"hidden"}}>
        {rows.map((r,i)=>(
          <MedicalHistoryRow key={r.id||i} r={r}
            onOpenStatement={()=>{const d=docs.find(d=>d.id===r.eventId); if(d) onEdit(d);}}/>
        ))}
      </div>
    </div>
  );
}
