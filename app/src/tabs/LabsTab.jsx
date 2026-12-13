import { useState } from "react";
import { T } from "../lib/theme";
import { uid } from "../lib/format";

// ── Lab trends ──────────────────────────────────────────────────────────────
// A lab draw is a call-type Event (category "Lab Work"), each test result an
// entry in its outcomes[]. Both views below are computed from that one
// source, not stored separately -- the "store each year/lab as a single
// event?" question resolved to: store once per draw, derive both reads.
function labEventsOf(events){
  return (events||[]).filter(e=>e.type==="call"&&e.category==="Lab Work"&&e.date&&(e.outcomes||[]).length)
    .sort((a,b)=>a.date.localeCompare(b.date));
}
function labAllLabels(labEvents){
  const seen=new Set(), order=[];
  labEvents.forEach(e=>(e.outcomes||[]).forEach(o=>{ if(o.label&&!seen.has(o.label)){seen.add(o.label);order.push(o.label);} }));
  return order;
}
function labTrendSeries(labEvents,label){
  return labEvents
    .map(e=>{ const o=(e.outcomes||[]).find(o=>o.label===label); return o?{date:e.date,value:Number(o.value),range:o.range,evaluation:o.evaluation}:null; })
    .filter(r=>r&&!isNaN(r.value));
}
function labEvalColor(evaluation){
  if(evaluation==="high") return T.red;
  if(evaluation==="low") return T.yellow;
  return T.green;
}
function parseLabRange(range){
  if(!range) return null;
  const m=String(range).match(/^<\s*([\d.]+)$/);
  if(m) return {lo:null,hi:Number(m[1])};
  const m2=String(range).match(/^([\d.]+)\s*-\s*([\d.]+)$/);
  if(m2) return {lo:Number(m2[1]),hi:Number(m2[2])};
  return null;
}

function LabTrendChart({series}){
  const [selected,setSelected]=useState(series.length-1);
  if(series.length===0) return <div style={{textAlign:"center",padding:"30px 0",color:T.textLight,fontFamily:"'DM Mono',monospace",fontSize:12}}>No numeric results for this label.</div>;

  const W=680,H=220,padL=44,padR=16,padT=16,padB=28;
  const values=series.map(s=>s.value);
  const ranges=series.map(s=>parseLabRange(s.range)).filter(Boolean);
  const rangeLo=ranges.length?Math.min(...ranges.map(r=>r.lo??Infinity).filter(v=>v!==Infinity)):null;
  const rangeHi=ranges.length?Math.max(...ranges.map(r=>r.hi)):null;
  const lo=Math.min(...values, rangeLo??Infinity, Infinity)===Infinity?Math.min(...values):Math.min(...values,rangeLo??Math.min(...values));
  const hiRaw=Math.max(...values, rangeHi??-Infinity);
  const pad=(hiRaw-lo)*0.12||1;
  const yMin=Math.max(0,lo-pad), yMax=hiRaw+pad;
  // series[] is oldest-first (ascending by date) -- flipped here so the
  // most recent draw renders on the left, oldest on the right.
  const x=i=>W-padR-(series.length===1?0:(i/(series.length-1))*(W-padL-padR));
  const y=v=>padT+(1-(v-yMin)/(yMax-yMin||1))*(H-padT-padB);

  const pathD=series.map((s,i)=>`${i===0?"M":"L"}${x(i).toFixed(1)},${y(s.value).toFixed(1)}`).join(" ");
  const sel=series[selected];

  return(
    <div>
      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{display:"block",overflow:"visible"}}>
        {rangeLo!=null&&rangeHi!=null&&(
          <rect x={padL} y={y(rangeHi)} width={W-padL-padR} height={Math.max(0,y(rangeLo)-y(rangeHi))} fill={T.accentBg} opacity="0.5"/>
        )}
        <line x1={padL} y1={H-padB} x2={W-padR} y2={H-padB} stroke={T.border} strokeWidth="1"/>
        <text x={4} y={y(yMax)+4} fontSize="9" fontFamily="'DM Mono',monospace" fill={T.textLight}>{yMax.toFixed(0)}</text>
        <text x={4} y={y(yMin)+4} fontSize="9" fontFamily="'DM Mono',monospace" fill={T.textLight}>{yMin.toFixed(0)}</text>
        <path d={pathD} fill="none" stroke={T.accent} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        {series.map((s,i)=>(
          <circle key={i} cx={x(i)} cy={y(s.value)} r={selected===i?6:4}
            fill={labEvalColor(s.evaluation)} stroke={T.bgCard} strokeWidth="2"
            style={{cursor:"pointer"}} onClick={()=>setSelected(i)}/>
        ))}
        {series.map((s,i)=>(i===0||i===series.length-1||i===selected)&&(
          <text key={"d"+i} x={x(i)} y={H-padB+16} fontSize="9" fontFamily="'DM Mono',monospace" fill={T.textLight} textAnchor="middle">{s.date.slice(0,4)}</text>
        ))}
      </svg>
      {sel&&(
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:8,padding:"8px 12px",background:T.bgCardAlt,borderRadius:8,fontFamily:"'DM Mono',monospace",fontSize:12}}>
          <span style={{color:T.textLight}}>{sel.date}</span>
          <span style={{fontWeight:700,color:labEvalColor(sel.evaluation),fontVariantNumeric:"tabular-nums"}}>{sel.value}{sel.range?` (ref ${sel.range})`:""}</span>
        </div>
      )}
    </div>
  );
}

