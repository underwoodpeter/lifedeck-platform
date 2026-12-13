import { useState, useEffect, useRef } from "react";
import { T, ICONS, TYPE_COLORS, COUNTRY_FLAGS, COUNTRY_TZ, TZ_OFFSETS, NUM_FONT } from "../lib/theme";
import { fmt, copyText } from "../lib/format";
import { localToday } from "../autopay";
import { cruiseFinalPayment, dietaryRequestMailto } from "../lib/cruise";
import { docDisplayName, getMissing, TRAVEL_HELP_EVENT_TYPES, getEventLocationText, looksLikeUS, visaIsMissing, flightArrivalDayTag, getEventVisaRequirements } from "../lib/travel";
import { CopyBtn } from "./shared";
import { isShow, etTime } from "../lib/shows";
import { getTravelHelp } from "../api";

function MapsLink({venueName, venueAddress}){
  if(!venueName && !venueAddress) return null;
  // A full street address is a far more reliable geocoding anchor than a
  // business name alone, especially for a small/international business
  // Apple's POI index doesn't have -- confirmed the hard way: a real
  // Czech massage business's name-only search (with address only as a
  // "near" bias) landed on an unrelated tunnel in the same city instead
  // of the actual venue. When both are known, combine them into one
  // query the way a person would type it themselves ("name, address"),
  // rather than splitting across q/near -- near is a soft bias, not a
  // real second geocoding input, and didn't correct the bad match here.
  const q = encodeURIComponent([venueName, venueAddress].filter(Boolean).join(", "));
  const url = `https://maps.apple.com/?q=${q}&dirflg=d`;
  // Same search in Google Maps -- the universal link opens the Google Maps
  // app on a phone that has it, the website otherwise.
  const gUrl = `https://www.google.com/maps/search/?api=1&query=${q}`;
  const chip = {display:"inline-flex",alignItems:"center",gap:4,background:T.accentBg,border:`1px solid ${T.borderMid}`,color:T.accent,borderRadius:6,padding:"3px 9px",fontFamily:"'DM Mono',monospace",fontSize:11,textDecoration:"none",whiteSpace:"nowrap"};
  return(<>
    <a href={url} target="_blank" rel="noopener noreferrer" onClick={e=>e.stopPropagation()} style={chip}>
      📍 Maps
    </a>
    <a href={gUrl} target="_blank" rel="noopener noreferrer" onClick={e=>e.stopPropagation()} title="Open in Google Maps" style={chip}>
      Google
    </a>
  </>);
}

// The address, copied whole -- to paste into Uber/Lyft or a message.
function CopyAddress({text}){
  const [done,setDone]=useState(false);
  return <button onClick={e=>{e.stopPropagation();copyText(text);setDone(true);setTimeout(()=>setDone(false),1600);}} title="Copy the address"
    style={{display:"inline-flex",alignItems:"center",gap:4,background:done?"#1e7e4e":T.accentBg,border:`1px solid ${done?"#1e7e4e":T.borderMid}`,color:done?"#fff":T.accent,borderRadius:6,padding:"3px 9px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",whiteSpace:"nowrap",transition:"all .2s"}}>
    {done?"✓ Copied":"⎘ Copy"}
  </button>;
}

