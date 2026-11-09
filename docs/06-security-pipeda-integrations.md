# 06 — Security, PIPEDA, and Integrations

## PIPEDA — what applies

NTSleep operates in Ontario and handles personal information connected to a client's health funding. **PIPEDA** (federal) and **PHIPA** (Ontario health, applicable where NTSleep is acting as an agent of a health information custodian) govern this data. The project treats PHIPA as the stricter default.

## What we do and don't store

**We store:**
- Customer name + billing address + phone + email (standard Shopify customer record).
- Funding metadata: program, approval #, client #, caseworker, notes, funding amount.
- Order line items (equipment purchased).
- Audit log of every access and status change.

**We do not store:**
- Diagnoses, sleep study results, AHI values, or any clinical data.
- Prescriber names (beyond what the merchant chooses to attach as an order file).
- Health card numbers.
- Caseworker contact beyond name.

A diagnosis-free architecture is the simplest way to stay on the right side of PHIPA while still solving the funding problem.

## Where personal data lives

| Data | Where | Retention |
|---|---|---|
| Customer identity + order | Shopify (merchant of record) | Per Shopify + merchant policy |
| Funding submission + status | Our Postgres (Vercel/Neon, Toronto region if available, else Montreal) | 7 years (CRA retention standard) |
| Audit log | Our Postgres, append-only | 7 years |
| Backups | Managed by DB provider, encrypted at rest | 30 days PITR |

Postgres region = **Canada** (Neon ca-central or Vercel Postgres Toronto). Non-negotiable.

## Access control

- **App-level:** session tokens from Shopify Admin or POS only; every API call verifies the token + shop domain.
- **Role-level:** Finance / Store Manager / Read-only (see `03-admin-dashboard.md`).
- **DB-level:** separate credentials for app (RW), backups (RO), and reporting read-replica (RO).
- **No shared service accounts** between environments. Staging ≠ prod secrets.

## Encryption

- In transit: TLS 1.3 everywhere, HSTS on the storefront + admin.
- At rest: Postgres native encryption + separate column-level encryption for `approval_number` and `client_number` using envelope encryption (AWS KMS or Vercel equivalent).
- Secrets: Vercel env vars for runtime; never in the repo.

## Logging

- Every admin write (status change, rule edit, submission edit) goes to `AuditLog` with actor, before/after, IP, UA.
- Every API call is logged (metadata only — never log `approval_number`, `client_number`, or request bodies with PII).
- Logs retained 90 days online, archived to encrypted cold storage for 7 years.

## Breach response

- DPIA template in `docs/dpia/` (to add in Phase 1).
- Breach notification path: IPC of Ontario within 72h for PHIPA, affected individuals without unreasonable delay.
- Incident runbook owned by Hopatoo on-call.

## Right to access + erasure

- Patients can email NTSleep privacy@ to request their record.
- Admin app has a `Patient Record Export` button on the customer view (one click → zipped JSON + PDF).
- Erasure follows Shopify's customer erasure webhook plus our own `FundingSubmission` soft-delete with a 30-day hard-delete worker.

---

## Integrations — roadmap

Grouped by phase. All integrations use the embedded app's job queue + webhooks, never POS.

### Phase 4 (post-launch) — highest ROI first

1. **QuickBooks Online** — nightly export of funded orders + custom payment transactions as journal entries per program. Reconciles against the receivables dashboard. **Priority 1.**
2. **Klaviyo** — abandoned-cart, post-purchase CPAP supply reorder flows (90-day mask replacement, 30-day filter). PIPEDA-compliant consent at checkout.
3. **Google Analytics 4 + GTM** — ecommerce events, scoped to non-PII (no `approval_number` in dataLayer, ever).

### Phase 5 (after QBO proven)

4. **HubSpot** — CRM for consultation bookings and B2B institutional sales (hospital accounts).
5. **Microsoft 365** — Outlook send-on-behalf for claim submission emails; SharePoint archive of approval PDFs.
6. **Xero** — alternate accounting adapter, same interface as QBO (NTSleep is on QBO today; Xero is for prospects).

### Phase 6 (growth)

7. **Meta Ads** — Conversion API, server-side via webhooks (no browser pixel for funded orders to avoid leaking funded-status to Meta).
8. **Google Ads** — enhanced conversions, server-side.
9. **Microsoft Clarity** — mask all form fields; off for logged-in customer account pages by default.

## Integration pattern

All integrations share a `Connector` interface:

```ts
interface Connector {
  id: 'qbo' | 'xero' | 'klaviyo' | 'hubspot' | 'ga4' | 'm365' | 'meta' | 'googleads';
  on(event: AppEvent): Promise<void>;
  backfill(range: { from: Date; to: Date }): AsyncIterable<SyncResult>;
  health(): Promise<ConnectorHealth>;
}
```

Events produced by the app:

- `funding.submission.created`
- `funding.submission.status_changed`
- `funding.submission.collected`
- `order.funded` (any order with funding attributes)
- `order.refunded.funded` (refund affecting a funded order)
- `rule.updated`

Each connector subscribes only to the events it cares about. New integrations are just a new `Connector` implementation.
