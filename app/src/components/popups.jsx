import { useState } from "react";
import { T, ICONS, EVENT_LABELS, EVENT_TYPES } from "../lib/theme";
import { copyText, fmt } from "../lib/format";
import { crownAnchorPointsTotal, shareholderObcForNextCruise, shareholderObcTotals, membershipBalanceNote } from "../lib/cruise";
import { getTravelerMissing } from "../lib/travel";
import { MissingFlag } from "./cards";
import { searchEvents, searchResultLabel } from "../lib/search";
import { Field } from "./shared";

// ─── IMAGE POPUP ──────────────────────────────────────────────────────────────
// ─── TRAVELER POPUP ───────────────────────────────────────────────────────────
export function TravelerPopup({traveler, events, onClose, onViewImage, onEdit, onFlagClick}){
  const missing=onFlagClick?getTravelerMissing(traveler):[];
  const [showExpired,setShowExpired]=useState(false);
  const daysUntilExpiry=(dateStr)=>{
    if(!dateStr) return null;
    return Math.floor((new Date(dateStr)-new Date())/86400000);
  };

  // Linked documents and policies -- excludes docType "Passport" here since
  // passports are now real Document records too (see syncPassportDocuments)
  // but already get their own dedicated block below via traveler.passports,
  // which is computed from these same records. Without this exclusion a
  // passport would render twice: once as a passport, once as a generic doc.
  // Medicare Summary Notices / EOBs and Medical Records are paperwork, not
  // something you carry -- they live in the Medical History tab instead
  // (the actual Medicare card, docType "Medicare", still shows here).
  const linkedDocs=(events||[]).filter(e=>e.type==="document"&&e.travelerId===traveler.id&&e.docType!=="Passport"&&!MEDICAL_PAPERWORK.includes(e.docType));
  const linkedPolicies=(events||[]).filter(e=>e.type==="policy"&&e.travelerId===traveler.id);

  // Matches the compact row style the main Wallet tab already uses (combined
  // title line, a copy-pill for the number, a small image-count button
  // instead of full inline thumbnails) rather than its own separate, more
  // spread-out layout -- same data, one consistent format regardless of
  // whether it's reached from the Wallet tab or this traveler popup.
  const WalletCard=({title, subtitle, number, groupNumber, expiry, images, notes, warn})=>{
    const [copied,setCopied]=useState(null);
    const copy=(key,text)=>{copyText(text);setCopied(key);setTimeout(()=>setCopied(c=>c===key?null:c),1500);};
    const imgs=(images||[]).filter(i=>i.downloadUrl);
    return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${warn?T.redBorder:T.border}`,borderRadius:10,padding:"10px 14px",marginBottom:6,display:"flex",gap:10,alignItems:"center"}}>
      <div style={{display:"flex",gap:6,alignItems:"center",flexShrink:0}}>
        {imgs.slice(0,2).map((img,i)=>(
          <img key={i} src={img.downloadUrl} alt={img.label} onClick={()=>onViewImage(img.downloadUrl,img.label)}
            style={{width:48,height:44,objectFit:"cover",borderRadius:7,border:`1px solid ${T.border}`,cursor:"pointer",flexShrink:0}}/>
        ))}
      </div>
      <div style={{flex:1}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>{title}{subtitle?` · ${subtitle}`:""}</div>
        {number&&(
          <button onClick={()=>copy("number",number)} style={{display:"flex",alignItems:"center",gap:5,background:"none",border:"none",padding:0,marginTop:3,cursor:"pointer"}}>
            <span style={{fontSize:15,fontWeight:600,color:T.text,fontFamily:"'DM Mono',monospace"}}># {number}</span>
            <span style={{fontSize:11,color:copied==="number"?T.green:T.accent,fontFamily:"'DM Mono',monospace"}}>{copied==="number"?"✓ copied":"📋 copy"}</span>
          </button>
        )}
        {groupNumber&&(
          <button onClick={()=>copy("group",groupNumber)} style={{display:"flex",alignItems:"center",gap:5,background:"none",border:"none",padding:0,marginTop:3,cursor:"pointer"}}>
            <span style={{fontSize:12,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Group # {groupNumber}</span>
            <span style={{fontSize:11,color:copied==="group"?T.green:T.accent,fontFamily:"'DM Mono',monospace"}}>{copied==="group"?"✓ copied":"📋 copy"}</span>
          </button>
        )}
        {expiry&&<div style={{fontSize:11,color:warn?T.red:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{warn?"⚠ ":""}Expires {expiry}</div>}
        {notes&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{notes}</div>}
      </div>
    </div>
    );
  };

  return(
    <div style={{position:"fixed",inset:0,zIndex:300,display:"flex",alignItems:"flex-end",justifyContent:"center",background:"rgba(15,39,68,.6)",backdropFilter:"blur(4px)"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",width:"100%",maxWidth:"100%",maxHeight:"75vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>

        {/* Header */}
        <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16}}>
          <div style={{width:48,height:48,borderRadius:"50%",overflow:"hidden",background:T.bgCardAlt,flexShrink:0,display:"flex",alignItems:"center",justifyContent:"center",fontSize:22,cursor:traveler.photoUrl?"pointer":"default"}}
            onClick={()=>traveler.photoUrl&&onViewImage(traveler.photoUrl,traveler.name)}>
            {traveler.photoUrl?<img src={traveler.photoUrl} style={{width:"100%",height:"100%",objectFit:"cover"}}/>:"👤"}
          </div>
          <div style={{flex:1}}>
            <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:17,color:T.text}}>{traveler.name}</div>
            {traveler.dob&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>DOB {traveler.dob}</div>}
            {traveler.phone&&<a href={`tel:${traveler.phone.replace(/[^\d+]/g,"")}`} style={{fontSize:11,color:T.accent,fontFamily:"'DM Mono',monospace",textDecoration:"none"}}>📞 {traveler.phone}</a>}
          </div>
          {onEdit&&<button onClick={()=>{onClose();onEdit(traveler);}} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,padding:"0 12px",height:30,fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>}
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>

        {/* What's still missing (was on the old Travelers tab) -- tap opens the editor on that field. */}
        {missing.length>0&&<div style={{display:"flex",gap:5,flexWrap:"wrap",marginBottom:12}}>
          {missing.map(m=><MissingFlag key={m.field} label={m.label} onClick={()=>{onClose();onFlagClick(traveler,m);}}/>)}
        </div>}

        {/* Passports */}
        {(traveler.passports||[]).length>0&&(
          <div style={{marginBottom:4}}>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:8}}>Passports</div>
            {(traveler.passports||[]).map(pp=>{
              const days=daysUntilExpiry(pp.expiry);
              const warn=days!==null&&days<180;
              return(
                <WalletCard key={pp.id}
                  title={`${pp.country==="USA"?"🇺🇸":pp.country==="UK"?"🇬🇧":pp.country==="Canada"?"🇨🇦":"🛂"} ${pp.country} Passport`}
                  number={pp.number} expiry={pp.expiry} warn={warn}
                  images={pp.imageKey?[{downloadUrl:pp.imageUrl,label:"Passport"}]:[]}/>
              );
            })}
          </div>
        )}

        {/* Linked documents (driver's license, Global Entry, etc) --
            expired ones (a lapsed Rx, an old license) are hidden by default
            so an active document list doesn't read as "current" when half
            of it isn't -- toggleable rather than gone, since the old
            record is still real and sometimes worth seeing. */}
        {(()=>{
          const expiredDocs=linkedDocs.filter(d=>{const days=daysUntilExpiry(d.checkOutDate);return days!==null&&days<0;});
          const visibleDocs=showExpired?linkedDocs:linkedDocs.filter(d=>{const days=daysUntilExpiry(d.checkOutDate);return days===null||days>=0;});
          // Grouped: official IDs first, then health (Rx, vaccinations),
          // anything else, insurance policies, and membership cards last.
          const official=["Driver's License","Social Security","Medicare","Other ID","Visa / Entry","Global Entry / TSA"];
          const health=["Eyeglass Rx","Vaccination"];
          const groups=[
            ["Official IDs",visibleDocs.filter(d=>official.includes(d.docType))],
            ["Health",visibleDocs.filter(d=>health.includes(d.docType))],
            ["Other documents",visibleDocs.filter(d=>![...official,...health,"Membership Card"].includes(d.docType))],
            ["Insurance & Policies",null],
            ["Memberships",visibleDocs.filter(d=>d.docType==="Membership Card")],
          ];
          const shown=groups.filter(([,docs])=>docs?docs.length:linkedPolicies.length);
          return shown.map(([title,docs],gi)=>(
          <div key={title} style={{marginBottom:4}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8,marginTop:gi?8:0}}>
              <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>{title}</div>
              {gi===0&&expiredDocs.length>0&&(
                <button onClick={()=>setShowExpired(s=>!s)} style={{background:"none",border:"none",color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0}}>
                  {showExpired?"hide expired":`show expired (${expiredDocs.length})`}
                </button>
              )}
            </div>
            {!docs&&linkedPolicies.map(pol=>{
              const days=daysUntilExpiry(pol.coverageEnd);
              const warn=days!==null&&days<30;
              return(
                <WalletCard key={pol.id}
                  title={`${pol.policyCategory||"Policy"} · ${pol.provider||""}`}
                  subtitle={pol.venueName}
                  number={pol.confirmation} groupNumber={pol.groupNumber}
                  expiry={pol.coverageEnd&&pol.coverageEnd<"2090-01-01"?pol.coverageEnd:null}
                  warn={warn}
                  notes={pol.notes} images={pol.images||[]}/>
              );
            })}
            {(docs||[]).map(doc=>{
              const days=daysUntilExpiry(doc.checkOutDate);
              const warn=days!==null&&days<90;
              const caPoints=doc.docType==="Membership Card"?crownAnchorPointsTotal(doc,events):null;
              const obc=doc.docType==="Membership Card"?shareholderObcForNextCruise(doc,events):null;
              const obcTotals=doc.docType==="Membership Card"?shareholderObcTotals(doc,events):null;
              const notes=caPoints!=null ? `${doc.loyaltyTier?`${doc.loyaltyTier}. `:""}${caPoints.earned} pts earned${caPoints.booked>0?`, ${caPoints.earned+caPoints.booked} projected total`:""} (Royal Caribbean + Celebrity, auto-totaled)${obcTotals&&(obcTotals.earned>0||obcTotals.booked>0)?` · $${obcTotals.earned} OBC earned${obcTotals.booked>0?`, $${obcTotals.earned+obcTotals.booked} projected total`:""}`:""}${obc?` · next cruise: $${obc.amount} OBC (${obc.nights}n, ${obc.ship||"?"})`:""}` : membershipBalanceNote(doc) || doc.notes;
              return(
                <WalletCard key={doc.id}
                  title={`${doc.docType||"Document"}`}
                  subtitle={[doc.venueName,doc.issuedBy,doc.visaCountry].filter(Boolean).join(" · ")}
                  number={doc.confirmation} expiry={doc.checkOutDate} warn={warn}
                  notes={notes} images={doc.images||[]}/>
              );
            })}
          </div>
          ));
        })()}

        {linkedDocs.length===0&&linkedPolicies.length===0&&(traveler.passports||[]).length<=1&&(
          <div style={{textAlign:"center",padding:"10px 0",fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>
            Add documents and policies with "Belongs to" set to {traveler.name.split(" ")[0]} to see them here.
          </div>
        )}
      </div>
    </div>
  );
}

// ─── ADD EVENT PICKER ─────────────────────────────────────────────────────────
export function AddEventPicker({onSelect,onClose}){
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}} onClick={onClose}/>
      <div style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 32px",boxShadow:"0 -4px 30px rgba(15,39,68,.15)"}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text,marginBottom:16}}>Add event</div>
        <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
          {EVENT_TYPES.map(type=>(
            <button key={type} onClick={()=>onSelect(type)}
              style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:"14px 10px",display:"flex",flexDirection:"column",alignItems:"center",gap:6,cursor:"pointer",transition:"background .15s"}}
              onMouseEnter={e=>e.currentTarget.style.background=T.accentBg}
              onMouseLeave={e=>e.currentTarget.style.background=T.bgCardAlt}>
              <span style={{fontSize:24}}>{ICONS[type]}</span>
              <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>{EVENT_LABELS[type]}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function SearchPanel({events, travelers, onClose, onJump}){
  const [query,setQuery]=useState("");
  const results=searchEvents(query, events);
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"80vh",display:"flex",flexDirection:"column",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>🔍 Search</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <input autoFocus value={query} onChange={e=>setQuery(e.target.value)} placeholder="cruise in fall 2027, italy, hike…"
          style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:10,padding:"11px 14px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:14,outline:"none",width:"100%",boxSizing:"border-box",marginBottom:12,flexShrink:0}}/>
        <div style={{overflowY:"auto",flex:1}}>
          {query.trim()&&results.length===0&&(
            <div style={{textAlign:"center",padding:"30px 0",color:T.textLight,fontFamily:"'DM Mono',monospace",fontSize:12}}>No matches</div>
          )}
          {results.map(e=>(
            <button key={e.id} onClick={()=>onJump(e)}
              style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8,cursor:"pointer"}}>
              <span style={{fontSize:18,flexShrink:0}}>{ICONS[e.type]}</span>
              <div style={{flex:1,minWidth:0}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{searchResultLabel(e, travelers)}</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:1}}>{e.date?fmt(e.date):"No date"}</div>
              </div>
              <span role="button" title="Copy name" onClick={ev=>{ev.stopPropagation();copyText(searchResultLabel(e, travelers));ev.currentTarget.textContent="✓";}}
                style={{flexShrink:0,color:T.accent,background:T.accentBg,border:`1px solid ${T.borderMid}`,borderRadius:6,padding:"4px 9px",fontSize:12,fontFamily:"'DM Mono',monospace"}}>⎘</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── WATCH EDITOR ─────────────────────────────────────────────────────────────
export function WatchEditor({watch, onClose, onSave}){
  const isNew = !watch;
  const [draft,setDraft]=useState(watch||{
    name:"",
    query:"",
    trigger:"",
    frequency:"weekly",
    eventTemplate:{ type:"call", category:"Action", withWhom:"", venueName:"" },
  });
  const upd=(f,v)=>setDraft(d=>({...d,[f]:v}));
  const updTemplate=(f,v)=>setDraft(d=>({...d,eventTemplate:{...d.eventTemplate,[f]:v}}));
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"85vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:18}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>{isNew?"New Watch":"Edit Watch"}</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>

        <Field label="Watch name" value={draft.name} onChange={v=>upd("name",v)} placeholder="Re:Invent CFP opens" autoFocus/>
        <Field label="Search query (what to Google)" value={draft.query} onChange={v=>upd("query",v)} placeholder="AWS re:Invent 2026 call for proposals date"/>
        <Field label="Trigger condition (natural language)" value={draft.trigger} onChange={v=>upd("trigger",v)} placeholder="CFP submissions are open"/>

        <div style={{display:"flex",flexDirection:"column",gap:4,marginTop:12}}>
          <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Check frequency</label>
          <select value={draft.frequency||"weekly"} onChange={e=>upd("frequency",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
          </select>
        </div>

        <div style={{marginTop:14,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px"}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:10}}>Event to create when triggered</div>
          <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:10}}>
            <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Event type</label>
            <select value={draft.eventTemplate?.type||"call"} onChange={e=>updTemplate("type",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
              {["call","document","policy","flight","hotel","short_term_rental","car_rental","train","ferry","cruise","bus","hike"].map(t=><option key={t} value={t}>{EVENT_LABELS[t]||t}</option>)}
            </select>
          </div>
          <Field label="Title / description" value={draft.eventTemplate?.venueName||""} onChange={v=>updTemplate("venueName",v)} placeholder="Submit re:Invent CFP"/>
          <Field label="With / category" value={draft.eventTemplate?.withWhom||draft.eventTemplate?.category||""} onChange={v=>updTemplate("withWhom",v)} placeholder="AWS Events"/>
        </div>

        <button onClick={()=>onSave(draft)} style={{marginTop:20,width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"13px 0",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,cursor:"pointer"}}>
          {isNew?"Create Watch":"Save Watch"}
        </button>
      </div>
    </div>
  );
}

// ── Medical history (Medicare Summary Notice / EOB procedures) ──────────────
// Same "store per-document, derive the aggregate view" pattern as Labs
// above: each MSN/EOB is its own Document event (one per statement period,
// see pending.js's merge-by-statement-date dedup), its procedures[] is the
// source of truth, this just flattens every document's procedures into one
// running ledger across however many statements accumulate over the years.
const MEDICAL_PAPERWORK=["Medicare Summary Notice / EOB","Medical Record"];