// Address row shown on event cards — venue name + address + copy + maps link
function AddressRow({venueName, venueAddress, noMap}){
  if(!venueName && !venueAddress) return null;
  // An online event's "venue" is its web address: one tap opens it.
  const web=!venueAddress&&/^\s*(https?:\/\/|www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?\s*$/i.test(venueName||"")?venueName.trim():null;
  if(web) return(
    <div style={{display:"flex",alignItems:"center",gap:6,marginTop:6,paddingTop:6,borderTop:`1px solid ${T.border}`}}>
      <a href={/^https?:/i.test(web)?web:`https://${web}`} target="_blank" rel="noopener noreferrer" onClick={e=>e.stopPropagation()}
        style={{display:"inline-flex",alignItems:"center",gap:4,background:T.accentBg,border:`1px solid ${T.borderMid}`,color:T.accent,borderRadius:6,padding:"3px 9px",fontFamily:"'DM Mono',monospace",fontSize:11,textDecoration:"none",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",maxWidth:"100%"}}>
        🔗 {web.replace(/^https?:\/\//i,"")} ↗
      </a>
    </div>
  );
  return(
    <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap",marginTop:6,paddingTop:6,borderTop:`1px solid ${T.border}`}}>
      <div style={{flex:1,minWidth:0}}>
        {venueName&&<div style={{fontSize:11,color:T.text,fontFamily:"'DM Mono',monospace",fontWeight:500,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{venueName}</div>}
        {venueAddress&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{venueAddress}</div>}
      </div>
      <div style={{display:"flex",gap:4,flexShrink:0}}>
        {venueName&&<CopyBtn text={venueName}/>}
        {venueAddress&&<CopyAddress text={venueAddress}/>}
        {!noMap&&<MapsLink venueName={venueName} venueAddress={venueAddress}/>}
      </div>
    </div>
  );
}

export function MissingFlag({label,onClick}){
  const [h,setH]=useState(false);
  return <button onClick={e=>{e.stopPropagation();onClick();}} onMouseEnter={()=>setH(true)} onMouseLeave={()=>setH(false)} style={{background:h?T.redBg:"rgba(192,57,43,0.05)",border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:20,padding:"2px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",whiteSpace:"nowrap",transition:"background .15s"}}>+ {label}</button>;
}

// ─── INSURANCE POPUP (quick coverage check from a covered event's shield icon) ─
function InsurancePopup({policy, onClose, onViewImage}){
  if(!policy) return null;
  const images=(policy.images||[]).filter(i=>i.downloadUrl);
  return(
    <div style={{position:"fixed",inset:0,zIndex:300,display:"flex",alignItems:"flex-end",justifyContent:"center",background:"rgba(15,39,68,.6)",backdropFilter:"blur(4px)"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",width:"100%",maxWidth:"100%",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",alignItems:"center",gap:12,marginBottom:16}}>
          <span style={{fontSize:28}}>🛡️</span>
          <div style={{flex:1}}>
            <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>{policy.policyCategory||"Travel Insurance"}</div>
            {policy.provider&&<div style={{fontSize:12,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{policy.provider}</div>}
          </div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14,flexShrink:0}}>✕</button>
        </div>
        {policy.confirmation&&(
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
            <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Policy #</span>
            <CopyBtn text={policy.confirmation}/>
          </div>
        )}
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
          <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Coverage</span>
          <span style={{fontSize:12,fontFamily:"'DM Mono',monospace",color:T.text}}>{policy.date} → {policy.coverageEnd}</span>
        </div>
        {policy.notes&&(
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8,gap:10}}>
            <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>Assistance</span>
            <CopyBtn text={policy.notes}/>
          </div>
        )}
        {images.length>0&&(
          <div style={{display:"flex",gap:8,marginTop:10,flexWrap:"wrap"}}>
            {images.map((img,i)=>(
              img.isPdf ? (
                <div key={i} onClick={()=>window.open(img.downloadUrl,"_blank","noopener,noreferrer")}
                  style={{width:70,height:52,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",gap:2,borderRadius:8,border:`1px solid ${T.border}`,background:T.bgCardAlt,cursor:"pointer"}}>
                  <span style={{fontSize:18}}>📄</span>
                  <span style={{fontSize:8,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>PDF</span>
                </div>
              ) : (
                <img key={i} src={img.downloadUrl} alt={img.label} onClick={()=>onViewImage(img.downloadUrl,img.label)}
                  style={{width:70,height:52,objectFit:"cover",borderRadius:8,border:`1px solid ${T.border}`,cursor:"pointer"}}/>
              )
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── VISA BADGE (shown on event card) ────────────────────────────────────────
function VisaBadge({event, visas, onAddVisa, onViewVisa}){
  const reqs = getEventVisaRequirements(event, visas);
  if(reqs.length===0) return null;
  return(
    <>
      {reqs.map(({country, visa})=>{
        if(!visa){
          return(
            <button key={country} onClick={e=>{e.stopPropagation();onAddVisa(country);}}
              style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:20,padding:"2px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",whiteSpace:"nowrap"}}>
              🛂 + {country} visa
            </button>
          );
        }
        const isOk=visa.status==="approved", isEvisa=visa.status==="evisa_required";
        return(
          <button key={country} onClick={e=>{e.stopPropagation();onViewVisa(visa);}}
            style={{background:isOk?T.greenBg:T.orangeBg,border:`1px solid ${isOk?"rgba(30,126,78,.25)":"rgba(211,84,0,.25)"}`,color:isOk?T.green:T.orange,borderRadius:20,padding:"2px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",whiteSpace:"nowrap"}}>
            {isOk?"✅":"🛂"} {country} {isEvisa?"eVisa":"visa ok"}
          </button>
        );
      })}
    </>
  );
}

// The return leg of a round trip, on the timeline at its own time.
export function ReturnLegLine({event,onEdit}){
  return(
    <div onClick={()=>onEdit(event)} style={{display:"flex",alignItems:"center",gap:8,padding:"4px 12px",marginBottom:6,borderLeft:`3px solid ${TYPE_COLORS[event.type]||T.border}55`,cursor:"pointer",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid}}>
      <span>{ICONS[event.type]}</span>
      <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>↩ Return {event.toCity||"?"} → {event.fromCity||"?"}{event.draft?" · draft":""}</span>
      <span style={{color:T.textLight}}>{event.returnDepartureTime}{event.returnArrivalTime?` → ${event.returnArrivalTime}`:""}</span>
    </div>
  );
}

// ─── IMAGE GALLERY POPUP ──────────────────────────────────────────────────────
export function ImageGalleryPopup({images, onClose}){
  const [idx,setIdx]=useState(0);
  const img=images[idx];
  return(
    <div style={{position:"fixed",inset:0,zIndex:400,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",background:"rgba(15,39,68,.9)",backdropFilter:"blur(6px)"}} onClick={onClose}>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:16,padding:20,maxWidth:"92vw",width:380,boxShadow:"0 8px 40px rgba(15,39,68,.4)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:15,color:T.text}}>{img?.label||`Image ${idx+1}`}</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:28,height:28,cursor:"pointer",fontSize:13}}>✕</button>
        </div>
        {img?.downloadUrl&&<img src={img.downloadUrl} alt={img.label} style={{width:"100%",borderRadius:10,marginBottom:12,border:`1px solid ${T.border}`,maxHeight:"50vh",objectFit:"contain"}}/>}
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <button onClick={()=>setIdx(i=>Math.max(0,i-1))} disabled={idx===0}
            style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:idx===0?T.textLight:T.text,borderRadius:8,padding:"5px 14px",cursor:idx===0?"default":"pointer",fontFamily:"'DM Mono',monospace",fontSize:13}}>←</button>
          <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{idx+1} / {images.length}</span>
          <button onClick={()=>setIdx(i=>Math.min(images.length-1,i+1))} disabled={idx===images.length-1}
            style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:idx===images.length-1?T.textLight:T.text,borderRadius:8,padding:"5px 14px",cursor:idx===images.length-1?"default":"pointer",fontFamily:"'DM Mono',monospace",fontSize:13}}>→</button>
        </div>
        {images.length>1&&(
          <div style={{display:"flex",gap:6,justifyContent:"center",marginTop:10,flexWrap:"wrap"}}>
            {images.map((im,i)=>(
              <button key={im.id} onClick={()=>setIdx(i)}
                style={{fontSize:10,fontFamily:"'DM Mono',monospace",padding:"2px 8px",borderRadius:20,border:`1px solid ${i===idx?T.accent:T.border}`,background:i===idx?T.accentBg:"#fff",color:i===idx?T.accent:T.textLight,cursor:"pointer"}}>
                {im.label||`Image ${i+1}`}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
// ─── TRAVEL HELP POPUP ──────────────────────────────────────────────────────
// Consulate + local emergency info for a destination event. Result is cached
// on the event itself (travelHelpInfo/travelHelpFetchedAt) via onSaveEvent so
// reopening doesn't re-search every time -- "🔄 Refresh" forces a new lookup.
function ContactCard({label,contact}){
  if(!contact) return null;
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8}}>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:4}}>{label}</div>
      {contact.name&&<div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:2}}>{contact.name}</div>}
      {contact.address&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:4}}>{contact.address}</div>}
      {contact.phone&&<CopyBtn text={contact.phone}/>}
    </div>
  );
}

function TravelHelpPopup({event,onClose,onSaveEvent}){
  const [info,setInfo]=useState(event.travelHelpInfo||null);
  const [fetchedAt,setFetchedAt]=useState(event.travelHelpFetchedAt||null);
  const [loading,setLoading]=useState(!event.travelHelpInfo);
  const [error,setError]=useState(null);

  // Doesn't touch loading/error itself -- the mount effect below relies on
  // their initial useState values (loading=true, error=null) instead of
  // setting them synchronously from inside an effect; the refresh button's
  // click handler sets them explicitly before calling this.
  const runFetch=async()=>{
    try{
      const location=getEventLocationText(event);
      // Port days store the ship under shipName, not ship (cruise's own
      // field name) -- and if a photo of the day's cruise-line planner was
      // uploaded, its printed port-agent/assistance number is more useful
      // than a generic cruise-line line for this specific stop.
      const portImageKey=event.type==="port_call"?(event.images||[]).find(i=>i.s3Key)?.s3Key:null;
      const res=await getTravelHelp({
        eventType:event.type, location,
        ship:event.ship||event.shipName, cruiseLine:event.cruiseLine, ports:event.itineraryPorts,
        portImageKey,
      });
      setInfo(res.info); setFetchedAt(res.fetchedAt);
      onSaveEvent({...event,travelHelpInfo:res.info,travelHelpFetchedAt:res.fetchedAt});
    }catch(e){
      console.error("Travel help lookup failed:",e);
      setError("Couldn't look this up right now — try again in a moment.");
    }
    setLoading(false);
  };
  const handleRefresh=()=>{ setLoading(true); setError(null); runFetch(); };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetch-on-mount, intentionally run once
  useEffect(()=>{ if(!info) runFetch(); },[]);

  return(
    <div style={{position:"fixed",inset:0,zIndex:300,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.5)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"85vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>🆘 Travel Help</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:16}}>{getEventLocationText(event)}</div>

        {loading&&<div style={{textAlign:"center",padding:"30px 0",color:T.textLight,fontSize:12,fontFamily:"'DM Mono',monospace"}}>Looking this up…</div>}
        {error&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:12}}>{error}</div>}

        {!loading&&info&&(<>
          {info.isUsDomestic?(
            <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"14px",textAlign:"center",marginBottom:10}}>
              <div style={{fontSize:12,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>This looks like a US destination — no consulate needed.</div>
              <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:20,color:T.text,marginTop:6}}>911</div>
            </div>
          ):(<>
            {info.localEmergencyNumber&&(
              <div style={{background:T.redBg,border:`1px solid ${T.redBorder}`,borderRadius:10,padding:"12px 14px",textAlign:"center",marginBottom:10}}>
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Local emergency (police/ambulance/fire)</div>
                <div style={{...NUM_FONT,fontSize:22,color:T.red,marginTop:4}}>{info.localEmergencyNumber}</div>
              </div>
            )}
            <ContactCard label="🇺🇸 US Embassy / Consulate" contact={info.usConsulate}/>
            <ContactCard label="🇬🇧 UK Embassy / Consulate" contact={info.ukConsulate}/>
            {info.portContact?.phone&&(
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:4}}>📍 {info.portContact.label||"Port Contact"}</div>
                <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:4}}>From the uploaded planner page for this stop</div>
                <CopyBtn text={info.portContact.phone}/>
              </div>
            )}
            {info.cruiseLineHelp?.phone&&(
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text,marginBottom:4}}>🚢 {info.cruiseLineHelp.name||"Cruise Line"} Emergency Line</div>
                <CopyBtn text={info.cruiseLineHelp.phone}/>
              </div>
            )}
            {info.notes&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:6,lineHeight:1.6}}>{info.notes}</div>}
          </>)}
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:14}}>
            {fetchedAt&&<div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Checked {new Date(fetchedAt).toLocaleDateString()}</div>}
            <button onClick={handleRefresh} disabled={loading} style={{marginLeft:"auto",background:"none",border:"none",color:T.accent,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0}}>🔄 Refresh</button>
          </div>
        </>)}
      </div>
    </div>
  );
}

