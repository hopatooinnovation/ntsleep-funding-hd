/**
 * orders/paid + orders/create webhook — mirror cart funding attributes into
 * order metafields so funding_programs / funding_total /
 * funding_approval_numbers / patient_balance appear natively in Shopify's
 * Orders list, Order detail, and Analytics report filters.
 *
 * Also tags POS orders that were rung up without any funding check as
 * `needs-funding-review` so Zubin can audit misses after the fact.
 */

import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";
import { signCostInvoiceUrl, signPatientInvoiceUrl } from "./api.invoice.cost-url";

const REVIEW_TAG = "needs-funding-review";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);

  if (!admin) {
    throw new Response(null, { status: 401 });
  }

  const noteAttrs = Object.fromEntries(
    ((payload as any).note_attributes || []).map((a: any) => [a.name, a.value]),
  );
  // Prefer the new `_`-prefixed (POS-hidden) keys; fall back to the old
  // non-prefixed keys for orders placed before the v26 rename.
  const attr = (k: string) => noteAttrs[`_${k}`] ?? noteAttrs[k];

  // Parse the richer per-source payload the modal writes (v21+). This is
  // the authoritative source for funding_programs and funding_approval_numbers
  // — the top-level `_funding_programs` / `_funding_approval_numbers` attrs
  // are fallbacks for older orders.
  type AppliedSource = {
    sourceLabel?: string;
    sourceKey?: string;
    amount?: number;
    approvalNumber?: string;
    insurerName?: string;
    isGovt?: boolean;
    // v22: per-line association so funding doesn't bleed across unrelated products.
    appliesTo?: string[];      // line-item GIDs from the cart snapshot (opaque uuids)
    appliesToSkus?: string[];  // denormalized SKUs for invoice Liquid matching
  };
  const sourcesJson = String(attr("funding_sources_json") || "");
  let appliedSources: AppliedSource[] = [];
  if (sourcesJson) {
    try {
      const parsed = JSON.parse(sourcesJson);
      if (Array.isArray(parsed)) appliedSources = parsed;
    } catch {
      /* fall through to flat attrs */
    }
  }
  const fundingProgramsFromSources = appliedSources
    .map((s) => s.sourceLabel || s.sourceKey || "")
    .filter(Boolean)
    .join(", ");
  const fundingApprovalsFromSources = appliedSources
    .map((s) => s.approvalNumber || "")
    .join(" | ")
    .replace(/^\s*\|\s*(\|\s*)*$/, ""); // all-empty → ""

  const orderId = (payload as any).id;
  const orderName = (payload as any).name;
  const orderGid = `gid://shopify/Order/${orderId}`;
  // Identify POS orders from Shopify's own payload fields, not our attrs
  // (our attrs only exist when the funding wizard was opened, so relying
  // on them would miss the exact orders we want to tag).
  const sourceName = String((payload as any).source_name || "").toLowerCase();
  const isPosOrder =
    sourceName === "pos" ||
    sourceName.startsWith("pos") ||
    Boolean((payload as any).location_id) ||
    Boolean((payload as any).pos_number) ||
    Boolean(attr("pos_shop_domain") || attr("pos_location_id"));
  const fundingTotal = Number(attr("funding_total") || 0);
  const hasFunding = Number.isFinite(fundingTotal) && fundingTotal > 0;
  // Patient Checkout "No — cash sale" path stamps this attr on the cart,
  // so the webhook knows the staff member explicitly decided no funding
  // was needed — don't flag the order as needing a funding review.
  const fundingDeclined =
    String(noteAttrs["_funding_declined"] ?? noteAttrs["funding_declined"] ?? "")
      .toLowerCase() === "true";

  // ─── Always: write the signed Cost Invoice URL metafield so it shows up
  // as a clickable link in the admin Metafields section on every order. ───
  const costInvoiceUrl = signCostInvoiceUrl(String(orderId), shop);
  const costInvoiceMf = {
    ownerId: orderGid,
    namespace: "custom",
    key: "cost_invoice_url",
    type: "url",
    value: costInvoiceUrl,
  };
  // v22: Patient Invoice URL — the change-order #1 output. One metafield
  // per order so staff can click through from the admin order page to the
  // customer-facing invoice with funding separated from discounts.
  const patientInvoiceUrl = signPatientInvoiceUrl(String(orderId), shop);
  const patientInvoiceMf = {
    ownerId: orderGid,
    namespace: "custom",
    key: "patient_invoice_url",
    type: "url",
    value: patientInvoiceUrl,
  };

  // ─── Case 1: funded order → mirror to metafields ───
  if (hasFunding) {
    // Use the GROSS line-items subtotal (sum of price × quantity before any
    // discount) so patient_balance = gross − fundingTotal is correct for both
    // v21 (per-line funding, where `subtotal_price` is already net and would
    // double-subtract) and v20 (cart-level funding, where it's gross). Fall
    // back to `total_line_items_price` → `subtotal_price` if line_items are
    // missing, since `total_line_items_price` is also gross.
    const lineItems = Array.isArray((payload as any).line_items)
      ? (payload as any).line_items
      : [];
    const grossFromLines = lineItems.reduce(
      (sum: number, li: any) => sum + Number(li?.price || 0) * Number(li?.quantity || 0),
      0,
    );
    const grossSubtotal =
      grossFromLines > 0
        ? grossFromLines
        : Number(
            (payload as any).total_line_items_price ||
              (payload as any).subtotal_price ||
              0,
          );
    const patientBalance = Math.max(0, grossSubtotal - fundingTotal);

    // Prefer values parsed from _funding_sources_json (v21+ writes the
    // per-source labels + approval numbers there in canonical form); fall
    // back to the flat `_funding_programs` / `_funding_approval_numbers`
    // cart attrs for orders placed before v21.
    const fundingPrograms = fundingProgramsFromSources || String(attr("funding_programs") || "");
    const fundingApprovals = fundingApprovalsFromSources || String(attr("funding_approval_numbers") || "");

    // v22: Pre-compute a per-SKU funding breakdown so the invoice Liquid
    // template can render funding nested under each line item without
    // having to re-implement the per-source allocation in Liquid. For
    // each ordered line_item we emit:
    //   { sku, title, qty, unit_price, gross, funding: [{label, amount, approvalNumber}], funding_total, net }
    // A source that has no appliesToSkus (legacy / "all lines") contributes
    // to every line proportionally to its subtotal.
    const perLineBreakdown = buildPerLineBreakdown(lineItems, appliedSources);

    // Skip any metafield whose value is blank — Shopify's metafieldsSet
    // rejects empty strings for text fields and rolls the whole batch back.
    const metafields = ([
      { ownerId: orderGid, namespace: "custom", key: "funding_programs",         type: "single_line_text_field", value: fundingPrograms },
      { ownerId: orderGid, namespace: "custom", key: "funding_total",            type: "number_decimal",         value: fundingTotal.toFixed(2) },
      { ownerId: orderGid, namespace: "custom", key: "funding_approval_numbers", type: "single_line_text_field", value: fundingApprovals },
      { ownerId: orderGid, namespace: "custom", key: "patient_balance",          type: "number_decimal",         value: patientBalance.toFixed(2) },
      { ownerId: orderGid, namespace: "custom", key: "checkout_decision",        type: "single_line_text_field", value: "funded" },
      // Full per-source JSON (amounts, approval #s, insurer names, notes,
      // appliesTo + appliesToSkus). Powers the admin funding block + custom
      // invoice Liquid template.
      sourcesJson
        ? { ownerId: orderGid, namespace: "custom", key: "funding_sources", type: "json", value: sourcesJson }
        : null,
      // v22: pre-computed per-SKU funding map for the invoice template.
      perLineBreakdown.lines.length > 0
        ? { ownerId: orderGid, namespace: "custom", key: "funding_by_line", type: "json", value: JSON.stringify(perLineBreakdown) }
        : null,
      costInvoiceMf,
      patientInvoiceMf,
    ] as const).filter((m): m is NonNullable<typeof m> =>
      m !== null && m.value !== "" && m.value !== null && m.value !== undefined,
    );

    const resp = await admin.graphql(
      `#graphql
      mutation MirrorFunding($metafields: [MetafieldsSetInput!]!, $id: ID!, $tag: [String!]!) {
        metafieldsSet(metafields: $metafields) {
          metafields { id key value }
          userErrors { field message code }
        }
        tagsRemove(id: $id, tags: $tag) {
          node { id }
          userErrors { field message }
        }
      }`,
      { variables: { metafields, id: orderGid, tag: [REVIEW_TAG] } },
    );
    const json: any = await resp.json();
    const errs = json.data?.metafieldsSet?.userErrors || [];
    if (errs.length) {
      console.error(`[${topic}] shop=${shop} order=${orderName} metafield errors:`, JSON.stringify(errs));
    } else {
      console.log(`[${topic}] shop=${shop} order=${orderName} mirrored ${json.data?.metafieldsSet?.metafields?.length ?? 0} metafields, cleared review tag`);
    }
    return new Response(null, { status: 200 });
  }

  // ─── Case 2a: POS order with explicit cash-sale decision → write
  // checkout_decision metafield + cost URL, no review tag. ───
  if (isPosOrder && fundingDeclined) {
    const cashDecisionMf = {
      ownerId: orderGid,
      namespace: "custom",
      key: "checkout_decision",
      type: "single_line_text_field",
      value: "cash_sale",
    };
    const resp = await admin.graphql(
      `#graphql
      mutation StampCashSale($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) {
          metafields { id key }
          userErrors { field message code }
        }
      }`,
      { variables: { metafields: [costInvoiceMf, cashDecisionMf, patientInvoiceMf] } },
    );
    const json: any = await resp.json();
    const errs = json.data?.metafieldsSet?.userErrors || [];
    if (errs.length) {
      console.error(`[${topic}] shop=${shop} order=${orderName} cash-sale errors:`, JSON.stringify(errs));
    } else {
      console.log(`[${topic}] shop=${shop} order=${orderName} stamped checkout_decision=cash_sale + cost_invoice_url`);
    }
    return new Response(null, { status: 200 });
  }

  // ─── Case 2b: POS order without funding and no explicit decision →
  // tag for review + write URL (staff bypassed the gate). ───
  if (isPosOrder) {
    const resp = await admin.graphql(
      `#graphql
      mutation TagForReview($id: ID!, $tags: [String!]!, $metafields: [MetafieldsSetInput!]!) {
        tagsAdd(id: $id, tags: $tags) {
          node { id }
          userErrors { field message }
        }
        metafieldsSet(metafields: $metafields) {
          metafields { id key }
          userErrors { field message code }
        }
      }`,
      { variables: { id: orderGid, tags: [REVIEW_TAG], metafields: [costInvoiceMf, patientInvoiceMf] } },
    );
    const json: any = await resp.json();
    const errs = json.data?.tagsAdd?.userErrors || [];
    if (errs.length) {
      console.error(`[${topic}] shop=${shop} order=${orderName} tag errors:`, JSON.stringify(errs));
    } else {
      console.log(`[${topic}] shop=${shop} order=${orderName} tagged ${REVIEW_TAG} + wrote cost_invoice_url`);
    }
    return new Response(null, { status: 200 });
  }

  // ─── Case 3: non-POS order, no funding → still write the invoice URL ───
  const resp = await admin.graphql(
    `#graphql
    mutation WriteCostUrl($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id key }
        userErrors { field message code }
      }
    }`,
    { variables: { metafields: [costInvoiceMf, patientInvoiceMf] } },
  );
  const json: any = await resp.json();
  const errs = json.data?.metafieldsSet?.userErrors || [];
  if (errs.length) {
    console.error(`[${topic}] shop=${shop} order=${orderName} cost_invoice_url errors:`, JSON.stringify(errs));
  } else {
    console.log(`[${topic}] shop=${shop} order=${orderName} wrote cost_invoice_url`);
  }
  return new Response(null, { status: 200 });
};

