import { useState } from "react";
import { NUM_FONT, T, LOYALTY_TYPE_LABELS, LOYALTY_TYPE_ICONS } from "../lib/theme";
import { Field } from "./shared";
import { uid } from "../lib/format";

export function AddLoyaltyAccountDrawer({onClose,onCreate}){
  const [loyaltyType,setLoyaltyType]=useState("airline");
  const [provider,setProvider]=useState("");
  const canCreate=provider.trim().length>0;
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:18}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>+ Loyalty Account</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:10}}>
          <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Type</label>
          <select value={loyaltyType} onChange={e=>setLoyaltyType(e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}>
            {Object.keys(LOYALTY_TYPE_LABELS).map(t=><option key={t} value={t}>{LOYALTY_TYPE_LABELS[t]}</option>)}
          </select>
        </div>
        <Field label="Program name" value={provider} onChange={setProvider} placeholder="American AAdvantage" autoFocus/>
        <button onClick={()=>canCreate&&onCreate(loyaltyType,provider.trim())} disabled={!canCreate} style={{marginTop:20,width:"100%",background:canCreate?T.accent:T.borderMid,color:"#fff",border:"none",borderRadius:10,padding:"13px 0",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,cursor:canCreate?"pointer":"default"}}>Create</button>
      </div>
    </div>
  );
}

export function AddBalanceDrawer({account,onClose,onSave}){
  const [date,setDate]=useState(new Date().toISOString().slice(0,10));
  const [balance,setBalance]=useState("");
  const [note,setNote]=useState("");
  const canSave=date&&balance!==""&&!isNaN(Number(balance));
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:18}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>Update Balance</div>
          <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:4,marginBottom:10}}>
          <label style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Date</label>
          <input type="date" value={date} onChange={e=>setDate(e.target.value)} style={{background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"8px 10px",color:T.text,fontFamily:"'DM Mono',monospace",fontSize:12,outline:"none"}}/>
        </div>
        <Field label="Balance" value={balance} onChange={setBalance} placeholder="45000" type="number" autoFocus/>
        <Field label="Note (optional)" value={note} onChange={setNote} placeholder="Bonus posted from spring promo"/>
        <button onClick={()=>canSave&&onSave({id:"bal_"+uid(),date,balance:Number(balance),note:note.trim()||null})} disabled={!canSave} style={{marginTop:20,width:"100%",background:canSave?T.accent:T.borderMid,color:"#fff",border:"none",borderRadius:10,padding:"13px 0",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,cursor:canSave?"pointer":"default"}}>Save</button>
      </div>
    </div>
  );
}

export function LoyaltyAccountDetail({account,onClose,onAddBalance,onDeleteBalance,onDeleteAccount,onUpdate}){
  const [editing,setEditing]=useState(false);
  const [name,setName]=useState(account.provider||"");
  const [number,setNumber]=useState(account.accountNumber||"");
  const history=[...(account.balanceHistory||[])].sort((a,b)=>(b.date||"").localeCompare(a.date||""));
  const latest=history[0],prev=history[1];
  const delta=latest&&prev&&latest.balance!=null&&prev.balance!=null?latest.balance-prev.balance:null;
  return(
    <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={onClose}>
      <div style={{flex:1,background:"rgba(15,39,68,.4)",backdropFilter:"blur(4px)"}}/>
      <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"88vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
          <div style={{display:"flex",alignItems:"center",gap:8,minWidth:0}}>
            <span style={{fontSize:20,flexShrink:0,width:24,display:"inline-block",textAlign:"center"}}>{LOYALTY_TYPE_ICONS[account.loyaltyType]||"🎫"}</span>
            <div style={{minWidth:0}}>
              <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{account.provider||LOYALTY_TYPE_LABELS[account.loyaltyType]}</div>
              {account.accountNumber&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Acct {account.accountNumber}</div>}
              {account.status?.tier&&<div style={{fontSize:12,fontWeight:700,color:T.accent,fontFamily:"'DM Mono',monospace",marginTop:2}}>★ {account.status.tier}{account.status.expires?` · until ${account.status.expires}`:""}</div>}
            </div>
          </div>
          <div style={{display:"flex",gap:20,flexShrink:0}}>
            {onUpdate&&!editing&&<button onClick={()=>{setName(account.provider||"");setNumber(account.accountNumber||"");setEditing(true);}} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.accent,borderRadius:8,height:36,padding:"0 14px",cursor:"pointer",fontSize:12,fontFamily:"'Syne',sans-serif",fontWeight:700}}>✎ Edit</button>}
            <button onClick={onClose} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:36,height:36,cursor:"pointer",fontSize:14}}>✕</button>
          </div>
        </div>

        {editing&&(
          <div style={{margin:"12px 0 4px",display:"flex",flexDirection:"column",gap:8}}>
            <Field label="Program name" value={name} onChange={setName}/>
            <Field label="Member / account number" value={number} onChange={setNumber} placeholder="e.g. 28508401"/>
            <div style={{display:"flex",gap:8}}>
              <button onClick={()=>{onUpdate({provider:name.trim()||account.provider,accountNumber:number.trim()});setEditing(false);}} style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"8px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>Save</button>
              <button onClick={()=>setEditing(false)} style={{flex:1,background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,padding:"8px 0",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer"}}>Cancel</button>
            </div>
          </div>
        )}

        {latest&&latest.balance!=null&&(
          <div style={{margin:"12px 0 2px"}}>
            <div style={{...NUM_FONT,fontSize:24,color:T.text}}>{latest.balance.toLocaleString()}</div>
            {delta!=null&&delta!==0&&<div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:delta<0?T.red:T.green}}>{delta>0?"▲":"▼"} {Math.abs(delta).toLocaleString()} since {prev.date}</div>}
            {latest.expirationDate&&<div style={{fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textLight,marginTop:2}}>Expiring miles/points as of {latest.expirationDate}</div>}
          </div>
        )}

        {history.length===0&&<div style={{textAlign:"center",padding:"20px 0",color:T.textLight,fontSize:11,fontFamily:"'DM Mono',monospace"}}>No balance history yet</div>}

        <button onClick={onAddBalance} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer",margin:"6px 0 16px"}}>+ Update balance</button>

        {history.map(h=>(
          <div key={h.id} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px",marginBottom:8,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
            <div>
              <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text}}>{h.date||"—"}</div>
              {h.note&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>{h.note}</div>}
              {h.expirationDate&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>Expiring: {h.expirationDate}</div>}
            </div>
            <div style={{display:"flex",alignItems:"center",gap:10}}>
              <div style={{fontFamily:"'DM Mono',monospace",fontSize:13,color:T.text}}>{h.balance!=null?h.balance.toLocaleString():"—"}</div>
              <button onClick={()=>onDeleteBalance(h.id)} style={{background:"none",border:"none",color:T.red,fontSize:10,fontFamily:"'DM Mono',monospace",cursor:"pointer",padding:0}}>delete</button>
            </div>
          </div>
        ))}

        <button onClick={onDeleteAccount} style={{width:"100%",background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:10,padding:"10px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer",marginTop:8}}>Delete account</button>
      </div>
    </div>
  );
}
