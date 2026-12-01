/**
 * Public PATIENT invoice — /invoice/patient/:orderId?shop=&exp=&sig=
 *
 * v22 — Change Order #1: funding breakdown on invoice line items.
 *
 * Renders a printable invoice where funding is visually and structurally
 * separated from promotional discounts. Per-source funding is nested under
 * the specific line item it was tagged to in POS. A funding-summary block
 * aggregates per-source totals across all lines.
 *
 * Auth: HMAC sha256(orderId|shop|exp, SHOPIFY_API_SECRET) — same scheme
 * as invoice.cost.$orderId.tsx; the URL is minted by signPatientInvoiceUrl.
 */

import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import crypto from "node:crypto";

import { unauthenticated } from "../shopify.server";

const HST_RATE = 0.13;

type FundingContrib = { label: string; amount: number; approvalNumber: string };
type FundingLine = {
  id?: string;
  sku: string;
  title: string;
  qty: number;
  unit_price: number;
  gross: number;
  funding: FundingContrib[];
  funding_total: number;
  net: number;
};
type FundingByLine = { lines: FundingLine[]; source_totals: Record<string, number> };

type OrderDiscount = {
  title: string;
  amount: number;        // positive dollars
  code?: string | null;
};

type InvoiceData = {
  orderName: string;
  orderCreatedAt: string;
  customerName: string;
  shopName: string;
  currency: string;
  lines: Array<{
    title: string;
    variantTitle: string | null;
    sku: string;
    qty: number;
    unit_price: number;
    gross: number;
    funding: FundingContrib[];
    funding_total: number;
    net: number;
  }>;
  grossSubtotal: number;
  fundingTotal: number;
  sourceTotals: Record<string, number>;
  promoDiscounts: OrderDiscount[];
  promoDiscountTotal: number;
  subtotalAfterFunding: number;
  subtotalAfterAll: number;
  hstRate: number;
  hstAmount: number;
  patientBalance: number;
};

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
    query PatientInvoicePublic($id: ID!) {
      shop { name currencyCode }
      order(id: $id) {
        id name createdAt currencyCode
        customer { firstName lastName displayName }
        discountCode
        discountApplications(first: 10) {
          nodes {
            __typename
            ... on DiscountCodeApplication { code value { __typename ... on MoneyV2 { amount } ... on PricingPercentageValue { percentage } } }
            ... on ManualDiscountApplication { title value { __typename ... on MoneyV2 { amount } ... on PricingPercentageValue { percentage } } }
            ... on AutomaticDiscountApplication { title value { __typename ... on MoneyV2 { amount } ... on PricingPercentageValue { percentage } } }
            ... on ScriptDiscountApplication { title value { __typename ... on MoneyV2 { amount } ... on PricingPercentageValue { percentage } } }
          }
        }
        lineItems(first: 50) {
          nodes {
            id title variantTitle sku quantity
            originalUnitPriceSet { shopMoney { amount } }
          }
        }
        fundingByLine: metafield(namespace: "custom", key: "funding_by_line") { value }
        fundingSources: metafield(namespace: "custom", key: "funding_sources") { value }
      }
    }`,
    { variables: { id: gid } },
  );
  const payload = (await resp.json()) as any;
  const order = payload?.data?.order;
  if (!order) throw new Response("Order not found", { status: 404 });

  // Parse the pre-computed per-line funding map the webhook wrote.
  let byLine: FundingByLine = { lines: [], source_totals: {} };
  const raw = order?.fundingByLine?.value;
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.lines)) byLine = parsed;
    } catch { /* ignore */ }
  }
  // v23.1: match funding_by_line entries back to order line items by
  // numeric Shopify line_item id first (authoritative), SKU second, title
  // third, and positional index as a last resort. The SKU-only match used
  // to silently drop funding allocated to no-SKU products — observed on
  // order #1023 where the CPAP Machine had no SKU and its $332.67 share
  // of ADP funding was discarded.
  const fundingLineById = new Map<string, FundingLine>();
  const fundingLineBySku = new Map<string, FundingLine>();
  const fundingLineByTitle = new Map<string, FundingLine>();
  for (const fl of byLine.lines) {
    if (fl.id) fundingLineById.set(String(fl.id), fl);
    if (fl.sku) fundingLineBySku.set(fl.sku, fl);
    if (fl.title) fundingLineByTitle.set(fl.title, fl);
  }
  // Extract the numeric tail from "gid://shopify/LineItem/12345" so we can
  // match it against the webhook-captured numeric id.
  const numericIdFromGid = (gidOrId: string) => {
    const s = String(gidOrId || "");
    const i = s.lastIndexOf("/");
    return i >= 0 ? s.slice(i + 1) : s;
  };

  const lines = (order.lineItems?.nodes ?? []).map((li: any, idx: number) => {
    const sku = String(li.sku || "");
    const title = String(li.title || "Item");
    const numericId = numericIdFromGid(li.id);
    const qty = Number(li.quantity || 1);
    const unitPrice = Number(li.originalUnitPriceSet?.shopMoney?.amount ?? 0);
    const gross = unitPrice * qty;
    const match =
      (numericId && fundingLineById.get(numericId)) ||
      (sku && fundingLineBySku.get(sku)) ||
      (title && fundingLineByTitle.get(title)) ||
      byLine.lines[idx]; // same-order fallback for legacy metafields
    const funding = match?.funding ?? [];
    const funding_total = match?.funding_total ?? 0;
    return {
      title,
      variantTitle: li.variantTitle || null,
      sku,
      qty,
      unit_price: unitPrice,
      gross,
      funding,
      funding_total,
      net: Math.max(0, gross - funding_total),
    };
  });

  const grossSubtotal = lines.reduce((s: number, l: any) => s + l.gross, 0);
  const fundingTotal = lines.reduce((s: number, l: any) => s + l.funding_total, 0);

  // Promotional discounts = discountApplications EXCLUDING our own funding
  // line-item discounts. v23 titles them "Insurance funding"; v22 titled
  // them "Funding — …"; v20 titled them "● FUNDING". Everything else is a
  // staff-layered promo code / manual discount, which we show in amber.
  //
  // (Before v23 this comment claimed funding doesn't surface in
  // discountApplications. It does — line-item discounts appear here. Order
  // #1023's $415.50 funding was being double-counted as a promo.)
  const isFundingTitle = (t: string) =>
    t === "Insurance funding" || t.startsWith("Funding") || t.startsWith("● FUNDING");

  const promoDiscounts: OrderDiscount[] = (order.discountApplications?.nodes ?? [])
    .filter((d: any) => !isFundingTitle(String(d.title || d.code || "")))
    .map((d: any) => {
      const title = d.code || d.title || "Discount";
      const val = d.value;
      let amt = 0;
      if (val?.__typename === "MoneyV2") {
        amt = Number(val.amount || 0);
      } else if (val?.__typename === "PricingPercentageValue") {
        amt = Math.round(((grossSubtotal - fundingTotal) * Number(val.percentage || 0)) / 100 * 100) / 100;
      }
      return { title, amount: amt, code: d.code ?? null };
    });
  const promoDiscountTotal = promoDiscounts.reduce((s, d) => s + d.amount, 0);

  const subtotalAfterFunding = Math.max(0, grossSubtotal - fundingTotal);
  const subtotalAfterAll = Math.max(0, subtotalAfterFunding - promoDiscountTotal);
  const hstAmount = Math.round(subtotalAfterAll * HST_RATE * 100) / 100;

  const data: InvoiceData = {
    orderName: order.name,
    orderCreatedAt: order.createdAt,
    customerName:
      order.customer?.displayName ??
      [order.customer?.firstName, order.customer?.lastName].filter(Boolean).join(" ") ??
      "",
    shopName: payload.data.shop?.name ?? shop,
    currency: order.currencyCode ?? payload.data.shop?.currencyCode ?? "CAD",
    lines,
    grossSubtotal,
    fundingTotal,
    sourceTotals: byLine.source_totals || {},
    promoDiscounts,
    promoDiscountTotal,
    subtotalAfterFunding,
    subtotalAfterAll,
    hstRate: HST_RATE,
    hstAmount,
    patientBalance: Math.round((subtotalAfterAll + hstAmount) * 100) / 100,
  };

  return json(data);
};

const money = (n: number, currency: string) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency }).format(n);

export default function PublicPatientInvoice() {
  const data = useLoaderData<typeof loader>();
  const date = new Date(data.orderCreatedAt).toLocaleDateString("en-CA", {
    year: "numeric", month: "long", day: "numeric",
  });
  const hasFunding = data.fundingTotal > 0;
  const hasPromo = data.promoDiscountTotal > 0;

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
            <div className="meta-label">PATIENT INVOICE</div>
            <div className="meta-row"><span>Order</span><span>{data.orderName}</span></div>
            <div className="meta-row"><span>Date</span><span>{date}</span></div>
          </div>
        </header>

        <section className="bill-to">
          <div className="section-label">Patient</div>
          <div className="patient-name">{data.customerName || "—"}</div>
        </section>

        <h2 className="block-title">Items</h2>
        <table className="lines">
          <thead>
            <tr>
              <th className="col-item">Item</th>
              <th className="col-sku">SKU</th>
              <th className="col-qty">Qty</th>
              <th className="col-unit">Unit price</th>
              <th className="col-line">Line total</th>
            </tr>
          </thead>
          <tbody>
            {data.lines.map((l, i) => (
              <>
                <tr key={`line-${i}`} className="line-row">
                  <td className="col-item">
                    <div className="item-title">{l.title}</div>
                    {l.variantTitle && l.variantTitle !== "Default Title" ? (
                      <div className="item-variant">{l.variantTitle}</div>
                    ) : null}
                  </td>
                  <td className="col-sku">{l.sku || "—"}</td>
                  <td className="col-qty">{l.qty}</td>
                  <td className="col-unit">{money(l.unit_price, data.currency)}</td>
                  <td className="col-line">{money(l.gross, data.currency)}</td>
                </tr>
                {l.funding && l.funding.length > 0 && (
                  <>
                    <tr key={`line-${i}-fund`} className="funding-row">
                      <td className="col-item funding-cell" colSpan={4}>
                        <span className="funding-dot">●</span>
                        <span className="funding-compound">
                          <span className="funding-prefix">FUNDING —</span>{" "}
                          {l.funding.map((f, fi) => (
                            <span key={fi} className="funding-chunk">
                              {fi > 0 ? <span className="funding-sep"> · </span> : null}
                              <span className="funding-src">{f.label}</span>{" "}
                              <span className="funding-amt-inline">{money(f.amount, data.currency)}</span>
                              {f.approvalNumber ? (
                                <span className="funding-ref"> (#{f.approvalNumber})</span>
                              ) : null}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td className="col-line funding-amt">− {money(l.funding_total, data.currency)}</td>
                    </tr>
                    <tr key={`line-${i}-net`} className="line-net-row">
                      <td className="col-item line-net-label" colSpan={4}>Net on this line (after funding)</td>
                      <td className="col-line line-net-amt">{money(l.net, data.currency)}</td>
                    </tr>
                  </>
                )}
              </>
            ))}
          </tbody>
        </table>

        <section className="totals">
          <div className="totals-row">
            <span>Subtotal (gross)</span>
            <span>{money(data.grossSubtotal, data.currency)}</span>
          </div>

          {hasFunding && (
            <div className="totals-row funding-total-row">
              <span>Funding applied</span>
              <span>− {money(data.fundingTotal, data.currency)}</span>
            </div>
          )}

          {hasPromo && (
            <>
              <div className="totals-row section-break"><span>Discounts applied</span><span></span></div>
              {data.promoDiscounts.map((d, i) => (
                <div key={i} className="totals-row promo-row">
                  <span>{d.code ? `${d.title} (${d.code})` : d.title}</span>
                  <span>− {money(d.amount, data.currency)}</span>
                </div>
              ))}
            </>
          )}

          <div className="totals-row">
            <span>Subtotal (after funding{hasPromo ? " + discounts" : ""})</span>
            <span>{money(data.subtotalAfterAll, data.currency)}</span>
          </div>
          <div className="totals-row">
            <span>HST ({(data.hstRate * 100).toFixed(0)}%)</span>
            <span>{money(data.hstAmount, data.currency)}</span>
          </div>
          <div className="totals-row total">
            <span>Patient balance</span>
            <span>{money(data.patientBalance, data.currency)}</span>
          </div>
        </section>

        {hasFunding && (
          <section className="funding-summary">
            <h2 className="block-title">Funding summary</h2>
            <p className="funding-note">
              Funding is applied to specific line items only and does not overlap with promotional discounts.
              Each amount below has been submitted to or received from the funding source named.
            </p>
            <table className="summary">
              <thead>
                <tr>
                  <th>Source</th>
                  <th className="right">Total applied</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(data.sourceTotals).map(([label, amt]) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td className="right">{money(amt as number, data.currency)}</td>
                  </tr>
                ))}
                <tr className="summary-total">
                  <td>Total funding</td>
                  <td className="right">{money(data.fundingTotal, data.currency)}</td>
                </tr>
              </tbody>
            </table>
          </section>
        )}

        <footer className="inv-footer">
          <div>
            Issued by CPAP Corner Hospital Division. Funding amounts shown reflect approvals received from
            the named programs and do not represent promotional discounts. Please retain this invoice for your records.
          </div>
        </footer>
      </div>
    </>
  );
}

const css = `
  :root {
    --ink: #0f172a; --ink-soft: #475569; --line: #e2e8f0;
    --accent: #0d9488; --funding: #0a3a2a; --funding-bg: #ecfdf5; --promo: #b45309; --bg: #f8fafc;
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
  .block-title { font-size: 11px; letter-spacing: 1.5px; color: var(--ink-soft); font-weight: 700; text-transform: uppercase; border-bottom: 1px solid var(--ink); padding-bottom: 6px; margin: 24px 0 8px; }
  table.lines { width: 100%; border-collapse: collapse; font-size: 13px; }
  table.lines th { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--ink); font-size: 11px; letter-spacing: 1px; color: var(--ink-soft); text-transform: uppercase; }
  table.lines td { padding: 10px; vertical-align: top; }
  table.lines .col-qty, table.lines .col-unit, table.lines .col-line { text-align: right; white-space: nowrap; }
  tr.line-row td { border-top: 1px solid var(--line); padding-top: 14px; }
  .item-title { font-weight: 600; }
  .item-variant { color: var(--ink-soft); font-size: 12px; margin-top: 2px; }
  tr.funding-row td { background: var(--funding-bg); padding-top: 8px; padding-bottom: 8px; border-top: none; }
  .funding-cell { padding-left: 24px !important; line-height: 1.5; }
  .funding-dot { color: var(--funding); font-weight: 700; margin-right: 8px; }
  .funding-compound { color: var(--funding); font-weight: 600; font-size: 13px; }
  .funding-prefix { font-weight: 700; letter-spacing: 0.3px; }
  .funding-chunk { white-space: normal; }
  .funding-src { font-weight: 600; }
  .funding-amt-inline { font-weight: 600; }
  .funding-ref { color: var(--funding); opacity: 0.75; font-weight: 500; }
  .funding-sep { color: var(--funding); opacity: 0.5; margin: 0 4px; }
  .funding-amt { color: var(--funding); font-weight: 700; }
  tr.line-net-row td { padding-top: 4px; padding-bottom: 12px; border-top: none; }
  .line-net-label { padding-left: 24px !important; color: var(--ink-soft); font-size: 12px; font-style: italic; }
  .line-net-amt { color: var(--ink); font-weight: 600; font-size: 12px; }
  .totals { margin-top: 20px; margin-left: auto; width: 360px; }
  .totals-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 13px; }
  .totals-row.funding-total-row { color: var(--funding); font-weight: 600; }
  .totals-row.section-break { color: var(--promo); font-weight: 700; margin-top: 4px; font-size: 11px; letter-spacing: 1px; text-transform: uppercase; border-top: 1px solid var(--line); padding-top: 8px; }
  .totals-row.promo-row { color: var(--promo); }
  .totals-row.total { border-top: 2px solid var(--ink); margin-top: 10px; padding-top: 10px; font-size: 16px; font-weight: 700; }
  .funding-summary { margin-top: 36px; background: var(--funding-bg); padding: 20px 24px; border-radius: 8px; border-left: 4px solid var(--funding); }
  .funding-summary .block-title { border-bottom-color: var(--funding); color: var(--funding); margin-top: 0; }
  .funding-note { font-size: 12px; color: var(--ink-soft); font-style: italic; margin-top: 0; }
  table.summary { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; }
  table.summary th { text-align: left; padding: 6px 0; border-bottom: 1px solid var(--line); font-size: 11px; letter-spacing: 1px; color: var(--ink-soft); text-transform: uppercase; }
  table.summary td { padding: 8px 0; border-bottom: 1px solid var(--line); }
  table.summary .right { text-align: right; }
  tr.summary-total td { font-weight: 700; border-bottom: none; padding-top: 10px; border-top: 2px solid var(--funding); }
  .inv-footer { margin-top: 48px; padding-top: 16px; border-top: 1px solid var(--line); color: var(--ink-soft); font-size: 11px; line-height: 1.5; }
  @page { margin: 12mm 14mm; }
`;
