/**
 * Shopify POS session-token verification.
 *
 * POS UI extensions mint a JWT via `api.session.getSessionToken()` and send it
 * on each request as `Authorization: Bearer <jwt>`. The JWT is signed HS256
 * with the app's API secret and carries claims identifying the shop, user,
 * and app. Server verifies before trusting anything.
 *
 * Claims we care about:
 *   - aud  — the app's Shopify API key (SHOPIFY_API_KEY); must match
 *   - dest — "https://<shop>.myshopify.com"; we extract <shop>.myshopify.com
 *   - exp  — expiration (unix seconds); must be in the future
 *   - nbf  — not-before (unix seconds); must be in the past
 *   - sub  — Shopify staff user id (optional for POS)
 *
 * See: https://shopify.dev/docs/apps/build/authentication-authorization/session-tokens
 */

import { jwtVerify } from "jose";

const encoder = new TextEncoder();

export interface PosAuthResult {
  shopDomain: string;
  userId?: string;
  sessionId?: string;
}

export class PosAuthError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PosAuthError";
  }
}

/**
 * Verifies a Shopify POS session token on an incoming Remix request.
 *
 * Throws `PosAuthError` (with HTTP status) on any failure. Callers should
 * map that to a `json({ error }, { status })` response.
 *
 * Dev bypass: when `ALLOW_UNAUTH_POS_CALC === "true"` AND no Authorization
 * header is present, the function returns null. The route then falls back
 * to reading `shop_domain` from the request body. Intended ONLY for local
 * dev and the admin simulator — never enable in production.
 */
export async function verifyPosSessionToken(request: Request): Promise<PosAuthResult | null> {
  const authHeader = request.headers.get("Authorization") ?? "";
  const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();

  // Dev bypass — only when explicitly opted in AND no header provided.
  if (!bearer) {
    if (process.env.ALLOW_UNAUTH_POS_CALC === "true") {
      return null; // caller reads shop_domain from body
    }
    throw new PosAuthError(401, "Missing Authorization: Bearer <token> header");
  }

  const secret = process.env.SHOPIFY_API_SECRET;
  const apiKey = process.env.SHOPIFY_API_KEY;
  if (!secret || !apiKey) {
    // Hard-fail on the server side so this isn't silently permissive if env is
    // misconfigured. Operator-facing error, not user-facing — do not leak
    // details to the POS client.
    console.error("[pos-auth] SHOPIFY_API_SECRET or SHOPIFY_API_KEY missing");
    throw new PosAuthError(500, "Server not configured");
  }

  let payload: Awaited<ReturnType<typeof jwtVerify>>["payload"];
  try {
    const result = await jwtVerify(bearer, encoder.encode(secret), {
      algorithms: ["HS256"],
      audience: apiKey,
      clockTolerance: 30, // seconds of skew tolerated
    });
    payload = result.payload;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new PosAuthError(401, `Invalid session token: ${msg}`);
  }

  const dest = typeof payload.dest === "string" ? payload.dest : "";
  const shopDomain = dest.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shopDomain)) {
    throw new PosAuthError(401, "Session token 'dest' is not a valid myshopify.com domain");
  }

  return {
    shopDomain,
    userId: typeof payload.sub === "string" ? payload.sub : undefined,
    sessionId: typeof payload.sid === "string" ? payload.sid : undefined,
  };
}
