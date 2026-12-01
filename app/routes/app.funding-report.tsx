/**
 * Funding Sales Report — /app/funding-report
 *
 * Shows every order that had the Funding tile applied, over a selected date
 * range, filterable by funding program (ADP, ODSP, OW, Green Shield, Other).
 * Totals by program, per-order detail, CSV export.
 *
 * Reads cart attributes directly from each order's customAttributes — no
 * metafield dependency, so it works on all historical orders.
 */

import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData, useSearchParams, useNavigation } from "@remix-run/react";
import { useMemo } from "react";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  InlineGrid,
  Box,
  Text,
  Select,
  Button,
  Badge,
  DataTable,
  EmptyState,
  Divider,
  Banner,
  Icon,
} from "@shopify/polaris";
import { ExportIcon } from "@shopify/polaris-icons";

import { authenticate } from "../shopify.server";

// ───────── types ─────────

type FundingSource = {
  categoryLabel: string;
  sourceKey: string;
  sourceLabel: string;
  amount: number;
  isGovt: boolean;
  approvalNumber?: string;
  clientNumber?: string;
  notes?: string;
};

type OrderRow = {
  id: string;
  name: string;
  createdAt: string;
  customer: string;
  products: string;
  gross: number;
  funded: number;
  patient: number;
  programs: string[];
  sources: FundingSource[];
};

type ProgramTotal = {
  program: string;
  orders: number;
  funded: number;
};

// ───────── helpers ─────────

function rangeToDates(range: string): { from: Date; to: Date } {
  const to = new Date();
  const from = new Date();
  switch (range) {
    case "7d":   from.setDate(to.getDate() - 7);  break;
    case "30d":  from.setDate(to.getDate() - 30); break;
    case "90d":  from.setDate(to.getDate() - 90); break;
    case "ytd":  from.setMonth(0); from.setDate(1); from.setHours(0,0,0,0); break;
    case "all":  from.setFullYear(2020); break;
    default:     from.setDate(to.getDate() - 30);
  }
  return { from, to };
}

function parseSources(raw: string | undefined): FundingSource[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

function money(n: number) {
  return new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD" }).format(n);
}

// ───────── loader ─────────

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const range = url.searchParams.get("range") ?? "30d";
  const programFilter = url.searchParams.get("program") ?? "all";

  const { from, to } = rangeToDates(range);
  const fromIso = from.toISOString();
  const toIso = to.toISOString();

  // Query orders in range. We fetch broadly, filter in memory for funding.
  // Shopify's orders query supports created_at: ranges.
  const query = `created_at:>='${fromIso}' AND created_at:<='${toIso}'`;

  const orders: OrderRow[] = [];
  let cursor: string | null = null;
  let pages = 0;
  const MAX_PAGES = 10; // 2500 orders cap for one report view

  while (pages < MAX_PAGES) {
    const resp: any = await admin.graphql(
      `#graphql
      query FundingReport($query: String!, $cursor: String) {
        orders(first: 250, query: $query, after: $cursor, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            name
            createdAt
            displayFinancialStatus
            customer { displayName }
            subtotalPriceSet { shopMoney { amount } }
            totalPriceSet    { shopMoney { amount } }
            lineItems(first: 20) { nodes { title quantity } }
            customAttributes { key value }
          }
        }
      }`,
      { variables: { query, cursor } }
    );
    const { data } = await resp.json();
    const page = data?.orders;
    if (!page) break;

    for (const o of page.nodes) {
      const attrs = Object.fromEntries((o.customAttributes || []).map((a: any) => [a.key, a.value]));
      const pick = (k: string) => attrs[`_${k}`] ?? attrs[k];
      const fundingTotal = Number(pick("funding_total") || 0);
      if (!fundingTotal) continue; // skip orders with no funding applied

      const sources = parseSources(pick("funding_sources_json"));
      const programs = Array.from(new Set(sources.map((s) => s.sourceLabel || s.sourceKey)));
      const gross = Number(o.subtotalPriceSet?.shopMoney?.amount || 0);
      const patient = Math.max(0, gross - fundingTotal);

      orders.push({
        id: o.id,
        name: o.name,
        createdAt: o.createdAt,
        customer: o.customer?.displayName || "—",
        products: (o.lineItems?.nodes || []).map((li: any) => `${li.quantity}× ${li.title}`).join(", "),
        gross,
        funded: fundingTotal,
        patient,
        programs,
        sources,
      });
    }

    if (!page.pageInfo.hasNextPage) break;
    cursor = page.pageInfo.endCursor;
    pages += 1;
  }

  // Apply program filter in memory
  const filtered = programFilter === "all"
    ? orders
    : orders.filter((o) => o.programs.some((p) =>
        p.toLowerCase().includes(programFilter.toLowerCase())
      ));

  // Totals by program
  const byProgram = new Map<string, ProgramTotal>();
  for (const o of filtered) {
    for (const s of o.sources) {
      const key = s.sourceLabel || s.sourceKey;
      const entry = byProgram.get(key) ?? { program: key, orders: 0, funded: 0 };
      entry.funded += Number(s.amount || 0);
      byProgram.set(key, entry);
    }
    for (const p of o.programs) {
      const e = byProgram.get(p);
      if (e) e.orders += 1 / o.programs.length; // split credit for multi-program orders
    }
  }
  const programTotals = Array.from(byProgram.values())
    .map((p) => ({ ...p, orders: Math.round(p.orders * 100) / 100 }))
    .sort((a, b) => b.funded - a.funded);

  // Summary
  const summary = {
    orderCount: filtered.length,
    gross: filtered.reduce((s, o) => s + o.gross, 0),
    funded: filtered.reduce((s, o) => s + o.funded, 0),
    patient: filtered.reduce((s, o) => s + o.patient, 0),
  };

  return json({
    range,
    programFilter,
    fromIso,
    toIso,
    orders: filtered,
    programTotals,
    summary,
    truncated: pages >= MAX_PAGES,
  });
};

