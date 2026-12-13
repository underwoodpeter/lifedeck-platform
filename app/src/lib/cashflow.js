import { localToday } from "../autopay";
import { uid } from "./format";

// ─── UTILITIES TAB ────────────────────────────────────────────────────────────
// Standing per-account records (electric/gas/oil/water/internet/...), each with
// a billHistory array built up one uploaded bill at a time. Deliberately not
// shown on Timeline/History -- this is a running record, not a dated event.
// Some providers (Eversource included) split one property across multiple
// meters/accounts, so two separate bills can cover the exact same billing
// period -- shown separately they read as noisy duplicate months rather
// than one combined cost. Grouped by period (falls back to statement date
// when period fields are missing) and summed, so multi-meter accounts chart
// and total the same way a single-meter account would.
export function groupBillsByPeriod(bills){
  const groups=new Map();
  for(const b of bills){
    const key=(b.periodStart&&b.periodEnd)?`${b.periodStart}_${b.periodEnd}`:(b.statementDate||b.id);
    let g=groups.get(key);
    if(!g){ g={key,statementDate:b.statementDate,periodStart:b.periodStart,periodEnd:b.periodEnd,totalAmount:null,usageAmount:null,usageUnit:b.usageUnit,bills:[]}; groups.set(key,g); }
    g.bills.push(b);
    if(b.totalAmount!=null) g.totalAmount=(g.totalAmount||0)+b.totalAmount;
    if(b.usageAmount!=null) g.usageAmount=(g.usageAmount||0)+b.usageAmount;
    if(!g.usageUnit&&b.usageUnit) g.usageUnit=b.usageUnit;
    if(b.statementDate&&(!g.statementDate||b.statementDate>g.statementDate)) g.statementDate=b.statementDate;
  }
  return [...groups.values()];
}

// Finds the period covering the same calendar month one year before `ref`'s
// period -- distinct from `prev` (just the prior entry chronologically,
// i.e. last month), since utility costs swing with season and "vs last
// month" alone can be misleading (e.g. heating bills rising every autumn
// isn't a problem the way rising vs. the same month last year would be).
export function findYoyPeriod(periods,ref){
  const anchor=ref?.periodStart||ref?.statementDate;
  if(!anchor) return null;
  const d=new Date(anchor+"T12:00:00");
  const targetYear=d.getFullYear()-1, targetMonth=d.getMonth();
  return periods.find(p=>{
    const pAnchor=p.periodStart||p.statementDate;
    if(!pAnchor) return false;
    const pd=new Date(pAnchor+"T12:00:00");
    return pd.getFullYear()===targetYear&&pd.getMonth()===targetMonth;
  })||null;
}

// Heating-season convention: Jul 1 - Jun 30, the standard oil/propane
// "budget year." Unlike electric/water/internet, oil deliveries have no
// fixed monthly cadence -- "last payment" isn't a meaningful headline
// number the way a running season total is, so oil accounts get this
// instead of the latest-bill amount used everywhere else.
export function currentHeatingSeasonRange(todayStr){
  const d=new Date(todayStr+"T12:00:00");
  const startYear=d.getMonth()>=6?d.getFullYear():d.getFullYear()-1; // month index 6 = July
  return {start:`${startYear}-07-01`,end:`${startYear+1}-06-30`,label:`${startYear}–${startYear+1}`};
}

export function seasonRunningTotal(bills,range){
  const periods=groupBillsByPeriod(bills);
  let totalAmount=0,usageAmount=0,usageUnit=null,count=0;
  for(const p of periods){
    const d=p.periodEnd||p.statementDate;
    if(!d||d<range.start||d>range.end) continue;
    if(p.totalAmount!=null) totalAmount+=p.totalAmount;
    if(p.usageAmount!=null) usageAmount+=p.usageAmount;
    if(!usageUnit&&p.usageUnit) usageUnit=p.usageUnit;
    count++;
  }
  return {totalAmount,usageAmount,usageUnit,count};
}

