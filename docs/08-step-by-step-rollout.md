# 08 — Step-by-Step Rollout Plan

From current state (Vercel live, v10 released, dev preview working) through NTSleep production go-live.

Each step has: **owner**, **time estimate**, **dependencies**, **completion criteria**.

---

## 🟢 Phase 0 — Close the gap before SOW sign-off (this week)

### Step 0.1 — Send Zubin the intake Excel
- **Owner:** Terry
- **Time:** 15 min to compose email, async for Zubin to fill
- **Dependencies:** none
- **Deliverable:** `~/Projects/ntsleep/client-intake/NTSleep_Client_Intake_Checklist.xlsx` sent via email or OneDrive share
- **Done when:** Zubin has the file + has committed to a return date

### Step 0.2 — File Shopify Partner Support ticket
- **Owner:** Terry
- **Time:** 10 min to submit, 1-2 day turnaround from Shopify
- **Dependencies:** none
- **Template:** see §A at the end of this doc
- **Done when:** ticket ID received, response pending

### Step 0.3 — Update seed rules to NTSleep's actual amounts
- **Owner:** Hopatoo (me, when Terry says go)
- **Time:** 45 min
- **Dependencies:** Zubin's funding schedule confirmed (we have it from his feedback)
- **Changes:**
  - `prisma/seed.cjs` → replace % rules with flat-amount rules
  - ADP CPAP $415.50 / ODSP CPAP $554 / OW CPAP $554 / govt cap $554
  - ADP BiPAP $712.50 / ODSP BiPAP $950 / OW BiPAP $950 / govt cap $950
  - Insurance + Other as manual-entry rules (no flat amount)
- **Done when:** `npx prisma db seed` runs successfully and the new rules are visible in Prisma Studio

### Step 0.4 — Redesign Modal per Zubin's 4-category diagram
- **Owner:** Hopatoo
- **Time:** 3-4 hours (two-stage build)
  - Stage A (1 hour): 4-category selector + government flat amounts + single-source apply
  - Stage B (2-3 hours): stackable funding + manual entry + government cap enforcement
- **Dependencies:** step 0.3 (new rules), Zubin's 3 open clarifications (gov cap scope, stacking allowed, mixed-device-type cap)
- **Changes:**
  - Modal screen 1: 4 category buttons (ADP, ADP BiPAP, Insurance, Other)
  - Screen 2: sub-source picker with pre-filled amounts (gov) or input fields (manual)
  - Screen 3: review with stacking summary + cap warnings
  - Device type detection removed (per Zubin: clinician picks category manually)
- **Done when:** modal flow matches Zubin's diagram exactly

### Step 0.5 — Use dev preview for any demos until Partner Support resolves
- **Owner:** Terry
- **Time:** ongoing
- **How:** `shopify app dev` running → press `p` → scan QR with POS → App persistence ON
- **Caveat:** requires Mac on, acceptable for demo cadence (not NTSleep daily use)

---

## 🟡 Phase 1 — Infrastructure for production (weeks 1-2, post-SOW)

### Step 1.1 — SOW signed by Zubin
- **Owner:** Terry
- **Time:** depends on NTSleep procurement
- **Dependencies:** intake Excel returned, questions clarified
- **Done when:** signed PDF filed

### Step 1.2 — NTSleep provides production Shopify Collaborator access
- **Owner:** NTSleep
- **Time:** 2 min for them, hours-days to actually do
- **Target:** `ntsleep.myshopify.com` (confirm exact domain in intake 1.3)
- **Access:** Collaborator with POS + Apps + Themes + Orders permissions
- **Done when:** Terry can log into Shopify Admin on NTSleep's production store

### Step 1.3 — Verify POS Pro + Advanced plan on production store
- **Owner:** Terry (after 1.2)
- **Time:** 5 min
- **Checks:**
  - Settings → Plan → confirms "Advanced"
  - Settings → Plan → POS Pro line item visible for each location
- **Done when:** both confirmed, screenshot saved

