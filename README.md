# NTSleep / CPAP Corner — Hospital Division Shopify Platform

Shopify app + POS UI extension + storefront for NTSleep's Ontario funding workflow (ADP / ODSP / Ontario Works). Reframes government funding as a **payment** via Shopify Custom Payment Methods, captures approval metadata, and gives finance a receivables dashboard aged per program.

**Client:** NTSleep / CPAP Corner Hospital Division — ntsleep.com
**Contact:** Zubin Noria
**Agency:** Hopatoo

## Status

- ✅ Architecture, docs, DB schema — complete (see [`docs/`](docs/))
- ✅ Shopify Remix app scaffold in place (from `Shopify/shopify-app-template-remix`)
- ✅ Prisma schema merged (Session + Funding models, Postgres)
- ⏳ POS UI extension — needs `shopify app generate extension` after Partner app registration
- ⏳ Admin app routes — Phase 2 build
- ⏳ Funding Rules Engine — Phase 3 build
- ⏳ Storefront theme — Phase 4, separate `ntsleep-theme` repo

## Docs

Start with [`docs/01-architecture.md`](docs/01-architecture.md) and [`docs/07-phases-and-estimate.md`](docs/07-phases-and-estimate.md). Client-facing proposal lives in Claude Docs.

| Doc | Covers |
|---|---|
| [`01-architecture.md`](docs/01-architecture.md) | System diagram, Shopify constraints, data flow, repo layout |
| [`02-pos-extension.md`](docs/02-pos-extension.md) | POS UI Extension tile + modal, custom payment method workflow |
| [`03-admin-dashboard.md`](docs/03-admin-dashboard.md) | Receivables dashboard, status lifecycle, reports, Flow triggers |
| [`04-funding-rules-engine.md`](docs/04-funding-rules-engine.md) | Rule shape, evaluation algorithm, admin UI, versioning |
| [`05-storefront-and-seo.md`](docs/05-storefront-and-seo.md) | Horizon theme, schema.org, WCAG AA, local SEO, customer accounts |
| [`06-security-pipeda-integrations.md`](docs/06-security-pipeda-integrations.md) | PIPEDA / PHIPA, Canadian-region DB, integrations roadmap |
| [`07-phases-and-estimate.md`](docs/07-phases-and-estimate.md) | 5-phase plan, ~420 hrs, ~$73.5k CAD |

## Repo layout (now that scaffold is in place)

```
ntsleep/
├── README.md                 — this file
├── README.shopify-template.md — original Shopify template README (reference)
├── CLAUDE.md, AGENTS.md      — Shopify template's agent guidance
├── docs/                     — architecture + operations docs (above)
├── prisma/schema.prisma      — Session + Shop + FundingRule + FundingSubmission + …
├── app/                      — Remix app routes (Shopify template defaults)
│   ├── routes/
│   │   ├── app._index.tsx
│   │   ├── app.additional.tsx
│   │   ├── app.tsx
│   │   ├── auth.$.tsx
│   │   ├── auth.login/
│   │   ├── webhooks.app.scopes_update.tsx
│   │   └── webhooks.app.uninstalled.tsx
│   └── shopify.server.ts     — @shopify/shopify-app-remix bootstrap
├── extensions/               — Shopify extensions (empty; POS extension generated via CLI)
├── public/
├── shopify.app.toml          — app config (name, scopes, funding webhooks)
├── shopify.web.toml.liquid
├── package.json
├── tsconfig.json
└── vite.config.ts
```

## Local development

### Prereqs

- Node 20+ (confirmed: Node 24)
- npm (confirmed: 11.x)
- Shopify CLI (`shopify version` — confirmed: 4.9.4; upgrade to 5.x recommended: `npm i -g @shopify/cli@latest`)
- Postgres (Canadian region: Neon ca-central or Vercel Postgres Toronto)

### First-time setup

```bash
cd ~/Projects/ntsleep
npm install

# Create .env with your Postgres URL and Shopify Partner app client_id/secret
cp .env.example .env
# edit .env: DATABASE_URL, SHOPIFY_API_KEY, SHOPIFY_API_SECRET, SCOPES, SHOPIFY_APP_URL

# Generate Prisma client + run migrations
npx prisma generate
npx prisma migrate dev --name init

# Start dev — first run prompts for Partner org + dev store
shopify app dev
```

### Generating the POS UI extension (Phase 1)

```bash
cd ~/Projects/ntsleep
shopify app generate extension --type pos_ui_extension --name pos-funding
```

Then implement the Tile + Modal per [`docs/02-pos-extension.md`](docs/02-pos-extension.md).

### Required Shopify-side setup

Before the POS workflow works end-to-end:

1. In Shopify Admin → Settings → Payments → Shopify POS → Custom payment methods:
   - Create `Funding — ADP`
   - Create `Funding — ODSP`
   - Create `Funding — Ontario Works`
2. Settings → Custom data → Orders: create metafield definitions under namespace `funding` (see [`docs/01-architecture.md`](docs/01-architecture.md#order-storage-schema-on-the-shopify-side)).
3. Settings → Apps → Point of Sale: pin the Funding tile in the POS smart grid.

## Build-start sequence

See [`docs/07-phases-and-estimate.md`](docs/07-phases-and-estimate.md) for the full phased plan. The 10-step kickoff is also in the Claude Doc proposal under *Project Breakdown → Build-start sequence*.

## Rollback safety

- Previous planning-only version lives at `~/Projects/ntsleep-planning-backup-2026-11-08/`. Delete when confident the merged scaffold is correct.
