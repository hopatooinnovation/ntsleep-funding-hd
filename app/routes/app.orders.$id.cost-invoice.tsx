/**
 * Cost Invoice — /app/orders/:id/cost-invoice
 *
 * Renders a branded, print-ready invoice for a Shopify order where every line
 * is shown at vendor cost (inventoryItem.unitCost) instead of retail. Opened
 * from the admin action extension on the order details page.
 *
 * Staff flow: ⋯ More actions → "Cost Invoice (CPAP Corner)" → this page opens
 * inside admin → ⌘P (Cmd+P) → Save as PDF or Print. @media print styles strip
 * nav/toolbars so the printed output is just the invoice.
 *
 * Branded as "CPAP Corner Hospital Division" per Terry/Zubin's spec.
 */

import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";

import { authenticate } from "../shopify.server";

type CostLine = {
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  retailUnit: number;
  costUnit: number | null;   // null = cost not set on this variant
  lineCost: number;          // falls back to retail × qty when cost missing
  hasCost: boolean;
};

type InvoiceData = {
  orderName: string;
  orderCreatedAt: string;
  customerName: string;
  shopName: string;
  currency: string;
  lines: CostLine[];
  subtotalCost: number;
  hstRate: number;
  hstAmount: number;
  grandTotal: number;
  missingCostCount: number;
};

const HST_RATE = 0.13; // Ontario

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const idParam = params.id ?? "";
  const gid = idParam.startsWith("gid://")
    ? idParam
    : `gid://shopify/Order/${idParam}`;

  const resp = await admin.graphql(
    `#graphql
    query CostInvoice($id: ID!) {
      shop { name currencyCode }
      order(id: $id) {
        id
        name
        createdAt
        customer { firstName lastName displayName }
        currencyCode
        lineItems(first: 50) {
          nodes {
            title
            variantTitle
            sku
            quantity
            originalUnitPriceSet { shopMoney { amount } }
            variant {
              id
              inventoryItem { unitCost { amount } }
            }
          }
        }
      }
    }`,
    { variables: { id: gid } },
  );
  const payload = (await resp.json()) as any;
  const order = payload?.data?.order;
  if (!order) throw new Response("Order not found", { status: 404 });

  const lines: CostLine[] = (order.lineItems?.nodes ?? []).map((li: any) => {
    const retailUnit = Number(li.originalUnitPriceSet?.shopMoney?.amount ?? 0);
    const costRaw = li.variant?.inventoryItem?.unitCost?.amount;
    const costUnit = costRaw != null && costRaw !== "" ? Number(costRaw) : null;
    const hasCost = typeof costUnit === "number" && Number.isFinite(costUnit) && costUnit > 0;
    const unitUsed = hasCost ? (costUnit as number) : retailUnit;
    return {
      title: li.title ?? "Item",
      variantTitle: li.variantTitle,
      sku: li.sku,
      quantity: Number(li.quantity ?? 1),
      retailUnit,
      costUnit: hasCost ? (costUnit as number) : null,
      lineCost: unitUsed * Number(li.quantity ?? 1),
      hasCost,
    };
  });

  const subtotalCost = lines.reduce((s, l) => s + l.lineCost, 0);
  const hstAmount = Math.round(subtotalCost * HST_RATE * 100) / 100;

  const data: InvoiceData = {
    orderName: order.name,
    orderCreatedAt: order.createdAt,
    customerName:
      order.customer?.displayName ??
      [order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(" ") ??
      "",
    shopName: payload.data.shop?.name ?? session.shop,
    currency: order.currencyCode ?? payload.data.shop?.currencyCode ?? "USD",
    lines,
    subtotalCost,
    hstRate: HST_RATE,
    hstAmount,
    grandTotal: Math.round((subtotalCost + hstAmount) * 100) / 100,
    missingCostCount: lines.filter((l) => !l.hasCost).length,
  };

  return json(data);
};

const money = (n: number, currency: string) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(n);