### Step 1.4 — Add production store to Custom distribution
- **Owner:** Terry
- **Time:** 2 min
- **Where:** `https://dev.shopify.com/dashboard/129340160/apps/445373546497/distribution`
- **Action:** add `ntsleep.myshopify.com` as an allowed store under Custom distribution
- **Done when:** install link exists for the production store

### Step 1.5 — Install app on production store
- **Owner:** Terry
- **Time:** 2 min
- **Prerequisite:** Partner Support confirms POS extension will surface on production (or we proceed anyway at that point — prod stores are typically less gated than dev)
- **Action:** open Custom distribution install link → Install → OAuth consent → scope approval
- **Done when:** app visible in production store Apps list, scopes = 13

### Step 1.6 — Provision Canadian-region Postgres for production
- **Owner:** Hopatoo (Terry decides account ownership)
- **Time:** 20 min
- **Options:**
  - **A)** Supabase upgrade to Pro ($25/mo) + migrate to Canadian region (requires new project, data copy)
  - **B)** New Neon project in `ca-central-1` (free tier works; data copy from current dev Supabase)
  - **C)** Supabase Montreal region if available on Pro tier
- **Recommendation:** B (Neon ca-central, free tier, PIPEDA-clean from day one)
- **Done when:** new DB live, Prisma migration applied, seed run against it

### Step 1.7 — Create production Vercel project
- **Owner:** Hopatoo
- **Time:** 15 min
- **Action:** `vercel` new project `ntsleep-funding-platform-prod`, point at Canadian Postgres from 1.6, set production env vars
- **Done when:** `https://ntsleep-funding-platform-prod.vercel.app` responds HTTP 200, env vars verified

### Step 1.8 — Update `shopify.app.toml` to point at production Vercel
- **Owner:** Hopatoo
- **Time:** 5 min
- **Action:** switch `application_url` to the prod Vercel URL, deploy + release new version
- **Done when:** production store install uses the prod Vercel URL

### Step 1.9 — Configure 6 Custom Payment Methods on production store
- **Owner:** Terry (in Shopify Admin)
- **Time:** 5 min
- **Location:** Admin → Settings → Payments → Shopify POS → Manage → Custom payment methods
- **Add:**
  - Funding — ADP
  - Funding — ODSP
  - Funding — Ontario Works
  - Funding — Green Shield
  - Funding — Other Insurance
  - Funding — Other
- **Done when:** all 6 visible on POS payment screen

### Step 1.10 — Invite NTSleep staff with correct POS permissions
- **Owner:** Terry (with staff list from NTSleep)
- **Time:** 10 min per batch of users
- **Permissions per user:**
  - Point of Sale → Use Point of Sale
  - Point of Sale → Modify Point of Sale layout
  - Point of Sale → Process payments
- **Done when:** staff can log into POS and see the Funding tile in Add Tile → App

---

## 🟠 Phase 2 — Receivables Dashboard (weeks 2-4)

### Step 2.1 — Write `orders/paid` webhook handler
- **Owner:** Hopatoo
- **Time:** 2 hours
- **Function:** when an order is paid, read `note_attributes` for funding fields and upsert a `FundingSubmission` row
- **File:** `app/routes/webhooks.orders.paid.tsx`
- **Register:** in `shopify.server.ts` webhooks config
- **Done when:** completing a funded sale in POS creates a Supabase row within 5 seconds

### Step 2.2 — Build Receivables Dashboard home page
- **Owner:** Hopatoo
- **Time:** 6 hours
- **File:** `app/routes/app._index.tsx` (replaces template splash)
- **Features:** 6 summary cards (totals per program + Collected This Month + Aged 60+), Needs-attention rail
- **Done when:** finance can see at-a-glance receivable status

### Step 2.3 — Build Receivables list page
- **Owner:** Hopatoo
- **Time:** 10 hours
- **File:** `app/routes/app.receivables.tsx`
- **Features:** filterable table, bulk status actions, aging buckets, deep-link to Shopify order
- **Done when:** finance can filter + mark submissions through status lifecycle