// ───────── component ─────────

const RANGE_OPTIONS = [
  { label: "Last 7 days",  value: "7d" },
  { label: "Last 30 days", value: "30d" },
  { label: "Last 90 days", value: "90d" },
  { label: "Year to date", value: "ytd" },
  { label: "All time",     value: "all" },
];

const PROGRAM_OPTIONS = [
  { label: "All programs",      value: "all" },
  { label: "ADP",               value: "ADP" },
  { label: "ADP-BiPAP",         value: "ADP-BiPAP" },
  { label: "ODSP",              value: "ODSP" },
  { label: "OW (Ontario Works)", value: "OW" },
  { label: "Green Shield",      value: "GreenShield" },
  { label: "Other insurer",     value: "OtherInsurer" },
  { label: "Other",             value: "Other" },
];

export default function FundingReport() {
  const data = useLoaderData<typeof loader>();
  const [params, setParams] = useSearchParams();
  const nav = useNavigation();
  const loading = nav.state === "loading";

  function update(key: string, value: string) {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next, { preventScrollReset: true });
  }

  const summaryTiles = [
    { label: "Orders",         value: String(data.summary.orderCount) },
    { label: "Gross sales",    value: money(data.summary.gross) },
    { label: "Funding applied", value: money(data.summary.funded) },
    { label: "Patient paid",   value: money(data.summary.patient) },
  ];

  const programRows = data.programTotals.map((p) => [
    p.program,
    String(Math.round(p.orders * 100) / 100),
    money(p.funded),
  ]);

  const orderRows = data.orders.map((o) => [
    o.name,
    new Date(o.createdAt).toLocaleDateString("en-CA"),
    o.customer,
    o.products.length > 50 ? o.products.slice(0, 50) + "…" : o.products,
    o.programs.join(" + "),
    money(o.gross),
    money(o.funded),
    money(o.patient),
  ]);

  const csvHref = useMemo(() => {
    const header = [
      "Order", "Date", "Customer", "Products",
      "Programs", "Gross", "Funded", "Patient balance",
    ].join(",");
    const lines = data.orders.map((o) => [
      o.name,
      new Date(o.createdAt).toISOString().slice(0, 10),
      `"${o.customer.replace(/"/g, '""')}"`,
      `"${o.products.replace(/"/g, '""')}"`,
      `"${o.programs.join(" + ")}"`,
      o.gross.toFixed(2),
      o.funded.toFixed(2),
      o.patient.toFixed(2),
    ].join(","));
    const csv = [header, ...lines].join("\n");
    return `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
  }, [data.orders]);

  return (
    <Page
      title="Funding Sales Report"
      subtitle={`${new Date(data.fromIso).toLocaleDateString("en-CA")} → ${new Date(data.toIso).toLocaleDateString("en-CA")}`}
      primaryAction={{
        content: "Download CSV",
        icon: ExportIcon,
        disabled: data.orders.length === 0,
        onAction: () => {
          const a = document.createElement("a");
          a.href = csvHref;
          a.download = `funding-report-${data.range}-${Date.now()}.csv`;
          a.click();
        },
      }}
    >
      <BlockStack gap="400">

        {/* Filters */}
        <Card>
          <InlineStack gap="400" align="start" blockAlign="end" wrap={true}>
            <div style={{ minWidth: 180 }}>
              <Select
                label="Date range"
                options={RANGE_OPTIONS}
                value={data.range}
                onChange={(v) => update("range", v)}
                disabled={loading}
              />
            </div>
            <div style={{ minWidth: 220 }}>
              <Select
                label="Program"
                options={PROGRAM_OPTIONS}
                value={data.programFilter}
                onChange={(v) => update("program", v)}
                disabled={loading}
              />
            </div>
            {loading && (
              <Box paddingBlockStart="500">
                <Text as="span" tone="subdued" variant="bodySm">Refreshing…</Text>
              </Box>
            )}
          </InlineStack>
        </Card>

        {data.truncated && (
          <Banner tone="warning">
            Result capped at 2,500 orders. Narrow the date range for complete figures.
          </Banner>
        )}

        {/* Summary tiles */}
        <InlineGrid columns={{ xs: 2, md: 4 }} gap="400">
          {summaryTiles.map((t) => (
            <Card key={t.label}>
              <BlockStack gap="100">
                <Text as="span" variant="bodySm" tone="subdued">{t.label}</Text>
                <Text as="p" variant="heading2xl">{t.value}</Text>
              </BlockStack>
            </Card>
          ))}
        </InlineGrid>

        {/* Program breakdown */}
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center">
              <Text as="h2" variant="headingMd">Breakdown by funding program</Text>
              <Badge tone="info">{`${data.programTotals.length} programs`}</Badge>
            </InlineStack>
            {data.programTotals.length === 0 ? (
              <Text as="p" tone="subdued">No funding applied in this range.</Text>
            ) : (
              <DataTable
                columnContentTypes={["text", "numeric", "numeric"]}
                headings={["Program", "Orders (weighted)", "Funded total"]}
                rows={programRows}
                totals={["", "", money(data.summary.funded)]}
                showTotalsInFooter
              />
            )}
          </BlockStack>
        </Card>

        {/* Order detail */}
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center">
              <Text as="h2" variant="headingMd">Orders with funding</Text>
              <Badge>{String(data.orders.length)}</Badge>
            </InlineStack>
            {data.orders.length === 0 ? (
              <EmptyState heading="No funded orders in this range" image="">
                <p>Try widening the date range or selecting a different program.</p>
              </EmptyState>
            ) : (
              <DataTable
                columnContentTypes={["text","text","text","text","text","numeric","numeric","numeric"]}
                headings={["Order","Date","Customer","Products","Programs","Gross","Funded","Patient"]}
                rows={orderRows}
                totals={["", "", "", "", "", money(data.summary.gross), money(data.summary.funded), money(data.summary.patient)]}
                showTotalsInFooter
              />
            )}
          </BlockStack>
        </Card>

      </BlockStack>
    </Page>
  );
}
