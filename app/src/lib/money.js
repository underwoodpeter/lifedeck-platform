import { addMonthsOnDay } from "../autopay";
import { cashGroupOf, isRetirementDraw, isTravelCredit, rentalGroupOf } from "./cashflow";

// ─── A PERSONA'S MONEY: LAST 2 MONTHS · NEXT 2 MONTHS ────────────────────────
// Paid (or received) is what's on the accounts' bill history. Coming up is
// any bill already on file ahead, plus an estimate: a steady monthly bill
// repeats its latest month; anything else repeats what it was a year ago,
// if it was there two years ago too. Estimates are marked est. Paid shows one
// line per account per month.
const bills = a => (a.billHistory || []).filter(b => b.statementDate && b.totalAmount != null)
  .sort((x, y) => x.statementDate.localeCompare(y.statementDate));
const days = (a, b) => Math.round((new Date(a + "T12:00:00") - new Date(b + "T12:00:00")) / 864e5);
const shiftYears = (iso, n) => `${Number(iso.slice(0, 4)) + n}${iso.slice(4)}`;

// Social Security style: the 2nd Wednesday of the month.
function nthWeekday(ym, { week, weekday }) {
  const first = new Date(`${ym}-01T12:00:00`);
  const d = 1 + ((weekday - first.getDay() + 7) % 7) + (week - 1) * 7;
  return `${ym}-${String(d).padStart(2, "0")}`;
}

function ahead(a, today, to) {
  const bs = bills(a);
  const out = bs.filter(b => b.statementDate > today && b.statementDate <= to).map(b => ({ date: b.statementDate, amount: Number(b.totalAmount) }));
  const near = d => bs.some(b => Math.abs(days(b.statementDate, d)) <= 20);
  if (!bs.length || days(today, bs[bs.length - 1].statementDate) > 400) return out;
  // Monthly: a bill in each of the last 3 months, totals within 2× of each other.
  const ym = k => addMonthsOnDay(today, -k, 1).slice(0, 7);
  const total = m => bs.filter(b => b.statementDate.startsWith(m)).reduce((s, b) => s + Number(b.totalAmount), 0);
  const last3 = [1, 2, 3].map(k => total(ym(k)));
  if (last3.every(t => t > 0) && Math.max(...last3) <= 2 * Math.min(...last3)) {
    const last = bs[bs.length - 1], day = Number(last.statementDate.slice(8));
    const amount = total(last.statementDate.slice(0, 7));
    for (let k = 1; k <= 3; k++) {
      const m = addMonthsOnDay(last.statementDate, k, 1).slice(0, 7);
      const date = a.depositSchedule?.week ? nthWeekday(m, a.depositSchedule) : addMonthsOnDay(last.statementDate, k, day);
      if (date > today && date <= to && !bs.some(b => b.statementDate.startsWith(m))) out.push({ date, amount, est: true });
    }
    return out;
  }
  // Yearly: only what also came around the year before (a tax bill, the
  // insurance renewal) -- not a one-off repair.
  const twoYearsAgo = d => bs.some(b => Math.abs(days(b.statementDate, shiftYears(d, -2))) <= 45);
  for (const b of bs) {
    const date = shiftYears(b.statementDate, 1);
    if (date > today && date <= to && !near(date) && twoYearsAgo(date)) out.push({ date, amount: Number(b.totalAmount), est: true });
  }
  return out;
}

function lines(accounts, today, estimate = true) {
  const from = addMonthsOnDay(today, -2, Number(today.slice(8))), to = addMonthsOnDay(today, 2, Number(today.slice(8)));
  const past = [], next = [];
  for (const a of accounts) {
    // One line per account per month (two meters billed the same day, a
    // run of repair receipts), dated by its latest payment.
    const byMonth = new Map();
    for (const b of bills(a)) if (b.statementDate >= from && b.statementDate <= today) {
      const m = b.statementDate.slice(0, 7);
      byMonth.set(m, [...(byMonth.get(m) || []), b]);
    }
    for (const paid of byMonth.values()) past.push({ date: paid[paid.length - 1].statementDate, amount: paid.reduce((t, b) => t + Number(b.totalAmount), 0),
      name: a.provider, accountId: a.id });
    for (const x of ahead(a, today, to).filter(x => estimate || !x.est)) next.push({ ...x, name: a.provider, accountId: a.id });
  }
  past.sort((x, y) => y.date.localeCompare(x.date));
  next.sort((x, y) => x.date.localeCompare(y.date));
  return { past, next };
}

// ─── THE RENTAL, ONE MONTH ───────────────────────────────────────────────────
// The rental's regular money for one month (ym "2026-12"): rent received,
// and the utilities paid -- electric, gas, water, internet, heating oil,
// trash -- one row per account, from the bills dated that month. In the
// current or a coming month an account with nothing filed yet shows its
// estimate (a steady monthly bill repeats; see ahead), marked est. Oil comes
// when it's delivered, so a month without a delivery shows nothing for it.
const RENTAL_TYPES = ["rent", "electric", "gas", "water", "internet", "oil", "trash", "tax", "insurance"];
// Property tax and home insurance are "other" accounts; their name says which.
const rentalKind = a => RENTAL_TYPES.includes(a.utilityType) ? a.utilityType
  : /property tax/i.test(a.provider || "") ? "tax" : /insurance/i.test(a.provider || "") ? "insurance" : null;