// v22: Per-line funding breakdown — mirrors the POS extension's allocation
// so the invoice Liquid template can read a single JSON metafield instead
// of re-implementing the per-source allocation at render time.
//
// Returns:
//   { lines: [{ sku, title, qty, unit_price, gross, funding: [{label, amount, approvalNumber}], funding_total, net }],
//     source_totals: { "ADP": 415.50, "Green Shield": 165.50 } }
type PerSourceContrib = { label: string; amount: number; approvalNumber: string };
type PerLineRow = {
  id: string;
  sku: string;
  title: string;
  qty: number;
  unit_price: number;
  gross: number;
  funding: PerSourceContrib[];
  funding_total: number;
  net: number;
};
type PerLineBreakdown = {
  lines: PerLineRow[];
  source_totals: Record<string, number>;
};
type SourceLite = {
  sourceLabel?: string;
  sourceKey?: string;
  amount?: number;
  approvalNumber?: string;
  appliesToSkus?: string[];
};
function buildPerLineBreakdown(lineItems: any[], sources: SourceLite[]): PerLineBreakdown {
  // Normalize cart lines keyed by sku (order webhook payload has `sku` on
  // each line_item). Lines with no SKU are still included but can only
  // receive funding from sources whose appliesToSkus is empty (all lines).
  const lines = (Array.isArray(lineItems) ? lineItems : []).map((li) => {
    const qty = Math.max(1, Number(li?.quantity || 1));
    const unitPrice = Number(li?.price || 0);
    const grossCents = Math.round(unitPrice * qty * 100);
    return {
      // v23.1: keep the Shopify line_item id so the invoice can match back
      // without relying on SKU (which may be empty on some product variants).
      id: li?.id != null ? String(li.id) : "",
      sku: String(li?.sku || ""),
      title: String(li?.title || li?.name || ""),
      qty,
      unit_price: unitPrice,
      gross_cents: grossCents,
      funding_cents: 0,
      contribs: [] as Array<{ label: string; amountCents: number; approvalNumber: string }>,
    };
  }).filter((l) => l.gross_cents > 0);

  const linesBySku = new Map<string, typeof lines[number][]>();
  for (const l of lines) {
    if (!linesBySku.has(l.sku)) linesBySku.set(l.sku, []);
    linesBySku.get(l.sku)!.push(l);
  }

  for (const s of sources) {
    const srcCents = Math.round(Number(s.amount || 0) * 100);
    if (srcCents <= 0) continue;
    const label = String(s.sourceLabel || s.sourceKey || "Funding");
    const approvalNumber = String(s.approvalNumber || "").trim();
    const skusList = Array.isArray(s.appliesToSkus) ? s.appliesToSkus.filter(Boolean) : [];
    const selected = skusList.length > 0
      ? lines.filter((l) => skusList.includes(l.sku))
      : lines; // legacy: applies to all lines
    const selectedGrossCents = selected.reduce((sum, l) => sum + l.gross_cents, 0);
    if (selectedGrossCents <= 0) continue;
    const capped = Math.min(srcCents, selectedGrossCents);

    let allocated = 0;
    selected.forEach((l, idx) => {
      let shareCents;
      if (idx === selected.length - 1) {
        shareCents = Math.max(0, capped - allocated);
      } else {
        shareCents = Math.round((l.gross_cents * capped) / selectedGrossCents);
        allocated += shareCents;
      }
      const headroom = l.gross_cents - l.funding_cents;
      const contribCents = Math.max(0, Math.min(shareCents, headroom));
      if (contribCents > 0) {
        l.funding_cents += contribCents;
        l.contribs.push({ label, amountCents: contribCents, approvalNumber });
      }
    });
  }

  const sourceTotals: Record<string, number> = {};
  for (const s of sources) {
    const label = String(s.sourceLabel || s.sourceKey || "Funding");
    sourceTotals[label] = (sourceTotals[label] || 0) + Number(s.amount || 0);
  }

  return {
    lines: lines.map((l) => ({
      id: l.id,
      sku: l.sku,
      title: l.title,
      qty: l.qty,
      unit_price: l.unit_price,
      gross: l.gross_cents / 100,
      funding: l.contribs.map((c) => ({
        label: c.label,
        amount: c.amountCents / 100,
        approvalNumber: c.approvalNumber,
      })),
      funding_total: l.funding_cents / 100,
      net: (l.gross_cents - l.funding_cents) / 100,
    })),
    source_totals: Object.fromEntries(
      Object.entries(sourceTotals).map(([k, v]) => [k, Math.round(v * 100) / 100]),
    ),
  };
}
