/**
 * Public cost invoice — /invoice/cost/:orderId?shop=&exp=&sig=
 *
 * Mirror of /app/orders/:id/cost-invoice but served without an admin
 * session. Shopify's print-preview iframe loads this URL directly, so we
 * authorize with an HMAC the extension's `/api/invoice/cost-url` minted
 * from the staff member's POS/admin session token.
 *
 * Sig scheme: sha256_hmac(orderId|shop|exp, SHOPIFY_API_SECRET) with a
 * 10-minute expiry window.
 */

import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import crypto from "node:crypto";

import { unauthenticated } from "../shopify.server";

type CostLine = {
  title: string;
  variantTitle: string | null;
  sku: string | null;
  quantity: number;
  retailUnit: number;
  costUnit: number | null;
  lineCost: number;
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

const HST_RATE = 0.13;

function verify(orderId: string, shop: string, exp: string, sig: string) {
  if (!orderId || !shop || !exp || !sig) return false;
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum * 1000 < Date.now()) return false;
  const expected = crypto
    .createHmac("sha256", process.env.SHOPIFY_API_SECRET || "")
    .update(`${orderId}|${shop}|${exp}`)
    .digest("hex");
  try {
    return crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sig, "hex"));
  } catch {
    return false;
  }
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const url = new URL(request.url);
  const orderId = String(params.orderId ?? "");
  const shop = url.searchParams.get("shop") ?? "";
  const exp = url.searchParams.get("exp") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  if (!verify(orderId, shop, exp, sig)) {
    throw new Response("Invalid or expired signature", { status: 401 });
  }

  const gid = orderId.startsWith("gid://") ? orderId : `gid://shopify/Order/${orderId}`;
  const { admin } = await unauthenticated.admin(shop);
  const resp = await admin.graphql(
    `#graphql
    query CostInvoicePublic($id: ID!) {
      shop { name currencyCode }
      order(id: $id) {
        id name createdAt currencyCode
        customer { firstName lastName displayName }
        lineItems(first: 50) {
          nodes {
            title variantTitle sku quantity
            originalUnitPriceSet { shopMoney { amount } }
            variant { inventoryItem { unitCost { amount } } }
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
    shopName: payload.data.shop?.name ?? shop,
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

export default function PublicCostInvoice() {
  const data = useLoaderData<typeof loader>();
  const date = new Date(data.orderCreatedAt).toLocaleDateString("en-CA", {
    year: "numeric", month: "long", day: "numeric",
  });

  return (
    <>
      <style>{css}</style>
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
    --ink: #0f172a; --ink-soft: #475569; --line: #e2e8f0;
    --accent: #0d9488; --warn: #b45309; --bg: #f8fafc;
  }
  html, body { background: white; color: var(--ink); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; }
  .page { max-width: 820px; margin: 0 auto; background: white; padding: 32px 40px; }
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
  @page { margin: 12mm 14mm; }
`;
