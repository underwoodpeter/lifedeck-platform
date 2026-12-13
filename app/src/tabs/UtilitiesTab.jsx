import { useState } from "react";
import { NUM_FONT, T, UTILITY_TYPE_LABELS } from "../lib/theme";
import { groupBillsByPeriod, yearlyCashFlow, CASH_GROUPS, cashGroupOf, resolveHeatingSeason, monthlySheet, PAYMENT_STATUS, LEDGER_KINDS, ledgerKind, ledgerKindLabel, rentalGroupOf } from "../lib/cashflow";
import { UtilityIcon } from "../components/shared";
import { localToday } from "../autopay";
import { MONTHS_SHORT } from "../lib/format";
import { getCardLedger } from "../api";

function MonthlySheet({accounts}){
  const [open,setOpen]=useState(false);
  const years=[...new Set(accounts.flatMap(a=>(a.billHistory||[]).map(b=>b.statementDate?.slice(0,4)).filter(Boolean)))].filter(y=>y<=localToday().slice(0,4)).sort();
  const [year,setYear]=useState(()=>years[years.length-1]||localToday().slice(0,4));
  const rows=monthlySheet(accounts,year);
  const tot=rows.reduce((t,r)=>({income:t.income+r.income,expense:t.expense+r.expense,travel:t.travel+r.travel,net:t.net+r.net}),{income:0,expense:0,travel:0,net:0});
  const fmt=v=>`${v<0?"-":""}$${Math.abs(v).toLocaleString("en-US",{maximumFractionDigits:0})}`;
  const lines=[["income","Income (no 401k)",T.green],["expense","Expenses (no travel)",T.text],["travel","Travel",T.text],["net","Net",null]];
  const yi=years.indexOf(year);
  const cell={padding:"7px 8px",textAlign:"right",whiteSpace:"nowrap",borderBottom:`1px solid ${T.border}`};
  const head={...cell,fontSize:9,color:T.textLight,textTransform:"uppercase",letterSpacing:".06em"};
  const label={...cell,textAlign:"left",position:"sticky",left:0,background:T.bgCard,color:T.text,zIndex:1};
  const color=(k,v)=>lines.find(l=>l[0]===k)[2]||(v>=0?T.green:T.red);
  if(!years.length) return null;
  return(
    <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"4px 14px",marginBottom:14}}>
      <button onClick={()=>setOpen(o=>!o)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",background:"none",border:"none",padding:"10px 0",cursor:"pointer"}}>
        <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text}}>Monthly breakdown</span>
        <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",gap:5}}>
          {year}
          <span style={{transform:open?"rotate(180deg)":"none",display:"inline-block",transition:"transform .15s"}}>▾</span>
        </span>
      </button>
      {open&&(<>
        <div style={{display:"flex",justifyContent:"center",alignItems:"center",gap:14,padding:"2px 0 8px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text}}>
          <button disabled={yi<=0} onClick={()=>setYear(years[yi-1])} style={{background:"none",border:"none",cursor:yi<=0?"default":"pointer",color:yi<=0?T.border:T.accent,fontSize:14}}>‹</button>
          <span style={{fontWeight:700}}>{year}</span>
          <button disabled={yi>=years.length-1} onClick={()=>setYear(years[yi+1])} style={{background:"none",border:"none",cursor:yi>=years.length-1?"default":"pointer",color:yi>=years.length-1?T.border:T.accent,fontSize:14}}>›</button>
        </div>
        {rows.length===0?<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",padding:"6px 0 12px"}}>Nothing filed for {year}.</div>:(
          <div style={{overflowX:"auto",margin:"0 -14px 10px",padding:"0 14px"}}>
            <table style={{borderCollapse:"collapse",fontFamily:"'DM Mono',monospace",fontSize:11,minWidth:"100%"}}>
              <thead><tr>
                <th style={{...head,...label}}></th>
                {lines.map(([k,name])=><th key={k} style={{...head,fontWeight:400}}>{name}</th>)}
              </tr></thead>
              <tbody>
                {rows.map(r=>(
                  <tr key={r.m}>
                    <td style={label}>{MONTHS_SHORT[+r.m.slice(5,7)-1]}</td>
                    {lines.map(([k])=><td key={k} style={{...cell,color:color(k,r[k]),...(k==="net"?{fontWeight:700}:{})}}>{r[k]===0&&k!=="net"?"—":fmt(r[k])}</td>)}
                  </tr>
                ))}
                <tr style={{fontWeight:700}}>
                  <td style={{...label,fontWeight:700,borderTop:`2px solid ${T.border}`}}>{year}</td>
                  {lines.map(([k])=><td key={k} style={{...cell,borderTop:`2px solid ${T.border}`,color:color(k,tot[k])}}>{fmt(tot[k])}</td>)}
                </tr>
              </tbody>
            </table>
          </div>
        )}
        <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",paddingBottom:10,lineHeight:1.5}}>Income leaves out 401(k) draws and travel credits; expenses leave out credit card payments. Travel is the Travel group, by the month it was paid.</div>
      </>)}
    </div>
  );
}