// ─── EVENT DAY CARD ───────────────────────────────────────────────────────────
// Event notes on a timeline card: at most two lines, with a toggle to read
// the rest. The toggle only appears when the text actually overflows.
// Web addresses in notes open in a new tab ("https://zoom.us/j/..",
// "apple.com/apple-events"); trailing punctuation stays text.
const NOTE_LINK=/(https?:\/\/[^\s<>"]+|\b(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|gov|edu|co|tv|us|app)(?:\/[^\s<>"]*)?)/gi;
// A long address (a search page's query string) shows as its start; the tap opens it whole.
const short=url=>{ const s=url.replace(/^https?:\/\//i,""); return s.length>40?`${s.slice(0,38)}…`:s; };
function linkifyNotes(text){
  if(typeof text!=="string") return text;
  return text.split(NOTE_LINK).map((part,i)=>{
    if(i%2===0) return part;
    const [,url,tail]=part.match(/^(.*?)([.,;:!?)]*)$/);
    return <span key={i}><a href={/^https?:/i.test(url)?url:`https://${url}`} target="_blank" rel="noopener noreferrer"
      onClick={e=>e.stopPropagation()} title={url} style={{color:T.accent,textDecoration:"none",overflowWrap:"anywhere"}}>{short(url)} ↗</a>{tail}</span>;
  });
}

function ClampedNotes({text,style}){
  const [open,setOpen]=useState(false);
  const [overflows,setOverflows]=useState(false);
  const ref=useRef(null);
  useEffect(()=>{ const el=ref.current; if(el&&!open) setOverflows(el.scrollHeight>el.clientHeight+1); },[text,open]);
  const clamp=open?{}:{display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical",overflow:"hidden"};
  return(
    <div style={style}>
      <div ref={ref} style={{whiteSpace:style?.whiteSpace,...clamp}}>{linkifyNotes(text)}</div>
      {(overflows||open)&&<button onClick={e=>{e.stopPropagation();setOpen(o=>!o);}} style={{background:"none",border:"none",padding:"2px 0 0",color:T.accent,fontFamily:"'DM Mono',monospace",fontSize:10,cursor:"pointer"}}>{open?"▴ less":"▾ more"}</button>}
    </div>
  );
}

export function EventDayCard({event,visas,travelers,coveringPolicy,onEdit,onFlagClick,onAddVisa,onViewVisa,onViewImage,onToggleAction,onViewPassport,onToggleItinerary,onSaveEvent}){
  const [galleryOpen,setGalleryOpen]=useState(false);
  const [qrOpen,setQrOpen]=useState(false);
  const [showTravelHelp,setShowTravelHelp]=useState(false);
  const [showInsurancePopup,setShowInsurancePopup]=useState(false);
  const [wifiCopied,setWifiCopied]=useState(false);
  const showHelpBadge=TRAVEL_HELP_EVENT_TYPES.includes(event.type)&&!!getEventLocationText(event)&&!looksLikeUS(event);
  const missing=getMissing(event);
  const color=TYPE_COLORS[event.type]||T.accent;
  // Support both new images[] array and legacy single ticketImageKey/confirmationImageKey
  const images=(event.images&&event.images.length>0)
    ? event.images
    : [
        event.ticketImageKey?{id:"legacy_ticket",label:"Ticket",s3Key:event.ticketImageKey,downloadUrl:event.ticketImageUrl}:null,
        event.confirmationImageKey?{id:"legacy_conf",label:"Confirmation",s3Key:event.confirmationImageKey,downloadUrl:event.confirmationImageUrl}:null,
      ].filter(Boolean);
  const hasImages=images.some(i=>i.downloadUrl);
  // A QR code auto-extracted from the source PDF/image (see pending.js's
  // approve handler / email_parser's _extract_qr_code) -- attached as its
  // own labeled image, separate from the full source document, so it can
  // get a dedicated one-tap button instead of routing through the full
  // gallery to find it.
  const qrImage=images.find(i=>i.label==="QR Code"&&i.downloadUrl);
  const actions=event.actions||[];
  const pendingCount=actions.filter(a=>!a.done).length;
  const doneCount=actions.filter(a=>a.done).length;
  const getTitle=()=>{
    if(event.type==="flight")return`${event.fromCity||"?"} → ${event.toCity||"?"}${event.layoverCity?` via ${event.layoverCity}`:""}`;
    if(event.type==="car_rental")return`Car · ${event.agency||"?"}`;
    if(event.type==="train")return`Train · ${event.fromCity||"?"} ${event.roundTrip?"⇄":"→"} ${event.toCity||"?"}`;
    if(event.type==="ferry")return`Ferry · ${event.fromCity||"?"} ${event.roundTrip?"⇄":"→"} ${event.toCity||"?"}`;
    if(event.type==="cruise")return`Cruise · ${(event.ship||event.cruiseLine||"?").split(" ").map(w=>w.charAt(0).toUpperCase()+w.slice(1).toLowerCase()).join(" ")}`;
    if(event.type==="bus")return`Bus · ${event.fromCity||"?"} ${event.roundTrip?"⇄":"→"} ${event.toCity||"?"}`;
    if(event.type==="hotel")return`🏨 ${event.venueName||"Hotel"}`;
    if(event.type==="short_term_rental")return`🏠 ${event.venueName||"Rental"}`;
    if(event.type==="call")return`${event.isPhysical?"📍":"📞"} ${event.category||"Call"} · ${event.withWhom||"?"}`;
    if(event.type==="movie")return event.movieTitle||"Movie";
    if(event.type==="document")return`📄 ${event.docType||"Document"} · ${docDisplayName(event.venueName,travelers,event.travelerId,event.docType==="Membership Card")}`;
    if(event.type==="policy")return`🛡 ${event.policyCategory||"Policy"} · ${event.provider||"?"}`;
    if(event.type==="hike")return`🥾 ${event.venueName||"Hike"}${event.isLoop?" · Loop":event.trailEnd?` → ${event.trailEnd}`:""}`;
    if(event.type==="port_call")return event.venueName||"At Sea";
    if(event.type==="task")return`🛠 ${event.venueName||"Task"}`;
    return"";
  };

  // For call events: compute local time at destination
  const getCallTimeStr = ()=>{
    if(event.type!=="call"||!event.callTime) return null;
    const refOffset=TZ_OFFSETS[event.refTz||"EDT"]??-4;
    const country=event.locationCountry||"";
    const localOffset=COUNTRY_TZ[country]??null;
    // Parse their time
    const match=event.callTime.match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);
    if(!match) return `${event.callTime} ${event.refTz||"EST"}`;
    let h=parseInt(match[1]),m=parseInt(match[2]);
    const ampm=(match[3]||"").toUpperCase();
    if(ampm==="PM"&&h!==12) h+=12;
    if(ampm==="AM"&&h===12) h=0;
    const refMins=h*60+m;
    if(localOffset===null) return `${event.callTime} ${event.refTz||"EST"}`;
    // Convert: localTime = refTime + (localOffset - refOffset) hours
    const diffMins=Math.round((localOffset-refOffset)*60);
    let localMins=refMins+diffMins;
    const dayShift=localMins<0?-1:localMins>=1440?1:0;
    localMins=((localMins%1440)+1440)%1440;
    const lh=Math.floor(localMins/60),lm=localMins%60;
    const lap=lh>=12?"PM":"AM",lh12=lh%12||12;
    const localStr=`${lh12}:${lm.toString().padStart(2,"0")} ${lap}${dayShift===1?" (+1d)":dayShift===-1?" (-1d)":""}`;
    return `${localStr} local · ${event.callTime} ${event.refTz||"EST"}`;
  };
  const callTimeStr=getCallTimeStr();
  const copyItems=event.type==="call"
    ? [event.callLink,event.confirmation].filter(Boolean)
    : event.type==="hotel"||event.type==="short_term_rental"||event.type==="movie"
    ? [event.confirmation].filter(Boolean)
    : event.type==="document"||event.type==="policy"
    ? [event.confirmation].filter(Boolean)
    : [event.flightNumber,event.confirmation,event.rentalNumber,event.trainNumber,event.bookingRef,event.cabinNumber].filter(Boolean);
  const timeStr=event.type==="cruise"
    ? [event.boardingTime?`Boarding ${event.boardingTime}`:"",event.portDepartureTime?`Departs ${event.portDepartureTime}`:"",event.date&&event.returnDate?`${Math.round((new Date(event.returnDate)-new Date(event.date))/86400000)} nights`:""].filter(Boolean).join(" · ")
    : event.type==="call"
    ? (callTimeStr||"")
    : event.type==="movie"
    ? (event.callTime?`Showtime ${event.callTime}`:"")
    : event.type==="hotel"||event.type==="short_term_rental"
    ? [event.bagDropTime?`🧳 Bag drop ${event.bagDropTime}`:"",event.checkInTime?`Check-in ${event.checkInTime}`:"",event.checkOutDate?`→ Out ${event.checkOutDate}${event.checkOutTime?" "+event.checkOutTime:""}`:""].filter(Boolean).join("  ")
    : event.type==="document"
    ? [event.issuedBy?`Issued by ${event.issuedBy}`:"",event.checkOutDate?`Expires ${event.checkOutDate}`:""].filter(Boolean).join(" · ")
    : event.type==="policy"
    ? [event.cost||"",event.date?`Effective ${event.date}`:"",event.coverageEnd?`Ends ${event.coverageEnd}`:""].filter(Boolean).join(" · ")
    : event.type==="hike"
    ? [event.distance||"",event.elevationGain?`↑${event.elevationGain}`:"",event.difficulty||"",event.estimatedDuration||""].filter(Boolean).join(" · ")
    : event.type==="port_call"
    ? [event.shipName||"",event.arrivalTime?`Arrive ${event.arrivalTime}`:"",event.departureTime?`Depart ${event.departureTime}`:""].filter(Boolean).join(" · ")
    : event.type==="flight"
    ? [event.boardingTime?`Boarding ${event.boardingTime}`:"",event.departureTime?event.departureTime+(event.arrivalTime?` → ${event.arrivalTime}`:""):""].filter(Boolean).join(" · ")
    : event.departureTime?event.departureTime+(event.arrivalTime?` → ${event.arrivalTime}${event.type==="flight"?flightArrivalDayTag(event):""}`:"")+(event.roundTrip&&event.returnDepartureTime?` · back ${event.returnDepartureTime}${event.returnArrivalTime?` → ${event.returnArrivalTime}`:""}`:"")
    : event.type==="car_rental"&&event.returnDate===event.date&&(event.dropOffTime||event.debarkationAddress)
    ? [`Pickup ${event.pickupTime||"?"}`+(event.dropOffTime?` → ${event.dropOffTime}`:""),event.debarkationAddress?`drop-off ${event.debarkationAddress}`:""].filter(Boolean).join(" · ")
    : event.pickupTime?`Pickup ${event.pickupTime}`
    : "";
  const hasVisaMissing=visaIsMissing(event,visas);
  // Onboard credit on a cruise: the booking's perk/promo credit plus the
  // shareholder credit (which alone also counts as Travel Credits income).
  const obcBooking=event.type==="cruise"?Number(event.bookingObc)||0:0;
  const obcShare=event.type==="cruise"?Number(event.shareholderObc)||0:0;
  // What the cruise cost: paid once it's sailed or paid in full, booked until then.
  const cruiseCost=event.type==="cruise"?parseFloat(String(event.cost||"").replace(/[^\d.]/g,""))||0:0;
  const costPaid=cruiseCost>0&&(event.date<localToday()||cruiseFinalPayment(event)?.paid);
  // Any other booking's cost (a flight, the hotel, a train), as filed --
  // dollars, plus the local price in brackets when the booking had one.
  const BOOKED_COST_TYPES=["flight","train","bus","ferry","hotel","short_term_rental","car_rental","tour","activity"];
  const bookedCost=(()=>{
    if(!BOOKED_COST_TYPES.includes(event.type)||!event.cost) return "";
    const s=String(event.cost).trim(), main=s.replace(/\(.*\)/,"").trim();
    const m=main.match(/^([^\d.]*)([\d,]*\.?\d*)\s*$/), n=m&&parseFloat(m[2].replace(/,/g,""));
    if(!(n>0)) return s;
    const local=(s.match(/\(([^)]+)\)/)||[])[1], cents=/\.\d/.test(m[2]);
    return `${m[1].trim()||"$"}${n.toLocaleString("en-US",{minimumFractionDigits:cents?2:0,maximumFractionDigits:cents?2:0})}${local?` (${local})`:""}`;
  })();
  const showRow=missing.length>0||hasVisaMissing||copyItems.length>0||event.bags?.length>0||obcBooking+obcShare>0||cruiseCost>0||!!bookedCost;
  return(
    <div style={{background:T.bgCard,borderLeft:`3px solid ${color}`,borderRadius:10,padding:"11px 13px",marginBottom:6,border:`1px solid ${T.border}`,borderLeft:`3px solid ${color}`}}>      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,marginBottom:showRow?9:0}}>
        <div style={{display:"flex",gap:9,alignItems:"center"}}>
          <span style={{fontSize:18}}>{event.type==="call"&&event.isPhysical?ICONS.call_physical:ICONS[event.type]}</span>
          <div>
            {/* Which airline you're on, at a glance -- the route alone doesn't say. */}
            {event.type==="flight"&&event.airline&&<div style={{fontFamily:"-apple-system,BlinkMacSystemFont,sans-serif",fontWeight:800,fontSize:13,color,marginBottom:1}}>{event.airline}</div>}
            <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text}}>{getTitle()}</div>
            {timeStr&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:1}}>{timeStr}</div>}
            {(()=>{const fp=cruiseFinalPayment(event); if(!fp||event.date<localToday()) return null;
              const days=Math.round((new Date(fp.date+"T12:00:00")-new Date(localToday()+"T12:00:00"))/864e5);
              const col=fp.paid||fp.autopay?T.green:days<0?T.textLight:days<=30?T.orange:T.textMid;
              return <div style={{fontSize:11,color:col,fontFamily:"'DM Mono',monospace",marginTop:1}}>
                💳 {fp.paid?"Paid in full":<>Final payment {fp.estimated?"~":""}{fmt(fp.date)}{fp.autopay?" · autopay":days>=0?` · ${days} days`:" · passed"}</>}
              </div>;})()}
            {/* Undecided destination (Boston or Providence?): switch right here. */}
            {event.toOptions?.length>1&&onSaveEvent&&(
              <select value={event.toCity||""} onClick={e=>e.stopPropagation()} onChange={e=>onSaveEvent({...event,toCity:e.target.value})}
                style={{marginTop:4,background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:6,padding:"2px 6px",color:T.accent,fontFamily:"'DM Mono',monospace",fontSize:11}}>
                {[...new Set([...event.toOptions,event.toCity].filter(Boolean))].map(o=><option key={o} value={o}>{o}</option>)}
              </select>
            )}
          </div>
        </div>
        <div style={{display:"flex",gap:5,alignItems:"center",flexShrink:0}}>
          {actions.length>0&&(
            <span style={{background:pendingCount>0?T.yellowBg:T.greenBg,border:`1px solid ${pendingCount>0?"rgba(212,160,23,.3)":"rgba(30,126,78,.25)"}`,color:pendingCount>0?T.yellow:T.green,borderRadius:20,padding:"2px 8px",fontSize:10,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>
              {pendingCount>0?`⏰ ${pendingCount}`:`✓ ${doneCount}`}
            </span>
          )}
          {qrImage&&(
            <button onClick={()=>setQrOpen(true)} title="Show QR code"
              style={{background:"none",border:"none",cursor:"pointer",fontSize:13,padding:"0 2px",color:T.textMid,display:"flex",alignItems:"center"}}>
              🔳
            </button>
          )}
          {hasImages&&(
            <button onClick={()=>setGalleryOpen(true)} title="View images"
              style={{background:"none",border:"none",cursor:"pointer",fontSize:13,padding:"0 2px",color:T.textMid,display:"flex",alignItems:"center",gap:3}}>
              🖼{images.filter(i=>i.downloadUrl).length>1&&<span style={{fontSize:10,fontFamily:"'DM Mono',monospace"}}>{images.filter(i=>i.downloadUrl).length}</span>}
            </button>
          )}
          {event.type==="cruise"&&(
            <button onClick={()=>onToggleItinerary(event)} title={event.showItineraryDays?"Hide itinerary days from the timeline":"Show itinerary days on the timeline"}
              style={{background:event.showItineraryDays?`${color}15`:T.bgCardAlt,border:`1px solid ${event.showItineraryDays?color+"30":T.border}`,color:event.showItineraryDays?color:T.textMid,borderRadius:7,width:26,height:24,display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,cursor:"pointer",flexShrink:0}}>
              {event.showItineraryDays?"▾":"▸"}
            </button>
          )}
          {event.type==="cruise"&&!event.draft&&(
            <a href={dietaryRequestMailto(event,travelers)} onClick={e=>e.stopPropagation()} title="Email the special-needs desk our food requests"
              style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,width:26,height:24,display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,textDecoration:"none",flexShrink:0}}>
              ✉️
            </a>
          )}
          {event.type==="document"&&event.paymentUrl&&(
            <a href={event.paymentUrl} target="_blank" rel="noopener noreferrer"
              style={{background:T.text,color:"#fff",borderRadius:7,padding:"3px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",textDecoration:"none",whiteSpace:"nowrap"}}>
              Pay Now →
            </a>
          )}
          {showHelpBadge&&(
            <button onClick={()=>setShowTravelHelp(true)} title="Consulate & emergency info"
              style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,width:24,height:24,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontFamily:"'Syne',sans-serif",fontWeight:800,cursor:"pointer",flexShrink:0}}>
              H
            </button>
          )}
          {coveringPolicy&&(
            <button onClick={()=>setShowInsurancePopup(true)} title="Covered by travel insurance"
              style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,width:26,height:24,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,cursor:"pointer",flexShrink:0}}>
              🛡️
            </button>
          )}
          <button onClick={()=>onEdit(event)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>
        </div>
      </div>
      {showTravelHelp&&<TravelHelpPopup event={event} onClose={()=>setShowTravelHelp(false)} onSaveEvent={onSaveEvent}/>}
      {showInsurancePopup&&<InsurancePopup policy={coveringPolicy} onClose={()=>setShowInsurancePopup(false)} onViewImage={onViewImage}/>}
      {showRow&&(
        <div style={{display:"flex",gap:5,flexWrap:"wrap"}}>
          {copyItems.map(v=><CopyBtn key={v} text={v}/>)}
          {cruiseCost>0&&<span title="Cruise fare" style={{fontSize:11,background:`${color}15`,color,padding:"3px 9px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${color}30`}}>💵 ${cruiseCost.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} {costPaid?"paid":"booked"}</span>}
          {bookedCost&&<span title="What it cost" style={{fontSize:11,background:`${color}15`,color,padding:"3px 9px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${color}30`}}>💵 {bookedCost}</span>}
          {obcBooking+obcShare>0&&<span title="Onboard credit" style={{fontSize:11,background:`${color}15`,color,padding:"3px 9px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${color}30`}}>💳 ${obcBooking+obcShare} onboard{obcBooking&&obcShare?` ($${obcBooking} booking + $${obcShare} shareholder)`:obcShare?" (shareholder)":" (booking)"}</span>}
          {event.bags&&event.bags.length>0&&<span style={{fontSize:11,background:`${color}15`,color,padding:"3px 9px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${color}30`}}>{event.bags.map((b,i)=>`Bag${i+1}: ${b.weight}kg`).join(" · ")}</span>}
          <VisaBadge event={event} visas={visas} onAddVisa={onAddVisa} onViewVisa={onViewVisa}/>
          {missing.map(m=><MissingFlag key={m.field} label={m.label} onClick={()=>onFlagClick(event,m)}/>)}
        </div>
      )}
      {/* Passport pills — only when multiple travelers or multiple passports */}
      {["flight","train","ferry","bus","cruise"].includes(event.type)&&travelers?.length>0&&(()=>{
        const totalPassports=travelers.reduce((a,t)=>a+(t.passports||[]).length,0);
        const multiPerson=travelers.length>1;
        if(!multiPerson&&totalPassports<=1) return null;

        // If travelerPassports set on event, show only those specific passports
        const tps=event.travelerPassports||[];
        let pills=[];
        if(tps.length>0){
          pills=tps.map(({travelerId,passportId})=>{
            const t=travelers.find(x=>x.id===travelerId);
            const pp=(t?.passports||[]).find(x=>x.id===passportId);
            if(!t||!pp) return null;
            const hasImg=pp.imageKey&&pp.imageUrl;
            const expiry=pp.expiry?new Date(pp.expiry):null;
            const daysLeft=expiry?Math.floor((expiry-new Date())/86400000):null;
            const warn=daysLeft!==null&&daysLeft<180;
            return(
              <button key={`${travelerId}_${passportId}`} onClick={()=>hasImg&&onViewPassport(pp)}
                style={{display:"flex",alignItems:"center",gap:4,background:warn?T.redBg:T.bgCardAlt,border:`1px solid ${warn?T.redBorder:T.border}`,borderRadius:20,padding:"2px 9px",cursor:hasImg?"pointer":"default",fontFamily:"'DM Mono',monospace",fontSize:10,color:warn?T.red:T.textMid}}>
                <span style={{fontSize:9,opacity:.6}}>{t.name.split(" ")[0]}</span>
                <span>{COUNTRY_FLAGS[pp.country]||"🌐"}</span>
                {pp.number&&<span style={{fontWeight:500}}>{pp.number}</span>}
                {warn&&<span>⚠{daysLeft}d</span>}
              </button>
            );
          }).filter(Boolean);
        } else {
          // Fallback — show all passports for all travelers
          pills=travelers.flatMap(t=>(t.passports||[]).map(pp=>{
            const hasImg=pp.imageKey&&pp.imageUrl;
            const expiry=pp.expiry?new Date(pp.expiry):null;
            const daysLeft=expiry?Math.floor((expiry-new Date())/86400000):null;
            const warn=daysLeft!==null&&daysLeft<180;
            return(
              <button key={`${t.id}_${pp.id}`} onClick={()=>hasImg&&onViewPassport(pp)}
                style={{display:"flex",alignItems:"center",gap:4,background:warn?T.redBg:T.bgCardAlt,border:`1px solid ${warn?T.redBorder:T.border}`,borderRadius:20,padding:"2px 9px",cursor:hasImg?"pointer":"default",fontFamily:"'DM Mono',monospace",fontSize:10,color:warn?T.red:T.textMid}}>
                <span style={{fontSize:9,opacity:.6}}>{t.name.split(" ")[0]}</span>
                <span>{COUNTRY_FLAGS[pp.country]||"🌐"}</span>
                {pp.number&&<span style={{fontWeight:500}}>{pp.number}</span>}
                {warn&&<span>⚠{daysLeft}d</span>}
              </button>
            );
          }));
        }
        if(pills.length===0) return null;
        return <div style={{display:"flex",gap:5,flexWrap:"wrap",marginTop:6}}>{pills}</div>;
      })()}
      <AddressRow venueName={event.type==="hotel"||event.type==="short_term_rental"||event.type==="hike"||event.type==="port_call"||event.type==="task"?null:event.venueName} venueAddress={event.venueAddress} noMap={event.type==="movie"&&!event.venueAddress}/>
      {/* A port day's name is already its title, so just the map: "Lima (Callao), Peru" maps the port in the
          parentheses -- Callao, Peru -- not the city it's sold as. Sea days and the Date Line have nowhere to map. */}
      {event.type==="port_call"&&!event.venueAddress&&event.venueName&&!/^(at sea|international date line)$/i.test(event.venueName.trim())&&
        <div style={{display:"flex",justifyContent:"flex-end",gap:4,marginTop:6,paddingTop:6,borderTop:`1px solid ${T.border}`}}>
          <MapsLink venueAddress={event.venueName.replace(/^[^(]*\(([^)]+)\)/,"$1")}/>
        </div>}
      {event.type==="hike"&&<>
        <AddressRow venueName="Trailhead" venueAddress={event.venueAddress}/>
        {!event.isLoop&&event.trailEnd&&<AddressRow venueName="Trail end" venueAddress={event.trailEnd}/>}
        {event.parkingNotes&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:3}}>🅿 {event.parkingNotes}</div>}
        {event.permit&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:3}}>🎫 {event.permit}</div>}
        {event.trailUrl&&<a href={event.trailUrl} target="_blank" rel="noreferrer" style={{fontSize:11,color:T.accent,fontFamily:"'DM Mono',monospace",marginTop:3,display:"block",textDecoration:"none"}}>🔗 Trail info ↗</a>}
        {event.notes&&<ClampedNotes text={event.notes} style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:4,paddingTop:4,borderTop:`1px solid ${T.border}`}}/>}
      </>}
      {(event.type==="hotel"||event.type==="short_term_rental")&&event.wifiSsid&&(
        <div style={{display:"flex",alignItems:"center",gap:8,marginTop:5,paddingTop:5,borderTop:`1px solid ${T.border}`,flexWrap:"wrap"}}>
          <span style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>📶 {event.wifiSsid}</span>
          {event.wifiPassword&&(
            <button onClick={e=>{e.stopPropagation();copyText(event.wifiPassword);setWifiCopied(true);setTimeout(()=>setWifiCopied(false),1500);}}
              style={{display:"flex",alignItems:"center",gap:4,background:"none",border:"none",padding:0,cursor:"pointer"}}>
              <span style={{fontSize:11,fontWeight:600,color:T.text,fontFamily:"'DM Mono',monospace"}}>{event.wifiPassword}</span>
              <span style={{fontSize:10,color:wifiCopied?T.green:T.accent,fontFamily:"'DM Mono',monospace"}}>{wifiCopied?"✓ copied":"📋 copy"}</span>
            </button>
          )}
        </div>
      )}
      {(event.type==="hotel"||event.type==="short_term_rental"||event.type==="train"||event.type==="ferry"||event.type==="bus"||event.type==="cruise"||event.type==="call"||event.type==="movie"||event.type==="task")&&event.notes&&<ClampedNotes text={event.notes} style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:4,paddingTop:4,borderTop:`1px solid ${T.border}`,whiteSpace:"pre-wrap"}}/>}
      {galleryOpen&&hasImages&&<ImageGalleryPopup images={images.filter(i=>i.downloadUrl)} onClose={()=>setGalleryOpen(false)}/>}
      {qrOpen&&qrImage&&<ImageGalleryPopup images={[qrImage]} onClose={()=>setQrOpen(false)}/>}
    </div>
  );
}

// ─── HOTEL CHECKOUT CARD ──────────────────────────────────────────────────────
export function HotelCheckoutCard({event, onEdit}){
  return(
    <div style={{background:T.bgCard,borderLeft:`3px solid ${TYPE_COLORS.hotel}`,borderRadius:10,padding:"10px 13px",marginBottom:6,border:`1px solid ${T.border}`,borderLeft:`3px solid ${TYPE_COLORS.hotel}`,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{display:"flex",gap:9,alignItems:"center"}}>
        <span style={{fontSize:16}}>🏨↗</span>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>Check-out · {event.venueName||"Hotel"}</div>
          {event.checkOutTime&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:1}}>By {event.checkOutTime}</div>}
          {event.confirmation&&(
            <div style={{display:"flex",alignItems:"center",gap:6,marginTop:3}}>
              <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Conf</span>
              <CopyBtn text={event.confirmation}/>
            </div>
          )}
          {event.notes&&<ClampedNotes text={event.notes} style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:4,lineHeight:1.5}}/>}
          {event.venueAddress&&(
            <div style={{marginTop:3}}>
              <a href={`https://maps.google.com/?q=${encodeURIComponent(event.venueAddress)}`} target="_blank" rel="noreferrer"
                style={{fontSize:10,color:T.accent,fontFamily:"'DM Mono',monospace",textDecoration:"none"}}>📍 {event.venueAddress}</a>
            </div>
          )}
        </div>
      </div>
      <button onClick={()=>onEdit(event)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer",flexShrink:0}}>edit</button>
    </div>
  );
}

// ─── DAY CARD ─────────────────────────────────────────────────────────────────
export function DayCard({date, isToday, dm, pendingActions, yearColor, children}){
  const [collapsed,setCollapsed]=useState(false);
  const label = date==="No date" ? "📅 No date set" : fmt(date);
  const headerBg = isToday ? T.accent : (yearColor || T.bgCard);
  const headerColor = isToday ? "#fff" : T.text;
  const headerBorder = isToday ? T.accent : (yearColor || T.border);

  return(
    <div style={{marginBottom:14,borderRadius:14,overflow:"hidden",boxShadow:"0 2px 8px rgba(15,39,68,.08)",border:`1px solid ${headerBorder}`}}>
      {/* Day header — tappable to collapse */}
      <div onClick={()=>setCollapsed(c=>!c)}
        style={{display:"flex",alignItems:"center",justifyContent:"space-between",padding:"10px 14px",background:headerBg,cursor:"pointer",userSelect:"none"}}>
        <div style={{display:"flex",alignItems:"center",gap:8}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:headerColor}}>{label}</div>
          {isToday&&<span style={{fontSize:10,background:"rgba(255,255,255,.25)",color:"#fff",padding:"1px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace"}}>today</span>}
          {dm>0&&<span style={{fontSize:10,background:T.redBg,color:T.red,padding:"1px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace",border:`1px solid ${T.redBorder}`}}>{dm} missing</span>}
          {pendingActions>0&&<span style={{fontSize:10,background:T.yellowBg,color:T.yellow,padding:"1px 7px",borderRadius:20,fontFamily:"'DM Mono',monospace"}}>⏰ {pendingActions}</span>}
        </div>
        <span style={{fontSize:12,color:isToday?"rgba(255,255,255,.6)":T.textLight,transform:collapsed?"rotate(-90deg)":"rotate(0deg)",transition:"transform .2s"}}>▾</span>
      </div>
      {/* Day contents */}
      {!collapsed&&(
        <div style={{background:T.bgCardAlt,padding:"10px 10px 4px"}}>
          {children}
        </div>
      )}
    </div>
  );
}

