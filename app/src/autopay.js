// Auto-pay: a charge that repeats on its own (Netflix monthly, an annual
// fee) with no email or statement to log it. Each rule lives on its
// account as account.autoPay[] -- {id, segment, amount, every, day,
// through} -- and the app adds the bill on its due date (see the effect in
// App.jsx). `through` is the last date a charge was added for, so a bill
// the user deletes stays deleted instead of being re-added next load.

export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Same day-of-month `months` later, clamped to the month's last day (a
// rule on the 31st charges Feb 28, then back to the 31st in March).
export function addMonthsOnDay(iso, months, day){
  const [y, m] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

const segKey = s => (s || "").trim();
const step = rule => (rule.every === "year" ? 12 : 1);

// The latest charge on file for the rule's segment, or where it last ran.
function anchor(account, rule){
  const dates = (account.billHistory || [])
    .filter(b => segKey(b.accountNumber) === segKey(rule.segment) && b.statementDate)
    .map(b => b.statementDate);
  if(rule.through) dates.push(rule.through);
  return dates.sort().pop() || null;
}

export function nextAutoPayDate(account, rule){
  const from = anchor(account, rule);
  return from ? addMonthsOnDay(from, step(rule), rule.day) : null;
}

// A new rule from an existing bill: same segment, amount and day of month.
export function ruleFromBill(bill){
  return {
    id: "ap_" + Math.random().toString(36).slice(2, 9),
    segment: segKey(bill?.accountNumber),
    amount: bill?.totalAmount ?? 0,
    every: "month",
    day: Number((bill?.statementDate || localToday()).slice(8, 10)),
  };
}

// Every account with a charge now due: the account with its new bills
// appended and each rule's `through` moved up. Catches up missed months
// (capped, so a long-forgotten rule can't flood the history).
export function dueAutoPay(events, today = localToday()){
  const out = [];
  (events || []).forEach(account => {
    if(account.type !== "utility_account" || !account.autoPay?.length) return;
    const added = [];
    const rules = account.autoPay.map(rule => {
      if(rule.paused) return rule;
      let prev = anchor({ ...account, billHistory: [...(account.billHistory || []), ...added] }, rule);
      if(!prev) return rule;
      let next = addMonthsOnDay(prev, step(rule), rule.day);
      let through = rule.through;
      for(let i = 0; next <= today && i < 24; i++){
        added.push({
          id: `bill_ap_${rule.id}_${next}`,
          statementDate: next,
          periodStart: prev,
          periodEnd: next,
          totalAmount: Number(rule.amount) || 0,
          ...(rule.segment ? { accountNumber: rule.segment } : {}),
          rateComponents: [],
          autoPay: true,
        });
        through = next;
        prev = next;
        next = addMonthsOnDay(prev, step(rule), rule.day);
      }
      return through === rule.through ? rule : { ...rule, through };
    });
    if(added.length) out.push({ ...account, autoPay: rules, billHistory: [...(account.billHistory || []), ...added] });
  });
  return out;
}
