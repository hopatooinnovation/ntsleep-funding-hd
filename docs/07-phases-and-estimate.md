# 07 — Phased Roadmap + Estimate

Each phase is **independently valuable and demoable**. Each has a backup + revert step, so we can stop the engagement at the end of any phase without leaving NTSleep worse off.

## Assumptions

- Hopatoo rate: **CAD $150/hr** blended (senior dev + Shopify architect).
- One dev full-time + part-time architect + part-time Terry on account.
- NTSleep provides: current `.myshopify.com` store access (Collaborator), POS iPad for dev, sample ADP/ODSP/OW approvals, QBO sandbox, floor-staff hour for UAT.
- Dev store `cpap-corner-dev.myshopify.com` created by NTSleep in week 1.

---

## Phase 1 — Foundations (2 weeks, ~80 hrs, **~$12,000**)

**Goal:** POS funding workflow works end-to-end on a dev store. No pretty UI yet, no dashboard.

Deliverables:

- Remix Shopify app scaffolded, deployed to Vercel staging.
- Postgres (Canadian region) provisioned, Prisma migrated.
- POS UI Extension: tile + 3-screen modal. Calc via **hardcoded** program rules this phase (75 / 100 / 100).
- Custom Payment Methods documented + installer script.
- Webhook `orders/paid` upserts `FundingSubmission`.
- GitHub repo + CI (lint, typecheck, tests, Prisma migrate-check).
- Dev staff training doc v0.

**Backup/revert:** nothing is live. Revert = uninstall app from dev store.

**Exit criteria:** NTSleep managers can walk through a funded sale on the dev store iPad and see the submission row appear in the admin app's raw list view within 5 seconds.

---

## Phase 2 — Receivables Dashboard (2 weeks, ~80 hrs, **~$12,000**)

**Goal:** Finance team can live in the admin app.

Deliverables:

- Dashboard home with 6 summary cards + needs-attention rail.
- Receivables list with filters, bulk status actions.
- Submission detail view + status lifecycle.
- Audit log view.
- CSV + XLSX exports (5 reports).
- Shopify Flow: 5 triggers configured.
- Role-based access (Finance / Manager / Read-only).

**Backup/revert:** still on dev store. Revert = freeze code to Phase 1 tag.

**Exit criteria:** NTSleep finance can reconcile a day's sales entirely from the admin app, with zero spreadsheet copy-paste.

---

## Phase 3 — Funding Rules Engine (1.5 weeks, ~60 hrs, **~$9,000**)

**Goal:** Finance can change funding rules without a developer.

Deliverables:

- `FundingRule` table + versioning.
- Admin `/app/rules` page: list, edit modal, scope builder, cap inputs, simulator.
- API endpoint `/api/funding/calc` consumed by POS extension.
- POS extension switched from hardcoded to live rules call, with offline fallback cache.
- Seed: 4 rules (ADP machines, ADP masks, ODSP 100%, OW 100%).
- Rule history audit.

**Backup/revert:** feature-flag `RULES_ENGINE_LIVE`. Off = extension uses the Phase 1 hardcoded path. One-env-var revert.

**Exit criteria:** finance edits ADP cap in the UI → next POS sale calculates with the new cap, no deploy.

---

## Phase 4 — Storefront (3 weeks, ~120 hrs, **~$18,000**)

**Goal:** ntsleep.com rebuilt on Horizon with funding-aware content + local SEO.

Deliverables:

- Horizon theme customization in a new repo `ntsleep-theme` (not this one).
- 9 homepage sections built as Horizon blocks.
- 17 pages listed in [`05-storefront-and-seo.md`](05-storefront-and-seo.md).
- Schema.org JSON-LD (MedicalOrganization, Product, Review, FAQ, Breadcrumb, LocalBusiness).
- WCAG AA pass (axe-core clean + manual VoiceOver/NVDA check).
- Core Web Vitals in green on PageSpeed (p75 mobile).
- 301 map from current ntsleep.com URLs (audit required week 1 of this phase).
- Shopify Customer Accounts enabled + `My Funding Submissions` block.

**Backup/revert:** export current live theme BEFORE any publish (`shopify theme pull --live --path=./live-backup-YYYY-MM-DD`). Keep old theme as **copy** (unpublished) for 30 days. Revert = republish the old theme ID — one click.

**Exit criteria:** live site cutover, CWV green, no 404s on the 301 map, UAT by NTSleep marketing lead.

---

## Phase 5 — Integrations + Launch Polish (2 weeks, ~80 hrs, **~$12,000**)

**Goal:** QBO sync live, Klaviyo live, GA4 clean, staff trained, go-live done.

Deliverables:

- QuickBooks Online connector (journal entries per program nightly).
- Klaviyo connector (post-purchase + abandoned cart).
- GA4 + GTM (consent-aware, no PII in dataLayer).
- Staff training (3 live sessions + recorded video + printable PDF).
- Runbook: on-call, incident response, breach notification.
- DPIA document completed and signed.
- 30-day hypercare plan.

**Backup/revert:** each connector is behind a feature flag. Any single connector can be flipped off without affecting the others.

**Exit criteria:** NTSleep closes a day, QBO shows the correct journal entries, finance signs off, Hopatoo hands over.

---

## Total

| Phase | Hours | $ (CAD) |
|---|---|---|
| 1 — Foundations | 80 | 12,000 |
| 2 — Receivables Dashboard | 80 | 12,000 |
| 3 — Funding Rules Engine | 60 | 9,000 |
| 4 — Storefront | 120 | 18,000 |
| 5 — Integrations + Launch | 80 | 12,000 |
| **Total** | **420** | **$63,000** |

Plus:

- **Discovery + architecture lock-down (fixed):** 1 week, $3,000. Covers kickoff, stakeholder interviews, final rule table from NTSleep ops, and architecture sign-off before Phase 1.
- **Hypercare (post-launch, retainer):** $2,500/month for 3 months. Includes bug fixes, rule tweaks, staff Q&A, finance reconciliation support. Optional, recommended.

**Grand total engagement:** **~$66,000 + $7,500 hypercare = $73,500 CAD** over ~10–12 calendar weeks.

---

## What's NOT included

Call out explicitly so expectations are set:

- Product data cleanup (SKU normalization, vendor tagging for Rules Engine scope). Separate SOW if needed.
- Migrating historical funded orders from the current system into the receivables dashboard. Phase 2+ add-on, estimated separately once sample data is seen.
- Private insurance connectors (Manulife, Sun Life, etc.). Rules Engine supports it; an actual API integration is per-insurer + out of scope.
- Clinical content writing / medical review of copy. NTSleep clinical staff.
- Custom reporting beyond the 5 standard reports.

## Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Shopify POS limitation changes under us | Medium | Design uses only documented Custom Payment Methods — stable path. Monitor Shopify dev changelog. |
| ADP program rules change mid-engagement | Low | Rules Engine ships Phase 3 — new rules are an admin task, not a code change. |
| 301 map miss on storefront cutover | Medium (SEO) | Full URL audit in Phase 4 week 1; test in staging with Screaming Frog before cutover. |
| Staff adoption of 2-tap flow | Medium | UAT week in Phase 1 with real staff; training + one-pager + in-POS help text. |
| PIPEDA audit later | Low-Medium | DPIA + data-mapping in Phase 5; Canadian region DB from day 1. |