### Step 2.4 — Build Submission detail page + status lifecycle
- **Owner:** Hopatoo
- **Time:** 4 hours
- **File:** `app/routes/app.receivables.$id.tsx`
- **Features:** status timeline, inline edit funding fields, manual status transitions with reason capture
- **Done when:** finance can move a submission through: pending → submitted → approved → collected

### Step 2.5 — Build 5 standard reports with CSV + XLSX export
- **Owner:** Hopatoo
- **Time:** 6 hours
- **File:** `app/routes/app.reports.tsx`
- **Reports:** Funding by Program, Funding by Date, Outstanding Receivables, Government Program Claims (portal-ready), Audit Log
- **Done when:** each report generates in <10 sec and downloads cleanly

### Step 2.6 — Build Audit log viewer
- **Owner:** Hopatoo
- **Time:** 3 hours
- **File:** `app/routes/app.audit.tsx`
- **Features:** filterable by actor, date range, entity type; immutable append-only backing store
- **Done when:** every status change + manual edit is visible with actor + before/after

### Step 2.7 — Configure 5 Shopify Flow triggers
- **Owner:** Hopatoo
- **Time:** 2 hours
- **Triggers:**
  - Order paid + funding_program present → tag `funded`
  - Order paid + funding_program present + no matching custom payment → tag + notify manager
  - Submission submitted + 30d no change → email finance
  - Submission approved + 45d no collection → email finance
  - Order refunded + funded → open admin detail page for recompute
- **Done when:** all 5 triggers active in production Shopify Flow

### Step 2.8 — Role-based access (Finance / Manager / Read-only)
- **Owner:** Hopatoo
- **Time:** 4 hours
- **Changes:** `StaffUser.role` enforced on every admin app route, Manager scoped to their location IDs
- **Done when:** a Manager cannot see submissions from other locations

---

## 🔵 Phase 3 — Rules Engine admin UI (weeks 4-6)

### Step 3.1 — Build `/app/rules` editor page
- **Owner:** Hopatoo
- **Time:** 6 hours
- **Features:** list all active rules, filter by program, add/edit/deactivate
- **Done when:** finance can edit a rule without a developer

### Step 3.2 — Build scope builder UI
- **Owner:** Hopatoo
- **Time:** 4 hours
- **Features:** multi-select for product types, tag includes, tag excludes, vendors, SKU prefixes, collection IDs
- **Done when:** scope can be built visually without JSON editing

### Step 3.3 — Bundle rule support (add to engine + admin)
- **Owner:** Hopatoo
- **Time:** 8 hours (adds ~1 week to Phase 3 — raises Phase 3 to $15k)
- **Schema:** `FundingRule.calcKind` += `BUNDLE_FLAT`, `BUNDLE_PERCENTAGE`; `scope.bundle` field
- **Engine:** pre-pass detects bundle matches before per-line calc
- **Admin:** bundle component editor (product_type + min_qty per component)
- **Done when:** a 3-component bundle rule returns a flat amount when all components present

### Step 3.4 — Rule versioning
- **Owner:** Hopatoo
- **Time:** 3 hours
- **Behavior:** editing a rule creates a new `version` row; prior versions stay for audit
- **Done when:** finance can answer "what rule applied on March 3?" with one query

### Step 3.5 — Rules simulator
- **Owner:** Hopatoo
- **Time:** 4 hours
- **Features:** paste sample cart JSON → see what engine would return → compare before/after rule change
- **Done when:** finance can test a rule change in isolation before activating it

### Step 3.6 — Switch POS extension from local to server rules
- **Owner:** Hopatoo
- **Time:** 2 hours
- **Changes:** Modal `goConfirm` fetches `/api/funding/calc` via Shopify App Proxy (stable URL)
- **App Proxy config:** `[app_proxy]` in `shopify.app.toml`
- **Done when:** flipping a rule in admin changes the next POS calc without redeploying the extension

---

