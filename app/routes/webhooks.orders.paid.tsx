/**
 * orders/paid webhook — mirror cart funding attributes into order metafields
 * so funding_programs / funding_total / funding_approval_numbers /
 * patient_balance appear natively in Shopify's Orders list, Order detail,
 * and (on supported plans) Analytics report filters.
 */

import type { ActionFunctionArgs } from "@remix-run/node";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);

  if (!admin) {
    // Session storage missing (app uninstalled or token revoked).
    throw new Response(null, { status: 401 });
  }

  const noteAttrs = Object.fromEntries(
    ((payload as any).note_attributes || []).map((a: any) => [a.name, a.value]),
  );

  const fundingTotal = Number(noteAttrs.funding_total || 0);
  if (!Number.isFinite(fundingTotal) || fundingTotal <= 0) {
    // Not a funded order — nothing to mirror.
    return new Response(null, { status: 200 });
  }

  const subtotal = Number(
    (payload as any).subtotal_price ||
    (payload as any).total_line_items_price ||
    0,
  );
  const patientBalance = Math.max(0, subtotal - fundingTotal);
  const orderGid = `gid://shopify/Order/${(payload as any).id}`;

  const metafields = [
    {
      ownerId: orderGid,
      namespace: "custom",
      key: "funding_programs",
      type: "single_line_text_field",
      value: String(noteAttrs.funding_programs || ""),
    },
    {
      ownerId: orderGid,
      namespace: "custom",
      key: "funding_total",
      type: "number_decimal",
      value: fundingTotal.toFixed(2),
    },
    {
      ownerId: orderGid,
      namespace: "custom",
      key: "funding_approval_numbers",
      type: "single_line_text_field",
      value: String(noteAttrs.funding_approval_numbers || ""),
    },
    {
      ownerId: orderGid,
      namespace: "custom",
      key: "patient_balance",
      type: "number_decimal",
      value: patientBalance.toFixed(2),
    },
  ];

  const resp = await admin.graphql(
    `#graphql
    mutation MirrorFunding($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id key value }
        userErrors { field message code }
      }
    }`,
    { variables: { metafields } },
  );
  const json: any = await resp.json();
  const result = json.data?.metafieldsSet;
  if (result?.userErrors?.length) {
    console.error(`[${topic}] shop=${shop} order=${(payload as any).name} metafield errors:`, JSON.stringify(result.userErrors));
  } else {
    console.log(`[${topic}] shop=${shop} order=${(payload as any).name} mirrored ${result?.metafields?.length ?? 0} metafields`);
  }

  return new Response(null, { status: 200 });
};