// The literal current season (by today's date) reads as broken right after
// it starts and before the first fall fill lands -- a stark "$0, no fills
// yet" isn't useful. Falls back to the most recent season that actually has
// fills, clearly labeled with its own date range so it's not mistaken for
// the current one.
export function resolveHeatingSeason(bills,todayStr){
  let range=currentHeatingSeasonRange(todayStr);
  let season=seasonRunningTotal(bills,range);
  if(season.count===0){
    const priorStart=parseInt(range.start.slice(0,4),10)-1;
    const priorRange={start:`${priorStart}-07-01`,end:`${priorStart+1}-06-30`,label:`${priorStart}–${priorStart+1}`};
    const priorSeason=seasonRunningTotal(bills,priorRange);
    if(priorSeason.count>0){ range=priorRange; season=priorSeason; }
  }
  return {range,season};
}

// Every heating season present in billHistory, most recent first -- the
// season-by-season equivalent of the per-bill list below, so the running
// total at the top isn't the only place season data shows up.
export function allHeatingSeasons(bills){
  const periods=groupBillsByPeriod(bills);
  const seasonMap=new Map();
  for(const p of periods){
    const d=p.periodEnd||p.statementDate;
    if(!d) continue;
    const dt=new Date(d+"T12:00:00");
    const startYear=dt.getMonth()>=6?dt.getFullYear():dt.getFullYear()-1;
    let s=seasonMap.get(startYear);
    if(!s){ s={startYear,label:`${startYear}–${startYear+1}`,totalAmount:0,usageAmount:0,usageUnit:null,count:0}; seasonMap.set(startYear,s); }
    if(p.totalAmount!=null) s.totalAmount+=p.totalAmount;
    if(p.usageAmount!=null) s.usageAmount+=p.usageAmount;
    if(!s.usageUnit&&p.usageUnit) s.usageUnit=p.usageUnit;
    s.count++;
  }
  return [...seasonMap.values()].sort((a,b)=>b.startYear-a.startYear);
}

// Per-calendar-year income/expense/net across every account -- simple
// statementDate-year bucketing (not the chart's majority-day period
// logic) since every backfilled entry here is already a clean one-
// month-one-bill record; no multi-month-spanning periods to split.
export function yearlyCashFlow(accounts){
  const byYear=new Map();
  accounts.forEach(a=>{
    const isIncome=a.direction==="income";
    (a.billHistory||[]).forEach(b=>{
      if(!b.statementDate||b.totalAmount==null) return;
      const year=b.statementDate.slice(0,4);
      const entry=byYear.get(year)||{year,income:0,expense:0};
      const amt=Number(b.totalAmount)||0;   // a "250" string would concatenate
      if(isIncome) entry.income+=amt; else entry.expense+=amt;
      byYear.set(year,entry);
    });
  });
  return [...byYear.values()].map(e=>({...e,net:e.income-e.expense})).sort((a,b)=>b.year.localeCompare(a.year));
}