## 🟣 Phase 4 — Storefront rebuild (weeks 6-9)

### Step 4.1 — Separate theme repo + Horizon base
- **Owner:** Hopatoo
- **Time:** 2 hours
- **Repo:** `ntsleep-theme` (new) — NOT in the same repo as the app
- **Done when:** repo pushed, Horizon base theme installed on a staging theme slot

### Step 4.2 — 301 map from current ntsleep.com URLs
- **Owner:** Hopatoo (audit) + Terry (approval)
- **Time:** 4 hours audit + 2 hours mapping
- **Tool:** Screaming Frog, exports URL list
- **Done when:** every live URL has a documented destination (preserve or redirect)

### Step 4.3 — Build 9 homepage sections as Horizon blocks
- **Owner:** Hopatoo
- **Time:** 16 hours
- **Sections:** Hero, Trust indicators, Funding programs, Coverage callout, Featured products, Testimonials, Locations, Consultation CTA, FAQ
- **Done when:** homepage renders complete at theme preview URL

### Step 4.4 — Build 17 pages per `docs/05-storefront-and-seo.md`
- **Owner:** Hopatoo
- **Time:** 20 hours
- **Includes:** Home, 3 Shop collections, Funding hub + 3 guides, About, Contact, Book Consultation, FAQ, Support, Returns, Privacy (PIPEDA), Terms
- **Done when:** all 17 pages render with correct content + schema.org

### Step 4.5 — Schema.org JSON-LD + local SEO
- **Owner:** Hopatoo
- **Time:** 6 hours
- **Types:** MedicalOrganization, Product, Review, FAQ, Breadcrumb, LocalBusiness per location
- **Keywords:** CPAP Ontario, ADP CPAP Funding, etc. (see `docs/05`)
- **Done when:** Rich Results Test passes for every page type

### Step 4.6 — WCAG AA + CWV validation
- **Owner:** Hopatoo
- **Time:** 4 hours
- **Tools:** axe-core (A11y), Lighthouse (CWV), manual VoiceOver + NVDA
- **Targets:** LCP < 2.0s, INP < 150ms, CLS < 0.05, axe-core zero violations
- **Done when:** all metrics green in production

### Step 4.7 — Customer Accounts + "My Funding Submissions" block
- **Owner:** Hopatoo
- **Time:** 6 hours
- **Feature:** passwordless customer accounts + app block showing patient's own funding submissions
- **Done when:** patient logs in → sees list of their orders + funding status

### Step 4.8 — Theme cutover
- **Owner:** Hopatoo (execution) + Terry (go/no-go)
- **Time:** 2 hours + 24h observation
- **Protocol:** per the `always-plan-revert` rule — pull live theme backup first, publish new theme, monitor for 24h, rollback option documented
- **Done when:** live site on new theme, no 404 spikes, no CWV regressions

---

## 🟤 Phase 5 — Integrations + launch (weeks 9-12)

### Step 5.1 — QuickBooks Online connector
- **Owner:** Hopatoo
- **Time:** 16 hours
- **Function:** nightly job exports journal entries per funding program to QBO
- **Config:** chart of accounts mapping (1210-ADP Receivable, 1211-ODSP, 1212-OW)
- **Done when:** QBO shows yesterday's funded sales as correctly-classified journal entries every morning

### Step 5.2 — Klaviyo connector
- **Owner:** Hopatoo
- **Time:** 6 hours
- **Function:** post-purchase flows + abandoned cart + 90-day mask reorder reminder
- **Consent:** PIPEDA-compliant checkbox at checkout
- **Done when:** test customer gets expected emails on expected days

### Step 5.3 — GA4 + GTM (server-side)
- **Owner:** Hopatoo
- **Time:** 4 hours
- **Function:** revenue tracking (funding counted as revenue, not discount — big story)
- **No PII in dataLayer** (approval numbers, client numbers excluded)
- **Done when:** GA4 events arriving, revenue matches Shopify reports

