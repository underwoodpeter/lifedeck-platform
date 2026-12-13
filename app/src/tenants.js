// Tenant roster for income rent accounts (e.g. "Elm St Rental"). Tenant
// names already live on every rent payment as bill.accountNumber, so the
// roster is derived from billHistory rather than kept as a separate list --
// only what rent history can't tell you (exact move-in/move-out, security
// deposit) is stored, as per-name overrides in account.tenants.

// A tenant with no move-out date whose last rent covers a period ending
// within this many days counts as current -- slack for late rent so a
// tenant doesn't flicker to "past" before the next payment is logged.
const CURRENT_GRACE_DAYS = 45;

// NH RSA 540-A:7 -- deposit + interest due back within 30 days of tenancy end.
export const DEPOSIT_RETURN_DAYS = 30;

export const isRentIncome = a => a?.utilityType === "rent" && a?.direction === "income";

export function addDays(iso, days){
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function deriveTenants(account, today = new Date().toISOString().slice(0, 10)){
  const byName = new Map();
  (account.billHistory || []).forEach(b => {
    const name = (b.accountNumber || "").trim();
    if(!name) return;
    const start = b.periodStart || b.statementDate;
    const end = b.periodEnd || b.statementDate;
    const t = byName.get(name) || {name, firstRent:start, lastRent:end, bills:0, total:0};
    if(start && start < t.firstRent) t.firstRent = start;
    if(end && end > t.lastRent) t.lastRent = end;
    t.bills += 1;
    t.total += b.totalAmount || 0;
    byName.set(name, t);
  });
  // Overrides for a name with no rent logged yet (e.g. deposit taken at
  // signing, before the first month) still get a row.
  Object.keys(account.tenants || {}).forEach(name => {
    if(!byName.has(name)) byName.set(name, {name, firstRent:null, lastRent:null, bills:0, total:0});
  });
  const graceCutoff = addDays(today, -CURRENT_GRACE_DAYS);
  return [...byName.values()].map(t => {
    const o = (account.tenants || {})[t.name] || {};
    const moveIn = o.moveIn || t.firstRent;
    const moveOut = o.moveOut || null;
    const current = moveOut ? moveOut >= today : (!t.lastRent || t.lastRent >= graceCutoff);
    return {...t, ...o, moveIn, moveOut, current, end: moveOut || (current ? null : t.lastRent)};
  }).sort((a, b) => (b.current - a.current) || (b.moveIn || "").localeCompare(a.moveIn || ""));
}

export const activeTenantNames = account => deriveTenants(account).filter(t => t.current).map(t => t.name);

// The Task that lands in the main flow when a move-out date is set.
export function depositReturnTask(tenant, account, existing){
  const due = addDays(tenant.moveOut, DEPOSIT_RETURN_DAYS);
  const amt = parseFloat(tenant.depositAmount);
  return {
    ...(existing || {}),
    id: existing?.id || tenant.depositTaskId,
    type: "task",
    date: due,
    venueName: `Return security deposit + interest — ${tenant.name}`,
    withWhom: tenant.name,
    notes: [
      `${account.provider || "Rental"}: moved out ${tenant.moveOut}.`,
      isNaN(amt) ? null : `Deposit $${amt.toFixed(2)} plus accrued interest.`,
      tenant.depositAccount ? `Held in account ${tenant.depositAccount}.` : null,
      `NH RSA 540-A:7 — return within ${DEPOSIT_RETURN_DAYS} days (by ${due}) with an itemized damage list for anything withheld.`,
    ].filter(Boolean).join("\n"),
    rentalAccountId: account.id,
  };
}
