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

const REVIEW_TAG = "needs-funding-review";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, admin } = await authenticate.webhook(request);

  if (!admin) {
    throw new Response(null, { status: 401 });
  }

  const noteAttrs = Object.fromEntries(
    ((payload as any).note_attributes || []).map((a: any) => [a.name, a.value]),
  );

  const orderId = (payload as any).id;
  const orderName = (payload as any).name;
  const orderGid = `gid://shopify/Order/${orderId}`;
  const isPosOrder = Boolean(noteAttrs.pos_shop_domain || noteAttrs.pos_location_id);
  const fundingTotal = Number(noteAttrs.funding_total || 0);
  const hasFunding = Number.isFinite(fundingTotal) && fundingTotal > 0;

  // ─── Case 1: funded order → mirror to metafields ───
  if (hasFunding) {
    const subtotal = Number(
      (payload as any).subtotal_price ||
      (payload as any).total_line_items_price ||
      0,
    );
    const patientBalance = Math.max(0, subtotal - fundingTotal);

    const metafields = [
      { ownerId: orderGid, namespace: "custom", key: "funding_programs",         type: "single_line_text_field", value: String(noteAttrs.funding_programs || "") },
      { ownerId: orderGid, namespace: "custom", key: "funding_total",            type: "number_decimal",         value: fundingTotal.toFixed(2) },
      { ownerId: orderGid, namespace: "custom", key: "funding_approval_numbers", type: "single_line_text_field", value: String(noteAttrs.funding_approval_numbers || "") },
      { ownerId: orderGid, namespace: "custom", key: "patient_balance",          type: "number_decimal",         value: patientBalance.toFixed(2) },
    ];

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

  // ─── Case 2: POS order without funding → tag for review ───
  if (isPosOrder) {
    const resp = await admin.graphql(
      `#graphql
      mutation TagForReview($id: ID!, $tags: [String!]!) {
        tagsAdd(id: $id, tags: $tags) {
          node { id }
          userErrors { field message }
        }
      }`,
      { variables: { id: orderGid, tags: [REVIEW_TAG] } },
    );
    const json: any = await resp.json();
    const errs = json.data?.tagsAdd?.userErrors || [];
    if (errs.length) {
      console.error(`[${topic}] shop=${shop} order=${orderName} tag errors:`, JSON.stringify(errs));
    } else {
      console.log(`[${topic}] shop=${shop} order=${orderName} tagged ${REVIEW_TAG} (POS sale, no funding applied)`);
    }
    return new Response(null, { status: 200 });
  }

  // ─── Case 3: non-POS order, no funding → nothing to do ───
  return new Response(null, { status: 200 });
};