export default function CostInvoice() {
  const data = useLoaderData<typeof loader>();
  const date = new Date(data.orderCreatedAt).toLocaleDateString("en-CA", {
    year: "numeric", month: "long", day: "numeric",
  });

  return (
    <>
      <style>{css}</style>

      <div className="toolbar screen-only">
        <div>
          <strong>Cost Invoice</strong> — order {data.orderName}
          {data.missingCostCount > 0 ? (
            <span className="warn"> · {data.missingCostCount} line{data.missingCostCount === 1 ? "" : "s"} with no cost set (shown at retail)</span>
          ) : null}
        </div>
        <button className="print-btn" onClick={() => window.print()}>Print / Save as PDF</button>
      </div>

      <div className="page">
        <header className="inv-header">
          <div className="brand">
            <div className="brand-mark">CC</div>
            <div>
              <div className="brand-name">CPAP Corner</div>
              <div className="brand-sub">Hospital Division</div>
            </div>
          </div>
          <div className="meta">
            <div className="meta-label">COST INVOICE</div>
            <div className="meta-row"><span>Order</span><span>{data.orderName}</span></div>
            <div className="meta-row"><span>Date</span><span>{date}</span></div>
          </div>
        </header>

        <section className="bill-to">
          <div className="section-label">Patient</div>
          <div className="patient-name">{data.customerName || "—"}</div>
        </section>

        <table className="lines">
          <thead>
            <tr>
              <th className="col-item">Item</th>
              <th className="col-sku">SKU</th>
              <th className="col-qty">Qty</th>
              <th className="col-unit">Unit cost</th>
              <th className="col-line">Line total</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l, i) => (
              <tr key={i}>
                <td className="col-item">
                  <div className="item-title">{l.title}</div>
                  {l.variantTitle && l.variantTitle !== "Default Title" ? (
                    <div className="item-variant">{l.variantTitle}</div>
                  ) : null}
                  {!l.hasCost ? (
                    <div className="item-flag">no cost on file — shown at retail</div>
                  ) : null}
                </td>
                <td className="col-sku">{l.sku ?? "—"}</td>
                <td className="col-qty">{l.quantity}</td>
                <td className="col-unit">{money(l.hasCost ? (l.costUnit as number) : l.retailUnit, data.currency)}</td>
                <td className="col-line">{money(l.lineCost, data.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="totals">
          <div className="totals-row">
            <span>Subtotal (at cost)</span>
            <span>{money(data.subtotalCost, data.currency)}</span>
          </div>
          <div className="totals-row">
            <span>HST ({(data.hstRate * 100).toFixed(0)}%)</span>
            <span>{money(data.hstAmount, data.currency)}</span>
          </div>
          <div className="totals-row total">
            <span>Total due</span>
            <span>{money(data.grandTotal, data.currency)}</span>
          </div>
        </section>

        <footer className="inv-footer">
          <div>
            This invoice reflects vendor cost-basis pricing. Issued by CPAP Corner Hospital Division
            for institutional billing and reconciliation purposes.
          </div>
        </footer>
      </div>
    </>
  );
}

const css = `
  :root {
    --ink: #0f172a;
    --ink-soft: #475569;
    --line: #e2e8f0;
    --accent: #0d9488;
    --warn: #b45309;
    --bg: #f8fafc;
  }
  html, body { background: var(--bg); color: var(--ink); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; }
  .toolbar { position: sticky; top: 0; z-index: 10; background: #ffffff; border-bottom: 1px solid var(--line); display: flex; justify-content: space-between; align-items: center; padding: 10px 16px; font-size: 13px; }
  .toolbar .warn { color: var(--warn); margin-left: 8px; }
  .print-btn { background: var(--accent); color: white; border: 0; padding: 8px 14px; border-radius: 6px; font-weight: 600; cursor: pointer; font-size: 13px; }
  .print-btn:hover { background: #0f766e; }
  .page { max-width: 820px; margin: 24px auto; background: white; padding: 48px 56px; border-radius: 8px; box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08); }

  .inv-header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid var(--ink); padding-bottom: 20px; margin-bottom: 32px; }
  .brand { display: flex; gap: 14px; align-items: center; }
  .brand-mark { width: 52px; height: 52px; background: var(--accent); color: white; display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 20px; border-radius: 10px; letter-spacing: 1px; }
  .brand-name { font-size: 20px; font-weight: 700; line-height: 1.1; }
  .brand-sub { font-size: 13px; color: var(--ink-soft); margin-top: 2px; }
  .meta { text-align: right; font-size: 13px; color: var(--ink-soft); min-width: 220px; }
  .meta-label { font-size: 11px; letter-spacing: 1.5px; font-weight: 700; color: var(--accent); margin-bottom: 8px; }
  .meta-row { display: flex; justify-content: space-between; gap: 32px; padding: 3px 0; }
  .meta-row span:first-child { color: var(--ink-soft); }
  .meta-row span:last-child { color: var(--ink); font-weight: 600; }

  .bill-to { margin-bottom: 24px; }
  .section-label { font-size: 11px; letter-spacing: 1.5px; color: var(--ink-soft); font-weight: 600; margin-bottom: 4px; }
  .patient-name { font-size: 16px; font-weight: 600; }

  table.lines { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 16px; }
  table.lines th { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--ink); font-size: 11px; letter-spacing: 1px; color: var(--ink-soft); text-transform: uppercase; }
  table.lines td { padding: 14px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  table.lines .col-qty, table.lines .col-unit, table.lines .col-line { text-align: right; white-space: nowrap; }
  .item-title { font-weight: 600; }
  .item-variant { color: var(--ink-soft); font-size: 12px; margin-top: 2px; }
  .item-flag { color: var(--warn); font-size: 11px; margin-top: 4px; font-style: italic; }

  .totals { margin-top: 20px; margin-left: auto; width: 320px; }
  .totals-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 13px; }
  .totals-row.total { border-top: 2px solid var(--ink); margin-top: 6px; padding-top: 10px; font-size: 16px; font-weight: 700; }

  .inv-footer { margin-top: 48px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--ink-soft); font-size: 11px; line-height: 1.5; }

  @media print {
    body { background: white; }
    .screen-only { display: none !important; }
    .page { box-shadow: none; margin: 0; padding: 32px; max-width: none; border-radius: 0; }
    @page { margin: 12mm 14mm; }
  }
`;