export function LabsTab({events,onEdit,onImportLabs}){
  const [view,setView]=useState("trend");
  const [label,setLabel]=useState(null);
  const [showImport,setShowImport]=useState(false);
  const labEvents=labEventsOf(events);
  const labels=labAllLabels(labEvents);
  const activeLabel=label&&labels.includes(label)?label:labels[0];

  if(labEvents.length===0){
    return(
      <div style={{padding:"0 0 40px"}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text,marginBottom:14}}>Labs</div>
        <div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:32,marginBottom:12}}>🧪</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8}}>No lab results yet</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.7,marginBottom:14}}>Add a "Lab Work" call event with results, or import a table of lab history at once.</div>
          <button onClick={()=>setShowImport(true)} style={{background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"10px 20px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Import lab history</button>
        </div>
        {showImport&&<ImportLabsModal onClose={()=>setShowImport(false)} onImport={onImportLabs}/>}
      </div>
    );
  }

  return(
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:16,flexWrap:"wrap",marginBottom:18}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Labs</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{labEvents.length} draw{labEvents.length===1?"":"s"} · {labels.length} metric{labels.length===1?"":"s"} tracked</div>
        </div>
        <div style={{display:"flex",gap:8}}>
          <button onClick={()=>setView("trend")} style={{background:view==="trend"?T.accent:T.bgCardAlt,color:view==="trend"?"#fff":T.textMid,border:`1px solid ${view==="trend"?T.accent:T.border}`,borderRadius:20,padding:"5px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>Trend</button>
          <button onClick={()=>setView("grid")} style={{background:view==="grid"?T.accent:T.bgCardAlt,color:view==="grid"?"#fff":T.textMid,border:`1px solid ${view==="grid"?T.accent:T.border}`,borderRadius:20,padding:"5px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>All at once</button>
          <button onClick={()=>setShowImport(true)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:20,padding:"5px 14px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>+ Import</button>
        </div>
      </div>

      {view==="trend"&&(
        <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14,padding:16}}>
          <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:16}}>
            {labels.map(l=>(
              <button key={l} onClick={()=>setLabel(l)} style={{background:activeLabel===l?T.accentBg:"none",border:`1px solid ${activeLabel===l?T.accent:T.border}`,color:activeLabel===l?T.accent:T.textMid,borderRadius:16,padding:"4px 11px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>{l}</button>
            ))}
          </div>
          {activeLabel&&<LabTrendChart series={labTrendSeries(labEvents,activeLabel)}/>}
        </div>
      )}

      {view==="grid"&&(
        <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14,overflow:"hidden"}}>
          <div style={{overflowX:"auto"}}>
            <table style={{borderCollapse:"collapse",fontSize:12,fontFamily:"'DM Mono',monospace",width:"100%"}}>
              <thead>
                <tr>
                  <th style={{textAlign:"left",padding:"9px 12px",borderBottom:`1px solid ${T.border}`,color:T.textLight,whiteSpace:"nowrap",position:"sticky",left:0,background:T.bgCard}}>Date</th>
                  {labels.map(l=><th key={l} style={{textAlign:"right",padding:"9px 12px",borderBottom:`1px solid ${T.border}`,color:T.textLight,whiteSpace:"nowrap"}}>{l}</th>)}
                </tr>
              </thead>
              <tbody>
                {labEvents.map(e=>(
                  <tr key={e.id} onClick={()=>onEdit(e)} style={{cursor:"pointer"}}>
                    <td style={{padding:"8px 12px",borderBottom:`1px solid ${T.border}`,color:T.text,whiteSpace:"nowrap",position:"sticky",left:0,background:T.bgCard}}>{e.date}</td>
                    {labels.map(l=>{
                      const o=(e.outcomes||[]).find(o=>o.label===l);
                      return <td key={l} style={{padding:"8px 12px",borderBottom:`1px solid ${T.border}`,textAlign:"right",fontVariantNumeric:"tabular-nums",color:o?labEvalColor(o.evaluation):T.border}}>{o?o.value:"–"}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {showImport&&<ImportLabsModal onClose={()=>setShowImport(false)} onImport={onImportLabs}/>}
    </div>
  );
}

// ── Bulk lab import ──────────────────────────────────────────────────────────
// Paste a table copied straight out of a spreadsheet (tab-separated; falls
// back to comma) -- header row names each metric, optionally with its
// reference range baked in ("HEMOGLOBIN. 13.2-17.7"); each following row is
// one draw. Deliberately simple: a year-only date becomes Jan 1 of that
// year (edit the real date afterward via the normal event editor) and a
// year repeated across two rows just becomes two separate events, matching
// whatever granularity the source table actually has -- no attempt to
// reverse-engineer exact draw dates the sheet itself didn't keep.
function parseLabDate(raw){
  raw=String(raw||"").trim();
  if(/^\d{4}$/.test(raw)) return `${raw}-01-01`;
  if(/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const m=raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if(m){ let [,mo,da,yr]=m; if(yr.length===2) yr=(Number(yr)<50?"20":"19")+yr; return `${yr}-${mo.padStart(2,"0")}-${da.padStart(2,"0")}`; }
  return null;
}
function parseLabHeader(raw){
  raw=String(raw||"").trim();
  const m=raw.match(/^(.*?)[.\s]*(\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?)\s*$/);
  if(m) return {label:m[1].replace(/\.$/,"").trim(),range:m[2].replace(/\s+/g,"")};
  const m2=raw.match(/^(.*?)[.\s]*<\s*(\d+(?:\.\d+)?)\s*$/);
  if(m2) return {label:m2[1].replace(/\.$/,"").trim(),range:`<${m2[2]}`};
  return {label:raw,range:null};
}
function parseLabTable(text){
  const lines=text.split("\n").map(l=>l.replace(/\r$/,"")).filter(l=>l.trim().length);
  if(lines.length<2) return {rows:[],labels:[],errors:["Need a header row plus at least one data row."]};
  const sep=lines[0].includes("\t")?"\t":",";
  const header=lines[0].split(sep);
  const cols=header.slice(1).map(parseLabHeader);
  const errors=[];
  const rows=[];
  for(let i=1;i<lines.length;i++){
    const cells=lines[i].split(sep);
    const date=parseLabDate(cells[0]);
    if(!date){ errors.push(`Row ${i+1}: couldn't parse date "${cells[0]}"`); continue; }
    const outcomes=[];
    cols.forEach((col,ci)=>{
      const raw=(cells[ci+1]||"").trim();
      if(raw==="") return;
      const value=Number(raw);
      if(isNaN(value)) return;
      outcomes.push({id:"out_"+uid(),label:col.label,value,range:col.range||"",evaluation:""});
    });
    if(outcomes.length) rows.push({date,outcomes});
  }
  return {rows,labels:cols.map(c=>c.label),errors};
}

function ImportLabsModal({onClose,onImport}){
  const [text,setText]=useState("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const parsed=text.trim()?parseLabTable(text):{rows:[],labels:[],errors:[]};

  const handleImport=async()=>{
    if(!parsed.rows.length) return;
    setBusy(true); setError("");
    try{
      await onImport(parsed.rows.map(r=>({
        id:"e_"+uid(), type:"call", category:"Lab Work", isPhysical:true,
        date:r.date, outcomes:r.outcomes, _source:"manual",
      })));
      onClose();
    }catch(e){ setError(e.message||"Import failed. Try again."); }
    setBusy(false);
  };

  return(
    <div style={{position:"fixed",inset:0,zIndex:400,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",background:"rgba(15,39,68,.85)",backdropFilter:"blur(6px)"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:16,padding:20,width:"92%",maxWidth:620,maxHeight:"88vh",overflowY:"auto",boxShadow:"0 10px 40px rgba(15,39,68,.3)"}}>
        <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:14}}>
          <span style={{fontSize:24}}>🧪</span>
          <div style={{flex:1,fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Import lab history</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.6,marginBottom:12}}>
          Copy cells straight out of a spreadsheet and paste below. First row = metric names (optionally with a reference range, e.g. "HEMOGLOBIN. 13.2-17.7"); first column = year or date; one row per draw.
        </div>
        <textarea value={text} onChange={e=>setText(e.target.value)} rows={8} placeholder={"Year\tTotal\tHDL\tLDL\n2026\t161\t70\t78\n2025\t145\t66\t66"}
          style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,color:T.text,outline:"none",resize:"vertical",marginBottom:12}}/>

        {text.trim()&&(
          <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:12,fontSize:11,fontFamily:"'DM Mono',monospace"}}>
            {parsed.rows.length>0
              ? <div style={{color:T.green}}>Parsed {parsed.rows.length} draw{parsed.rows.length===1?"":"s"} across {parsed.labels.length} metric{parsed.labels.length===1?"":"s"}.</div>
              : <div style={{color:T.red}}>Nothing parsed yet — check the format.</div>}
            {parsed.errors.map((e,i)=><div key={i} style={{color:T.red,marginTop:4}}>{e}</div>)}
          </div>
        )}
        {error&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:10}}>{error}</div>}

        <button onClick={handleImport} disabled={busy||!parsed.rows.length} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer",opacity:(busy||!parsed.rows.length)?0.5:1}}>
          {busy?"Importing…":`Import ${parsed.rows.length||""} lab event${parsed.rows.length===1?"":"s"}`}
        </button>
      </div>
    </div>
  );
}