// Monthly sheet: what everyday life costs against regular income. 401(k)/IRA
// draws are left out of income (they fund the gap, they aren't income), and
// so are travel credits (onboard credit is never cash). Travel = the Travel
// group, dated when paid like every other bill. A credit card account
// (cardPayments) is left out: its statement payment pays for purchases
// already filed elsewhere, so counting it would count them twice.
export const isRetirementDraw=a=>/401\s*\(?k\)?|\bIRA\b/i.test(a.provider||"");
export const isTravelCredit=a=>/travel credit/i.test(a.provider||"")||(a.billHistory||[]).every(b=>/onboard credit/i.test(b.accountNumber||""));
export function monthlySheet(accounts,year){
  const months=Array.from({length:12},(_,i)=>({m:`${year}-${String(i+1).padStart(2,"0")}`,income:0,expense:0,travel:0,any:false}));
  accounts.forEach(a=>{
    const isInc=a.direction==="income";
    if(a.cardPayments||(isInc&&(isRetirementDraw(a)||isTravelCredit(a)))) return;
    const travel=!isInc&&cashGroupOf(a)==="Travel";
    (a.billHistory||[]).forEach(b=>{
      if(!b.statementDate?.startsWith(year)||b.totalAmount==null) return;
      const row=months[+b.statementDate.slice(5,7)-1];
      if(isInc) row.income+=b.totalAmount; else if(travel) row.travel+=b.totalAmount; else row.expense+=b.totalAmount;
      row.any=true;
    });
  });
  const today=localToday();
  return months.filter(r=>r.any&&r.m<=today.slice(0,7)).map(r=>({...r,net:r.income-r.expense-r.travel}));
}
// Cash Flow groups, in display order. An account with no cashGroup set
// falls back on its name/type so new accounts land somewhere sensible.
export const CASH_GROUPS=["Rental","Income","Household","Own Transportation","Health","Travel","Insurance","Lifestyle","Other Properties","Taxes","Other"];
export function cashGroupOf(a){
  if(a.cashGroup) return a.cashGroup;
  if(a.utilityType==="rent"&&a.direction==="income") return "Rental";
  if(a.direction==="income") return "Income";
  if(a.utilityType==="medical") return "Health";
  if(a.utilityType==="transportation") return "Travel";
  if(["streaming","ai","cloud","phone"].includes(a.utilityType)) return "Lifestyle";
  return "Other";
}
// Every card purchase (the statement importer's ledger plus today's purchase
// alerts), newest first, filterable. Read-only: the importer rolls these into
// the monthly Card Spending / Travel Spending bills; this is the line detail.
// Card payments (bank to card, not spending) show above it, each checked
// against the statement's payment line.
export const PAYMENT_STATUS={matched:"✓ on statement",pending:"statement not in yet",missing:"not on statement",["statement-only"]:"on statement, no email",["other-card"]:"other card"};
// Built-in kinds; the statement importer adds its own (a property, a
// second card holder) with their labels in the view's `kinds`.
export const LEDGER_KINDS={home:"Home",travel:"Travel",filed:"Filed",passthrough:"Reimbursed",refunded:"Refunded",new:"New"};
export const ledgerKindLabel=(k,extra)=>LEDGER_KINDS[k]||extra?.[k]||k.charAt(0).toUpperCase()+k.slice(1);
// The rental property's group: whichever group the rent income account is
// in ("Rental" until it's given one), shown first in Cash Flow and on its
// own in Metrics.
export function rentalGroupOf(accounts){
  const rent=(accounts||[]).find(a=>a.type!=="deleted"&&a.utilityType==="rent"&&a.direction==="income");
  return rent?cashGroupOf(rent):"Rental";
}
export const ledgerKind=r=>r.kind==null?"new":r.linked&&r.kind!=="refunded"?"filed":r.kind;
// Income that arrives net of deductions (Social Security) carries an
// editable account.splitTemplate = {deductions:[{id,label,amount,accountId}]}.
// Returns the bill rewritten to gross (deposit + deductions -- derived, so a
// COLA raise in the deposit flows through on its own) plus one bill per
// deduction for its target account, each filed under the deduction's label
// as its segment. Mirrors applyDeductionTemplate in cdk/lambda/pending.js,
// which does the same for inbox approvals.
export function splitByTemplate(bill,template){
  const deductions=(template?.deductions||[]).filter(d=>d.accountId&&parseFloat(d.amount)>0);
  if(!deductions.length) return {bill,extra:[]};
  const net=bill.totalAmount;
  const gross=Math.round((net+deductions.reduce((s,d)=>s+parseFloat(d.amount),0))*100)/100;
  return {
    bill:{...bill,totalAmount:gross,rateComponents:[{label:"Gross benefit",amount:gross},...deductions.map(d=>({label:`– ${d.label}`,amount:parseFloat(d.amount)})),{label:"Net deposit",amount:net}]},
    extra:deductions.map(d=>({accountId:d.accountId,bill:{id:"bill_"+uid(),statementDate:bill.statementDate,periodStart:bill.periodStart,periodEnd:bill.periodEnd,totalAmount:parseFloat(d.amount),accountNumber:d.label,usageAmount:null,usageUnit:null,rateComponents:[]}})),
  };
}

// Not every provider states an explicit billing period on the bill itself
// (Verizon-style flat bills often just show a statement/due date, unlike
// e.g. AWS's "August 1 - August 31, 2026") -- fall back to the full
// calendar month containing the statement date, so the bill still charts
// instead of silently having no period data at all.
export function impliedMonthPeriod(statementDate){
  const d=new Date(statementDate+"T12:00:00");
  const y=d.getFullYear(), m=d.getMonth();
  const pad=n=>String(n).padStart(2,"0");
  const lastDay=new Date(y,m+1,0).getDate();
  return {start:`${y}-${pad(m+1)}-01`, end:`${y}-${pad(m+1)}-${pad(lastDay)}`};
}
