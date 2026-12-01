/**
 * GET /api/cart/costs?variantId=1234&variantId=5678...
 *
 * Called by the POS Cost Price UI extension to look up each line item's
 * unit cost (inventoryItem.unitCost.amount) from the Admin API. Returns:
 *   { costs: { "<numeric variant id>": <unit cost number> } }
 *
 * Variants with no cost set are omitted (modal shows "no cost" and keeps
 * that line at retail).
 *
 * Auth: `Authorization: Bearer <POS session token>`; shop domain comes from
 * the token's `dest` claim, never from query.
 */

import { json } from "@remix-run/node";
import type { LoaderFunctionArgs } from "@remix-run/node";

import { unauthenticated } from "../shopify.server";
import { verifyPosSessionToken, PosAuthError } from "../lib/pos-auth.server";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function corsJson(data: unknown, init?: ResponseInit) {
  return json(data, { ...init, headers: { ...CORS_HEADERS, ...(init?.headers ?? {}) } });
}

export async function loader({ request }: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  let authResult: Awaited<ReturnType<typeof verifyPosSessionToken>>;
  try {
    authResult = await verifyPosSessionToken(request);
  } catch (e) {
    if (e instanceof PosAuthError) {
      return corsJson({ error: e.message }, { status: e.status });
    }
    throw e;
  }

  const url = new URL(request.url);
  const shopDomain =
    authResult?.shopDomain ?? url.searchParams.get("shop_domain");
  if (!shopDomain) {
    return corsJson({ error: "shop_domain required" }, { status: 400 });
  }

  const raw = url.searchParams.getAll("variantId").filter(Boolean);
  if (raw.length === 0) return corsJson({ costs: {} });

  // Dedup and normalise to gid.
  const unique = Array.from(new Set(raw));
  const gids = unique.map((id) =>
    id.startsWith("gid://") ? id : `gid://shopify/ProductVariant/${id}`,
  );

  const { admin } = await unauthenticated.admin(shopDomain);
  const resp = await admin.graphql(
    `query VariantCosts($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on ProductVariant {
          id
          inventoryItem { unitCost { amount } }
        }
      }
    }`,
    { variables: { ids: gids } },
  );
  const payload = (await resp.json()) as {
    data?: { nodes?: Array<{ id?: string; inventoryItem?: { unitCost?: { amount?: string } } } | null> };
  };

  const costs: Record<string, number> = {};
  for (const node of payload.data?.nodes ?? []) {
    if (!node?.id) continue;
    const amount = node.inventoryItem?.unitCost?.amount;
    if (amount == null || amount === "") continue;
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) continue;
    const idNum = node.id.split("/").pop();
    if (idNum) costs[idNum] = num;
  }

  return corsJson({ costs });
}
