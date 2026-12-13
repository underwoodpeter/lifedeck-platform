import { useState } from "react";
import { NUM_FONT, T, LOYALTY_TYPE_LABELS, LOYALTY_TYPE_ICONS } from "../lib/theme";
import { copyText } from "../lib/format";

// ─── LOYALTY / FREQUENT FLYER MILES ────────────────────────────────────────
// Mirrors the Utilities tab's account/history pattern above (list of
// standing accounts, each with a dated history you either add to by hand
// or via an approved mileage-statement email), just tracking a raw balance
// number instead of a dollar amount.
export function LoyaltyTab({accounts,onSelect,onAddAccount,travelers=[],selfTravelerId}){
  // Whose account it is -- two Marriott Bonvoy cards look the same
  // otherwise. No traveler set means yours ("This is me" in Settings).
  const ownerOf=a=>(travelers.find(t=>t.id===(a.travelerId||selfTravelerId))?.name||"").split(/\s+/)[0];
  const [copiedId,setCopiedId]=useState(null);
  const copyNumber=(e,id,text)=>{e.stopPropagation();copyText(text);setCopiedId(id);setTimeout(()=>setCopiedId(c=>c===id?null:c),1500);};
  // Yours is the default: a program only you belong to shows no name. One
  // both of you belong to (Marriott Bonvoy) is a single card listing each
  // number by owner, yours first; a row opens that account.
  const isMine=a=>!a.travelerId||a.travelerId===selfTravelerId;
  const groups=[];
  for(const a of accounts){
    const k=(a.provider||a.loyaltyType||"").trim().toLowerCase();
    const g=groups.find(x=>x.k===k);
    if(g)g.list.push(a);else groups.push({k,list:[a]});
  }
  for(const g of groups)g.list.sort((x,y)=>(isMine(y)?1:0)-(isMine(x)?1:0));
  const shared=list=>{
    const a0=list[0];
    return(
      <div key={a0.id} style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"14px 16px",marginBottom:10,boxShadow:"0 1px 4px rgba(15,39,68,.06)"}}>
        <div style={{display:"grid",gridTemplateColumns:"24px 1fr",columnGap:10,alignItems:"center"}}>
          <span style={{fontSize:20,width:24,display:"inline-block",textAlign:"center"}}>{LOYALTY_TYPE_ICONS[a0.loyaltyType]||"🎫"}</span>
          <div style={{fontFamily:"-apple-system,BlinkMacSystemFont,sans-serif",fontWeight:700,fontSize:14,color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{a0.provider||LOYALTY_TYPE_LABELS[a0.loyaltyType]}</div>
        </div>
        {list.map(a=>{
          const latest=[...(a.balanceHistory||[])].sort((x,y)=>(y.date||"").localeCompare(x.date||""))[0];
          return(
            <div key={a.id} onClick={()=>onSelect(a)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:8,paddingTop:8,paddingLeft:34,borderTop:`1px solid ${T.border}`,cursor:"pointer"}}>
              <div style={{minWidth:0}}>
                <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>👤 {ownerOf(a)||"—"}{a.status?.tier?<span style={{color:T.accent,fontWeight:700}}> · ★ {a.status.tier}</span>:null}</div>
                {a.accountNumber&&(
                  <button onClick={e=>copyNumber(e,a.id,a.accountNumber)} style={{display:"flex",alignItems:"center",gap:5,background:"none",border:"none",padding:0,marginTop:2,cursor:"pointer"}}>
                    <span style={{fontSize:15,fontWeight:600,color:T.text,fontFamily:"'DM Mono',monospace"}}># {a.accountNumber}</span>
                    <span style={{fontSize:11,color:copiedId===a.id?T.green:T.accent,fontFamily:"'DM Mono',monospace"}}>{copiedId===a.id?"✓ copied":"📋 copy"}</span>
                  </button>
                )}
              </div>
              {latest&&latest.balance!=null&&<div style={{...NUM_FONT,fontSize:15,color:T.text,flexShrink:0}}>{latest.balance.toLocaleString()}</div>}
            </div>
          );
        })}
      </div>
    );
  };
  const card=a=>{
        const history=[...(a.balanceHistory||[])].sort((x,y)=>(y.date||"").localeCompare(x.date||""));
        const latest=history[0],prev=history[1];
        const delta=latest&&prev&&latest.balance!=null&&prev.balance!=null?latest.balance-prev.balance:null;
        return(
          <div key={a.id} onClick={()=>onSelect(a)} style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"14px 16px",marginBottom:10,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center",boxShadow:"0 1px 4px rgba(15,39,68,.06)"}}>
            {/* grid, not flex -- flex's gap sizing left the icon-to-text
                distance sensitive to the icon glyph's own natural width
                (varies per emoji), so the name column started at a
                different x-offset row to row even with the icon box itself
                fixed-width. A grid's second column always starts at
                exactly gridTemplateColumns[0] + columnGap, full stop. */}
            <div style={{display:"grid",gridTemplateColumns:"24px 1fr",columnGap:10,alignItems:"center",minWidth:0}}>
              <span style={{fontSize:20,flexShrink:0,width:24,display:"inline-block",textAlign:"center"}}>{LOYALTY_TYPE_ICONS[a.loyaltyType]||"🎫"}</span>
              <div style={{minWidth:0}}>
                {/* Deliberately NOT 'Syne' (the app's usual heading font)
                    here -- confirmed by elimination (fixed-width icon, then
                    a full flex->grid rewrite, neither changed anything)
                    that Syne's own glyph metrics give certain starting
                    letters (D/S/T -- "Delta", "SKYPASS", "TrueBlue") a
                    visibly wider built-in left-side-bearing than others
                    (I/M/A), a font-design quirk no amount of layout CSS
                    around it can fix. A plain system sans-serif has
                    uniform bearing across letters. */}
                <div style={{fontFamily:"-apple-system,BlinkMacSystemFont,sans-serif",fontWeight:700,fontSize:14,color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{a.provider||LOYALTY_TYPE_LABELS[a.loyaltyType]}</div>
                {!isMine(a)&&ownerOf(a)&&<div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:2}}>👤 {ownerOf(a)}</div>}
                {a.status?.tier&&<div style={{fontSize:11,fontWeight:700,color:T.accent,fontFamily:"'DM Mono',monospace",marginTop:2}}>★ {a.status.tier}{a.status.expires?` · until ${a.status.expires}`:""}</div>}
                <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{history.length} update{history.length===1?"":"s"}{latest?.date?` · last ${latest.date}`:""}</div>
                {a.accountNumber&&(
                  <button onClick={e=>copyNumber(e,a.id,a.accountNumber)} style={{display:"flex",alignItems:"center",gap:5,background:"none",border:"none",padding:0,marginTop:3,cursor:"pointer"}}>
                    <span style={{fontSize:15,fontWeight:600,color:T.text,fontFamily:"'DM Mono',monospace"}}># {a.accountNumber}</span>
                    <span style={{fontSize:11,color:copiedId===a.id?T.green:T.accent,fontFamily:"'DM Mono',monospace"}}>{copiedId===a.id?"✓ copied":"📋 copy"}</span>
                  </button>
                )}
              </div>
            </div>
            <div style={{textAlign:"right",flexShrink:0}}>
              {latest&&latest.balance!=null&&<div style={{...NUM_FONT,fontSize:15,color:T.text}}>{latest.balance.toLocaleString()}</div>}
              {delta!=null&&<div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:delta<0?T.red:T.green}}>{delta>0?"▲":delta<0?"▼":"–"}{delta!==0?Math.abs(delta).toLocaleString():""}</div>}
            </div>
          </div>
        );
  };
  return(
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Loyalty Accounts</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>Frequent flyer miles & points balances over time</div>
        </div>
        <button onClick={onAddAccount} style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"6px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>+ Account</button>
      </div>

      {accounts.length===0&&(
        <div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:32,marginBottom:12}}>🎫</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8}}>No loyalty accounts yet</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.7,marginBottom:16}}>
            Track airline miles or hotel points — update the<br/>balance by hand or approve a mileage statement email.
          </div>
          <button onClick={onAddAccount} style={{background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"10px 24px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>+ Add first account</button>
        </div>
      )}

      {groups.map(g=>g.list.length>1?shared(g.list):card(g.list[0]))}
    </div>
  );
}