function CardLedger(){
  const [open,setOpen]=useState(false);
  const [data,setData]=useState(null);
  const [err,setErr]=useState(null);
  const [q,setQ]=useState("");
  const [kind,setKind]=useState("all");
  const [month,setMonth]=useState(()=>localToday().slice(0,7));
  const [cat,setCat]=useState("all");
  const [shown,setShown]=useState(150);
  const toggle=()=>{
    setOpen(o=>!o);
    if(!data&&!err) getCardLedger().then(setData).catch(e=>setErr(e.message||"Couldn't load"));
  };
  const rows=data?.rows||[];
  // This month is always offered (the default), even before its first purchase.
  const months=[...new Set([localToday().slice(0,7),...rows.map(r=>r.date.slice(0,7))])].sort().reverse();
  const cats=[...new Set(rows.map(r=>r.category).filter(Boolean))].sort();
  const order=[...Object.keys(LEDGER_KINDS).slice(0,-2),...Object.keys(data?.kinds||{}),"refunded","new"];
  const kinds=[...new Set([...order,...rows.map(ledgerKind)])].filter(k=>rows.some(r=>ledgerKind(r)===k));
  const label=k=>ledgerKindLabel(k,data?.kinds);
  const words=q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits=rows.filter(r=>(kind==="all"||ledgerKind(r)===kind)&&(month==="all"||r.date.startsWith(month))&&(cat==="all"||r.category===cat)&&
    words.every(w=>`${r.desc} ${r.note||""} ${r.category||""} ${r.linked||""} ${r.amount.toFixed(2)}`.toLowerCase().includes(w)));
  const total=hits.reduce((t,r)=>t+r.amount,0);
  const pays=(data?.payments||[]).filter(p=>month==="all"||p.date.startsWith(month));
  const money=v=>`${v<0?"-":""}$${Math.abs(v).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}`;
  const pick={background:T.bg,border:`1px solid ${T.border}`,borderRadius:7,padding:"5px 6px",fontSize:11,fontFamily:"'DM Mono',monospace",color:T.text,minWidth:0,flex:1};
  const tag=c=>({fontSize:9,padding:"1px 6px",borderRadius:8,border:`1px solid ${c}`,color:c,whiteSpace:"nowrap"});
  const kindColor={home:T.textMid,travel:T.accent,filed:T.green,new:T.orange||T.accent,refunded:T.textLight};
  const monthName=m=>new Date(`${m}-15T12:00:00`).toLocaleDateString("en-US",{month:"short",year:"numeric"});
  const thisYear=localToday().slice(0,4);
  const day=d=>new Date(`${d}T12:00:00`).toLocaleDateString("en-US",{month:"short",day:"numeric",...(d.slice(0,4)!==thisYear?{year:"2-digit"}:{})});
  return(
    <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"4px 14px",marginBottom:14}}>
      <button onClick={toggle} style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",background:"none",border:"none",padding:"10px 0",cursor:"pointer"}}>
        <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text}}>Card purchases</span>
        <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",gap:5}}>
          {data?`${rows.length.toLocaleString("en-US")}`:""}
          <span style={{transform:open?"rotate(180deg)":"none",display:"inline-block",transition:"transform .15s"}}>▾</span>
        </span>
      </button>
      {open&&(
        err?<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",padding:"4px 0 12px"}}>{err}</div>:
        !data?<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",padding:"4px 0 12px"}}>Loading…</div>:
        !rows.length?<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",padding:"4px 0 12px"}}>No card purchases yet.</div>:(<>
          <input value={q} onChange={e=>{setQ(e.target.value);setShown(150);}} placeholder="Search merchant, category, amount"
            style={{...pick,width:"100%",boxSizing:"border-box",padding:"7px 9px",marginBottom:6}}/>
          <div style={{display:"flex",gap:6,marginBottom:8}}>
            <select value={kind} onChange={e=>{setKind(e.target.value);setShown(150);}} style={pick}>
              <option value="all">All kinds</option>{kinds.map(k=><option key={k} value={k}>{label(k)}</option>)}
            </select>
            <select value={month} onChange={e=>{setMonth(e.target.value);setShown(150);}} style={pick}>
              <option value="all">All months</option>{months.map(m=><option key={m} value={m}>{monthName(m)}</option>)}
            </select>
            <select value={cat} onChange={e=>{setCat(e.target.value);setShown(150);}} style={pick}>
              <option value="all">All categories</option>{cats.map(c=><option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          {pays.length>0&&(
            <div style={{fontFamily:"'DM Mono',monospace",marginBottom:10,padding:"6px 9px",border:`1px solid ${T.border}`,borderRadius:8}}>
              <div style={{fontSize:9,color:T.textLight,marginBottom:4}}>Card payments · not spending</div>
              {pays.map((p,i)=>(
                <div key={i} style={{display:"flex",gap:8,alignItems:"center",fontSize:10,padding:"2px 0"}}>
                  <span style={{color:T.textLight,width:58,flexShrink:0}}>{day(p.date)}</span>
                  <span style={{flex:1,minWidth:0,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",color:T.textMid}}>
                    {p.via?`${p.via} → `:""}Capital One · <span style={{color:p.status==="matched"?T.green:["pending","other-card"].includes(p.status)?T.textLight:T.red}}>{PAYMENT_STATUS[p.status]}</span>
                  </span>
                  <span style={{...NUM_FONT,color:T.text,flexShrink:0}}>{money(p.amount)}</span>
                </div>
              ))}
            </div>
          )}
          <div style={{display:"flex",justifyContent:"space-between",fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",padding:"0 0 6px",borderBottom:`1px solid ${T.border}`}}>
            <span>{hits.length.toLocaleString("en-US")} purchase{hits.length===1?"":"s"}</span>
            <span style={{...NUM_FONT,color:T.text}}>{money(total)}</span>
          </div>
          {hits.slice(0,shown).map((r,i)=>{
            const k=ledgerKind(r);
            return(
              <div key={i} style={{display:"flex",gap:8,alignItems:"flex-start",padding:"7px 0",borderBottom:`1px solid ${T.border}`,fontFamily:"'DM Mono',monospace"}}>
                <span style={{fontSize:10,color:T.textLight,width:58,flexShrink:0,paddingTop:1}}>{day(r.date)}</span>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{fontSize:11,color:T.text,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.desc}</div>
                  {r.note&&<div style={{fontSize:10,color:T.textMid,marginTop:2}}>{r.note}</div>}
                  <div style={{display:"flex",gap:5,alignItems:"center",flexWrap:"wrap",marginTop:3,fontSize:9,color:T.textLight}}>
                    <span style={tag(kindColor[k]||T.textMid)}>{label(k)}</span>
                    {r.category&&<span>{r.category}</span>}
                    {r.statement==="alert"&&<span title="From a purchase alert; replaced when the statement arrives">· alert</span>}
                    {k==="filed"&&<span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>· {r.linked}</span>}
                    {r.holder&&r.holder!==r.card&&<span>· card …{r.holder}</span>}
                  </div>
                </div>
                <span style={{...NUM_FONT,fontSize:11,color:r.amount<0?T.green:T.text,flexShrink:0}}>{money(r.amount)}</span>
              </div>
            );
          })}
          {hits.length>shown&&(
            <button onClick={()=>setShown(n=>n+300)} style={{width:"100%",background:"none",border:"none",color:T.accent,fontSize:11,fontFamily:"'DM Mono',monospace",padding:"10px 0",cursor:"pointer"}}>
              Show more ({(hits.length-shown).toLocaleString("en-US")} left)
            </button>
          )}
          <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",padding:"8px 0 10px"}}>
            {data.builtAt?`Sorted ${new Date(data.builtAt).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})} · `:""}New = a purchase alert since the last hourly import
          </div>
        </>)
      )}
    </div>
  );
}

export function UtilitiesTab({accounts,onSelect,onAddAccount}){
  // Lifetime net across every account -- the whole point of tagging each
  // account income/expense (see AddUtilityAccountDrawer) rather than
  // leaving it as inert metadata. Accounts created before `direction`
  // existed default to expense (the common case) so they don't silently
  // skew the total as income.
  // Number(): one amount saved as text ("28.99") turned the sum into a string
  // ("872462.276330.6428.99") and the net into NaN.
  const sumBills=list=>list.reduce((s,a)=>s+(a.billHistory||[]).reduce((bs,b)=>bs+(Number(b.totalAmount)||0),0),0);
  const totalIncome=sumBills(accounts.filter(a=>a.direction==="income"));
  const totalExpense=sumBills(accounts.filter(a=>a.direction!=="income"));
  const net=totalIncome-totalExpense;
  const yearly=yearlyCashFlow(accounts);
  const [yearlyOpen,setYearlyOpen]=useState(false);
  // Accounts sit in collapsible groups (account.cashGroup, set from the
  // account's Edit) with a year-to-date subtotal per group -- a property's
  // group mixes its rent with its costs, so its header is the property's net.
  const [openGroups,setOpenGroups]=useState(()=>{try{return JSON.parse(localStorage.getItem("ld_cash_groups_open")||"[]");}catch{return[];}});
  const toggleGroup=name=>setOpenGroups(o=>{const next=o.includes(name)?o.filter(x=>x!==name):[...o,name];try{localStorage.setItem("ld_cash_groups_open",JSON.stringify(next));}catch{/* private mode */}return next;});
  const todayISO=new Date().toISOString().slice(0,10),yearStart=`${todayISO.slice(0,4)}-01-01`;
  const acctYtd=a=>(a.billHistory||[]).reduce((s,b)=>b.statementDate>=yearStart&&b.statementDate<=todayISO&&b.totalAmount!=null?s+b.totalAmount:s,0);
  const groups=[];
  for(const a of accounts){
    const name=cashGroupOf(a);
    let g=groups.find(x=>x.name===name);
    if(!g){g={name,accounts:[],ytd:0,hasIncome:false,hasExpense:false};groups.push(g);}
    g.accounts.push(a);
    const isInc=a.direction==="income";
    g.ytd+=isInc?acctYtd(a):-acctYtd(a);
    if(isInc)g.hasIncome=true;else g.hasExpense=true;
  }
  groups.forEach(g=>{g.mixed=g.hasIncome&&g.hasExpense;g.income=g.hasIncome&&!g.hasExpense;if(!g.mixed)g.ytd=Math.abs(g.ytd);});
  const rental=rentalGroupOf(accounts);
  const order=name=>{if(name===rental)return 0;const i=CASH_GROUPS.indexOf(name);return i<0?CASH_GROUPS.length-1:i;};
  groups.sort((x,y)=>order(x.name)-order(y.name)||x.name.localeCompare(y.name));
  return(
    <div style={{padding:"0 0 40px"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
        <div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15,color:T.text}}>Cash Flow</div>
          <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2}}>Recurring bills & payments over time</div>
        </div>
        <button onClick={onAddAccount} style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"6px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer"}}>+ Account</button>
      </div>

      {accounts.length>0&&(
        <div style={{display:"flex",gap:8,marginBottom:14}}>
          <div style={{flex:1,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
            <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:3}}>Income</div>
            <div style={{...NUM_FONT,fontSize:14,color:T.green}}>${totalIncome.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
          </div>
          <div style={{flex:1,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
            <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:3}}>Expenses</div>
            <div style={{...NUM_FONT,fontSize:14,color:T.red}}>${totalExpense.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
          </div>
          <div style={{flex:1,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 12px"}}>
            <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:3}}>Net, all-time</div>
            <div style={{...NUM_FONT,fontSize:14,color:net>=0?T.green:T.red}}>{net>=0?"+":"-"}${Math.abs(net).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
          </div>
        </div>
      )}

      {yearly.length>0&&(
        <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"4px 14px",marginBottom:14}}>
          <button onClick={()=>setYearlyOpen(o=>!o)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",background:"none",border:"none",padding:"10px 0",cursor:"pointer"}}>
            <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,color:T.text}}>Yearly breakdown</span>
            <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",gap:5}}>
              {yearly.length} year{yearly.length===1?"":"s"}
              <span style={{transform:yearlyOpen?"rotate(180deg)":"none",display:"inline-block",transition:"transform .15s"}}>▾</span>
            </span>
          </button>
          {yearlyOpen&&(<>
            <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr 1fr",gap:6,padding:"6px 0",fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".06em",borderTop:`1px solid ${T.border}`}}>
              <span>Year</span><span style={{textAlign:"right"}}>Income</span><span style={{textAlign:"right"}}>Expenses</span><span style={{textAlign:"right"}}>Net</span>
            </div>
            {yearly.map(y=>(
              <div key={y.year} style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr 1fr",gap:6,padding:"8px 0",fontSize:11,fontFamily:"'DM Mono',monospace",borderBottom:`1px solid ${T.border}`}}>
                <span style={{color:T.text,fontWeight:700}}>{y.year}</span>
                <span style={{textAlign:"right",color:T.green}}>{y.income>0?`$${y.income.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}`:"—"}</span>
                <span style={{textAlign:"right",color:T.red}}>{y.expense>0?`$${y.expense.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}`:"—"}</span>
                <span style={{textAlign:"right",color:y.net>=0?T.green:T.red,fontWeight:700}}>{y.net>=0?"+":"-"}${Math.abs(y.net).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</span>
              </div>
            ))}
          </>)}
        </div>
      )}

      <MonthlySheet accounts={accounts}/>
      {accounts.length>0&&<CardLedger/>}

      {accounts.length===0&&(
        <div style={{textAlign:"center",padding:"40px 20px",background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:14}}>
          <div style={{fontSize:32,marginBottom:12}}>💵</div>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:T.text,marginBottom:8}}>No accounts yet</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.7,marginBottom:16}}>
            Track rent, electric, gas, oil, water, internet — upload each<br/>bill and watch amounts/trends build over time.
          </div>
          <button onClick={onAddAccount} style={{background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"10px 24px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>+ Add first account</button>
        </div>
      )}

      {groups.map(g=>{
        const open=openGroups.includes(g.name);
        return(
          <div key={g.name} style={{marginBottom:8}}>
            <button onClick={()=>toggleGroup(g.name)} style={{display:"flex",justifyContent:"space-between",alignItems:"center",width:"100%",background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 14px",marginBottom:open?8:0,cursor:"pointer"}}>
              <span style={{display:"flex",alignItems:"center",gap:8,minWidth:0}}>
                <span style={{fontSize:10,color:T.textLight,display:"inline-block",transform:open?"rotate(90deg)":"none",transition:"transform .15s"}}>▶</span>
                <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>{g.name}</span>
                <span style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{g.accounts.length}</span>
              </span>
              <span style={{textAlign:"right"}}>
                <span style={{...NUM_FONT,fontSize:13,color:g.mixed?(g.ytd>=0?T.green:T.red):g.income?T.green:T.text}}>{g.mixed?(g.ytd>=0?"+":"-"):g.income?"+":""}${Math.abs(g.ytd).toLocaleString("en-US",{maximumFractionDigits:0})}</span>
                <span style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",marginLeft:5}}>{g.mixed?"net YTD":"YTD"}</span>
              </span>
            </button>
            {open&&g.accounts.map(a=>{
          const bills=a.billHistory||[];
          const periods=groupBillsByPeriod(bills).sort((x,y)=>(y.statementDate||"").localeCompare(x.statementDate||""));
          // Big figure is year-to-date spend (what Cash Flow is about); the
          // arrow compares it with the same point last year, and the small
          // line keeps the last bill so a jump on a monthly bill still shows.
          const todayStr=new Date().toISOString().slice(0,10),yr=+todayStr.slice(0,4);
          const sumBetween=(from,to)=>bills.reduce((s,b)=>b.statementDate>=from&&b.statementDate<=to&&b.totalAmount!=null?s+b.totalAmount:s,0);
          const ytd=sumBetween(`${yr}-01-01`,todayStr);
          const hasPrevYear=bills.some(b=>(b.statementDate||"").startsWith(String(yr-1)));
          const delta=hasPrevYear?ytd-sumBetween(`${yr-1}-01-01`,`${yr-1}${todayStr.slice(4)}`):null;
          const latest=periods.find(g=>(g.statementDate||"")<=todayStr)||periods[0];
          const fmtShort=d=>new Date(d+"T12:00:00").toLocaleDateString("en-US",{month:"short",day:"numeric",...(d.slice(0,4)!==String(yr)?{year:"numeric"}:{})});
          const isSeasonal=a.utilityType==="oil";
          const season=isSeasonal?resolveHeatingSeason(bills,new Date().toISOString().slice(0,10)).season:null;
          return(
            <div key={a.id} onClick={()=>onSelect(a)} style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,padding:"14px 16px",marginBottom:10,cursor:"pointer",display:"flex",justifyContent:"space-between",alignItems:"center",gap:10,boxShadow:"0 1px 4px rgba(15,39,68,.06)"}}>
              {/* grid, not flex -- flex's gap sizing left the icon-to-text
                  distance sensitive to the icon glyph's own natural width
                  (varies per emoji), so the name column started at a
                  different x-offset row to row even with the icon box itself
                  fixed-width. A grid's second column always starts at
                  exactly gridTemplateColumns[0] + columnGap, full stop. */}
              <div style={{display:"grid",gridTemplateColumns:"24px 1fr",columnGap:10,alignItems:"center",minWidth:0,flex:1}}>
                <UtilityIcon account={a}/>
                <div style={{minWidth:0}}>
                  <div style={{display:"flex",alignItems:"center",gap:5}}>
                    <div style={{fontFamily:"-apple-system,BlinkMacSystemFont,sans-serif",fontWeight:700,fontSize:14,color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{a.provider||UTILITY_TYPE_LABELS[a.utilityType]}</div>
                  </div>
                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:2,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{bills.length} bill{bills.length===1?"":"s"}{latest?.statementDate?` · last ${latest.totalAmount!=null&&!isSeasonal?`$${latest.totalAmount.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} on `:""}${fmtShort(latest.statementDate)}`:""}</div>
                </div>
              </div>
              <div style={{textAlign:"right",flexShrink:0}}>
                {isSeasonal?(
                  <>
                    <div style={{...NUM_FONT,fontSize:15,color:T.text}}>${season.totalAmount.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
                    <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:T.textLight}}>{season.count} fill{season.count===1?"":"s"} this season</div>
                  </>
                ):(<>
                  <div style={{...NUM_FONT,fontSize:15,color:a.direction==="income"?T.green:T.text}}>{a.direction==="income"?"+":""}${ytd.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})}</div>
                  <div style={{fontSize:10,fontFamily:"'DM Mono',monospace",color:T.textLight}}>
                    YTD{delta!=null&&Math.round(delta)!==0&&<span style={{color:(delta>0)===(a.direction==="income")?T.green:T.red}}> {delta>0?"▲":"▼"}${Math.abs(delta).toLocaleString("en-US",{maximumFractionDigits:0})} vs {yr-1}</span>}
                  </div>
                </>)}
              </div>
            </div>
          );
            })}
          </div>
        );
      })}
    </div>
  );
}
