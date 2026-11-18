/**
 * POST /api/funding/calc
 *
 * Called by the POS UI extension (and the admin `/app/rules` simulator) to
 * compute the funding amount for a cart under a given program.
 *
 * Request body (JSON):
 *   {
 *     program: "ADP" | "ODSP" | "ONTARIO_WORKS" | ...,
 *     line_items: [
 *       { id, sku?, variant_id?, product_type?, vendor?, tags?[], collection_ids?[], quantity, unit_price }
 *     ]
 *   }
 *
 * Auth: `Authorization: Bearer <POS session token>` is required in prod. The
 * shop domain is extracted from the token's `dest` claim — never trusted from
 * the body. Dev-only bypass via `ALLOW_UNAUTH_POS_CALC=true` env var + a
 * `shop_domain` in the body (for the admin simulator and test harness).
 *
 * Response (JSON): see CalcResult in app/lib/rules-engine.ts.
 */

import { json } from "@remix-run/node";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";

import prisma from "../db.server";
import { calcFunding, type CalcInput, type LineItem } from "../lib/rules-engine";
import { verifyPosSessionToken, PosAuthError } from "../lib/pos-auth.server";
import type { Program } from "@prisma/client";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function corsJson(data: unknown, init?: ResponseInit) {
  return json(data, { ...init, headers: { ...CORS_HEADERS, ...(init?.headers ?? {}) } });
}

const VALID_PROGRAMS: Program[] = ["ADP", "ODSP", "ONTARIO_WORKS", "PRIVATE_INSURANCE", "OTHER"];

export async function action({ request }: ActionFunctionArgs) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return corsJson({ error: "Method not allowed" }, { status: 405 });
  }

  // 1. Verify the POS session token. In dev with ALLOW_UNAUTH_POS_CALC=true
  //    and no Authorization header, auth returns null and shop_domain comes
  //    from the body (admin simulator path).
  let authResult: Awaited<ReturnType<typeof verifyPosSessionToken>>;
  try {
    authResult = await verifyPosSessionToken(request);
  } catch (e) {
    if (e instanceof PosAuthError) {
      return corsJson({ error: e.message }, { status: e.status });
    }
    throw e;
  }

  // 2. Parse body
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return corsJson({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = parseBody(body);
  if ("error" in parsed) {
    return corsJson({ error: parsed.error }, { status: 400 });
  }
  const { program, line_items } = parsed;

  // 3. Determine shop domain — token wins over body in prod; body only when
  //    auth returned null (dev bypass).
  const shopDomain = authResult?.shopDomain ?? parsed.shop_domain;
  if (!shopDomain) {
    return corsJson(
      { error: "shop_domain required when no POS session token is present" },
      { status: 400 },
    );
  }

  // 4. Load shop + rules, run engine
  const shop = await prisma.shop.findUnique({
    where: { shopifyDomain: shopDomain },
    select: { id: true, shopifyDomain: true, active: true },
  });
  if (!shop || !shop.active) {
    return corsJson({ error: `Unknown or inactive shop: ${shopDomain}` }, { status: 404 });
  }

  const rules = await prisma.fundingRule.findMany({
    where: { shopId: shop.id, program, active: true },
  });

  const input: CalcInput = { program, line_items };
  const result = calcFunding(input, rules);

  return corsJson(result);
}

export async function loader({ request }: LoaderFunctionArgs) {
  // Also answer OPTIONS/GET with CORS so preflight doesn't 405.
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  return corsJson({ error: "POST required" }, { status: 405 });
}

// ────────────────── input validation ──────────────────

function parseBody(
  body: unknown,
):
  | { shop_domain: string | undefined; program: Program; line_items: LineItem[] }
  | { error: string } {
  if (!body || typeof body !== "object") return { error: "Body must be a JSON object" };
  const b = body as Record<string, unknown>;

  // shop_domain is optional in the body — the authenticated path extracts it
  // from the POS session token's `dest` claim. Only the dev-bypass path reads
  // it from here.
  const shop_domain = typeof b.shop_domain === "string" ? b.shop_domain : undefined;

  const programRaw = b.program;
  if (typeof programRaw !== "string" || !VALID_PROGRAMS.includes(programRaw as Program)) {
    return { error: `program must be one of ${VALID_PROGRAMS.join(", ")}` };
  }
  const program = programRaw as Program;

  if (!Array.isArray(b.line_items) || b.line_items.length === 0) {
    return { error: "line_items must be a non-empty array" };
  }

  const line_items: LineItem[] = [];
  for (const [i, raw] of (b.line_items as unknown[]).entries()) {
    if (!raw || typeof raw !== "object") return { error: `line_items[${i}] must be an object` };
    const l = raw as Record<string, unknown>;
    const id = typeof l.id === "string" ? l.id : typeof l.sku === "string" ? l.sku : `line_${i}`;
    const quantity = typeof l.quantity === "number" ? l.quantity : Number(l.quantity);
    const unit_price = typeof l.unit_price === "number" ? l.unit_price : Number(l.unit_price);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { error: `line_items[${i}].quantity must be a positive number` };
    }
    if (!Number.isFinite(unit_price) || unit_price < 0) {
      return { error: `line_items[${i}].unit_price must be a non-negative number` };
    }
    line_items.push({
      id,
      sku: typeof l.sku === "string" ? l.sku : undefined,
      variant_id: typeof l.variant_id === "string" ? l.variant_id : undefined,
      product_type: typeof l.product_type === "string" ? l.product_type : undefined,
      vendor: typeof l.vendor === "string" ? l.vendor : undefined,
      tags: Array.isArray(l.tags) ? (l.tags as unknown[]).filter((t): t is string => typeof t === "string") : undefined,
      collection_ids: Array.isArray(l.collection_ids)
        ? (l.collection_ids as unknown[]).filter((t): t is string => typeof t === "string")
        : undefined,
      quantity,
      unit_price,
    });
  }

  return { shop_domain, program, line_items };
}

