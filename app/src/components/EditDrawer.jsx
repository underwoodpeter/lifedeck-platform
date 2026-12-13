import { useState, useRef } from "react";
import { fillFromImages, findItinerary, uploadImage } from "../api";
import { T, EVENT_LABELS, DOC_TYPES, POLICY_CATS, CALL_CATEGORIES, TZ_OFFSETS, COUNTRY_FLAGS } from "../lib/theme";
import { uid } from "../lib/format";
import { PERSONAS, personasOf } from "../lib/personas";
import { cruiseFinalPayment, cruiseNights, isRcgCruise, shareholderObcTier, buildItineraryChildren } from "../lib/cruise";
import { Field, ShowLookupButton, ImagePopup, CopyBtn } from "./shared";

// "To" for a train/bus/ferry: free text, or -- once a second place is added
// -- a dropdown of options (Boston or Providence?) with the pick in toCity.
function DestinationField({draft,upd,placeholder}){
  const opts=[...new Set([...(draft.toOptions||[]),draft.toCity].filter(Boolean))];
  const [adding,setAdding]=useState(false);
  const [val,setVal]=useState("");
  const add=()=>{ const v=val.trim(); if(!v) return; upd("toOptions",[...new Set([...opts,v])]); upd("toCity",v); setVal(""); setAdding(false); };
  const lbl={fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"};
  const box={background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none",width:"100%",boxSizing:"border-box"};
  if(opts.length<2&&!adding) return(
    <div style={{display:"flex",flexDirection:"column",gap:4,flex:1}}>
      <label style={lbl}>To <span onClick={()=>setAdding(true)} style={{cursor:"pointer",color:T.accent,textTransform:"none",letterSpacing:0}}>· + option</span></label>
      <input value={draft.toCity||""} placeholder={placeholder||""} onChange={e=>upd("toCity",e.target.value)} style={box}/>
    </div>
  );
  return(
    <div style={{display:"flex",flexDirection:"column",gap:4,flex:1}}>
      <label style={lbl}>To {opts.length>1&&<span style={{textTransform:"none",letterSpacing:0}}>({opts.length} options)</span>}</label>
      {adding
        ? <div style={{display:"flex",gap:6}}>
            <input autoFocus value={val} placeholder="Providence" onChange={e=>setVal(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();add();}if(e.key==="Escape")setAdding(false);}} style={box}/>
            <button type="button" onClick={add} style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"0 12px",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>Add</button>
          </div>
        : <select value={draft.toCity||""} onChange={e=>{ if(e.target.value==="__add") setAdding(true); else upd("toCity",e.target.value); }} style={box}>
            {opts.map(o=><option key={o} value={o}>{o}</option>)}
            <option value="__add">+ Add another…</option>
          </select>}
      {opts.length>1&&!adding&&<div style={{display:"flex",flexWrap:"wrap",gap:4}}>
        {opts.filter(o=>o!==draft.toCity).map(o=><span key={o} onClick={()=>upd("toOptions",opts.filter(x=>x!==o))} title="Remove option" style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>✕ {o}</span>)}
      </div>}
    </div>
  );
}

// Same-day round trip on one event: the return leg's times.
function RoundTripFields({draft,upd}){
  return(<>
    <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
      <input type="checkbox" id="roundTrip" checked={!!draft.roundTrip} onChange={e=>upd("roundTrip",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
      <label htmlFor="roundTrip" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>⇄ Round trip (back the same day)</label>
    </div>
    {draft.roundTrip&&<div style={{display:"flex",gap:10}}>
      <Field label="Return departs" value={draft.returnDepartureTime} onChange={v=>upd("returnDepartureTime",v)} placeholder="16:15"/>
      <Field label="Return arrives" value={draft.returnArrivalTime} onChange={v=>upd("returnArrivalTime",v)} placeholder="17:10"/>
    </div>}
  </>);
}

// Early check-in / bag drop: when you actually first get to the hotel, so
// directions go there first (coach -> hotel -> day trip) instead of
// treating the official check-in time as your arrival.
function EarlyCheckinFields({draft,upd}){
  const on=draft.bagDropTime!=null;
  return(<>
    <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
      <input type="checkbox" id="bagDrop" checked={on} onChange={e=>upd("bagDropTime",e.target.checked?"":null)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
      <label htmlFor="bagDrop" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>🧳 Early check-in / bag drop</label>
    </div>
    {on&&<Field label="Arrive at hotel (bag drop)" value={draft.bagDropTime} onChange={v=>upd("bagDropTime",v)} placeholder="11:45"/>}
  </>);
}

// Re-renders the image rotated 90° into a canvas and re-encodes it — fixes
// orientation at the source (the stored bytes themselves), so it displays
// correctly everywhere the image is used (thumbnails, popups, PDF export)
// without needing every consumer to apply its own CSS transform. Requires
// the image's own CORS to allow a cross-origin canvas read, which the S3
// images bucket already does (allowedOrigins: ["*"] on GET).
function rotateImageBlob(url, degrees){
  return new Promise((resolve,reject)=>{
    const img=new Image();
    img.crossOrigin="anonymous";
    img.onload=()=>{
      const swap=degrees%180!==0;
      const canvas=document.createElement("canvas");
      canvas.width=swap?img.height:img.width;
      canvas.height=swap?img.width:img.height;
      const ctx=canvas.getContext("2d");
      ctx.translate(canvas.width/2,canvas.height/2);
      ctx.rotate(degrees*Math.PI/180);
      ctx.drawImage(img,-img.width/2,-img.height/2);
      canvas.toBlob(blob=>blob?resolve(blob):reject(new Error("toBlob failed")),"image/jpeg",0.92);
    };
    img.onerror=reject;
    img.src=url;
  });
}

function ImgSlot({label,value,onChange,itemId,field}){
  const ref=useRef();
  const [uploading,setUploading]=useState(false);
  const [localBlob,setLocalBlob]=useState(null);
  const [rotating,setRotating]=useState(false);
  const displayUrl = localBlob || value?.downloadUrl || null;
  const hasImage = displayUrl || value?.s3Key;

  const handleFile=async(file)=>{
    if(!file)return;
    const blob=URL.createObjectURL(file);
    setLocalBlob(blob);
    setUploading(true);
    try{
      const{s3Key,downloadUrl}=await uploadImage(itemId,field,file);
      onChange({s3Key,downloadUrl});
    } catch(e){
      console.error("Upload failed:",e);
      alert("Image upload failed.");
      setLocalBlob(null);
    }
    setUploading(false);
  };

  const handleRotate=async(e)=>{
    e.stopPropagation();
    if(!displayUrl||rotating||uploading)return;
    setRotating(true);
    try{
      const rotatedBlob=await rotateImageBlob(displayUrl,90);
      const file=new File([rotatedBlob],"rotated.jpg",{type:"image/jpeg"});
      setLocalBlob(URL.createObjectURL(rotatedBlob));
      const{s3Key,downloadUrl}=await uploadImage(itemId,field,file);
      onChange({s3Key,downloadUrl});
    } catch(e){
      console.error("Rotate failed:",e);
      alert("Could not rotate image.");
    }
    setRotating(false);
  };

  return(
    <div style={{display:"flex",flexDirection:"column",gap:4}}>
      <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>{label}</div>
      <div onClick={()=>!uploading&&ref.current.click()} style={{width:90,height:64,border:`1.5px dashed ${T.borderMid}`,borderRadius:8,display:"flex",alignItems:"center",justifyContent:"center",cursor:uploading?"default":"pointer",overflow:"hidden",background:displayUrl?"none":T.bgCardAlt,position:"relative"}}>
        {displayUrl
          ? <img src={displayUrl} alt={label} style={{width:"100%",height:"100%",objectFit:"cover"}}/>
          : hasImage
          ? <div style={{display:"flex",flexDirection:"column",alignItems:"center",gap:2}}><span style={{fontSize:16}}>🖼</span><span style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>replace</span></div>
          : <span style={{fontSize:22,color:T.textLight}}>+</span>
        }
        {displayUrl&&!uploading&&(
          <button onClick={handleRotate} disabled={rotating} title="Rotate 90°" style={{position:"absolute",top:2,right:2,width:20,height:20,borderRadius:"50%",background:"rgba(15,39,68,.6)",border:"none",color:"#fff",fontSize:11,cursor:rotating?"default":"pointer",display:"flex",alignItems:"center",justifyContent:"center",padding:0,lineHeight:1}}>
            {rotating?"…":"↻"}
          </button>
        )}
        {uploading&&<div style={{position:"absolute",inset:0,background:"rgba(255,255,255,.7)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.accent}}>↑</div>}
      </div>
      <input ref={ref} type="file" accept="image/*" style={{display:"none"}} onChange={e=>handleFile(e.target.files[0])}/>
    </div>
  );
}

// ─── MULTI-IMAGE EDITOR ───────────────────────────────────────────────────────
// images array: [{ id, label, s3Key, downloadUrl }]
// outcomes[] is polymorphic by what an Event actually produced (see the
// Life Event Schema artifact) -- a CCDA-style diagnosis entry would be
// {label,code,codeSystem,note}, but the only shape actually wired into the
// UI so far is the lab-value one: {label,value,range,evaluation}, same
// shape already used for one Account.readings[] entry. First real
// implementation of outcomes[] in the app -- previously schema-only.
function OutcomesEditor({outcomes, onChange}){
  const list = outcomes||[];
  const upd = (idx, patch) => { const arr=[...list]; arr[idx]={...arr[idx],...patch}; onChange(arr); };
  const remove = idx => onChange(list.filter((_,i)=>i!==idx));
  const add = () => onChange([...list, {id:"out_"+uid(), label:"", value:"", range:"", evaluation:""}]);

  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:8}}>🧪 Lab Results</div>
      <button onClick={add}
        style={{background:"none",border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:7,padding:"6px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",width:"100%",marginBottom:10}}>
        + Add result
      </button>
      {list.map((o,i)=>(
        <div key={o.id||i} style={{display:"flex",gap:6,marginBottom:8,alignItems:"center",flexWrap:"wrap"}}>
          <input value={o.label||""} placeholder="Total Cholesterol"
            onChange={e=>upd(i,{label:e.target.value})}
            style={{flex:"2 1 140px",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
          <input value={o.value??""} placeholder="161" type="number"
            onChange={e=>upd(i,{value:e.target.value})}
            style={{flex:"1 1 70px",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
          <input value={o.range||""} placeholder="<200"
            onChange={e=>upd(i,{range:e.target.value})}
            style={{flex:"1 1 70px",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
          <select value={o.evaluation||""} onChange={e=>upd(i,{evaluation:e.target.value})}
            style={{flex:"1 1 90px",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}>
            <option value="">—</option>
            <option value="normal">normal</option>
            <option value="high">high</option>
            <option value="low">low</option>
          </select>
          <button onClick={()=>remove(i)}
            style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"5px 8px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

// procedures[] -- itemized Medicare Summary Notice / EOB claims, a second
// polymorphic sub-result shape alongside outcomes[] above (lab values).
// Four separate money columns per line (billed/approved/paid/
// patientResponsibility) rather than one "cost" -- collapsing them would
// defeat the reason this exists as structured data instead of prose.
function ProceduresEditor({procedures, onChange}){
  const list = procedures||[];
  const upd = (idx, patch) => { const arr=[...list]; arr[idx]={...arr[idx],...patch}; onChange(arr); };
  const remove = idx => onChange(list.filter((_,i)=>i!==idx));
  const add = () => onChange([...list, {id:"proc_"+uid(), date:"", provider:"", procedure:"", billed:"", approved:"", paid:"", patientResponsibility:""}]);

  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:8}}>🏥 Procedures / Claims</div>
      <button onClick={add}
        style={{background:"none",border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:7,padding:"6px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",width:"100%",marginBottom:10}}>
        + Add procedure
      </button>
      {list.map((p,i)=>(
        <div key={p.id||i} style={{border:`1px solid ${T.border}`,borderRadius:8,padding:8,marginBottom:8,background:"#fff"}}>
          <div style={{display:"flex",gap:6,marginBottom:6,flexWrap:"wrap"}}>
            <input value={p.date||""} type="date"
              onChange={e=>upd(i,{date:e.target.value})}
              style={{flex:"1 1 120px",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
            <input value={p.provider||""} placeholder="Provider"
              onChange={e=>upd(i,{provider:e.target.value})}
              style={{flex:"2 1 160px",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
            <button onClick={()=>remove(i)}
              style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"5px 8px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
              ✕
            </button>
          </div>
          <input value={p.procedure||""} placeholder="Procedure / service description"
            onChange={e=>upd(i,{procedure:e.target.value})}
            style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:6}}/>
          <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
            {[["billed","Billed"],["approved","Approved"],["paid","Paid"],["patientResponsibility","You Owe"]].map(([key,lbl])=>(
              <div key={key} style={{flex:"1 1 90px",display:"flex",flexDirection:"column",gap:2}}>
                <label style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".06em"}}>{lbl}</label>
                <input value={p[key]??""} placeholder="0.00" type="number" step="0.01"
                  onChange={e=>upd(i,{[key]:e.target.value})}
                  style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ImagesEditor({images, onChange, itemId, onViewImage}){
  const upd = (idx, patch) => {
    const arr = [...images];
    arr[idx] = {...arr[idx], ...patch};
    onChange(arr);
  };
  const remove = (idx) => onChange(images.filter((_,i)=>i!==idx));
  const add = () => onChange([...images, {id:"img_"+uid(), label:"", s3Key:null, downloadUrl:null}]);

  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:8}}>🖼 Images / Tickets</div>
      <button onClick={add}
        style={{background:"none",border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:7,padding:"6px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",width:"100%",marginBottom:10}}>
        + Add image
      </button>
      {images.map((img,i)=>(
        <div key={img.id} style={{display:"flex",gap:8,marginBottom:10,alignItems:"flex-start"}}>
          <div style={{display:"flex",flexDirection:"column",gap:4}}>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>{img.label||`Image ${i+1}`}</div>
            {/* Thumbnail — tap to VIEW if image exists, shows replace button separately */}
            {img.downloadUrl
              ? <div style={{position:"relative",width:90,height:64}}>
                  <img src={img.downloadUrl} alt={img.label} onClick={()=>onViewImage&&onViewImage(img.downloadUrl,img.label)}
                    style={{width:90,height:64,objectFit:"cover",borderRadius:8,border:`1px solid ${T.border}`,cursor:"pointer"}}/>
                </div>
              : <ImgSlot label="" value={img.s3Key?{s3Key:img.s3Key,downloadUrl:img.downloadUrl}:null}
                  onChange={v=>upd(i,{s3Key:v?.s3Key,downloadUrl:v?.downloadUrl})}
                  itemId={itemId} field={`img_${img.id}`}/>
            }
            {img.downloadUrl&&(
              <ImgSlot label="replace" value={null}
                onChange={v=>upd(i,{s3Key:v?.s3Key,downloadUrl:v?.downloadUrl})}
                itemId={itemId} field={`img_${img.id}`}/>
            )}
          </div>
          <div style={{flex:1,display:"flex",flexDirection:"column",gap:6}}>
            <input value={img.label||""} placeholder="Label (e.g. Alex ticket, policy doc)"
              onChange={e=>upd(i,{label:e.target.value})}
              style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",width:"100%",boxSizing:"border-box"}}/>
            <button onClick={()=>remove(i)}
              style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 8px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",alignSelf:"flex-start"}}>
              remove
            </button>
          </div>
        </div>
      ))}
      <button onClick={add}
        style={{background:"none",border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:7,padding:"6px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",width:"100%"}}>
        + Add image
      </button>
    </div>
  );
}

// ─── TRAVELER SELECTOR ───────────────────────────────────────────────────────
// ─── TRAVELER PASSPORT SELECTOR ──────────────────────────────────────────────
// travelerPassports: [{ travelerId, passportId }]
function TravelerPassportSelector({travelers, travelerPassports, onChange}){
  if(!travelers||travelers.length===0) return null;
  // Only show if multiple travelers or any traveler has multiple passports
  const totalPassports=travelers.reduce((a,t)=>a+(t.passports||[]).length,0);
  const multiPerson=travelers.length>1;
  if(!multiPerson&&totalPassports<=1) return null;

  const selected=travelerPassports||[];
  const getSelected=(tId)=>selected.find(x=>x.travelerId===tId)?.passportId||null;

  const setPassport=(tId,ppId)=>{
    const rest=selected.filter(x=>x.travelerId!==tId);
    onChange(ppId?[...rest,{travelerId:tId,passportId:ppId}]:rest);
  };

  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px"}}>
      <div style={{fontSize:11,color:T.textMid,fontFamily:"'Syne',sans-serif",fontWeight:700,marginBottom:8}}>Travelers & Passports</div>
      {travelers.map(t=>{
        const passports=t.passports||[];
        const selectedPpId=getSelected(t.id);
        return(
          <div key={t.id} style={{marginBottom:8}}>
            <div style={{fontSize:11,color:T.text,fontFamily:"'DM Mono',monospace",fontWeight:500,marginBottom:4}}>{t.name}</div>
            <div style={{display:"flex",gap:5,flexWrap:"wrap"}}>
              {passports.map(pp=>{
                const isSelected=selectedPpId===pp.id;
                return(
                  <button key={pp.id} onClick={()=>setPassport(t.id, isSelected?null:pp.id)}
                    style={{display:"flex",alignItems:"center",gap:4,padding:"3px 10px",borderRadius:20,border:`1px solid ${isSelected?T.accent:T.border}`,background:isSelected?T.accentBg:"#fff",color:isSelected?T.accent:T.textMid,fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>
                    {COUNTRY_FLAGS[pp.country]||"🌐"} {pp.country}{pp.number?` · ${pp.number}`:""}
                    {isSelected&&<span style={{fontSize:9}}>✓</span>}
                  </button>
                );
              })}
              {passports.length===0&&<span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No passports added</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Cruise-only: merges "who was on this cruise" (drives loyalty point
// totals) and "which passport are they traveling on" into one control
// instead of two separately-toggled ones stacked on top of each other --
// picking a passport already implies that traveler was aboard, so a
// second, independent attendance toggle right next to it read as
// redundant. A traveler still needs a plain toggle for the domestic-cruise
// case (no passport required at all), which reveals passport options only
// once selected and only if they have any on file.
function CruiseTravelerSelector({travelers, travelerIds, travelerPassports, onTravelerIdsChange, onPassportsChange}){
  if(!travelers||travelers.length===0) return null;
  const selectedIds=travelerIds||[];
  const selectedPassports=travelerPassports||[];
  const getPassport=(tId)=>selectedPassports.find(x=>x.travelerId===tId)?.passportId||null;

  const toggleTraveler=(tId)=>{
    const on=selectedIds.includes(tId);
    onTravelerIdsChange(on ? selectedIds.filter(id=>id!==tId) : [...selectedIds,tId]);
    if(on) onPassportsChange(selectedPassports.filter(x=>x.travelerId!==tId));
  };
  const setPassport=(tId,ppId)=>{
    const rest=selectedPassports.filter(x=>x.travelerId!==tId);
    onPassportsChange(ppId?[...rest,{travelerId:tId,passportId:ppId}]:rest);
  };

  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px"}}>
      <div style={{fontSize:11,color:T.textMid,fontFamily:"'Syne',sans-serif",fontWeight:700,marginBottom:8}}>Travelers on this cruise</div>
      {travelers.map(t=>{
        const on=selectedIds.includes(t.id);
        const passports=t.passports||[];
        const selectedPpId=getPassport(t.id);
        return(
          <div key={t.id} style={{marginBottom:8}}>
            <button type="button" onClick={()=>toggleTraveler(t.id)}
              style={{display:"flex",alignItems:"center",gap:4,padding:"3px 10px",borderRadius:20,border:`1px solid ${on?T.accent:T.border}`,background:on?T.accentBg:"#fff",color:on?T.accent:T.textMid,fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>
              {t.name}{on&&<span style={{fontSize:9}}>✓</span>}
            </button>
            {on&&passports.length>0&&(
              <div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:6,marginLeft:4}}>
                {passports.map(pp=>{
                  const isSelected=selectedPpId===pp.id;
                  return(
                    <button key={pp.id} type="button" onClick={()=>setPassport(t.id, isSelected?null:pp.id)}
                      style={{display:"flex",alignItems:"center",gap:4,padding:"3px 10px",borderRadius:20,border:`1px solid ${isSelected?T.accent:T.border}`,background:isSelected?T.accentBg:"#fff",color:isSelected?T.accent:T.textMid,fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>
                      {COUNTRY_FLAGS[pp.country]||"🌐"} {pp.country}{pp.number?` · ${pp.number}`:""}
                      {isSelected&&<span style={{fontSize:9}}>✓</span>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PassportEditor({passport,onChange,onRemove,canRemove,focusField}){
  const upd=(f,v)=>onChange({...passport,[f]:v});
  const expiry=passport.expiry?new Date(passport.expiry):null;
  const daysLeft=expiry?Math.floor((expiry-new Date())/86400000):null;
  const warn=daysLeft!==null&&daysLeft<180;
  return(
    <div style={{background:warn?"rgba(192,57,43,0.04)":T.bgCardAlt,border:`1px solid ${warn?T.redBorder:T.border}`,borderRadius:10,padding:"12px 14px",marginBottom:10}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
        <div style={{display:"flex",gap:8,alignItems:"center"}}>
          <span style={{fontSize:20}}>{COUNTRY_FLAGS[passport.country]||"🌐"}</span>
          <select value={passport.country} onChange={e=>upd("country",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"4px 8px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer",outline:"none"}}>
            {Object.keys(COUNTRY_FLAGS).map(c=><option key={c} value={c}>{c}</option>)}
          </select>
          {warn&&<span style={{fontSize:10,background:T.redBg,color:T.red,padding:"2px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace"}}>{daysLeft}d left</span>}
        </div>
        {canRemove&&<button onClick={onRemove} style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"2px 9px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>remove</button>}
      </div>
      <div style={{display:"flex",gap:12,marginBottom:10}}>
        <ImgSlot label="Passport scan" value={passport.imageKey?{s3Key:passport.imageKey,downloadUrl:passport.imageUrl}:null} onChange={v=>onChange({...passport,imageKey:v?.s3Key,imageUrl:v?.downloadUrl})} itemId={passport.id} field="passport_scan"/>
        <div style={{flex:1,display:"flex",flexDirection:"column",gap:8}}>
          <Field label="Passport #" value={passport.number} onChange={v=>upd("number",v)} placeholder="A12345678" autoFocus={focusField===`passport_number_${passport.id}`}/>
          <Field label="Expiry date" value={passport.expiry} onChange={v=>upd("expiry",v)} type="date" autoFocus={focusField===`passport_expiry_${passport.id}`}/>
        </div>
      </div>
      {passport.number&&<div style={{display:"flex",gap:6}}><CopyBtn text={passport.number}/>{passport.expiry&&<span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center"}}>exp {passport.expiry}</span>}</div>}
    </div>
  );
}

// ─── EDIT DRAWER ──────────────────────────────────────────────────────────────
export function EditDrawer({target,focusField,onClose,onSave,onDelete,allTravelers,allEvents=[],onReplaceChildEvents}){
  const [draft,setDraft]=useState(JSON.parse(JSON.stringify(target)));
  const [scanning,setScanning]=useState(false);
  const [scanMsg,setScanMsg]=useState(null);
  const [findingItinerary,setFindingItinerary]=useState(false);
  const upd=(f,v)=>setDraft(d=>({...d,[f]:v}));
  const updMany=fields=>setDraft(d=>({...d,...fields}));
  const isEvent=!!draft.type;
  const focus=f=>focusField===f;
  const [bagStr,setBagStr]=useState((draft.bags||[]).map(b=>b.weight).join(", "));
  const isNew=!target._saved;
  const [viewingImg,setViewingImg]=useState(null);

  const labelStyle={fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:6,marginTop:12,display:"block"};

  return(
    <>
    <div style={{position:"fixed",inset:0,zIndex:100,display:"flex",flexDirection:"column"}}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}} onClick={onClose}/>
      <div style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"88vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.15)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:18}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>{isEvent?`${isNew?"Add":"Edit"} ${EVENT_LABELS[draft.type]||draft.type}`:draft.name||"Add Traveler"}</div>
          <div style={{display:"flex",gap:8}}>
            {!isNew&&onDelete&&<button onClick={()=>{if(confirm("Delete this?"))onDelete(draft);}} style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:8,padding:"4px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>delete</button>}
            <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
          </div>
        </div>

        <div style={{display:"flex",flexDirection:"column",gap:10}}>

          {/* Date field for all events — except Wishlist, which is an
              undated reference list, not a scheduled plan. */}
          {isEvent&&draft.type!=="wishlist"&&<Field label="Date" value={draft.date} onChange={v=>upd("date",v)} type="date"/>}

          {draft.type==="task"&&<>
            <Field label="What" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Absentee ballot — request by mail" autoFocus={focus("venueName")}/>
            <Field label="With (optional)" value={draft.withWhom} onChange={v=>upd("withWhom",v)} placeholder="Town Clerk, contact name..."/>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Deadline details, how to submit, links..."/>
          </>}

          {draft.type==="wishlist"&&<>
            <Field label="Adventure name" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Dolomites via ferrata" autoFocus={focus("venueName")}/>
            <div style={{display:"flex",gap:10}}><Field label="Location" value={draft.location} onChange={v=>upd("location",v)} placeholder="Děčín"/><Field label="Country" value={draft.country} onChange={v=>upd("country",v)} placeholder="Czechia"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Activity type" value={draft.activityType} onChange={v=>upd("activityType",v)} placeholder="Via ferrata"/><Field label="Rating (1-5)" value={draft.rating} onChange={v=>upd("rating",v)} type="number" placeholder="5"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Difficulty" value={draft.difficulty} onChange={v=>upd("difficulty",v)} placeholder="A/B-E"/><Field label="Access cost" value={draft.accessCost} onChange={v=>upd("accessCost",v)} placeholder="Free"/></div>
            <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
              <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`,flex:1,minWidth:130}}>
                <input type="checkbox" id="wlSelfGuided" checked={!!draft.selfGuided} onChange={e=>upd("selfGuided",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
                <label htmlFor="wlSelfGuided" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>Self-guided</label>
              </div>
              <div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`,flex:1,minWidth:130}}>
                <input type="checkbox" id="wlGearRental" checked={!!draft.gearRental} onChange={e=>upd("gearRental",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
                <label htmlFor="wlGearRental" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>Gear rental on-site</label>
              </div>
            </div>
            <Field label="Gear notes" value={draft.gearNotes} onChange={v=>upd("gearNotes",v)} placeholder="Rental shops at/near base"/>
            <div style={{display:"flex",gap:10}}><Field label="Nearest airport" value={draft.nearestAirport} onChange={v=>upd("nearestAirport",v)} placeholder="Prague (PRG)"/><Field label="Nearest rail" value={draft.nearestRail} onChange={v=>upd("nearestRail",v)} placeholder="Děčín hl.n."/></div>
            <Field label="Nearest cruise port" value={draft.nearestCruisePort} onChange={v=>upd("nearestCruisePort",v)} placeholder="N/A"/>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Who recommended it, what to know..."/>
          </>}

          {draft.type==="flight"&&<>
            <div style={{display:"flex",gap:10}}><Field label="From city" value={draft.fromCity} onChange={v=>upd("fromCity",v)} placeholder="New York"/><Field label="To city" value={draft.toCity} onChange={v=>upd("toCity",v)} placeholder="Tokyo"/></div>
            <Field label="Layover (optional)" value={draft.layoverCity} onChange={v=>upd("layoverCity",v)} placeholder="Reykjavik (KEF)"/>
            <div style={{display:"flex",gap:10}}><Field label="Flight #" value={draft.flightNumber} onChange={v=>upd("flightNumber",v)} placeholder="NH 009" autoFocus={focus("flightNumber")}/><Field label="Confirmation" value={draft.confirmation} onChange={v=>upd("confirmation",v)} placeholder="XK4892" autoFocus={focus("confirmation")}/></div>
            <div style={{display:"flex",gap:10}}><Field label="Departs" value={draft.departureTime} onChange={v=>upd("departureTime",v)} placeholder="09:00" autoFocus={focus("departureTime")}/><Field label="Arrives" value={draft.arrivalTime} onChange={v=>upd("arrivalTime",v)} placeholder="16:20" autoFocus={focus("arrivalTime")}/></div>
            <Field label="Arrival date (if not the departure day)" value={draft.returnDate} onChange={v=>upd("returnDate",v)} type="date"/>
            <Field label="Boarding time (optional)" value={draft.boardingTime} onChange={v=>upd("boardingTime",v)} placeholder="08:30"/>
            <Field label="Airline" value={draft.airline} onChange={v=>upd("airline",v)} placeholder="ANA"/>
            <Field label="Bags — weights kg, comma separated" value={bagStr} onChange={v=>setBagStr(v)} placeholder="23, 10" autoFocus={focus("bags")}/>
            <div style={{display:"flex",gap:10}}><Field label="Airport / Terminal" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="JFK Terminal 4"/><Field label="Address (optional)" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="Queens, NY"/></div>
            <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
              <input type="checkbox" id="visaReq" checked={!!draft.visaRequired} onChange={e=>upd("visaRequired",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
              <label htmlFor="visaReq" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>Visa / eVisa required for destination</label>
            </div>
            {draft.visaRequired&&(
              <Field label="Visa country" value={draft.visaCountry||draft.toCountry||draft.toCity||""} onChange={v=>upd("visaCountry",v)} placeholder="Japan"/>
            )}
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
            <TravelerPassportSelector travelers={allTravelers} travelerPassports={draft.travelerPassports||[]} onChange={v=>upd("travelerPassports",v)}/>
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
          </>}

          {draft.type==="car_rental"&&<>
            <div style={{display:"flex",gap:10}}><Field label="Agency" value={draft.agency} onChange={v=>upd("agency",v)} placeholder="Hertz" autoFocus={focus("agency")}/><Field label="Rental #" value={draft.rentalNumber} onChange={v=>upd("rentalNumber",v)} autoFocus={focus("rentalNumber")}/></div>
            <div style={{display:"flex",gap:10}}><Field label="Pickup time" value={draft.pickupTime} onChange={v=>upd("pickupTime",v)} placeholder="14:00"/><Field label="Return date" value={draft.returnDate} onChange={v=>upd("returnDate",v)} type="date"/></div>
            <Field label="Drop-off time" value={draft.dropOffTime} onChange={v=>upd("dropOffTime",v)} placeholder="16:00"/>
            <Field label="City / Country" value={draft.city} onChange={v=>upd("city",v)} placeholder="Tokyo, Japan"/>
            <div style={{display:"flex",gap:10}}><Field label="Pickup location name" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Hertz Downtown"/><Field label="Address" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="123 Main St"/></div>
            <Field label="Booking agency (optional)" value={draft.bookingAgency} onChange={v=>upd("bookingAgency",v)} placeholder="Rentalcars.com, Expedia..."/>
            <ImagesEditor images={draft.images||[{id:"img_"+uid(),label:"Booking confirmation",s3Key:null,downloadUrl:null},{id:"img_"+uid(),label:"Rental agreement",s3Key:null,downloadUrl:null}]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
          </>}

          {draft.type==="train"&&<>
            <div style={{display:"flex",gap:10}}><Field label="From" value={draft.fromCity} onChange={v=>upd("fromCity",v)} placeholder="Paris"/><DestinationField draft={draft} upd={upd} placeholder="London"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Train #" value={draft.trainNumber} onChange={v=>upd("trainNumber",v)} autoFocus={focus("trainNumber")}/><Field label="Departs" value={draft.departureTime} onChange={v=>upd("departureTime",v)} autoFocus={focus("departureTime")}/></div>
            <Field label="Arrives" value={draft.arrivalTime} onChange={v=>upd("arrivalTime",v)}/>
            <RoundTripFields draft={draft} upd={upd}/>
            <div style={{display:"flex",gap:10}}><Field label="Station name" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Gare du Nord"/><Field label="Address (optional)" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="Paris, France"/></div>
            <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
              <input type="checkbox" id="visaReqT" checked={!!draft.visaRequired} onChange={e=>upd("visaRequired",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
              <label htmlFor="visaReqT" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>Visa / entry required (e.g. EU → UK)</label>
            </div>
            {draft.visaRequired&&<Field label="Destination country" value={draft.visaCountry||draft.toCity||""} onChange={v=>upd("visaCountry",v)} placeholder="UK"/>}
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
            <Field label="Notes (seat reservation, check-in app, connections...)" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
            <TravelerPassportSelector travelers={allTravelers} travelerPassports={draft.travelerPassports||[]} onChange={v=>upd("travelerPassports",v)}/>
          </>}

          {draft.type==="ferry"&&<>
            <div style={{display:"flex",gap:10}}><Field label="From" value={draft.fromCity} onChange={v=>upd("fromCity",v)}/><DestinationField draft={draft} upd={upd}/></div>
            <div style={{display:"flex",gap:10}}><Field label="Operator" value={draft.operator} onChange={v=>upd("operator",v)} autoFocus={focus("operator")}/><Field label="Departs" value={draft.departureTime} onChange={v=>upd("departureTime",v)} autoFocus={focus("departureTime")}/></div>
            <Field label="Arrives" value={draft.arrivalTime} onChange={v=>upd("arrivalTime",v)}/>
            <RoundTripFields draft={draft} upd={upd}/>
            <div style={{display:"flex",gap:10}}><Field label="Ferry terminal" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Holyhead Port"/><Field label="Address (optional)" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="Holyhead, Wales"/></div>
            <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
              <input type="checkbox" id="visaReqF" checked={!!draft.visaRequired} onChange={e=>upd("visaRequired",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
              <label htmlFor="visaReqF" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>Visa / entry required</label>
            </div>
            {draft.visaRequired&&<Field label="Destination country" value={draft.visaCountry||draft.toCity||""} onChange={v=>upd("visaCountry",v)} placeholder="UK"/>}
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
            <TravelerPassportSelector travelers={allTravelers} travelerPassports={draft.travelerPassports||[]} onChange={v=>upd("travelerPassports",v)}/>
          </>}

          {/* Which persona's Timeline and Brief tag this goes under. Auto
              guesses from the words (renter, furnace, RMD...); a pick wins. */}
          {["task","call","document","policy"].includes(draft.type)&&(()=>{
            const auto=personasOf({...draft,persona:null})[0];
            const chip=(id,label,color,on)=>(
              <button key={id||"auto"} type="button" onClick={()=>upd("persona",id)} style={{background:on?color:"#fff",color:on?"#fff":color,border:`1px solid ${on?color:color+"55"}`,borderRadius:20,padding:"4px 10px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",whiteSpace:"nowrap"}}>{label}</button>);
            return(
              <div>
                <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:6}}>Persona</div>
                <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
                  {chip(null,`Auto${auto?` (${PERSONAS.find(p=>p.id===auto)?.label})`:""}`,T.textMid,!draft.persona)}
                  {PERSONAS.map(p=>chip(p.id,p.label,p.color,draft.persona===p.id))}
                </div>
              </div>);
          })()}

          {/* Draft = being considered, not booked: Cruise Calendar plans, or
              alternative options for a day. Unticking it is how a draft
              becomes the real plan by hand. */}
          {!["utility_account","loyalty_account","wishlist","document","policy"].includes(draft.type)&&
            <div style={{padding:"8px 10px",background:draft.draft?T.yellowBg:T.bgCardAlt,borderRadius:8,border:`1px ${draft.draft?"dashed":"solid"} ${draft.draft?T.yellow:T.border}`}}>
              <div style={{display:"flex",alignItems:"center",gap:10}}>
                <input type="checkbox" id="cruiseDraft" checked={!!draft.draft} onChange={e=>{upd("draft",e.target.checked);if(e.target.checked&&!draft.draftPlan)upd("draftPlan","Unsorted drafts");}} style={{width:16,height:16,cursor:"pointer",accentColor:T.yellow}}/>
                <label htmlFor="cruiseDraft" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>📝 Draft — considering, not booked</label>
              </div>
              {draft.draft&&<div style={{marginTop:8}}><Field label="Plan" value={draft.draftPlan} onChange={v=>upd("draftPlan",v)} placeholder="Pacific 2028"/></div>}
            </div>}

          {draft.type==="cruise"&&<>
            <div style={{display:"flex",gap:10}}><Field label="Cruise line" value={draft.cruiseLine} onChange={v=>upd("cruiseLine",v)}/><Field label="Ship" value={draft.ship} onChange={v=>upd("ship",v)} autoFocus={focus("ship")}/></div>
            <Field label="Booking ref" value={draft.bookingRef} onChange={v=>upd("bookingRef",v)} autoFocus={focus("bookingRef")}/>
            <Field label="Cabin / stateroom #" value={draft.cabinNumber} onChange={v=>upd("cabinNumber",v)} placeholder="10233, Deck 10"/>
            <Field label="Online check-in opens" value={draft.checkInOpensDate} onChange={v=>upd("checkInOpensDate",v)} type="date"/>
            <Field label="Loyalty points earned" value={draft.loyaltyPoints} onChange={v=>upd("loyaltyPoints",v)} placeholder="e.g. 15" type="number"/>
            <div style={{display:"flex",gap:10}}><Field label="Embarkation city" value={draft.fromCity} onChange={v=>upd("fromCity",v)} placeholder="Miami"/><Field label="Boarding time" value={draft.boardingTime} onChange={v=>upd("boardingTime",v)} placeholder="14:00"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Ship departure (sail-away) time" value={draft.portDepartureTime} onChange={v=>upd("portDepartureTime",v)} placeholder="16:30"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Debarkation city" value={draft.returnCity} onChange={v=>upd("returnCity",v)} placeholder="Miami"/><Field label="Debarkation date" value={draft.returnDate} onChange={v=>upd("returnDate",v)} type="date"/></div>
            <Field label="Debarkation time" value={draft.debarkTime} onChange={v=>upd("debarkTime",v)} placeholder="07:00"/>
            <div style={{display:"flex",flexDirection:"column",gap:4}}>
              <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>International Date Line{cruiseNights(draft)!=null?` — ${cruiseNights(draft)} nights aboard`:""}</label>
              <select value={draft.dateLine||""} onChange={e=>upd("dateLine",e.target.value||null)}
                style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,width:"100%",boxSizing:"border-box"}}>
                <option value="">Doesn't cross</option>
                <option value="east">Eastbound — a day repeats (+1 night)</option>
                <option value="west">Westbound — a day is skipped (−1 night)</option>
              </select>
            </div>
            <Field label={`Final payment date${!draft.finalPaymentDate&&cruiseFinalPayment(draft)?` — ${cruiseFinalPayment(draft).estimated?"est. ":""}${cruiseFinalPayment(draft).date}`:""}`} value={draft.finalPaymentDate} onChange={v=>upd("finalPaymentDate",v)} type="date"/>
            <Field label="Total cost (cruise fare, all guests)" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$3,092.10"/>
            <Field label="Booking onboard credit ($)" value={draft.bookingObc} onChange={v=>upd("bookingObc",v)} placeholder="Perk/promo credit from the booking, all guests" type="number"/>
            {isRcgCruise(draft)&&<Field label={`Shareholder onboard credit applied ($)${shareholderObcTier(draft,allEvents)?` — tier $${shareholderObcTier(draft,allEvents)}`:""}`} value={draft.shareholderObc} onChange={v=>upd("shareholderObc",v)} placeholder="Empty until RCL's confirmation email" type="number"/>}
            <Field label="Notes (onboard credit, special requests...)" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>

            <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
              <input type="checkbox" id="showItineraryDays" checked={!!draft.showItineraryDays} onChange={e=>upd("showItineraryDays",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
              <label htmlFor="showItineraryDays" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>Show itinerary days on the timeline</label>
            </div>

            <CruiseTravelerSelector travelers={allTravelers} travelerIds={draft.travelerIds||[]} travelerPassports={draft.travelerPassports||[]}
              onTravelerIdsChange={v=>upd("travelerIds",v)} onPassportsChange={v=>upd("travelerPassports",v)}/>

            {/* Multi-country visa requirements */}
            <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px"}}>
              <div style={{fontSize:11,color:T.textMid,fontFamily:"'Syne',sans-serif",fontWeight:700,marginBottom:8}}>Visa / entry requirements by port</div>
              {(draft.visaCountries||[]).map((c,i)=>(
                <div key={i} style={{display:"flex",gap:6,marginBottom:6,alignItems:"center"}}>
                  <input value={c} onChange={e=>{const arr=[...(draft.visaCountries||[])];arr[i]=e.target.value;upd("visaCountries",arr);}}
                    placeholder="e.g. Bahamas"
                    style={{flex:1,background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"6px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
                  <button onClick={()=>upd("visaCountries",(draft.visaCountries||[]).filter((_,j)=>j!==i))}
                    style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 8px",fontSize:11,cursor:"pointer",fontFamily:"'DM Mono',monospace",flexShrink:0}}>✕</button>
                </div>
              ))}
              <button onClick={()=>upd("visaCountries",[...(draft.visaCountries||[]),""])}
                style={{background:"none",border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:7,padding:"5px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",width:"100%",marginTop:2}}>
                + Add port country
              </button>
            </div>

            <div style={{display:"flex",gap:10}}><Field label="Embarkation port / terminal" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Bell Street Pier Cruise Terminal"/><Field label="Address" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="2225 Alaskan Way, Seattle"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Debarkation terminal" value={draft.debarkationTerminal} onChange={v=>upd("debarkationTerminal",v)} placeholder="Brisbane Intl Cruise Terminal"/><Field label="Address" value={draft.debarkationAddress} onChange={v=>upd("debarkationAddress",v)} placeholder="1 Bermuda St, Hamilton QLD"/></div>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {draft.type==="bus"&&<>
            <div style={{display:"flex",gap:10}}><Field label="From" value={draft.fromCity} onChange={v=>upd("fromCity",v)} placeholder="Bangkok"/><DestinationField draft={draft} upd={upd} placeholder="Chiang Mai"/></div>
            <div style={{display:"flex",gap:10}}><Field label="Operator" value={draft.operator} onChange={v=>upd("operator",v)} placeholder="Nakhonchai Air"/><Field label="Booking / seat #" value={draft.confirmation} onChange={v=>upd("confirmation",v)}/></div>
            <div style={{display:"flex",gap:10}}><Field label="Departs" value={draft.departureTime} onChange={v=>upd("departureTime",v)} placeholder="21:00"/><Field label="Arrives" value={draft.arrivalTime} onChange={v=>upd("arrivalTime",v)} placeholder="07:00+1"/></div>
            <RoundTripFields draft={draft} upd={upd}/>
            <div style={{display:"flex",gap:10}}><Field label="Bus station / stop" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Mo Chit Bus Terminal"/><Field label="Address (optional)" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="Bangkok, Thailand"/></div>
            <div style={{display:"flex",alignItems:"center",gap:10,padding:"8px 10px",background:T.bgCardAlt,borderRadius:8,border:`1px solid ${T.border}`}}>
              <input type="checkbox" id="visaReqB" checked={!!draft.visaRequired} onChange={e=>upd("visaRequired",e.target.checked)} style={{width:16,height:16,cursor:"pointer",accentColor:T.accent}}/>
              <label htmlFor="visaReqB" style={{fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer",flex:1}}>Visa / entry required at destination</label>
            </div>
            {draft.visaRequired&&<Field label="Destination country" value={draft.visaCountry||draft.toCity||""} onChange={v=>upd("visaCountry",v)} placeholder="Thailand"/>}
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
            <TravelerPassportSelector travelers={allTravelers} travelerPassports={draft.travelerPassports||[]} onChange={v=>upd("travelerPassports",v)}/>
          </>}

          {draft.type==="port_call"&&<>
            {draft.shipName&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>⚓ Itinerary day · {draft.shipName}</div>}
            <Field label="Location" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="At Sea"/>
            <div style={{display:"flex",gap:10}}><Field label="Arrives" value={draft.arrivalTime} onChange={v=>upd("arrivalTime",v)} placeholder="9:00 AM"/><Field label="Departs" value={draft.departureTime} onChange={v=>upd("departureTime",v)} placeholder="6:00 PM"/></div>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Excursion booked, shore leave..."/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {draft.type==="call"&&<>
            <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:4}}>
              <label style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",gap:6,cursor:"pointer"}}>
                <input type="checkbox" checked={!!draft.isPhysical} onChange={e=>upd("isPhysical",e.target.checked)} style={{accentColor:T.accent}}/>
                Physical appointment (in person)
              </label>
            </div>
            <div style={{display:"flex",flexDirection:"column",gap:4}}>
              <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Category</label>
              <select value={draft.category||""} onChange={e=>upd("category",e.target.value)}
                style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                <option value="">Select category…</option>
                {CALL_CATEGORIES.map(c=><option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <Field label="With whom / Organization" value={draft.withWhom} onChange={v=>upd("withWhom",v)} placeholder="Dr. Smith / Fidelity / Hertz HQ"/>
            {/* Always shown -- hidden behind "In person" it was easy to put
                the address in "Your location" instead and get no map.
                Filling either one makes it an in-person appointment. */}
            <div style={{display:"flex",gap:10}}>
              <Field label="Venue name" value={draft.venueName} onChange={v=>{upd("venueName",v);if(v.trim())upd("isPhysical",true);}} placeholder="Thajské masáže Wandee"/>
              <Field label="Address (for map)" value={draft.venueAddress} onChange={v=>{upd("venueAddress",v);if(v.trim())upd("isPhysical",true);}} placeholder="123 Main St, City"/>
            </div>
            <Field label="Topic / Notes" value={draft.topic} onChange={v=>upd("topic",v)} placeholder="Q2 review, prescription renewal..."/>
            <div style={{display:"flex",gap:10}}>
              <Field label="Their time" value={draft.callTime} onChange={v=>upd("callTime",v)} placeholder="9:00 AM"/>
              <div style={{display:"flex",flexDirection:"column",gap:4,flex:1}}>
                <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Their timezone</label>
                <select value={draft.refTz||"EDT"} onChange={e=>upd("refTz",e.target.value)}
                  style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                  {Object.keys(TZ_OFFSETS).map(tz=><option key={tz} value={tz}>{tz}</option>)}
                </select>
              </div>
            </div>
            <Field label="Your country this day (time zone)" value={draft.locationCountry} onChange={v=>upd("locationCountry",v)} placeholder="Japan, Italy, USA..."/>
            <Field label="Call-in number / link" value={draft.callLink} onChange={v=>upd("callLink",v)} placeholder="Zoom link, phone #, Teams..."/>
            <Field label="Confirmation / reference #" value={draft.confirmation} onChange={v=>upd("confirmation",v)} placeholder="Optional"/>
            {draft.category==="Lab Work"&&<OutcomesEditor outcomes={draft.outcomes} onChange={v=>upd("outcomes",v)}/>}
          </>}

          {draft.type==="movie"&&<>
            <Field label="Movie / show title" value={draft.movieTitle} onChange={v=>upd("movieTitle",v)} placeholder="Dune: Part Two" autoFocus={focus("movieTitle")}/>
            <Field label="Theater / streaming service" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="AMC Boston Common 19"/>
            <Field label="Address" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="175 Tremont St, Boston, MA"/>
            <Field label="Showtime" value={draft.callTime} onChange={v=>upd("callTime",v)} placeholder="7:30 PM" autoFocus={focus("callTime")}/>
            <Field label="Confirmation / reference #" value={draft.confirmation} onChange={v=>upd("confirmation",v)} placeholder="Optional"/>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Seats, format (IMAX/3D)..."/>
            <Field label="Plan to watch on (optional — e.g. after you're back)" value={draft.watchDate} onChange={v=>upd("watchDate",v||null)} type="date"/>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:4}}>TV show (optional)</div>
            <div><ShowLookupButton event={draft} onResult={next=>setDraft(next)}/></div>
            <div style={{display:"flex",gap:10,flexWrap:"wrap"}}>
              <Field label="Episodes" value={draft.episodes} onChange={v=>upd("episodes",v.replace(/\D/g,"")?Number(v.replace(/\D/g,"")):null)} placeholder="8"/>
              <Field label="On premiere day" value={draft.premiereEpisodes} onChange={v=>upd("premiereEpisodes",v.replace(/\D/g,"")?Number(v.replace(/\D/g,"")):null)} placeholder="1"/>
              <div style={{display:"flex",flexDirection:"column",gap:4,flex:1}}>
                <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Release</label>
                <select value={draft.releaseCadence||""} onChange={e=>upd("releaseCadence",e.target.value||null)}
                  style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12}}>
                  <option value="">—</option><option value="weekly">Weekly</option><option value="daily">Daily</option><option value="all">All at once</option>
                </select>
              </div>
            </div>
            <Field label="Finale date (blank = worked out from episodes)" value={draft.finaleDate} onChange={v=>upd("finaleDate",v||null)} type="date"/>
          </>}

          {draft.type==="hotel"&&<>
            <Field label="Hotel name" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Park Hyatt Tokyo" autoFocus={focus("venueName")}/>
            <Field label="Address" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="3-7-1-2 Nishi Shinjuku, Tokyo"/>
            <Field label="Booking agency" value={draft.bookingAgency} onChange={v=>upd("bookingAgency",v)} placeholder="Booking.com, Expedia, Direct..."/>
            <div style={{display:"flex",gap:10}}>
              <Field label="Confirmation #" value={draft.confirmation} onChange={v=>upd("confirmation",v)} autoFocus={focus("confirmation")}/>
              <Field label="Room type (optional)" value={draft.roomType} onChange={v=>upd("roomType",v)} placeholder="Deluxe King"/>
            </div>
            <div style={{display:"flex",gap:10}}>
              <Field label="Check-in time" value={draft.checkInTime} onChange={v=>upd("checkInTime",v)} placeholder="15:00"/>
              <Field label="Check-out date" value={draft.checkOutDate} onChange={v=>upd("checkOutDate",v)} type="date"/>
            </div>
            <Field label="Check-out time" value={draft.checkOutTime} onChange={v=>upd("checkOutTime",v)} placeholder="11:00"/>
            <EarlyCheckinFields draft={draft} upd={upd}/>
            <div style={{display:"flex",gap:10}}>
              <Field label="WiFi network" value={draft.wifiSsid} onChange={v=>upd("wifiSsid",v)} placeholder="Hotel_Guest"/>
              <Field label="WiFi password" value={draft.wifiPassword} onChange={v=>upd("wifiPassword",v)} placeholder="Optional"/>
            </div>
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
            <Field label="Notes (room #, etc.)" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {draft.type==="short_term_rental"&&<>
            <Field label="Property name" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Downtown Condo - Entire home" autoFocus={focus("venueName")}/>
            <Field label="Address" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="123 Main St, Unit 4"/>
            <div style={{display:"flex",gap:10}}>
              <Field label="Booking platform" value={draft.bookingAgency} onChange={v=>upd("bookingAgency",v)} placeholder="Airbnb, VRBO..."/>
              <Field label="Host name" value={draft.hostName} onChange={v=>upd("hostName",v)} placeholder="Alex"/>
            </div>
            <Field label="Confirmation #" value={draft.confirmation} onChange={v=>upd("confirmation",v)} autoFocus={focus("confirmation")}/>
            <div style={{display:"flex",gap:10}}>
              <Field label="Check-in time" value={draft.checkInTime} onChange={v=>upd("checkInTime",v)} placeholder="15:00"/>
              <Field label="Check-out date" value={draft.checkOutDate} onChange={v=>upd("checkOutDate",v)} type="date"/>
            </div>
            <Field label="Check-out time" value={draft.checkOutTime} onChange={v=>upd("checkOutTime",v)} placeholder="11:00"/>
            <EarlyCheckinFields draft={draft} upd={upd}/>
            <div style={{display:"flex",gap:10}}>
              <Field label="WiFi network" value={draft.wifiSsid} onChange={v=>upd("wifiSsid",v)} placeholder="Fritz!Box 6690 HE"/>
              <Field label="WiFi password" value={draft.wifiPassword} onChange={v=>upd("wifiPassword",v)} placeholder="Optional"/>
            </div>
            <Field label="Total cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$412.80"/>
            <Field label="Notes (door code, etc.)" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {draft.type==="document"&&<>
            <div style={{display:"flex",flexDirection:"column",gap:4}}>
              <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Document type</label>
              <select value={draft.docType||""} onChange={e=>upd("docType",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                <option value="">Select type…</option>
                {DOC_TYPES.map(d=><option key={d} value={d}>{d}</option>)}
              </select>
            </div>
            {allTravelers.length>0&&<div style={{display:"flex",flexDirection:"column",gap:4}}>
              <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Belongs to</label>
              <select value={draft.travelerId||""} onChange={e=>upd("travelerId",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                <option value="">All travelers</option>
                {allTravelers.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>}
            <Field label="Name / description" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="US Passport · Alex Smith"/>
            <Field label="Reference / document #" value={draft.confirmation} onChange={v=>upd("confirmation",v)} placeholder="Passport #, license #..."/>
            <Field label="Issued by / state" value={draft.issuedBy} onChange={v=>upd("issuedBy",v)} placeholder="California DMV, US State Dept..."/>
            <div style={{display:"flex",gap:10}}>
              <Field label="Issue date (event date)" value={draft.date} onChange={v=>upd("date",v)} type="date"/>
              <Field label="Expiry date" value={draft.checkOutDate} onChange={v=>upd("checkOutDate",v)} type="date"/>
            </div>
            <Field label="Issuing country / state" value={draft.visaCountry} onChange={v=>upd("visaCountry",v)} placeholder="USA · California, UK, Japan..."/>
            {draft.docType==="Membership Card"&&<div style={{display:"flex",gap:10}}>
              <Field label="Tier / status" value={draft.loyaltyTier} onChange={v=>upd("loyaltyTier",v)} placeholder="Diamond Plus"/>
              <Field label="Points adjustment" value={draft.pointsAdjustment} onChange={v=>upd("pointsAdjustment",v)} placeholder="0" type="number"/>
            </div>}
            {draft.docType==="Membership Card"&&(draft.venueName||"").toLowerCase().match(/crown.{1,5}anchor/)&&<div style={{display:"flex",gap:10}}>
              <Field label="Points balance (from the app)" value={draft.pointsBalance} onChange={v=>upd("pointsBalance",v)} placeholder="229" type="number"/>
              <Field label="Balance as of" value={draft.pointsAsOf} onChange={v=>upd("pointsAsOf",v)} type="date"/>
            </div>}
            {draft.docType==="Membership Card"&&(draft.venueName||"").toLowerCase().match(/crown.{1,5}anchor/)&&<>
              <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:6,marginBottom:2}}>Shareholder onboard credit (tiered by cruise length)</div>
              <div style={{display:"flex",gap:10}}>
                <Field label="Under N nights ($)" value={draft.obcShort} onChange={v=>upd("obcShort",v)} placeholder="100" type="number"/>
                <Field label="N+ nights ($)" value={draft.obcLong} onChange={v=>upd("obcLong",v)} placeholder="250" type="number"/>
                <Field label="Threshold (nights)" value={draft.obcThresholdNights} onChange={v=>upd("obcThresholdNights",v)} placeholder="15" type="number"/>
              </div>
            </>}
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Restrictions, endorsements..."/>
            {/* cost/paymentUrl only apply to a bill ingested via personal-ai-agent
                (utility_bill maps to this "document" type) -- irrelevant for an
                actual travel document, so these stay tucked at the bottom rather
                than mixed in with the passport/visa fields above. */}
            <div style={{display:"flex",gap:10}}>
              <Field label="Amount due" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$123.45"/>
              <Field label="Payment link" value={draft.paymentUrl} onChange={v=>upd("paymentUrl",v)} placeholder="https://..."/>
            </div>
            {draft.paymentUrl&&<a href={draft.paymentUrl} target="_blank" rel="noopener noreferrer"
              style={{display:"inline-block",alignSelf:"flex-start",background:T.text,color:"#fff",borderRadius:8,padding:"8px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,fontWeight:600,textDecoration:"none"}}>
              Pay Now →
            </a>}
            {draft.docType==="Medicare Summary Notice / EOB"&&<ProceduresEditor procedures={draft.procedures} onChange={v=>upd("procedures",v)}/>}
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {draft.type==="policy"&&<>
            <div style={{display:"flex",flexDirection:"column",gap:4}}>
              <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Category</label>
              <select value={draft.policyCategory||""} onChange={e=>upd("policyCategory",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                <option value="">Select category…</option>
                {POLICY_CATS.map(c=><option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            {allTravelers.length>0&&<div style={{display:"flex",flexDirection:"column",gap:4}}>
              <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Belongs to</label>
              <select value={draft.travelerId||""} onChange={e=>upd("travelerId",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                <option value="">All travelers</option>
                {allTravelers.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>}
            <Field label="Provider / company" value={draft.provider} onChange={v=>upd("provider",v)} placeholder="Allianz, BlueCross, State Farm..."/>
            <Field label="Policy / member #" value={draft.confirmation} onChange={v=>upd("confirmation",v)} autoFocus={focus("confirmation")}/>
            <Field label="Group # (for health insurance)" value={draft.groupNumber} onChange={v=>upd("groupNumber",v)} placeholder="Optional"/>
            <Field label="Description" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Annual travel insurance · $5M coverage"/>
            <div style={{display:"flex",gap:10}}>
              <Field label="Purchase date" value={draft.purchaseDate} onChange={v=>upd("purchaseDate",v)} type="date"/>
              <Field label="Effective date (event date)" value={draft.date} onChange={v=>upd("date",v)} type="date"/>
            </div>
            <Field label="Coverage ends (optional)" value={draft.coverageEnd} onChange={v=>upd("coverageEnd",v)} type="date"/>
            {draft.policyCategory==="Travel Insurance"&&(
              <div style={{display:"flex",gap:10}}>
                <Field label="Medical limit ($)" value={draft.medicalLimit} onChange={v=>upd("medicalLimit",v)} placeholder="250000" type="number"/>
                <Field label="Evacuation limit ($)" value={draft.evacuationLimit} onChange={v=>upd("evacuationLimit",v)} placeholder="1000000" type="number"/>
              </div>
            )}
            <Field label="Cost" value={draft.cost} onChange={v=>upd("cost",v)} placeholder="$299 / year"/>
            <Field label="Notes (claim #, phone, coverage details)" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Optional"/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {draft.type==="hike"&&<>
            <Field label="Trail name" value={draft.venueName} onChange={v=>upd("venueName",v)} placeholder="Nakasendo · Magome to Tsumago" autoFocus={focus("venueName")}/>
            <Field label="Trailhead address / location" value={draft.venueAddress} onChange={v=>upd("venueAddress",v)} placeholder="Magome, Nakatsugawa, Gifu, Japan"/>
            <div style={{display:"flex",gap:10,alignItems:"center",marginTop:4}}>
              <label style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",gap:6,cursor:"pointer"}}>
                <input type="checkbox" checked={!!draft.isLoop} onChange={e=>upd("isLoop",e.target.checked)} style={{accentColor:T.accent}}/>
                Loop / out & back (same trailhead)
              </label>
            </div>
            {!draft.isLoop&&<Field label="Trail end address / location" value={draft.trailEnd} onChange={v=>upd("trailEnd",v)} placeholder="Tsumago, Nagiso, Nagano, Japan"/>}
            <div style={{display:"flex",gap:10}}>
              <Field label="Distance" value={draft.distance} onChange={v=>upd("distance",v)} placeholder="14 km"/>
              <Field label="Elevation gain" value={draft.elevationGain} onChange={v=>upd("elevationGain",v)} placeholder="420 m"/>
            </div>
            <div style={{display:"flex",gap:10}}>
              <Field label="Est. duration" value={draft.estimatedDuration} onChange={v=>upd("estimatedDuration",v)} placeholder="4 hrs"/>
              <div style={{flex:1,display:"flex",flexDirection:"column",gap:4}}>
                <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Difficulty</label>
                <select value={draft.difficulty||""} onChange={e=>upd("difficulty",e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
                  <option value="">Select…</option>
                  {["Easy","Moderate","Hard","Strenuous"].map(d=><option key={d} value={d}>{d}</option>)}
                </select>
              </div>
            </div>
            <Field label="Surface" value={draft.surface} onChange={v=>upd("surface",v)} placeholder="Paved, gravel, dirt, rocky..."/>
            <Field label="Trail / park URL" value={draft.trailUrl} onChange={v=>upd("trailUrl",v)} placeholder="alltrails.com/..."/>
            <Field label="Parking notes" value={draft.parkingNotes} onChange={v=>upd("parkingNotes",v)} placeholder="Paid lot at trailhead, ¥500"/>
            <Field label="Permit required" value={draft.permit} onChange={v=>upd("permit",v)} placeholder="None / advance booking required..."/>
            <Field label="Notes" value={draft.notes} onChange={v=>upd("notes",v)} placeholder="Water sources, conditions, gear tips..."/>
            <ImagesEditor images={draft.images||[]} onChange={v=>upd("images",v)} itemId={draft.id} onViewImage={(url,label)=>setViewingImg({url,label})}/>
          </>}

          {!isEvent&&<>
            <div style={{display:"flex",gap:14,alignItems:"flex-start"}}>
              <ImgSlot label="Photo" value={draft.photoKey?{s3Key:draft.photoKey,downloadUrl:draft.photoUrl}:null} onChange={v=>updMany({photoKey:v?.s3Key,photoUrl:v?.downloadUrl})} itemId={draft.id} field="photo"/>
              <div style={{flex:1,display:"flex",flexDirection:"column",gap:8}}>
                <Field label="Full name" value={draft.name} onChange={v=>upd("name",v)} placeholder="Alex Johnson"/>
                <Field label="Date of birth" value={draft.dob} onChange={v=>upd("dob",v)} type="date" autoFocus={focus("dob")}/>
                <Field label="Phone" value={draft.phone} onChange={v=>upd("phone",v)} type="tel" placeholder="207 555 0123"/>
              </div>
            </div>
            <span style={labelStyle}>Passports</span>
            {(draft.passports||[]).map(pp=>(
              <PassportEditor key={pp.id} passport={pp}
                onChange={u=>setDraft(d=>({...d,passports:d.passports.map(p=>p.id===pp.id?u:p)}))}
                onRemove={()=>setDraft(d=>({...d,passports:d.passports.filter(p=>p.id!==pp.id)}))}
                canRemove={(draft.passports||[]).length>1} focusField={focusField}/>
            ))}
            <button onClick={()=>setDraft(d=>({...d,passports:[...(d.passports||[]),{id:"pp_"+uid(),country:"UK",number:"",expiry:"",imageKey:null,imageUrl:null}]}))}
              style={{background:T.accentBg,border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:10,padding:"9px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer",width:"100%"}}>
              + Add another passport
            </button>
          </>}
        </div>

        {/* ── Actions / Reminders ── */}
        {isEvent&&(
          <div style={{marginTop:16,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"12px 14px"}}>
            <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:4}}>⏰ Actions / Reminders</div>
            <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
              {(draft.type==="document"||draft.type==="policy")
                ? <>Use <strong>−</strong> for before date · choose anchor: expiry or issue date</>
                : <>Use <strong>−</strong> for days before · <strong>0</strong> = day of · <strong>+</strong> for days after event start</>}
            </div>
            {(draft.actions||[]).map((action,i)=>{
              const isDocOrPolicy=draft.type==="document"||draft.type==="policy";
              const hasExpiry=!!(draft.checkOutDate||draft.coverageEnd);
              const anchor=action.anchorTo||(isDocOrPolicy&&hasExpiry?"expiry":"event");
              const updAction=(patch)=>{const arr=[...(draft.actions||[])];arr[i]={...arr[i],...patch};upd("actions",arr);};
              return(
              <div key={action.id} style={{marginBottom:8}}>
                <div style={{display:"flex",gap:6,alignItems:"center"}}>
                  <input
                    type="text" inputMode="numeric"
                    value={action.daysBefore??0}
                    onChange={e=>{const v=parseInt(e.target.value);updAction({daysBefore:isNaN(v)?0:v});}}
                    style={{width:54,background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"5px 6px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",textAlign:"center"}}
                  />
                  <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",flexShrink:0}}>days</span>
                  {isDocOrPolicy&&hasExpiry&&(
                    <select value={anchor} onChange={e=>updAction({anchorTo:e.target.value})}
                      style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"4px 6px",fontFamily:"'DM Mono',monospace",fontSize:11,color:T.textMid,outline:"none",flexShrink:0}}>
                      <option value="expiry">before expiry</option>
                      <option value="event">from issue date</option>
                    </select>
                  )}
                  <input
                    value={action.text||""}
                    placeholder="e.g. go to DMV to renew"
                    onChange={e=>updAction({text:e.target.value})}
                    style={{flex:1,background:"#fff",border:`1px solid ${T.border}`,borderRadius:7,padding:"5px 9px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}
                  />
                  <button onClick={()=>upd("actions",(draft.actions||[]).filter((_,j)=>j!==i))}
                    style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 8px",fontSize:11,cursor:"pointer",flexShrink:0}}>✕</button>
                </div>
              </div>
              );
            })}
            <button onClick={()=>upd("actions",[...(draft.actions||[]),{id:"act_"+uid(),text:"",daysBefore:-3,done:false}])}
              style={{background:"none",border:`1px dashed ${T.accent}`,color:T.accent,borderRadius:7,padding:"6px 12px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",width:"100%"}}>
              + Add action
            </button>
          </div>
        )}

        {/* AI Fill from images button — only shows when event has images */}
        {isEvent&&(draft.images||[]).filter(i=>i.s3Key).length>0&&(
          <button onClick={async()=>{
            setScanning(true); setScanMsg(null);
            try {
              const keys = (draft.images||[]).filter(i=>i.s3Key).map(i=>i.s3Key);
              const res = await fillFromImages(draft.type, keys, draft.type==="cruise" ? {date: draft.date, returnDate: draft.returnDate} : {});
              const msgParts=[];
              if(res.fields && Object.keys(res.fields).length>0) {
                setDraft(d=>({...d,...res.fields}));
                msgParts.push(`✓ Filled ${Object.keys(res.fields).length} field(s)`);
              }
              // Cruise itinerary table detected — turn each day into its own child event
              if(draft.type==="cruise" && res.itineraryDays && res.itineraryDays.length>0 && onReplaceChildEvents) {
                const shipName = res.fields?.ship || draft.ship || res.fields?.cruiseLine || draft.cruiseLine || "";
                const embarkDate = res.fields?.date || draft.date;
                const debarkDate = res.fields?.returnDate || draft.returnDate;
                const cruiseLine = res.fields?.cruiseLine || draft.cruiseLine || "";
                const children = buildItineraryChildren(draft.id, shipName, res.itineraryDays, embarkDate, debarkDate, cruiseLine);
                await onReplaceChildEvents(draft.id, children);
                msgParts.push(`✓ Created ${children.length} itinerary day(s)`);
                // The embarkation day's own departure/sail-away time is real
                // data too -- buildItineraryChildren deliberately drops it
                // (no port_call card for embark/debark days), so capture it
                // here instead of letting it just disappear.
                const embarkDay=res.itineraryDays.find(d=>d.date===embarkDate);
                if(embarkDay?.departureTime) setDraft(d=>({...d,portDepartureTime:embarkDay.departureTime}));
              }
              setScanMsg(msgParts.length ? msgParts.join(" · ") : "No additional fields found in images");
            } catch(e) { setScanMsg("Scan failed — "+e.message); }
            finally { setScanning(false); }
          }} disabled={scanning}
            style={{marginTop:12,width:"100%",background:scanning?"#e8f0f7":T.accentBg,color:T.accent,border:`1px solid ${T.borderMid}`,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,cursor:scanning?"not-allowed":"pointer",transition:"all .2s"}}>
            {scanning?"⏳ Reading images…":"🔍 AI Fill from images"}
          </button>
        )}

        {/* Find itinerary online — cruise-only fallback when there's no itinerary image */}
        {draft.type==="cruise"&&draft.ship&&draft.date&&draft.returnDate&&(
          <button onClick={async()=>{
            setFindingItinerary(true); setScanMsg(null);
            try {
              const res = await findItinerary({
                ship: draft.ship, cruiseLine: draft.cruiseLine, bookingRef: draft.bookingRef,
                fromCity: draft.fromCity, date: draft.date,
                returnCity: draft.returnCity, returnDate: draft.returnDate,
              });
              if(res.found && res.itineraryDays?.length>0 && onReplaceChildEvents) {
                const children = buildItineraryChildren(draft.id, draft.ship||draft.cruiseLine||"", res.itineraryDays, draft.date, draft.returnDate, draft.cruiseLine);
                await onReplaceChildEvents(draft.id, children);
                setScanMsg(`✓ Found itinerary online — created ${children.length} day(s)`);
                const embarkDay=res.itineraryDays.find(d=>d.date===draft.date);
                if(embarkDay?.departureTime) setDraft(d=>({...d,portDepartureTime:embarkDay.departureTime}));
              } else {
                setScanMsg("Couldn't confidently match an itinerary online — try AI Fill from an image instead.");
              }
            } catch(e) { setScanMsg("Search failed — "+e.message); }
            finally { setFindingItinerary(false); }
          }} disabled={findingItinerary}
            style={{marginTop:12,width:"100%",background:findingItinerary?"#e8f0f7":T.accentBg,color:T.accent,border:`1px solid ${T.borderMid}`,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,cursor:findingItinerary?"not-allowed":"pointer",transition:"all .2s"}}>
            {findingItinerary?"⏳ Searching the web…":"🌐 Find itinerary online"}
          </button>
        )}
        {scanMsg&&(
          <div style={{marginTop:8,fontSize:11,color:scanMsg.startsWith("✓")?T.green:T.textMid,fontFamily:"'DM Mono',monospace",textAlign:"center"}}>
            {scanMsg}
          </div>
        )}

        <button onClick={()=>{
          const finalDraft = draft.type==="flight"
            ? {...draft, bags: bagStr.split(",").map(s=>({weight:s.trim()})).filter(b=>b.weight)}
            : draft;
          onSave(finalDraft);
        }}
          style={{marginTop:16,width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"13px 0",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,cursor:"pointer"}}>
          Save
        </button>
      </div>
    </div>
    {viewingImg&&<ImagePopup url={viewingImg.url} title={viewingImg.label} onClose={()=>setViewingImg(null)}/>}
    </>
  );
}
