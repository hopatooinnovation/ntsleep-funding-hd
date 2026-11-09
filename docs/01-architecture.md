# 01 — Solution Architecture

## Business context

NTSleep (CPAP Corner Hospital Division) sells CPAP and respiratory equipment in Ontario. A significant share of revenue is **partially funded** by Ontario government programs: ADP, ODSP, and Ontario Works.

**Current pain:** staff records funding as a discount in Shopify POS. That destroys receivables reporting and leaves no audit trail of approval numbers, client numbers, or caseworker contact. Finance cannot age claims per program.

**Goal:** treat funding as a *payment* in POS (not a discount), capture full funding metadata on the order, and give finance a dashboard that ages receivables by program.

---

## System diagram (logical)

```
┌─────────────────────────────────────────────────────────────┐
│                       Shopify POS (iPad)                    │
│                                                             │
│   [Funding tile]  →  POS UI Extension (modal)               │
│         │                                                   │
│         │ captures: program, approval#, client#, notes      │
│         │ computes: funding $ via Rules Engine (API)        │
│         │ writes:   cart attributes + line note             │
│         ▼                                                   │
│   [Custom Payment Method]  ADP / ODSP / Ontario Works       │
│         │                                                   │
│         │ staff enters funding amount → recorded as payment │
│         ▼                                                   │
│   Customer pays remainder (debit / credit / cash)           │
└─────────────┬───────────────────────────────────────────────┘
              │ Order created with funding attributes + payment
              ▼
┌─────────────────────────────────────────────────────────────┐
│                     Shopify (orders DB)                     │
│  order attributes + order metafields (funding_* namespace)  │
└─────────────┬───────────────────────────────────────────────┘
              │  webhooks: orders/create, orders/paid, updated
              ▼
┌─────────────────────────────────────────────────────────────┐
│          Embedded Admin App (Remix on Vercel)               │
│                                                             │
│   • Funding Rules Engine (admin-editable JSON rules)        │
│   • Receivables Dashboard (summary cards, list, filters)    │
│   • Status lifecycle (pending → submitted → … → collected)  │
│   • Audit log                                               │
│   • CSV / Excel exports                                     │
│                                                             │
│   Prisma + Postgres (Vercel Postgres or Neon)               │
└─────────────┬───────────────────────────────────────────────┘
              │  future: push claims to integrations
              ▼
┌─────────────────────────────────────────────────────────────┐
│   Integrations (phased): QuickBooks, Xero, HubSpot,         │
│   Klaviyo, Microsoft 365, GA4, GTM, Meta Ads, Google Ads    │
└─────────────────────────────────────────────────────────────┘
```

---

## Why this architecture

Three Shopify-shaped constraints drive the design:

### 1. POS cannot programmatically insert a payment line

Shopify's POS UI Extension API lets us add tiles and modals, read the cart, mutate cart attributes/notes/line items, and prompt the user. It **cannot** call "complete this cart with a payment of $X from program Y" directly.

**Solution:** use **Shopify Custom Payment Methods** (configured per POS location). Create one per program:

- `Funding — ADP`
- `Funding — ODSP`
- `Funding — Ontario Works`

The extension prepares the cart and tells the staff member which payment method to tap and for how much. Shopify records the funding $ as a real payment against the order. Receivables reconciliation now works out of the box, by payment method, in Shopify's own reports — and the admin dashboard enriches it.

### 2. Funding % is not one number

ADP is 75% — **but only on approved equipment categories**, with caps per device. ODSP and Ontario Works are 100% up to an approved amount. Private insurance top-ups will come later. If we hardcode "ADP = 75%" we will have to ship code every time a rule changes.

**Solution:** a **Funding Rules Engine** (see [`04-funding-rules-engine.md`](04-funding-rules-engine.md)). Admin-editable rules scoped by `program × product_tag × product_type × caps × effective_date`. The POS extension queries the engine via our admin app API at calculation time.

### 3. Receivables data must survive refunds, edits, and audits

Order metafields alone aren't enough — we need our own write-ahead store, status lifecycle, and audit log. Hence the Prisma/Postgres layer.

---

## Technology stack

