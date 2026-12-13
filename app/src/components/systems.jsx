import { useState, useEffect, useRef } from "react";
import { getBedrockUsage, getDemoStats, getBackupStatus, getIdentityReview, reviewIdentityGroup, runIdentityImport, getIdentityImport, cleanupIdentityImport, openRecoveryGate, openRecoveryGateException, withdrawRecoveryGate, getRecoveryKeys, registerRecoveryKey, recoveryKeyCheck, answerRecoveryKeyCheck, revokeRecoveryKey } from "../api";
import { NUM_FONT, T } from "../lib/theme";

// Same thin-bar pattern as UtilityChart (single series -- visits/day --
// so one accent color, no legend needed) -- day-labeled bars, value
// always shown above rather than a hover tooltip, matching how every
// other chart in this app already reads.
export function WanderbooksVisitsChart({daily}){
  const max=Math.max(1,...daily.map(d=>Number(d.visits)));
  return(
    // height has the same overflow-x/overflow-y headroom reasoning as
    // UtilityChart above -- see the comment there.
    <div style={{display:"flex",alignItems:"flex-end",gap:8,height:144,padding:"8px 2px 4px",overflowX:"auto"}}>
      {[...daily].reverse().map(d=>{
        const v=Number(d.visits);
        const h=max>0?Math.max(4,Math.round((v/max)*92)):4;
        return(
          <div key={d.day} style={{display:"flex",flexDirection:"column",alignItems:"center",gap:4,minWidth:26,flexShrink:0}}>
            <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{v}</div>
            <div style={{width:16,height:h,background:T.accent,borderRadius:"3px 3px 0 0"}}/>
            <div style={{fontSize:8,color:T.textLight,fontFamily:"'DM Mono',monospace",whiteSpace:"nowrap"}}>{new Date(d.day+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric"})}</div>
          </div>
        );
      })}
    </div>
  );
}

// Ranked list with an inline magnitude bar -- top pages/referrers/UTM
// breakdowns all share this shape (a label, a count, and how it compares
// to the top row), so one component instead of three near-identical ones.
export function WanderbooksRankedList({rows,labelKey,countKey,emptyText}){
  if(rows.length===0) return <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{emptyText}</div>;
  const max=Math.max(1,...rows.map(r=>Number(r[countKey])));
  return(
    <div>
      {rows.map((r,i)=>{
        const v=Number(r[countKey]);
        const pct=Math.max(4,Math.round((v/max)*100));
        return(
          <div key={i} style={{marginBottom:7}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid,marginBottom:3}}>
              <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r[labelKey]}</span>
              <span style={{flexShrink:0,color:T.text,fontWeight:700}}>{v}</span>
            </div>
            <div style={{height:4,background:T.border,borderRadius:2,overflow:"hidden"}}>
              <div style={{height:"100%",width:`${pct}%`,background:T.accent,borderRadius:2}}/>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function BedrockUsageCard(){
  const [usage,setUsage]=useState(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    let live=true;
    getBedrockUsage().then(r=>{if(live)setUsage(r.usage);}).catch(e=>{if(live)setError(e.message||"Could not load Bedrock usage.");});
    return ()=>{live=false;};
  },[]);
  const money=n=>`$${(+n||0).toFixed(2)}`;
  const day=d=>new Date(d+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric"});
  const monthName=m=>new Date(m+"-15T12:00:00").toLocaleDateString("en-US",{month:"long"});
  const label={fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:12,marginBottom:6};
  const cur=usage?.current, prev=usage?.previous;
  // Cost Explorer's "through" is exclusive -- the data runs to the day before.
  const thru=cur?.through?day(new Date(Date.parse(cur.through+"T12:00:00")-864e5).toISOString().slice(0,10)):"";
  const weeks=(usage?.snapshots||[]).filter(x=>x.month===cur?.month);
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8,marginBottom:6}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>🤖 Bedrock usage</div>
        {usage?.updatedAt&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>updated {new Date(usage.updatedAt).toLocaleDateString("en-US",{weekday:"short",month:"short",day:"numeric"})} · every Sunday</div>}
      </div>
      {error&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace"}}>{error}</div>}
      {!usage&&!error&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Loading…</div>}
      {cur&&<>
        <div style={{display:"flex",alignItems:"baseline",gap:8}}>
          <div style={{...NUM_FONT,fontSize:26,color:T.text}}>{money(cur.total)}</div>
          <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>{monthName(cur.month)} to date · thru {thru}</div>
        </div>
        {cur.models.map(m=>(
          <div key={m.name} style={{display:"flex",justifyContent:"space-between",fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:3}}>
            <span>{m.name}</span><span>{money(m.amount)}</span>
          </div>
        ))}
        {weeks.length>1&&<>
          <div style={label}>Each Sunday</div>
          <div style={{display:"flex",gap:10,flexWrap:"wrap",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid}}>
            {weeks.map(w=><span key={w.date}>{day(w.date)} <b style={{color:T.text}}>{money(w.total)}</b></span>)}
          </div>
        </>}
        {prev&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:10}}>{monthName(prev.month)} total: <b style={{color:T.textMid}}>{money(prev.total)}</b></div>}
      </>}
    </div>
  );
}

// Systems: long-term backups, from the daily check (backup.js): each table's
// newest verified export and the mail-agent archive's last run on each Mac.
// Anything stale or failed is listed in red (the check also alarms by email).
export function BackupsCard(){
  const [st,setSt]=useState(undefined);
  const [error,setError]=useState("");
  useEffect(()=>{
    let live=true;
    getBackupStatus().then(r=>{if(live)setSt(r.status);}).catch(e=>{if(live)setError(e.message||"Could not load backups.");});
    return ()=>{live=false;};
  },[]);
  const mono={fontSize:11,fontFamily:"'DM Mono',monospace"};
  const when=t=>t?new Date(t).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"}):"never";
  const mb=n=>n==null?"":` · ${(n/1048576).toFixed(1)} MB`;
  const problems=st?.problems||[];
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8,marginBottom:6}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>🗄️ Backups</div>
        {st&&<div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>checked {when(st.checkedAt)} · daily</div>}
      </div>
      {error&&<div style={{...mono,color:T.red}}>{error}</div>}
      {st===undefined&&!error&&<div style={{...mono,color:T.textLight}}>Loading…</div>}
      {st===null&&<div style={{...mono,color:T.textLight}}>No backup check has run yet.</div>}
      {st&&<>
        <div style={{...mono,color:problems.length?T.red:T.green,marginBottom:6}}>{problems.length?`${problems.length} problem${problems.length>1?"s":""}`:"All verified"}</div>
        {problems.map(p=><div key={p} style={{...mono,color:T.red,marginBottom:3}}>{p}</div>)}
        {Object.entries(st.tables||{}).map(([t,v])=>(
          <div key={t} style={{...mono,color:T.textMid,display:"flex",justifyContent:"space-between",gap:8,marginTop:3}}>
            <span>{t}</span><span>{when(v.exportTime)} · {v.itemCount} items</span>
          </div>
        ))}
        {(st.archive||[]).map(a=>(
          <div key={a.host} style={{...mono,color:a.ok?T.textMid:T.red,display:"flex",justifyContent:"space-between",gap:8,marginTop:3}}>
            <span>Mail archive ({a.host})</span><span>{when(a.lastOkAt)}{mb(a.bytes)}</span>
          </div>
        ))}
      </>}
    </div>
  );
}

// Systems: your offline recovery keys for the knowledge graph, one per
// device, each made on that device (RUNBOOK.md -> Recovery keys). Only the
// public key is pasted here. A new key is pending until the device answers
// a possession check; once active, every live data key is re-wrapped to it
// inside AWS; a recovery check proves it opens a real stored key on its
// own. Two keys ready opens the way to the recovery gate.
// On this device, the recovery-key page (public/recovery/key.html, its own
// strict CSP, no network) makes the key and answers checks; it hands back
// only the public key or an answer, by postMessage to this tab.
const KEY_PAGE="/recovery/key.html";
export function RecoveryKeysCard(){
  const [rk,setRk]=useState(undefined);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState("");
  const [form,setForm]=useState({label:"",publicKey:""});
  const [check,setCheck]=useState(null);
  const [answer,setAnswer]=useState("");
  const [gate,setGate]=useState({copies:"2",verified:false});
  const [via,setVia]=useState(null);
  const [exc,setExc]=useState({storage:"ISP mailbox (email to self)",ack:false});
  const [usbMade,setUsbMade]=useState(false);
  const checkRef=useRef(null);
  useEffect(()=>{ checkRef.current=check; },[check]);
  const load=()=>getRecoveryKeys().then(setRk).catch(e=>setError(e.message||"Could not load the recovery keys."));
  useEffect(()=>{load();},[]);
  // What the key page hands back: never a private key, only these two.
  useEffect(()=>{
    const onMsg=e=>{
      if(e.origin!==window.location.origin||e.data?.type!=="lifedeck-recovery") return;
      if(e.data.kind==="publicKey"&&typeof e.data.publicKey==="string")
        setForm(f=>({label:f.label||(/iPhone/.test(navigator.userAgent)?"iPhone":""),publicKey:e.data.publicKey}));
      if(e.data.kind==="answer"&&/^[0-9a-f]{16}$/.test(e.data.answer||"")){
        if(checkRef.current?.rkid===e.data.rkid){ setAnswer(e.data.answer); setVia("LifeDeck recovery page on this device"); }
      }
    };
    window.addEventListener("message",onMsg);
    return ()=>window.removeEventListener("message",onMsg);
  },[]);
  const mono={fontSize:11,fontFamily:"'DM Mono',monospace"};
  const btn={fontSize:10,fontFamily:"'DM Mono',monospace",border:`1px solid ${T.border}`,borderRadius:6,padding:"3px 8px",cursor:"pointer",background:T.bgCard,color:T.textMid};
  const strong={...btn,background:T.accent,color:"#fff",border:`1px solid ${T.accent}`};
  const input={...mono,width:"100%",boxSizing:"border-box",background:T.bgCard,color:T.text,border:`1px solid ${T.border}`,borderRadius:6,padding:"5px 7px"};
  const run=async(id,fn)=>{ setBusy(id); setError(""); try{ await fn(); await load(); }catch(e){ setError(e.message); }finally{ setBusy(""); } };
  const register=()=>run("register",async()=>{ await registerRecoveryKey(form.publicKey.trim(),form.label.trim()); setForm({label:"",publicKey:""}); });
  const ask=(k,copy)=>run(k.rkid,async()=>{ const r=await recoveryKeyCheck(k.rkid,copy); setCheck({rkid:k.rkid,label:k.label,kind:r.copy?"backup":r.kind,json:JSON.stringify(r.check)}); setAnswer(""); setVia(null); });
  const reply=()=>run(check.rkid,async()=>{ const r=await answerRecoveryKeyCheck(check.rkid,answer.trim(),via); setCheck(null); setVia(null);
    setError(r.rewrap?`Active. Re-wrapped ${r.rewrap.rewrapped} live keys (${r.rewrap.erasedSkipped} erased left alone).`:check.kind==="backup"?"Backup check passed.":"Recovery check passed."); });
  const revoke=k=>{ const reason=window.prompt(`Revoke ${k.label}? Say why (lost, compromised, replaced):`); if(reason) run(k.rkid,()=>revokeRecoveryKey(k.rkid,reason)); };
  const openGate=()=>run("gate",async()=>{ await openRecoveryGate(Number(gate.copies),gate.verified,"opened from Recovery keys"); setError("Recovery gate open."); });
  const withdraw=()=>{ const reason=window.prompt("Withdraw the open recovery gate as recorded in error? It closes the gate; the original decision stays in the journal.\n\nSay why:","recorded in error: offline copies not made");
    if(reason) run("gate",async()=>{ await withdrawRecoveryGate(reason); setError("Recovery gate withdrawn. The original decision stays in the journal, marked as withdrawn."); }); };
  const grantException=()=>{ if(!window.confirm("Grant a 10-day temporary recovery gate exception?\n\nImports are allowed until it expires. Your offline copies stay outstanding, and the permanent gate still needs them.")) return;
    run("gate",async()=>{ const r=await openRecoveryGateException(exc.storage.trim(),10,exc.ack); setError(`Temporary exception granted until ${new Date(r.expiresAt).toLocaleString()}. Offline copies still outstanding.`); }); };
  const copy=t=>navigator.clipboard?.writeText(t);
  const openPage=hash=>window.open(`${KEY_PAGE}#${hash}`,"_blank");
  const ready=rk?.readiness;
  const g=rk?.gate, isExc=g?.mode==="temporary-exception", fmtWhen=t=>new Date(t).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  const fresh=k=>k?.backupVerifiedAt&&Date.now()-Date.parse(k.backupVerifiedAt)<=24*3600e3;
  const backupsFresh=!!ready?.ok&&rk.keys.filter(k=>k.status==="active").some(fresh);
  // What's still needed before the recovery gate can open.
  const todo=!rk?[]:[
    ...(ready.keys.length<2?[`${2-ready.keys.length} more active key${ready.keys.length===1?"":"s"}, each made on its own device`]:[]),
    ...rk.keys.filter(k=>k.status==="pending").map(k=>`${k.label}: possession check`),
    ...ready.keys.filter(k=>!k.recovery).map(k=>`${k.label}: recovery check`),
    ...ready.keys.filter(k=>!k.complete).map(k=>`${k.label}: covers ${k.covers??0} of ${rk.liveKeys} live keys (the re-wrap finishes it)`),
    ...(g?.open&&!isExc?[]:[`Offline copies: at least two, each verified, then open the recovery gate${isExc?(g.open?` (temporary exception until ${fmtWhen(g.expiresAt)})`:" (the temporary exception has expired)"):""}`]),
  ];
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8,marginBottom:6}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>🔑 Recovery keys</div>
        {ready&&<div style={{...mono,fontSize:10,color:ready.ok?T.green:T.textLight}}>{ready.independentKeys} of 2 independent keys ready · {rk.liveKeys} live keys</div>}
      </div>
      {error&&<div style={{...mono,color:T.textMid,marginBottom:6}}>{error}</div>}
      {rk===undefined&&!error&&<div style={{...mono,color:T.textLight}}>Loading…</div>}
      {rk&&<>
        <div style={{...mono,color:todo.length?T.textMid:T.green,marginBottom:6}}>
          {todo.length?<>Still needed:{todo.map(t=><div key={t} style={{marginLeft:10}}>• {t}</div>)}</>:"✓ Two independent keys ready and the recovery gate is open."}
        </div>
        {g?.open&&!isExc&&<div style={{...mono,color:T.textMid,marginBottom:6,display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
          <span>🔓 Recovery gate open: {g.offlineCopies} offline copies recorded as verified ({fmtWhen(g.at)})</span>
          <button style={btn} disabled={!!busy} onClick={withdraw}>Withdraw (recorded in error)</button>
        </div>}
        {g?.mode==="withdrawn"&&<div style={{...mono,color:T.textLight,marginBottom:6}}>Gate decision {g.withdraws} withdrawn {fmtWhen(g.at)}: {g.reason}</div>}
        {isExc&&<div style={{...mono,color:g.open?T.textMid:T.red,marginBottom:6}}>{g.open?`⏳ Temporary exception until ${fmtWhen(g.expiresAt)} · backups in ${g.storage} · offline copies outstanding`:`Temporary exception expired ${fmtWhen(g.expiresAt)}: no imports until the gate opens`}</div>}
        {rk.keys.map(k=>(
          <div key={k.rkid} style={{borderTop:`1px solid ${T.border}`,padding:"6px 0",display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}>
            <span style={{...mono,color:k.status==="revoked"?T.textLight:T.text}}>{k.label} <span style={{color:T.textLight}}>· {k.rkid} · {k.status}
              {k.status==="active"?` · covers ${rk.coverage[k.rkid]??0}/${rk.liveKeys}`:""}{k.recoveryVerifiedAt?" · recovery checked":""}{k.backupVerifiedAt?` · backup checked ${fmtWhen(k.backupVerifiedAt)}`:""}{k.status==="revoked"&&k.reason?` · ${k.reason}`:""}</span></span>
            {k.status!=="revoked"&&<span style={{display:"flex",gap:6}}>
              <button style={btn} disabled={!!busy} onClick={()=>ask(k)}>{k.status==="pending"?"Possession check":"Recovery check"}</button>
              {k.status==="active"&&<button style={btn} disabled={!!busy} onClick={()=>ask(k,"backup")}>Backup check</button>}
              <button style={btn} disabled={!!busy} onClick={()=>revoke(k)}>Revoke</button>
            </span>}
          </div>
        ))}
        {check&&<div style={{borderTop:`1px solid ${T.border}`,padding:"8px 0"}}>
          {check.kind==="backup"&&<div style={{...mono,color:T.textMid,marginBottom:4}}>Use the <b>backup copy</b>: save the emailed attachment to Files (On My iPhone), pick that file and enter the backup passphrase. Delete the saved file afterwards.</div>}
          <div style={{...mono,color:T.textMid,marginBottom:4}}>{check.kind} check for {check.label}. On the device that holds the key: <b>Open on this device</b> (pick the key file, Passwords fills the passphrase), or copy it into the offline tool or the command-line steps in RUNBOOK.md. The answer comes back here.</div>
          <div style={{display:"flex",gap:6,marginBottom:6}}>
            <button style={strong} onClick={()=>openPage(`check=${encodeURIComponent(check.json)}`)}>Open on this device</button>
            <button style={btn} onClick={()=>copy(check.json)}>Copy check</button>
          </div>
          <div style={{display:"flex",gap:6}}>
            <input style={input} placeholder="answer (16 characters)" value={answer} onChange={e=>setAnswer(e.target.value)}/>
            <button style={btn} disabled={!!busy||answer.trim().length!==16} onClick={reply}>Submit</button>
          </div>
        </div>}
        <div style={{borderTop:`1px solid ${T.border}`,padding:"8px 0"}}>
          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap",marginBottom:6}}>
            <button style={strong} disabled={!!busy} onClick={()=>openPage("create")}>Create a key on this device</button>
            <button style={btn} disabled={!!busy} onClick={()=>openPage("backup")}>Make a backup copy</button>
            <a href={KEY_PAGE} download="lifedeck-recovery-tool.html" style={{...mono,fontSize:10,color:T.accent}}>Download the offline tool</a>
          </div>
          <div style={{...mono,color:T.textLight,marginBottom:4}}>The key is made on this device and never leaves it; the page fills in the public key below. Or paste one made with the command-line steps:</div>
          <input style={{...input,marginBottom:4}} placeholder="device, e.g. iPhone" value={form.label} onChange={e=>setForm(f=>({...f,label:e.target.value}))}/>
          <textarea style={{...input,height:44,marginBottom:4}} placeholder="public key (base64 or PEM)" value={form.publicKey} onChange={e=>setForm(f=>({...f,publicKey:e.target.value}))}/>
          <div style={{display:"flex",justifyContent:"flex-end"}}><button style={btn} disabled={!!busy||!form.label.trim()||!form.publicKey.trim()} onClick={register}>Register</button></div>
        </div>
        {ready?.ok&&!(isExc&&g.open)&&!(g?.open&&!isExc)&&<div style={{borderTop:`1px solid ${T.border}`,padding:"8px 0"}}>
          <div style={{...mono,color:T.textMid,marginBottom:4}}>Temporary exception (10 days) while offline copies can't be made. Needs a <b>Backup check</b> of at least one key's encrypted backup copy, kept outside this AWS account, in the last 24 hours; a key without one stays on its own device only.</div>
          <div style={{...mono,color:T.textLight,marginBottom:4}}>Risks: a backup copy is protected only by its own passphrase; an email copy can't be reliably deleted; that the checked file was the stored copy is your statement; offline copies stay outstanding; at expiry imports stop.</div>
          <input style={{...input,marginBottom:4}} value={exc.storage} onChange={e=>setExc(x=>({...x,storage:e.target.value}))} placeholder="where the backup copies are kept"/>
          <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
            <label style={{...mono,color:T.textMid}}><input type="checkbox" checked={exc.ack} onChange={e=>setExc(x=>({...x,ack:e.target.checked}))}/> I accept these risks</label>
            <button style={btn} disabled={!!busy||!exc.ack||!backupsFresh||!exc.storage.trim()} onClick={grantException} title={backupsFresh?"":"Backup-check a key first"}>Grant 10-day exception</button>
          </div>
        </div>}
        {ready?.ok&&!(g?.open&&!isExc)&&<div style={{borderTop:`1px solid ${T.border}`,padding:"8px 0"}}>
          <label style={{...mono,color:T.textMid}}><input type="checkbox" checked={usbMade} onChange={e=>setUsbMade(e.target.checked)}/> I've made the offline (USB) copies of my keys</label>
        </div>}
        {ready?.ok&&usbMade&&!(g?.open&&!isExc)&&<div style={{borderTop:`1px solid ${T.border}`,padding:"8px 0",display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
          <span style={{...mono,color:T.textMid}}>Offline (USB) copies made and verified:</span>
          <input style={{...input,width:44}} value={gate.copies} onChange={e=>setGate(g=>({...g,copies:e.target.value}))}/>
          <label style={{...mono,color:T.textMid}}><input type="checkbox" checked={gate.verified} onChange={e=>setGate(g=>({...g,verified:e.target.checked}))}/> I verified each copy</label>
          <button style={btn} disabled={!!busy||!gate.verified} onClick={openGate}>Open recovery gate (USB copies)</button>
        </div>}
      </>}
    </div>
  );
}

// Systems: the identity review (Phase 3 Stage 3.1). What LifeDeck's records
// would become in the knowledge graph, group by group: confirm a group (for
// the plan as shown) or hold it. Nothing is written until the recovery gate
// is open (your offline recovery copies made and verified) and you import;
// then only confirmed groups are, and unresolved ones wait without holding
// the rest back. Personal details never appear here.
export function IdentityReviewCard(){
  const [rv,setRv]=useState(undefined);
  const [error,setError]=useState("");
  const [open,setOpen]=useState({});
  const [busy,setBusy]=useState("");
  const [imp,setImp]=useState(null);
  const load=()=>Promise.all([getIdentityReview().then(setRv),getIdentityImport().then(setImp).catch(()=>{})]).catch(e=>setError(e.message||"Could not load the review."));
  useEffect(()=>{load();},[]);
  // While an import runs (in the background), check on it every 3 seconds.
  const running=imp?.run?.state==="running";
  useEffect(()=>{
    if(!running) return;
    const t=setInterval(()=>getIdentityImport().then(r=>{ setImp(r); if(r.run?.state!=="running") getIdentityReview().then(setRv); }).catch(()=>{}),3000);
    return ()=>clearInterval(t);
  },[running]);
  const mono={fontSize:11,fontFamily:"'DM Mono',monospace"};
  const btn={fontSize:10,fontFamily:"'DM Mono',monospace",border:`1px solid ${T.border}`,borderRadius:6,padding:"3px 8px",cursor:"pointer",background:T.bgCard,color:T.textMid};
  const act=async(g,action)=>{
    // Your approval is for this exact plan (its hash); a changed plan needs it again.
    if(action==="confirm"&&!window.confirm(`Confirm "${g.title}" for plan ${g.hash.slice(0,8)}?\n\n${g.entities} entities${g.relationships?` and ${g.relationships} links`:""} become confirmed facts.${rv?.gate?.open?"":"\n\nNothing is imported until the recovery gate opens."}`)) return;
    setBusy(g.id); setError("");
    try{ await reviewIdentityGroup(g.id,action,g.hash,action==="hold"?"held in the review":null); await load(); }
    catch(e){ setError(e.message); }
    finally{ setBusy(""); }
  };
  const doImport=async()=>{
    setBusy("import"); setError("");
    try{ const r=await runIdentityImport(); setImp(i=>({...i,run:{state:r.state,runId:r.runId}})); }
    catch(e){ setError(e.message); }
    finally{ setBusy(""); }
  };
  const cleanup=async()=>{
    const c=imp?.cleanup;
    if(!window.confirm(`Close what the overlapping imports left behind?\n\n${c.relationships} duplicate link${c.relationships===1?"":"s"} and ${c.entities} orphaned entit${c.entities===1?"y":"ies"} are closed (kept in their history, never deleted), as your decision.`)) return;
    setBusy("cleanup"); setError("");
    try{ const r=await cleanupIdentityImport(); setError(`Closed ${r.closed}.`); await load(); }
    catch(e){ setError(e.message); }
    finally{ setBusy(""); }
  };
  const runLine=r=>r.state==="running"?"⏳ Importing… (this takes a minute or two)"
    :r.state==="done"?`✓ Import finished: ${(r.results||[]).map(x=>`${x.group} ${x.written!=null?`${x.written} new${x.relationships?`, ${x.relationships} links`:""}`:x.alreadyImported!=null?"already in":x.skipped}`).join(" · ")}`
    :`Import ${r.state}: ${r.error}`;
  const confirmedNow=rv?.groups?.filter(g=>g.review?.status==="confirmed"&&g.review.current).length||0;
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8,marginBottom:6}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>🪪 Identity review</div>
        {rv&&<div style={{...mono,fontSize:10,color:rv.gate?.open?T.green:T.textLight}}>{rv.gate?.open?(rv.gate.mode==="temporary-exception"?`temporary recovery exception until ${new Date(rv.gate.expiresAt).toLocaleDateString()}`:`recovery gate open (${rv.gate.offlineCopies} copies)`):rv.gate?.mode==="temporary-exception"?"recovery exception expired: imports stopped":"recovery gate closed: nothing is written yet"}</div>}
      </div>
      {error&&<div style={{...mono,color:T.textMid,marginBottom:6}}>{error}</div>}
      {rv===undefined&&!error&&<div style={{...mono,color:T.textLight}}>Loading…</div>}
      {rv&&<>
        <div style={{...mono,color:T.textMid,marginBottom:8}}>{rv.counts.entities} entities · {rv.counts.relationships} relationships · {rv.counts.byProvenance.confirmed||0} confirmed by your decisions · {rv.ruleSubjects.resolve}/{rv.ruleSubjects.total} rule subjects map</div>
        {rv.groups.map(g=>(
          <div key={g.id} style={{borderTop:`1px solid ${T.border}`,padding:"6px 0"}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center",flexWrap:"wrap"}}>
              <span style={{...mono,color:T.text,cursor:"pointer"}} onClick={()=>setOpen(o=>({...o,[g.id]:!o[g.id]}))}>{open[g.id]?"▾":"▸"} {g.title} <span style={{color:T.textLight}}>({g.entities}{g.relationships?` + ${g.relationships} links`:""}{g.conflicts.length?` · ${g.conflicts.length} to resolve`:""})</span></span>
              <span style={{display:"flex",gap:6,alignItems:"center"}}>
                {g.review&&<span style={{...mono,fontSize:10,color:g.review.status==="confirmed"&&g.review.current?T.green:T.textLight}}>{g.review.status}{g.review.current?"":" (plan changed: review again)"}{g.review.status==="confirmed"&&g.review.current&&!rv.gate?.open?" · waits for the recovery gate":""}</span>}
                <button style={btn} disabled={!!busy} onClick={()=>act(g,"confirm")}>Confirm</button>
                <button style={btn} disabled={!!busy} onClick={()=>act(g,"hold")}>Hold</button>
              </span>
            </div>
            {open[g.id]&&<div style={{marginTop:4}}>
              <div style={{...mono,fontSize:10,color:T.textLight,marginLeft:12}}>plan {g.hash.slice(0,8)}</div>
              {g.conflicts.map(c=><div key={c.key+c.kind} style={{...mono,color:T.textMid,marginLeft:12}}>• {c.why}</div>)}
              {g.body.entities.map(e=><div key={e.key} style={{...mono,color:T.textLight,marginLeft:12}}>{e.label} <span>· {e.kind||e.type.replace(/_/g," ")} · {e.provenance}{e.sealed.length?` · sealed: ${e.sealed.join(", ")}`:""}</span></div>)}
              {g.body.relationships.map(r=><div key={r.type+r.from+r.to} style={{...mono,color:T.textLight,marginLeft:12}}>↳ {r.type}: {r.from} → {r.to}</div>)}
            </div>}
          </div>
        ))}
        {imp?.run&&<div style={{...mono,color:imp.run.state==="done"?T.green:imp.run.state==="running"?T.textMid:T.red,marginTop:8}}>{runLine(imp.run)}</div>}
        {!running&&(imp?.cleanup?.relationships>0||imp?.cleanup?.entities>0)&&<div style={{...mono,color:T.textMid,marginTop:8,display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
          <span>Left by the overlapping imports: {imp.cleanup.relationships} duplicate links, {imp.cleanup.entities} orphaned entit{imp.cleanup.entities===1?"y":"ies"}.</span>
          <button style={btn} disabled={!!busy} onClick={cleanup}>Close them</button>
        </div>}
        <div style={{display:"flex",justifyContent:"flex-end",marginTop:8}}>
          <button style={btn} disabled={!rv.gate?.open||!confirmedNow||!!busy||running} onClick={doImport} title={rv.gate?.open?"Write the confirmed groups":"Opens once your offline recovery copies are verified"}>Import {confirmedNow} confirmed group{confirmedNow===1?"":"s"}</button>
        </div>
      </>}
    </div>
  );
}

// Systems: visits to the public demo site (LifeDeckDemoStack), from its
// CloudFront logs via the lifedeck-demo-analytics Athena views. Fetches
// itself on mount and again when the window changes.
// The demo site's URL (LifeDeckDemoStack's DemoUrl output) from app/.env.
const DEMO_SITE_URL=import.meta.env.VITE_DEMO_URL;
export function DemoVisitsCard(){
  const [days,setDays]=useState(30);
  const [stats,setStats]=useState(null);
  const [error,setError]=useState("");
  useEffect(()=>{
    let live=true;
    setStats(null); setError("");
    getDemoStats(days).then(r=>{if(live)setStats(r);}).catch(e=>{if(live)setError(e.message||"Could not load demo stats.");});
    return ()=>{live=false;};
  },[days]);
  const label={fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:14,marginBottom:6};
  const big=(title,value)=>(
    <div style={{flex:1}}>
      <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>{title}</div>
      <div style={{...NUM_FONT,fontSize:22,color:T.text}}>{value}</div>
    </div>
  );
  const last=stats?.summary?.last_seen;
  if(stats?.configured===false) return null;
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8,marginBottom:10}}>
        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>LifeDeck demo</div>
        {DEMO_SITE_URL&&<a href={DEMO_SITE_URL} target="_blank" rel="noopener noreferrer" style={{fontSize:11,color:T.accent,fontFamily:"'DM Mono',monospace"}}>open ↗</a>}
      </div>
      <div style={{display:"flex",gap:6,marginBottom:14}}>
        {[{label:"7d",days:7},{label:"30d",days:30},{label:"90d",days:90}].map(o=>(
          <button key={o.days} onClick={()=>setDays(o.days)}
            style={{flex:1,background:days===o.days?T.accent:T.bgCard,color:days===o.days?"#fff":T.text,border:`1px solid ${T.border}`,borderRadius:8,padding:"6px 0",fontFamily:"'DM Mono',monospace",fontSize:11,fontWeight:700,cursor:"pointer"}}>
            {o.label}
          </button>
        ))}
      </div>
      {error&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace"}}>{error}</div>}
      {!stats&&!error&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Loading demo visits…</div>}
      {stats&&<>
        <div style={{display:"flex",gap:10,marginBottom:6}}>
          {big("Visits",stats.summary.total)}
          {big("Unique visitors",stats.summary.unique_visitors)}
        </div>
        <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:4}}>
          {last?`Last visit ${new Date(last.replace(" ","T")+"Z").toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}`:"No visits yet"} · logs arrive within a few minutes
        </div>
        <div style={label}>Visits over time</div>
        {stats.visits_over_time.length===0
          ? <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No visits in this window.</div>
          : <WanderbooksVisitsChart daily={stats.visits_over_time}/>}
        <div style={label}>Where they came from</div>
        <WanderbooksRankedList rows={stats.top_referrers} labelKey="source" countKey="visits" emptyText="No visits in this window."/>
        <div style={label}>Device</div>
        <WanderbooksRankedList rows={stats.devices} labelKey="device" countKey="visits" emptyText="No visits in this window."/>
        <div style={label}>Nearest CloudFront edge (rough location)</div>
        <WanderbooksRankedList rows={stats.locations} labelKey="edge" countKey="visits" emptyText="No visits in this window."/>
      </>}
    </div>
  );
}

export function WanderbooksAdventureList({rows}){
  const [open,setOpen]=useState(null);
  if(rows.length===0) return <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No page views in this window.</div>;
  const max=Math.max(1,...rows.map(r=>r.visits));
  return(
    <div>
      {rows.map(r=>{
        const expandable=r.pages.length>0;
        const isOpen=open===r.key;
        return(
          <div key={r.key} style={{marginBottom:7}}>
            <div onClick={()=>expandable&&setOpen(isOpen?null:r.key)}
              style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:11,fontFamily:"'DM Mono',monospace",color:T.textMid,marginBottom:3,cursor:expandable?"pointer":"default"}}>
              <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>
                {expandable&&<span style={{color:T.textLight}}>{isOpen?"▾ ":"▸ "}</span>}{r.label}
                {expandable&&<span style={{color:T.textLight}}> · {r.pages.length} page{r.pages.length===1?"":"s"}</span>}
              </span>
              <span style={{flexShrink:0,color:T.text,fontWeight:700}}>{r.visits}</span>
            </div>
            <div style={{height:4,background:T.border,borderRadius:2,overflow:"hidden"}}>
              <div style={{height:"100%",width:`${Math.max(4,Math.round(r.visits/max*100))}%`,background:T.accent,borderRadius:2}}/>
            </div>
            {isOpen&&(
              <div style={{margin:"6px 0 10px 14px"}}>
                {[...r.pages].sort((a,b)=>b.visits-a.visits).map(pg=>(
                  <div key={pg.page} title={pg.page} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:10.5,fontFamily:"'DM Mono',monospace",color:T.textMid,padding:"2px 0"}}>
                    <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{pg.label}</span>
                    <span style={{flexShrink:0,color:T.text}}>{pg.visits}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
