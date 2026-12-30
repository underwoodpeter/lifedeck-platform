---
title: When accurate financial records produce inaccurate personal answers
description: How overlapping bookings, receipts, statements and an owner's own knowledge are reconciled into one answer, shown with invented figures, and what is deployed, tested or still incomplete.
kind: Demonstration
date: December 2026
status: Case study with invented figures; private development, not in the public release
summary: Three worked examples, with invented figures, of accurate records that give a wrong answer until their relationships are known.
---
# When accurate financial records produce inaccurate personal answers

## The question

How much did I actually spend from my own resources, and what does that tell me about the cash I will need in the future?

The following examples use invented amounts and generic parties to illustrate issues encountered during the development of LifeDeck. They are not a disclosure of anyone's financial records and are not screenshots of the public demo.

## Example 1 — Two records, one purchase

A travel booking records a total price of $1,250. A card statement records $1,200. The receipt explains that the remaining $50 was paid with reward points.

| Measure | Correct interpretation |
|---|---:|
| Gross purchase value | $1,250 |
| Card payment | $1,200 |
| Noncash rewards redeemed | $50 |
| Actual expenditure for the purchase | $1,200 |

Adding the booking and the card transaction would produce $2,450 of apparent spending. Ignoring the rewards split could cause the two records to remain unmatched. The correct approach preserves both records, links them on evidence, and counts the financial transaction only once.

## Example 2 — A payment made on someone else's behalf

An individual pays two contractor invoices, $6,000 and $4,000, for another person's property. The other person supplied the money. The card payments are genuine, and the individual confirms that both were funded entirely by the other person.

| Measure | Amount |
|---|---:|
| Gross card purchases | $10,000 |
| Confirmed third-party funding | $10,000 |
| Net personal expenditure | $0 |

Deleting the purchases would damage reconciliation. Counting them as personal spending would distort retirement planning. Treating the incoming repayment as earnings would distort income. The records remain, but the personal financial projection applies the confirmed relationship.

The owner confirmation applies to these two purchases. It does not establish that every future purchase from that contractor will be funded by someone else.

## Example 3 — A retirement withdrawal and loan settlement

An individual transfers $12,000 from a retirement account to settle the remaining vehicle-loan principal. In this simplified example, interest and taxes are zero.

- The distribution reduces retirement assets and makes cash available; it is not new wealth.
- The settlement uses cash and reduces the outstanding liability.
- The $12,000 is relevant to the year's cash requirements but is not recurring lifestyle spending.
- Any associated interest or tax is a separate expenditure; tax reporting may treat the distribution differently from personal budgeting.

If a $500 monthly payment ends, recurring future cash requirements fall by $6,000 annually. A useful personal system distinguishes a historical cash need from a future one.

## Why this is an architectural demonstration

Reliable answers depend on identifying economic events, reconciling overlapping evidence, preserving relationships and separating claims from inferences. That means the records, and the decisions that govern them, must outlast any particular AI model. The requirement is called [Contextual Reconciliation](/architecture/#contextual-reconciliation), and the design choice behind it is [DD-13](/architecture/decisions/#dd-13-reconcile-economic-events-not-documents).

![Contextual reconciliation, conceptual: a statement, a receipt, a booking and the owner's explanation are kept as evidence with their relationships; they resolve to one reconciled economic event; spending, cash flow and balance-sheet views are each derived from that event; the owner reviews the views and can correct the relationships.](/architecture/diagrams/pattern-reconciliation.svg)

*Source: conceptual, as described on this page; the bill, payment and instrument records it builds on are in {{link:platform-v010|lifedeck-platform v0.1.0}} (`5822b9f`, 13 December 2026). Checked against source: 28 December 2026. Full size: [light](/architecture/diagrams/pattern-reconciliation.svg) · [dark](/architecture/diagrams/pattern-reconciliation.dark.svg).*

**Text description.** Four kinds of evidence (a statement, a receipt, a booking and the owner's explanation) are each kept as they arrived, together with the relationships between them. They resolve to one reconciled economic event. Spending, cash flow and the balance sheet are separate views, each derived from that event and never from the documents directly. The owner reviews the views, and a correction changes the relationships, not the original evidence.

LifeDeck makes no bank payments or investment decisions here, and gives no tax advice.

## Status and limitations

As of 30 December 2026:

| Part | Status |
|---|---|
| Bills kept apart from the payments made against them; card fees counted once | Implemented, in the public preview v0.1.0 |
| Statement completeness checks; identical purchases kept; repeat imports change nothing | Deployed, source not yet public; one card issuer's statements |
| A statement balance never treated as a payment; a bill and its card charge counted once | Deployed, source not yet public |
| Spending and cash-flow reports calculated from financial transactions first | Deployed, source not yet public; coverage incomplete |
| Contents of recognized financial statements kept from AI models, in the separate mail companion | Deployed, source not yet public; supported layouts only ([limits](/security/#incoming-information)) |

- **Coverage is incomplete.** Not every account is included. Some direct payments are inferred or estimated, and unresolved evidence waits for review.
- **Matching isn't universally correct.** The checks establish that a statement was read completely, not that every purchase has the right purpose or category.
- **The knowledge graph isn't involved.** It is experimental and holds synthetic data only.
- **You can't reproduce this from public code alone.** The statement importer isn't in the public preview, and the {{link:demo|interactive demo}} is a separate interface demonstration with no AI or backend.

This is a case study of the architecture, not a financial service.

**Related:** [Input processing](/architecture/input-processing/), [Why AI Should Not Be the First Reader of Your Personal Data](/articles/why-ai-should-not-be-the-first-reader-of-your-personal-data/), [Why Accurate Personal Data Is Not Enough](/articles/why-accurate-personal-data-is-not-enough/), [the finance model](/architecture/data/model/#finance), [the Evidence Firewall](/architecture/evidence-firewall/).
