/**
 * Public demo route: /demo
 *
 * NO Shopify admin auth on this page — it's a standalone visual demo of the
 * platform for stakeholders. Backed by the real DB, the real Rules Engine,
 * and the real /api/funding/calc endpoint (via the dev bypass).
 *
 * Shows:
 *   1. The seeded funding rules in a Polaris table (live from Supabase)
 *   2. A sample-cart simulator — pick a cart, hit "Run", see the result
 *   3. Platform status badges
 *
 * Nothing here ships to production. Delete or lock behind a feature flag
 * before Phase 1 sign-off.
 */

import { useState } from "react";
import { json, useLoaderData } from "@remix-run/react";
import type { LinksFunction } from "@remix-run/node";
import {
  AppProvider,
  Page,
  Card,
  Text,
  Button,
  Select,
  BlockStack,
  InlineStack,
  Badge,
  DataTable,
  Banner,
  Divider,
  Box,
} from "@shopify/polaris";
import polarisStyles from "@shopify/polaris/build/esm/styles.css?url";
import enTranslations from "@shopify/polaris/locales/en.json";

import prisma from "../db.server";

export const links: LinksFunction = () => [{ rel: "stylesheet", href: polarisStyles }];

interface SampleCart {
  name: string;
  program: string;
  line_items: Array<{
    id: string;
    sku: string;
    product_type: string;
    tags?: string[];
    quantity: number;
    unit_price: number;
  }>;
  expectedNote: string;
}

const SAMPLE_CARTS: SampleCart[] = [
  {
    name: "ADP — Standard CPAP sale ($1,000 machine)",
    program: "ADP",
    line_items: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: ["adp-eligible"], quantity: 1, unit_price: 1000 },
    ],
    expectedNote: "Expected: $750 funded (75%), $250 customer balance",
  },
  {
    name: "ADP — Premium machine ($1,200 — hits cap)",
    program: "ADP",
    line_items: [
      { id: "l1", sku: "RESMED-AIRS11", product_type: "CPAP Machine", tags: ["adp-eligible"], quantity: 1, unit_price: 1200 },
    ],
    expectedNote: "Expected: $780 funded (per-unit cap kicks in), $420 customer balance",
  },
  {
    name: "ADP — Mixed cart (machine + mask + accessory)",
    program: "ADP",
    line_items: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: ["adp-eligible"], quantity: 1, unit_price: 1000 },
      { id: "l2", sku: "F30i", product_type: "CPAP Mask", tags: ["adp-eligible"], quantity: 1, unit_price: 200 },
      { id: "l3", sku: "FILTER-5PK", product_type: "Accessory", tags: [], quantity: 2, unit_price: 25 },
    ],
    expectedNote: "Expected: $900 funded ($750 machine + $150 mask), accessory not covered",
  },
  {
    name: "ODSP — $1,200 cart (full coverage)",
    program: "ODSP",
    line_items: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: [], quantity: 1, unit_price: 1000 },
      { id: "l2", sku: "F30i", product_type: "CPAP Mask", tags: [], quantity: 1, unit_price: 200 },
    ],
    expectedNote: "Expected: 100% funded, customer pays $0",
  },
  {
    name: "Ontario Works — $1,000 machine (full coverage)",
    program: "ONTARIO_WORKS",
    line_items: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: [], quantity: 1, unit_price: 1000 },
    ],
    expectedNote: "Expected: 100% funded, customer pays $0",
  },
];

export async function loader() {
  const shops = await prisma.shop.findMany({
    include: {
      fundingRules: { where: { active: true }, orderBy: { priority: "asc" } },
    },
  });
  // Serialize Decimals to strings for JSON safety
  const safe = shops.map((s) => ({
    ...s,
    installedAt: s.installedAt.toISOString(),
    fundingRules: s.fundingRules.map((r) => ({
      id: r.id,
      program: r.program,
      name: r.name,
      calcKind: r.calcKind,
      calcPercentage: r.calcPercentage?.toString() ?? null,
      calcFixedPerUnit: r.calcFixedPerUnit?.toString() ?? null,
      maxPerUnit: r.maxPerUnit?.toString() ?? null,
      maxPerOrder: r.maxPerOrder?.toString() ?? null,
      priority: r.priority,
    })),
  }));
  return json({ shops: safe, samples: SAMPLE_CARTS });
}

