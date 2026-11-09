# 05 — Storefront + SEO

## Positioning

NTSleep is a **healthcare provider**, not a general ecommerce brand. The site needs to read as: credentialed, Ontario-grounded, funded-coverage-friendly, patient-first. We borrow trust cues from medical supply sites (schema.org MedicalOrganization, visible credentials, consultation CTAs) rather than DTC fashion patterns.

## Theme

- **Base:** Horizon (OS 2.0, Shopify's current flagship).
- **Repo:** separate from this one (`ntsleep-theme`), deployed via Shopify CLI.
- **Rule:** block-first Liquid, compiled-CSS-only classes, no inline Tailwind.

## Pages

| Page | Purpose | Notes |
|---|---|---|
| Home | Hero, trust, programs, featured products, locations | 9 sections, see below |
| Shop — CPAP Machines | Collection template, filters | Boost Product Filter blocks |
| Shop — Masks | Collection template | Fitting guide callout |
| Shop — Accessories | Collection template | |
| Funding Programs (hub) | Overview of ADP / ODSP / OW | CTA to each guide |
| ADP Funding Guide | How ADP works, what's covered, 75%, authorization process | FAQ schema |
| ODSP Funding Guide | How ODSP covers CPAP | |
| Ontario Works Funding Guide | Process, caseworker role | |
| About Us | Story, credentials, team | |
| Contact | Form + locations + phone | |
| Book Consultation | Calendly / native form | |
| FAQ | Site-wide FAQ | FAQ schema |
| Support | Returns, warranty, how-to | |
| Returns | Policy | |
| Privacy | PIPEDA-worded privacy policy | See `06-security-pipeda-integrations.md` |
| Terms | Legal | |

## Homepage sections (Horizon blocks)

1. **Hero** — short promise, dual CTA ("Shop machines" / "Check your funding").
2. **Trust Indicators** — 4 cards: ADP Authorizer, Ontario-based, Clinical staff, Free consultation.
3. **Funding Programs** — 3-card row: ADP, ODSP, Ontario Works, each with a link to its guide.
4. **Insurance & Government Coverage** — a callout bar explaining accepted programs + private insurance support.
5. **Featured Products** — curated: top CPAP machine, top mask, top accessory kit.
6. **Testimonials** — 3 slots, with name + Ontario city + review schema.
7. **Locations** — map + list, each location with hours + "Book consultation" CTA.
8. **Consultation CTA** — full-width, with Book Consultation form.
9. **FAQ** — top 6 questions, FAQ schema.
10. **Footer** — standard, with PIPEDA + accessibility statements linked.

## Accessibility (WCAG AA)

Hard requirements, not stretch goals:

- Color contrast ≥ 4.5:1 for all body text; ≥ 3:1 for large text and UI.
- Keyboard focus visible on every interactive element.
- Form labels real `<label>` elements, not placeholder-as-label.
- `aria-live` on cart drawer + filter result counts.
- Alt text on every product image (enforced via theme linter in CI).
- No autoplaying video with audio.
- Skip link on every page.
- Tested with VoiceOver on iOS, NVDA on Windows, axe-core in CI.

## Core Web Vitals

Targets (p75, mobile, Ontario field data):

- LCP < 2.0s
- INP < 150ms
- CLS < 0.05

Means: hero image preloaded + served as `.avif`, no third-party JS above the fold, lazy-load everything below, defer analytics until `requestIdleCallback`.

## Schema.org

Implement JSON-LD in `theme.liquid`:

- **MedicalOrganization** — site-wide, with name, address (per location), telephone, medicalSpecialty = "Respiratory Therapy".
- **Product** — product template, with brand, offers, aggregateRating (gated — only emit when ≥ 5 reviews).
- **Review** — review template.
- **FAQPage** — on FAQ hub and each funding guide.
- **BreadcrumbList** — collection + product pages.
- **LocalBusiness** — per location page.

## Local SEO

Target cities in page copy + metadata:

- Toronto
- Scarborough
- Mississauga
- Markham
- Richmond Hill

(Extend to the GTA + Hamilton + Ottawa in a Phase 4 content pass.)

Target keywords (primary):

| Keyword | Target page |
|---|---|
| CPAP Ontario | Home + Funding hub |
| ADP CPAP Funding | ADP Guide |
| CPAP Funding Ontario | Funding hub |
| Sleep Apnea Equipment Toronto | Home |
| CPAP Supplies Ontario | Accessories collection |
| CPAP Machine Covered ADP | ADP Guide |
| ODSP CPAP coverage | ODSP Guide |
| Ontario Works CPAP | OW Guide |

Secondary — city-specific landing pages for Toronto, Scarborough, Mississauga, Markham, Richmond Hill (Phase 4).

## Customer accounts

Use **Shopify's new customer accounts** (passwordless, PIPEDA-friendly). Extend the default sections with app blocks rendered by the embedded admin app:

- **My Orders** — standard
- **My Funding Submissions** — program, approval #, status, amount
- **My Documentation** — downloadable prescriptions, warranty cards (merchant-uploaded files)
- **Support Tickets** — Gorgias or native app block (Phase 4)
- **Invoices** — PDFs attached to orders

Patients see only their own data. No diagnosis info ever stored in Shopify.

## Content governance

- No "ambitious" / "ambitious brands" / agency-speak in NTSleep copy either — same bar as Hopatoo content.
- Medical claims must be sourced (link to ADP program page, Ministry of Health, etc.).
- No before/after photos.
- No price comparisons implying a cure.