// ─── ACTION DAY CARD ─────────────────────────────────────────────────────────
export function ActionDayCard({action, event, onToggle, onEditEvent, onQuickAdd, onSaveEvent}){
  const dayLabel = action.daysBefore===0?"day of"
    : action.daysBefore<0?`${Math.abs(action.daysBefore)}d before`
    : `${action.daysBefore}d after`;
  return(
    <div style={{background:action.done?"#f8fdf9":T.bgCard,border:`1.5px dashed ${action.done?"rgba(30,126,78,.3)":T.borderMid}`,borderRadius:10,padding:"10px 14px",marginBottom:6,display:"flex",alignItems:"center",gap:10,opacity:action.done?.7:1}}>
      <input type="checkbox" checked={!!action.done}
        onChange={()=>onToggle(event,action.id)}
        style={{width:17,height:17,accentColor:T.accent,cursor:"pointer",flexShrink:0}}/>
      <div style={{flex:1,minWidth:0}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:action.done?T.green:T.text,textDecoration:action.done?"line-through":"none",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{action.text||"(no text)"}</div>
        <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2,display:"flex",alignItems:"center",gap:5}}>
          <span>{ICONS[event.type]}</span>
          <span>{event.fromCity||""}{event.toCity?` → ${event.toCity}`:""}{event.layoverCity?` via ${event.layoverCity}`:""}{event.ship?` · ${event.ship}`:""}</span>
          <span style={{background:T.yellowBg,color:T.yellow,padding:"1px 6px",borderRadius:20}}>{dayLabel}</span>
        </div>
      </div>
      <div style={{display:"flex",gap:5,flexShrink:0}}>
        {!action.done&&onQuickAdd&&(
          <button onClick={()=>onQuickAdd(action,event)}
            style={{background:T.accentBg,border:`1px solid ${T.borderMid}`,color:T.accent,borderRadius:7,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
            + event
          </button>
        )}
        <button onClick={()=>onEditEvent(event)}
          style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
          edit
        </button>
        {/* Removes just this task -- "edit" opens the whole event, where
            delete removes the booking itself (a Hertz rental went that way). */}
        {onSaveEvent&&<button onClick={()=>onSaveEvent({...event,actions:(event.actions||[]).filter(a=>a.id!==action.id)})} title="Remove this task"
          style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textLight,borderRadius:7,padding:"3px 7px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>
          ✕
        </button>}
      </div>
    </div>
  );
}

// ─── CRUISE DEBARKATION CARD ──────────────────────────────────────────────────
export function CruiseDebarkCard({event, onEdit}){
  return(
    <div style={{background:T.bgCard,borderLeft:`3px solid ${TYPE_COLORS.cruise}`,borderRadius:10,padding:"10px 13px",marginBottom:6,border:`1px solid ${T.border}`,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{display:"flex",gap:9,alignItems:"center"}}>
        <span style={{fontSize:16}}>🚢↗</span>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>
            Debarkation · {event.ship||event.cruiseLine||"Cruise"}
          </div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>
            {[event.debarkTime, event.returnCity||event.toCity].filter(Boolean).join(" · ")}
          </div>
            {(event.debarkationTerminal||event.debarkationAddress)&&(
            <AddressRow venueName={event.debarkationTerminal} venueAddress={event.debarkationAddress}/>
          )}

          {event.confirmation&&(
            <div style={{display:"flex",alignItems:"center",gap:6,marginTop:3}}>
              <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Booking</span>
              <CopyBtn text={event.confirmation}/>
            </div>
          )}
        </div>
      </div>
      <button onClick={()=>onEdit(event)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>
    </div>
  );
}
export function FlightArrivalCard({event, onEdit}){
  return(
    <div style={{background:T.bgCard,borderLeft:`3px solid ${TYPE_COLORS.flight}`,borderRadius:10,padding:"10px 13px",marginBottom:6,border:`1px solid ${T.border}`,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{display:"flex",gap:9,alignItems:"center"}}>
        <span style={{fontSize:16}}>🛬</span>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>
            Arrive {event.toCity||"destination"}
          </div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:1}}>
            {[event.arrivalTime,[event.airline,event.flightNumber].filter(Boolean).join(" "),event.fromCity&&`from ${event.fromCity}`,event.date&&`left ${fmt(event.date)}`].filter(Boolean).join(" · ")}
          </div>
        </div>
      </div>
      <button onClick={()=>onEdit(event)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>
    </div>
  );
}
export function CarRentalReturnCard({event, onEdit}){
  return(
    <div style={{background:T.bgCard,borderLeft:`3px solid ${TYPE_COLORS.car_rental}`,borderRadius:10,padding:"10px 13px",marginBottom:6,border:`1px solid ${T.border}`,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <div style={{display:"flex",gap:9,alignItems:"center"}}>
        <span style={{fontSize:16}}>🚗↗</span>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>
            Return · {event.agency||"Car Rental"}
          </div>
          {event.dropOffTime&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:1}}>By {event.dropOffTime}</div>}
          {event.debarkationAddress&&<AddressRow venueName={null} venueAddress={event.debarkationAddress}/>}
          {event.rentalNumber&&(
            <div style={{display:"flex",alignItems:"center",gap:6,marginTop:3}}>
              <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Rental #</span>
              <CopyBtn text={event.rentalNumber}/>
            </div>
          )}
        </div>
      </div>
      <button onClick={()=>onEdit(event)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>edit</button>
    </div>
  );
}
// A birthday, or the week-ahead heads-up for one.
export function BirthdayLine({person,age,date,ahead,onOpen}){
  const first=String(person.name||"").split(" ")[0];
  return(
    <div onClick={onOpen} style={{display:"flex",alignItems:"center",gap:8,padding:"4px 12px",marginBottom:6,borderLeft:`3px solid ${T.orange}88`,cursor:onOpen?"pointer":"default",fontSize:11,fontFamily:"'DM Mono',monospace",color:ahead?T.textMid:T.text,fontWeight:ahead?400:700,whiteSpace:"nowrap"}}>
      <span>🎂</span>
      <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis"}}>{ahead?`${first}'s birthday in a week · ${fmt(date)}`:`${first}'s birthday`}{age?` · turns ${age}`:""}</span>
    </div>
  );
}
// One line: service (where to watch) · title · episode · ET time. The title
// is what truncates, so the service and time always stay visible.
export function EpisodeLine({drop,event,onEdit}){
  const title=event.movieTitle||event.title;
  const what=drop.watch
    ? `🍿 Watch ${title}`
    : drop.premiere
    ? `${title} · ${isShow(event)?`premiere${Number(event.premiereEpisodes||event.dropSchedule?.[0]?.episodes)>1?` · ep 1–${event.premiereEpisodes||event.dropSchedule[0].episodes}`:" · ep 1"}${event.episodes?` of ${event.episodes}`:""}`:"out"}`
    : `${title} · ep ${drop.ep}${event.episodes?` of ${event.episodes}`:""}${drop.finale?" · finale":""}`;
  return(
    <div onClick={()=>onEdit(event)} style={{display:"flex",alignItems:"center",gap:8,padding:"4px 12px",marginBottom:6,borderLeft:`3px solid ${TYPE_COLORS.movie}55`,cursor:"pointer",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid,whiteSpace:"nowrap"}}>
      <span>📺</span>
      {event.venueName&&<span style={{flexShrink:0,fontWeight:700,color:TYPE_COLORS.movie}}>{event.venueName}</span>}
      <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis"}}>{what}</span>
      {event.callTime&&!drop.watch&&<span style={{flexShrink:0,color:T.textLight}}>{etTime(event.callTime)}</span>}
    </div>
  );
}
