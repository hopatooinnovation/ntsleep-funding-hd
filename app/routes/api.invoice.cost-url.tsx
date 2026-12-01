/**
 * POST /api/invoice/cost-url  { orderId: "123..." }
 *
 * Called by the admin print-action extension. Validates the caller's POS /
 * admin session token, then returns an HMAC-signed public URL to the
 * cost-basis invoice renderer for the given order on this shop.
 *
 * Why the detour: Shopify's print-preview iframe loads `src` as a plain
 * HTTPS request — our Remix session cookie doesn't ride along. Instead we
 * mint a short-lived signed URL the public renderer validates on its own.
 *
 * Response: { url: "<signed public URL>" }
 */

import { json } from "@remix-run/node";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import crypto from "node:crypto";

import { verifyPosSessionToken, PosAuthError } from "../lib/pos-auth.server";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400",
};

function corsJson(data: unknown, init?: ResponseInit) {
  return json(data, { ...init, headers: { ...CORS_HEADERS, ...(init?.headers ?? {}) } });
}

// Sign (orderId | shop | exp) with the app's api secret — same secret the
// public renderer uses to verify. Default TTL is 10 years so the metafield
// URL stays valid for the life of the order; callers can pass a shorter
// window for ad-hoc preview links.
export function signCostInvoiceUrl(orderId: string, shop: string, ttlSeconds = 10 * 365 * 24 * 60 * 60) {
  const secret = process.env.SHOPIFY_API_SECRET || "";
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${orderId}|${shop}|${exp}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const u = new URL(`https://ntsleep-funding-platform.vercel.app/invoice/cost/${orderId}`);
  u.searchParams.set("shop", shop);
  u.searchParams.set("exp", String(exp));
  u.searchParams.set("sig", sig);
  return u.toString();
}

// v22: Patient invoice URL. Same HMAC scheme as the cost invoice — same
// secret, same payload format — but points at `/invoice/patient/:orderId`
// which renders funding separated from discounts (the change-order #1
// output). The signature validator in the renderer is shared.
export function signPatientInvoiceUrl(orderId: string, shop: string, ttlSeconds = 10 * 365 * 24 * 60 * 60) {
  const secret = process.env.SHOPIFY_API_SECRET || "";
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${orderId}|${shop}|${exp}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const u = new URL(`https://ntsleep-funding-platform.vercel.app/invoice/patient/${orderId}`);
  u.searchParams.set("shop", shop);
  u.searchParams.set("exp", String(exp));
  u.searchParams.set("sig", sig);
  return u.toString();
}

export async function action({ request }: ActionFunctionArgs) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "POST") {
    return corsJson({ error: "Method not allowed" }, { status: 405 });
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
  let body: { orderId?: string; shop_domain?: string } = {};
  try { body = await request.json(); } catch { /* empty body ok */ }

  const shop = authResult?.shopDomain ?? body.shop_domain;
  const orderId = String(body.orderId ?? "").trim();
  if (!shop) return corsJson({ error: "shop required" }, { status: 400 });
  if (!orderId) return corsJson({ error: "orderId required" }, { status: 400 });

  return corsJson({ url: signCostInvoiceUrl(orderId, shop) });
}

export async function loader({ request }: LoaderFunctionArgs) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  return corsJson({ error: "POST required" }, { status: 405 });
}