| Layer | Choice | Why |
|---|---|---|
| Admin app framework | **Remix** (via `@shopify/app-template-remix`) | Shopify's current recommended template; Polaris + App Bridge + session tokens wired in |
| UI library | **Shopify Polaris** | Native Admin look, accessibility built in |
| POS extension | **POS UI Extension (React, TypeScript)** | Only supported way to extend POS iPad UI |
| Database | **PostgreSQL** (Neon or Vercel Postgres) | Transactional + good for reporting queries |
| ORM | **Prisma** | Clean migrations, matches Shopify template |
| Hosting | **Vercel** | Terry's standard stack; serverless-friendly for Shopify webhooks |
| Language | **TypeScript** everywhere | |
| Automation | **Shopify Flow** | Order tagging, reminders, no-code for staff-visible automation |
| Storefront | **Horizon** theme (Shopify) | Modern OS 2.0 base, Terry's standard |

---

## Data flow — a funded sale, end to end

1. Customer at checkout; cart total = $1,000.
2. Staff taps **Funding** tile → extension opens modal.
3. Staff picks **ADP**, enters approval # and client #.
4. Modal calls admin app API → Rules Engine returns `funding_amount = $750` (75% of eligible lines).
5. Modal writes to cart:
   - cart attribute `funding_program = ADP`
   - cart attribute `funding_amount = 750.00`
   - cart attribute `approval_number = …`
   - cart attribute `client_number = …`
   - cart attribute `notes = …`
   - cart attribute `created_by = <staff id>`
6. Modal displays: *"Collect $250 from customer. Record $750 as 'Funding — ADP' custom payment."*
7. Staff taps Custom Payment Method → **Funding — ADP** → enters $750 → confirm.
8. Staff takes the $250 via debit/credit/cash.
9. Order is finalized in Shopify with:
   - A line in `transactions` for $750 under gateway = `Funding — ADP`
   - A line for $250 under the real tender
   - Cart attributes copied to `order.note_attributes` + mirrored to order metafields under namespace `funding`
10. Shopify webhook `orders/paid` fires → admin app upserts a `FundingSubmission` row with status = `pending`.
11. Finance team moves it through the lifecycle: `pending → submitted → approved → collected` (or `rejected / written_off`).

---

## Order storage schema (on the Shopify side)

**Order metafields** (namespace: `funding`):

| Key | Type | Example |
|---|---|---|
| `program` | single_line_text | `ADP` |
| `percentage` | number_decimal | `75.00` |
| `amount` | money | `750.00 CAD` |
| `approval_number` | single_line_text | `ADP-2026-99412` |
| `client_number` | single_line_text | `C-00412` |
| `case_worker` | single_line_text | optional |
| `notes` | multi_line_text | optional |
| `created_by` | single_line_text | staff id |
| `location_id` | single_line_text | POS location |
| `pos_terminal` | single_line_text | device id |

**Order attributes** (`note_attributes`): same set, mirrored for human visibility in the admin order view and in exported CSVs.

---

## Repo layout (target)

```
ntsleep/
├── README.md
├── docs/                          # this directory
├── prisma/
│   └── schema.prisma
├── app/                           # Remix embedded admin app
│   ├── routes/
│   │   ├── app._index.tsx         # dashboard home
│   │   ├── app.receivables.tsx    # list + filters
│   │   ├── app.rules.tsx          # Funding Rules Engine UI
│   │   ├── app.reports.tsx        # exports
│   │   ├── app.audit.tsx          # audit log
│   │   └── api.funding.calc.tsx   # POS extension → rules engine
│   ├── lib/
│   │   ├── rules-engine.ts
│   │   ├── shopify.server.ts
│   │   └── db.server.ts
│   └── webhooks/
│       ├── orders.paid.ts
│       ├── orders.updated.ts
│       └── refunds.create.ts
├── extensions/
│   └── pos-funding/               # POS UI extension
│       ├── shopify.extension.toml
│       └── src/
│           ├── Tile.tsx
│           └── Modal.tsx
├── shopify.app.toml
├── package.json
└── .env.example
```

---

## Related docs

- [`02-pos-extension.md`](02-pos-extension.md) — POS UI extension design + Shopify constraints
- [`03-admin-dashboard.md`](03-admin-dashboard.md) — Receivables dashboard + reporting
- [`04-funding-rules-engine.md`](04-funding-rules-engine.md) — Rules engine design
- [`05-storefront-and-seo.md`](05-storefront-and-seo.md) — Theme + schema.org + local SEO
- [`06-security-pipeda-integrations.md`](06-security-pipeda-integrations.md) — PIPEDA, roles, integrations
- [`07-phases-and-estimate.md`](07-phases-and-estimate.md) — Phased roadmap + hours + $