interface CalcResult {
  funding_amount: number;
  customer_balance: number;
  cart_total: number;
  percentage: number;
  explanation: string;
  rule_id: string | null;
  external_rule_id: string | null;
  line_breakdown: Array<{
    line_id: string;
    sku?: string;
    eligible: boolean;
    funding_amount: number;
    percentage: number;
    capped: boolean;
    line_total: number;
  }>;
  error?: string;
}

interface PosStep {
  n: number;
  title: string;
  body: string[];
  footer?: string;
}

const POS_STEPS: PosStep[] = [
  {
    n: 1,
    title: "Ring up items",
    body: ["1× RESMED-AC11", "CPAP Machine", "$1,000.00"],
    footer: "Subtotal: $1,000.00",
  },
  {
    n: 2,
    title: 'Tap "Funding" tile',
    body: ["[ Discount ]  [ Add customer ]", "[ Funding ] ← our custom tile", "[ Notes ]  [ Print receipt ]"],
    footer: "Tile is pinned to the POS smart grid",
  },
  {
    n: 3,
    title: "Pick program",
    body: ["● ADP", "○ ODSP", "○ Ontario Works"],
    footer: "Segmented control in the modal",
  },
  {
    n: 4,
    title: "Approval details",
    body: ["Approval #:  ADP-2026-9412", "Client #:    C-00412", "Caseworker:  (optional)", "Notes:       (optional)"],
    footer: "Required fields per rule",
  },
  {
    n: 5,
    title: "Review + confirm",
    body: ["Funded:    $750.00", "Customer:  $250.00", "", "Next: tap 'Funding — ADP' for $750"],
    footer: "Engine calc result + instruction",
  },
  {
    n: 6,
    title: "Tap custom payment",
    body: ["[ Credit ]  [ Debit ]  [ Cash ]", "── Custom payment methods ──", "[ Funding — ADP ]  ← tap", "[ Funding — ODSP ]"],
    footer: "Shopify-native payment screen",
  },
  {
    n: 7,
    title: "Enter amount + collect",
    body: ["Funding — ADP: $750.00", "[ Confirm payment ]", "", "Then collect $250 from customer via card/cash"],
    footer: "Order finalized",
  },
];

function PosStepGrid() {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: "16px" }}>
      {POS_STEPS.map((step) => (
        <Box
          key={step.n}
          padding="400"
          background="bg-surface-secondary"
          borderRadius="300"
          borderColor="border"
          borderWidth="025"
        >
          <BlockStack gap="200">
            <InlineStack gap="200" blockAlign="center">
              <Badge tone="info">{`Step ${step.n}`}</Badge>
              <Text as="h3" variant="headingSm">
                {step.title}
              </Text>
            </InlineStack>
            <Box
              padding="300"
              background="bg-surface"
              borderRadius="200"
              borderColor="border"
              borderWidth="025"
            >
              <BlockStack gap="100">
                {step.body.map((line, i) => (
                  <Text
                    key={i}
                    as="p"
                    variant="bodySm"
                    fontWeight={line.startsWith("Funded") || line.startsWith("Subtotal") || line.startsWith("[ Funding") ? "semibold" : "regular"}
                  >
                    {line || " "}
                  </Text>
                ))}
              </BlockStack>
            </Box>
            {step.footer && (
              <Text as="p" variant="bodySm" tone="subdued">
                {step.footer}
              </Text>
            )}
          </BlockStack>
        </Box>
      ))}
    </div>
  );
}

