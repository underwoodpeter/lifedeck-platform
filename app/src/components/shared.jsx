import { useState } from "react";
import { T, UTILITY_TYPE_ICONS } from "../lib/theme";
import { copyText } from "../lib/format";
import { getShowInfo } from "../api";
import { applyShowInfo, withSummaryDate } from "../lib/shows";

// AWS is the one provider common enough to deserve its real mark instead of
// a generic emoji -- small hand-built badge (navy tile, "aws" wordmark, the
// orange smile-arrow) rather than an embedded copy of Amazon's asset.
function isAwsProvider(name){ return /amazon web services|\baws\b/i.test(name||""); }
function AwsIcon({size=20}){
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{display:"block"}} aria-label="AWS">
      <rect x="0" y="0" width="24" height="24" rx="5" fill="#232F3E"/>
      <text x="12" y="13.5" textAnchor="middle" fontFamily="Arial, Helvetica, sans-serif" fontWeight="700" fontSize="8.5" fill="#FFFFFF">aws</text>
      <path d="M5 16.5 Q12 20.5 18.5 16.7" stroke="#FF9900" strokeWidth="1.6" fill="none" strokeLinecap="round"/>
      <path d="M16.8 15 L19 16.7 L17 18.3" stroke="#FF9900" strokeWidth="1.6" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}
// Fruit-shaped badge for the Apple subscriptions account, cross cut-out
// echoing the reference mark the user liked -- a generic rounded apple
// silhouette (no bite notch), not a trace of Apple Inc.'s actual logo.
function isAppleProvider(name){ return /\bapple\b/i.test(name||""); }
function AppleIcon({size=20}){
  const tile="#E3F6F1";
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{display:"block"}} aria-label="Apple">
      <rect x="0" y="0" width="24" height="24" rx="5" fill={tile}/>
      <rect x="11.1" y="3.4" width="1.8" height="3.4" rx="0.9" fill="#8B5E3C"/>
      <ellipse cx="14.3" cy="4.6" rx="2" ry="1.15" fill="#6FAE7C" transform="rotate(-25 14.3 4.6)"/>
      <ellipse cx="12" cy="14.4" rx="6.3" ry="6.7" fill="#F2665E"/>
      <rect x="13.6" y="12.9" width="4.6" height="1.7" rx="0.3" fill={tile}/>
      <rect x="15.15" y="11.35" width="1.7" height="4.6" rx="0.3" fill={tile}/>
    </svg>
  );
}
export function UtilityIcon({account}){
  const box={flexShrink:0,width:24,height:24,display:"inline-flex",alignItems:"center",justifyContent:"center"};
  if(isAwsProvider(account.provider)) return <span style={box}><AwsIcon size={22}/></span>;
  if(isAppleProvider(account.provider)) return <span style={box}><AppleIcon size={22}/></span>;
  return <span style={{...box,fontSize:20}}>{UTILITY_TYPE_ICONS[account.utilityType]||"🔌"}</span>;
}
export function CopyBtn({text}){
  const [done,setDone]=useState(false);
  if(!text)return null;
  return <button onClick={e=>{e.stopPropagation();copyText(text);setDone(true);setTimeout(()=>setDone(false),1400);}} style={{background:done?"#1e7e4e":T.accentBg,border:`1px solid ${done?"#1e7e4e":T.borderMid}`,color:done?"#fff":T.accent,borderRadius:6,padding:"3px 9px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",transition:"all .2s",whiteSpace:"nowrap"}}>{done?"✓":<><span style={{opacity:.5}}>⎘ </span>{text}</>}</button>;
}

export function ShowLookupButton({event,onResult,label="🔍 Look up schedule"}){
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState(null);
  const run=async ev=>{
    ev.stopPropagation(); setBusy(true); setErr(null);
    try{
      const info=withSummaryDate((await getShowInfo({title:event.movieTitle||event.title,service:event.venueName,date:event.date})).info);
      onResult({...applyShowInfo(event,info,true),showLookupAt:new Date().toISOString()});
      if(!info.premiereDate) setErr("No date announced yet");
    }catch(x){ setErr(x.message||"Lookup failed"); }
    finally{ setBusy(false); }
  };
  return(
    <span style={{display:"inline-flex",alignItems:"center",gap:6,flexWrap:"wrap"}}>
      <button onClick={run} disabled={busy} style={{background:T.accentBg,border:`1px solid ${T.borderMid}`,color:T.accent,borderRadius:20,padding:"2px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",whiteSpace:"nowrap"}}>{busy?"Looking…":label}</button>
      {err&&<span style={{fontSize:10,color:T.red,fontFamily:"'DM Mono',monospace"}}>{err}</span>}
    </span>
  );
}

export function ImagePopup({url, title, copyText: copyVal, onClose}){
  // A PDF can't render inside <img> -- S3 URLs carry the original filename
  // in their path, so a plain substring check is enough to tell the two
  // apart without threading a separate "isPdf" flag through every caller.
  const isPdf = /\.pdf(\?|$)/i.test(url||"");
  return(
    <div style={{position:"fixed",inset:0,zIndex:400,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",background:"rgba(15,39,68,.85)",backdropFilter:"blur(6px)"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:16,padding:20,maxWidth:"90vw",maxHeight:"85vh",display:"flex",flexDirection:"column",gap:12,boxShadow:"0 8px 40px rgba(15,39,68,.3)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:15,color:T.text}}>{title}</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:28,height:28,cursor:"pointer",fontSize:13}}>✕</button>
        </div>
        {isPdf ? (
          <a href={url} target="_blank" rel="noopener noreferrer"
            style={{display:"flex",flexDirection:"column",alignItems:"center",gap:8,padding:"30px 40px",background:T.bgCardAlt,borderRadius:10,border:`1px solid ${T.border}`,textDecoration:"none",color:T.text}}>
            <span style={{fontSize:32}}>📄</span>
            <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13}}>Open PDF in new tab</span>
          </a>
        ) : (
          <img src={url} alt={title} style={{maxWidth:"80vw",maxHeight:"60vh",objectFit:"contain",borderRadius:10,border:`1px solid ${T.border}`}}/>
        )}
        {copyVal&&(
          <div style={{display:"flex",gap:8,justifyContent:"center"}}>
            <CopyBtn text={copyVal}/>
          </div>
        )}
      </div>
    </div>
  );
}

export function Field({label,value,onChange,type="text",placeholder,autoFocus}){
  return(
    <div style={{display:"flex",flexDirection:"column",gap:4,flex:1}}>
      <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>{label}</label>
      <input type={type} value={value||""} placeholder={placeholder||""} autoFocus={autoFocus} onChange={e=>onChange(e.target.value)}
        style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none",width:"100%",boxSizing:"border-box"}}/>
    </div>
  );
}
