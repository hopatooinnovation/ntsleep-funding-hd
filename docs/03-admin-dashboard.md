# 03 — Embedded Admin App: Receivables Dashboard

The embedded Shopify Admin app is where NTSleep's finance team lives day-to-day. It mirrors every funded order from Shopify into a tracked `FundingSubmission` row, with a status lifecycle and audit log.

## Pages

| Route | Purpose |
|---|---|
| `/app` | Dashboard home — summary cards + recent activity |
| `/app/receivables` | The receivables list, filter + bulk status, inline edit |
| `/app/receivables/:id` | Detail view — order, customer, program, status timeline |
| `/app/rules` | Funding Rules Engine editor (see `04-funding-rules-engine.md`) |
| `/app/reports` | Generate downloadable CSV/XLSX reports |
| `/app/audit` | Audit log — every create/update/status change |
| `/app/settings` | Custom payment method mapping, feature flags, user roles |

All routes use **Polaris** + **App Bridge**. Session tokens required for every data call.

---

## Dashboard home — summary cards

Six cards above the fold:

| Card | Value | Drill-down |
|---|---|---|
| Total ADP Receivable | Sum of submissions in status ∈ {pending, submitted, approved} for program ADP | → `/app/receivables?program=ADP&status_bucket=outstanding` |
| Total ODSP Receivable | same for ODSP | |
| Total Ontario Works Receivable | same for Ontario Works | |
| **Total Outstanding** | sum of all three | |
| Collected This Month | sum of `collected_amount` with `status_changed_at in current month` | |
| Aged > 60 days | count of submissions where `created_at < today − 60d` and status ≠ collected | → `/app/receivables?aging=60plus` |

Below: a weekly trend sparkline (submitted vs collected), and a "Needs attention" rail (orders tagged `funding_missing_payment`, orders where the cart funding amount doesn't match the custom payment transaction, orders with `offline_calc = true`).

---

## Receivables list

Columns (all sortable, all filterable):

- **Order** (`#1234`, deep link to Shopify admin order)
- **Date** (order created_at)
- **Customer** (name, patient, with privacy: no diagnosis fields ever)
- **Program** (ADP / ODSP / OW)
- **Funding Amount**
- **Approval #**
- **Client #**
- **Status** (badge)
- **Age** (days since created, color-coded)
- **Location**
- **Staff**

Filters (left rail):
- Date range
- Program (multi)
- Status (multi)
- Location (multi)
- Staff member
- Aging bucket (0–30, 31–60, 61–90, 90+)
- Has issue (missing payment / amount mismatch / offline calc)

Bulk actions:
- Change status to Submitted
- Change status to Approved
- Mark Collected (requires entering `collected_amount` + `collected_at`)
- Export selected

---

## Status lifecycle

```
          ┌──────────┐
   create │ pending  │          ← webhook orders/paid
          └────┬─────┘
               │ staff submits claim
               ▼
          ┌──────────┐
          │submitted │
          └────┬─────┘
       approved│ rejected
     ┌─────────┴────────┐
     ▼                  ▼
┌──────────┐      ┌──────────┐
│ approved │      │ rejected │──► may be re-submitted (new row linked)
└────┬─────┘      └──────────┘
     │ gov pays
     ▼
┌──────────┐
│ collected│──► terminal
└──────────┘

    (any state, with reason) ──► written_off
```

Every transition is an append-only row in `FundingStatusEvent` with actor, timestamp, reason, and optional amount. This feeds the audit log.

---

## Reports

Downloads (CSV + XLSX):

| Report | Columns |
|---|---|
| Funding by Program | Program, # orders, gross funding, collected, outstanding, avg days to collect |
| Funding by Date | Day/Week/Month buckets × program |
| Outstanding Receivables | Full submission list in outstanding states; grouped by program and age bucket |
| Government Program Claims | Submission detail + approval# + client# + caseworker + submitted_at; ready for program portal upload |
| Audit Log | Every status event in date range |

All exports server-rendered (streamed) so they scale past 10k rows.

---

## Audit log

- One row per status change, one row per manual edit of any funding field.
- Captures: `actor` (Shopify staff), `ip`, `user_agent`, `before` + `after` JSON snapshot, `reason` (free text when status changes).
- Immutable from the UI. DB-level: inserts only.
- 7-year retention default (PIPEDA-friendly, see [`06-security-pipeda-integrations.md`](06-security-pipeda-integrations.md)).

---

## Shopify Flow integration

Flow triggers configured out of the box:

| Trigger | Action |
|---|---|
| Order paid AND `funding_program` attribute present | Tag order `funded`; send webhook to admin app `/webhooks/orders.paid` |
| Order paid AND `funding_program` present AND no matching custom payment transaction | Tag `funding_missing_payment`; notify manager via email |
| Submission status = submitted AND no status change for 30 days | Email finance lead: "Follow up on claim #X" |
| Submission status = approved AND no `collected_at` after 45 days | Email finance lead: "Aged receivable — program delayed" |
| Order refunded AND `funding_program` present | Open admin app `/receivables/:id` with refund recompute action pre-filled |

---

## Access & roles

Three roles enforced inside the embedded app (independent of Shopify staff permissions):

- **Finance** — full access
- **Store manager** — read all, edit submissions at their location only
- **Read-only** — finance auditors / external accountants

Role is stored on `StaffUser.role`. First-install flow prompts the installing admin to assign roles to their Shopify staff list.