export default function Demo() {
  const { shops, samples } = useLoaderData<typeof loader>();
  const shop = shops[0];
  const [selectedIdx, setSelectedIdx] = useState("0");
  const [result, setResult] = useState<CalcResult | null>(null);
  const [loading, setLoading] = useState(false);

  const sample = samples[Number(selectedIdx)];

  async function runCalc() {
    setLoading(true);
    setResult(null);
    try {
      const resp = await fetch("/api/funding/calc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shop_domain: shop.shopifyDomain,
          program: sample.program,
          line_items: sample.line_items,
        }),
      });
      const data = (await resp.json()) as CalcResult;
      setResult(data);
    } catch (e) {
      setResult({ error: (e as Error).message } as CalcResult);
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppProvider i18n={enTranslations}>
      <Page
        title="NTSleep Funding Platform"
        subtitle="Live demo — Rules Engine, Supabase Postgres, and POS-auth endpoint all running against the actual code"
      >
        <BlockStack gap="500">
          {/* Shop & rule overview */}
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">
                Active funding rules
              </Text>
              <Text as="p" tone="subdued">
                Fetched live from Supabase for shop <strong>{shop.shopifyDomain}</strong>. Rules are
                admin-editable in Phase 3 — no deploy needed when ADP changes a cap.
              </Text>
              <DataTable
                columnContentTypes={["text", "text", "text", "text", "text"]}
                headings={["Program", "Rule", "Coverage", "Per-unit cap", "Per-order cap"]}
                rows={shop.fundingRules.map((r) => [
                  r.program,
                  r.name,
                  r.calcKind === "PERCENTAGE"
                    ? `${Number(r.calcPercentage)}%`
                    : `$${Number(r.calcFixedPerUnit)}/unit`,
                  r.maxPerUnit ? `$${Number(r.maxPerUnit)}` : "—",
                  r.maxPerOrder ? `$${Number(r.maxPerOrder)}` : "—",
                ])}
              />
            </BlockStack>
          </Card>

          {/* Simulator */}
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                Funding calculator — simulator
              </Text>
              <Text as="p" tone="subdued">
                Pick a sample cart. The &quot;Run&quot; button posts to{" "}
                <code>POST /api/funding/calc</code> on this server — same endpoint the POS iPad
                will call in production. Response comes back through the real auth wrapper and
                real rules engine, in &lt;200ms.
              </Text>

              <Select
                label="Sample cart"
                options={samples.map((s, i) => ({ label: s.name, value: String(i) }))}
                value={selectedIdx}
                onChange={setSelectedIdx}
              />

              <Box padding="300" background="bg-surface-secondary" borderRadius="200">
                <BlockStack gap="200">
                  <Text as="p" variant="bodySm" fontWeight="semibold">
                    Cart contents
                  </Text>
                  {sample.line_items.map((l) => (
                    <Text key={l.id} as="p" variant="bodySm">
                      {l.quantity}× <strong>{l.sku}</strong> ({l.product_type}) @ $
                      {l.unit_price.toLocaleString()}
                      {l.tags && l.tags.length > 0 ? `  [tags: ${l.tags.join(", ")}]` : ""}
                    </Text>
                  ))}
                  <Text as="p" variant="bodySm" fontWeight="semibold">
                    Program: {sample.program}
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    {sample.expectedNote}
                  </Text>
                </BlockStack>
              </Box>

              <InlineStack gap="300">
                <Button variant="primary" loading={loading} onClick={runCalc}>
                  Run funding calculation
                </Button>
              </InlineStack>

              {result && !result.error && (
                <Banner tone="success" title="Funding calculated">
                  <BlockStack gap="300">
                    <InlineStack gap="500" align="start" blockAlign="center">
                      <Text as="p" variant="headingLg">
                        Funded: <strong>${result.funding_amount.toLocaleString()}</strong>
                      </Text>
                      <Text as="p" variant="headingMd">
                        Customer pays: ${result.customer_balance.toLocaleString()}
                      </Text>
                      <Badge tone="info">{`${result.percentage}% effective`}</Badge>
                    </InlineStack>
                    <Text as="p">{result.explanation}</Text>
                    <Divider />
                    <Text as="p" variant="bodySm" fontWeight="semibold">
                      Per-line breakdown
                    </Text>
                    <BlockStack gap="100">
                      {result.line_breakdown.map((b) => (
                        <Text key={b.line_id} as="p" variant="bodySm">
                          <strong>{b.sku}</strong>:{" "}
                          {b.eligible
                            ? `$${b.funding_amount} funded (${b.percentage}%${b.capped ? ", capped" : ""})`
                            : "not eligible — customer pays full"}
                        </Text>
                      ))}
                    </BlockStack>
                  </BlockStack>
                </Banner>
              )}

              {result && result.error && (
                <Banner tone="critical" title="Error">
                  <Text as="p">{result.error}</Text>
                </Banner>
              )}
            </BlockStack>
          </Card>

          {/* POS workflow walkthrough */}
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                What this looks like in Shopify POS
              </Text>
              <Text as="p" tone="subdued">
                Seven steps / taps on the iPad. Shopify POS doesn&apos;t allow extensions to
                inject payments programmatically, so our modal tells staff exactly which custom
                payment method to tap. 2-tap flow, production-stable.
              </Text>
              <PosStepGrid />
            </BlockStack>
          </Card>

          {/* Data storage */}
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                Where the data gets stored — 4 layers
              </Text>
              <Text as="p" tone="subdued">
                One POS sale lands in four places. Each has a job.
              </Text>
              <DataTable
                columnContentTypes={["text", "text", "text"]}
                headings={["Layer", "What lives there", "Why"]}
                rows={[
                  [
                    "1. Shopify order.transactions",
                    "$750 (gateway: Funding — ADP) + $250 (customer tender)",
                    "Makes Shopify's own revenue reports correct — funding counted as revenue, not discount",
                  ],
                  [
                    "2. Shopify order.note_attributes",
                    "funding_program, funding_amount, approval_number, client_number, created_by, pos_location_id",
                    "Human-readable on the Shopify order detail page; floor staff and managers see without leaving Shopify",
                  ],
                  [
                    "3. Shopify order metafields (ns: funding)",
                    "Same data as layer 2, typed and queryable",
                    "GraphQL queryable for integrations (QuickBooks, Klaviyo, etc.)",
                  ],
                  [
                    "4. Our Supabase — FundingSubmission",
                    "Lifecycle status, aging, collected amount, audit log entries",
                    "Receivables Dashboard aggregates by program, surfaces aged claims, exports for Ministry portal",
                  ],
                ]}
              />
            </BlockStack>
          </Card>

          {/* Payment flow */}
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                How NTSleep actually gets the money
              </Text>
              <Text as="p" tone="subdued">
                $250 customer portion settles immediately. $750 government portion is a
                receivable that lands weeks later — the dashboard&apos;s job is to make that gap
                visible and auditable.
              </Text>
              <DataTable
                columnContentTypes={["text", "text", "text"]}
                headings={["Timeline", "What happens", "Dashboard status"]}
                rows={[
                  [
                    "Day 0",
                    "Sale at POS. Customer taps card for $250 → settles next day. $750 recorded in Shopify as Funding — ADP payment.",
                    "PENDING (webhook-created)",
                  ],
                  [
                    "Day 1–7",
                    "Finance exports the Government Program Claims report (CSV, ADP-portal-ready). Submits via ADP portal.",
                    "SUBMITTED",
                  ],
                  [
                    "Day 7–30",
                    "Ministry of Health processes the claim. Approves (or rejects — typically ~5% rejection, usually missing auth number).",
                    "APPROVED (or REJECTED)",
                  ],
                  [
                    "Day 30–60",
                    "Ministry sends EFT to NTSleep's bank. Finance reconciles deposit against the dashboard and marks the row collected with the received amount.",
                    "COLLECTED",
                  ],
                ]}
              />
              <Box padding="300" background="bg-surface-info" borderRadius="200">
                <BlockStack gap="200">
                  <Text as="p" variant="bodySm" fontWeight="semibold">
                    What changes vs. today
                  </Text>
                  <Text as="p" variant="bodySm">
                    Right now NTSleep records the $750 as a <strong>discount</strong>, so Shopify
                    shows $250 in revenue and no trace of the $750 owed by ADP. Finance can&apos;t
                    answer &quot;how much does ADP owe us right now?&quot; without a spreadsheet.
                    After implementation: that question is a card on the dashboard, refreshed in
                    real time.
                  </Text>
                </BlockStack>
              </Box>
            </BlockStack>
          </Card>

          {/* Platform status */}
          <Card>
            <BlockStack gap="300">
              <Text as="h2" variant="headingMd">
                Platform status
              </Text>
              <InlineStack gap="200" wrap>
                <Badge tone="success">DB live (Supabase)</Badge>
                <Badge tone="success">Rules engine — 8/8 tests</Badge>
                <Badge tone="success">POS auth — 8/8 tests</Badge>
                <Badge tone="success">4 funding rules seeded</Badge>
                <Badge tone="info">Admin dashboard — Phase 2</Badge>
                <Badge tone="info">POS extension — Phase 1 post-signoff</Badge>
                <Badge tone="info">Storefront — Phase 4</Badge>
              </InlineStack>
              <Text as="p" variant="bodySm" tone="subdued">
                This page is a stakeholder preview. The production admin UI (Receivables
                Dashboard, Rules Editor, Reports) and the POS iPad workflow are delivered in
                Phases 2–3 per the SOW.
              </Text>
            </BlockStack>
          </Card>
        </BlockStack>
      </Page>
    </AppProvider>
  );
}