const METERED = ["electric", "gas", "water", "internet"];
const LAGGED = ["electric", "gas", "water"];
const stepYm = (ym, k) => { const [y, m] = ym.split("-").map(Number), d = new Date(Date.UTC(y, m - 1 + k, 15)); return d.toISOString().slice(0, 7); };
const monthShort = ym => new Date(`${ym}-15T12:00:00`).toLocaleDateString("en-US", { month: "short" });
const RENTAL_LABELS = { rent: "Rent", electric: "Electric", gas: "Gas", water: "Water", internet: "Internet", oil: "Heating oil", trash: "Trash", tax: "Property tax", insurance: "Insurance" };
export function rentalMonth(events, ym, today) {
  const accounts = (events || []).filter(e => e.type === "utility_account");
  const home = rentalGroupOf(accounts);
  const end = `${ym}-31`;
  const rows = accounts
    .filter(a => cashGroupOf(a) === home && rentalKind(a) && bills(a).length)
    .sort((x, y) => RENTAL_TYPES.indexOf(rentalKind(x)) - RENTAL_TYPES.indexOf(rentalKind(y)))
    .map(a => {
      const kind = rentalKind(a);
      // Electric (gas, water): the bill for the month before. It comes in
      // the last week of the month used or the first of the next (Oct 30,
      // Dec 2), so a calendar month could hold none or two; the month shows
      // whatever was paid from the 20th of the month before to its 19th.
      const lag = LAGGED.includes(a.utilityType);
      const [from, to] = lag ? [`${stepYm(ym, -1)}-20`, `${ym}-19`] : [`${ym}-01`, end];
      const inMonth = bills(a).filter(b => b.statementDate >= from && b.statementDate <= to);
      const open = to >= today;
      let est = !inMonth.length && open && !lag ? ahead(a, today, end).filter(x => x.est && x.date.startsWith(ym)) : [];
      // A metered bill not on file yet: its latest bill (both meters, if
      // billed within days of each other), if that's from the last two months.
      if (!inMonth.length && open && !est.length && METERED.includes(a.utilityType)) {
        const last = bills(a).at(-1);
        if (days(from, last.statementDate) <= 62)
          est = [{ date: lag ? to : `${ym}-${last.statementDate.slice(8)}`, amount: bills(a).filter(b => days(last.statementDate, b.statementDate) <= 10).reduce((t, b) => t + Number(b.totalAmount), 0), est: true }];
      }
      const use = inMonth.length ? inMonth.map(b => ({ date: b.statementDate, amount: Number(b.totalAmount) })) : est;
      // Twice- or once-a-year bills (tax, insurance): in a month without one, when the next is.
      const next = !use.length && (kind === "tax" || kind === "insurance")
        ? [...bills(a).map(b => b.statementDate), ...ahead(a, today, addMonthsOnDay(`${ym}-01`, 13, 1)).map(x => x.date)]
          .filter(d => d > end).sort()[0] || null : null;
      return { accountId: a.id, label: RENTAL_LABELS[kind], next, name: a.provider, in: a.direction === "income",
        usedIn: lag ? monthShort(stepYm(ym, -1)) : null,
        amount: use.reduce((t, x) => t + x.amount, 0), dates: use.map(x => x.date), count: use.length, est: !inMonth.length && est.length > 0, none: !use.length };
    });
  const sum = list => list.filter(r => !r.none).reduce((t, r) => t + r.amount, 0);
  return { home, rows, received: sum(rows.filter(r => r.in)), paid: sum(rows.filter(r => !r.in)), est: rows.some(r => r.est) };
}

// Sections per persona: [{title, pastLabel, nextLabel, past, next, note,
// noNext, nextFolded}] -- noNext: paid only (repairs nobody can schedule);
// nextFolded: coming up starts closed under the paid list.
export function personaMoney(personaId, events, today) {
  const accounts = (events || []).filter(e => e.type === "utility_account");
  const income = a => a.direction === "income";
  const tenantShare = a => /tenant/i.test(a.provider || "");
  const home = rentalGroupOf(accounts);
  if (personaId === "homeowner") {
    const mine = accounts.filter(a => !income(a) && !tenantShare(a) && cashGroupOf(a) === home);
    // Like Investor: one list, coming up folded on top, newest first.
    const { past, next } = lines(mine, today);
    return [{ title: "", merged: true, pastLabel: "Paid · last 2 months", nextLabel: "Coming up · next 2 months", past, next: next.reverse() }];
  }
  if (personaId === "landlord") {
    // The rental at home is its own month box (rentalMonth, shown by
    // components/money.jsx); here, each other rental property, one per
    // account in Other Properties ("X Maintenance").
    const out = [];
    for (const a of accounts.filter(a => !income(a) && cashGroupOf(a) === "Other Properties"))
      out.push({ title: `${(a.provider || "").replace(/\s*maintenance$/i, "") || "Property"} · Expenses`, pastLabel: "Paid · last 2 months", ...lines([a], today, false), noNext: true });
    return out;
  }
  if (personaId === "investor") {
    const draws = accounts.filter(a => income(a) && isRetirementDraw(a));
    const deposits = accounts.filter(a => income(a) && !isRetirementDraw(a) && !isTravelCredit(a));
    // One list, newest first: deposits and draws together. Projected (folded)
    // goes above today. Draws are decided as you go -- only ones already on
    // file, no estimates.
    const d = lines(deposits, today), w = lines(draws, today, false);
    const desc = list => list.sort((x, y) => y.date.localeCompare(x.date));
    return [{ title: "", merged: true, pastLabel: "Last 2 months", nextLabel: "Projected · next 2 months",
      past: desc([...d.past, ...w.past]), next: desc([...d.next, ...w.next]) }];
  }
  return null;
}