### Step 5.4 — DPIA sign-off
- **Owner:** Hopatoo (drafts) + NTSleep Privacy Officer (reviews + signs)
- **Time:** 6 hours drafting + async review
- **File:** `docs/dpia/ntsleep-dpia.md` (new)
- **Done when:** signed PDF filed

### Step 5.5 — UAT with floor staff (1 week)
- **Owner:** NTSleep floor staff (3 people) + Hopatoo observes
- **Time:** 1 week of running scenarios
- **Scenarios:** see `docs/02-pos-extension.md` + the 6-scenario UAT script from Terry's intake
- **Done when:** all scenarios pass without Hopatoo intervention

### Step 5.6 — Three live training sessions
- **Owner:** Hopatoo delivers
- **Time:** 3 × 1-hour sessions (2 for floor staff per location + 1 for finance)
- **Deliverables:** live Zoom + recorded video + printable one-pager cheat sheet
- **Done when:** all staff can describe the funding workflow unprompted

### Step 5.7 — Go-live cutover
- **Owner:** Hopatoo (execution) + Terry + Zubin (go/no-go)
- **Time:** 2 hours execution + 24h observation
- **Checklist:**
  - Rollback plan tested in staging
  - On-call contact list distributed
  - Monitoring dashboards open (Vercel, Supabase, Shopify webhooks)
  - First funded sale timed + verified
- **Done when:** first real funded sale completes + FundingSubmission row visible in dashboard

### Step 5.8 — 30-day hypercare
- **Owner:** Hopatoo
- **Time:** 30 days, ~5 hrs/week
- **Includes:** bug fixes, rule tweaks, finance reconciliation support, incident response
- **Done when:** 30 days pass with no Sev-1 incidents + NTSleep finance confirms month-end reconciliation matches

---

## 📋 Status dashboard template

Terry should track progress with a column per step and these fields:

| # | Step | Owner | Status | Blocked by | Due date | Notes |
|---|---|---|---|---|---|---|
| 0.1 | Send intake Excel to Zubin | Terry | TODO | — | — | |
| 0.2 | File Partner Support ticket | Terry | TODO | — | — | |
| 0.3 | Update seed rules | Hopatoo | TODO | Terry "go" | — | |
| ... | ... | ... | ... | ... | ... | |

Keep as a Google Sheet, Notion board, or the existing intake Excel's Summary tab adapted.

---

## § A — Shopify Partner Support ticket template

> **Subject:** Custom-distribution POS UI extension not appearing in Add Tile → App on dev store
>
> **Body:**
> Hi Shopify Partner Support,
>
> I'm building a POS UI extension (`pos_smart_grid` template) for a custom-distribution app. The extension is released and installed correctly but does not appear in POS Add Tile → App on the dev store.
>
> **App details:**
> - Partner org: 129340160
> - App name: NTSleep Funding Platform
> - Client ID: 16771367d66943c9b056d261eda588ad
> - Distribution: Custom (Single Merchant)
> - Installed store: cpap-corner-dev.myshopify.com
> - Latest released version: ntsleep-funding-platform-10
> - Extension handle: pos-funding
> - Extension targets: `pos.home.tile.render`, `pos.home.modal.render`
> - API version: 2026-10
>
> **Server-side state confirmed via Admin GraphQL:**
> - `currentAppInstallation.accessScopes` returns all 13 expected scopes
> - `currentAppInstallation.app.failedRequirements` is empty
> - Store is on Advanced plan with POS Pro
> - Products published to Point of Sale channel
>
> **Symptom:**
> - Dev console preview works (QR scan → tile appears)
> - POS Add Tile → App → NTSleep Funding Platform does NOT appear in the App category
> - "Add app" screen shows generic "Manage apps in Shopify admin" empty state
>
> **What I need:**
> - Confirm whether permanent POS distribution for custom-distributed apps on dev stores requires additional registration
> - If yes, activate it for this app/store pair
> - If no, help diagnose why the tile isn't surfacing
>
> Thanks,
> Terry — Hopatoo
