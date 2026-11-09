/**
 * Smoke test for pos-auth.server.ts.
 *
 * Compiles the TS file via esbuild, then mints a valid Shopify-style POS
 * session token with `jose` and verifies the full path:
 *   - valid token → returns { shopDomain, userId }
 *   - missing header + bypass off → rejects
 *   - missing header + bypass on → returns null
 *   - wrong audience → rejects
 *   - expired token → rejects
 *   - non-myshopify dest → rejects
 */

const path = require("path");
const fs = require("fs");
const esbuild = require(path.join(process.cwd(), "node_modules/esbuild"));
const { SignJWT } = require(path.join(process.cwd(), "node_modules/jose"));

const SECRET = "test-secret-32-bytes-abcdefghijklm";
const API_KEY = "test-api-key-1234567890";
const SHOP_DOMAIN = "cpap-corner-dev.myshopify.com";

// Compile pos-auth.server.ts
const src = fs.readFileSync(
  path.join(process.cwd(), "app/lib/pos-auth.server.ts"),
  "utf8",
);
const compiled = esbuild.transformSync(src, {
  loader: "ts",
  format: "cjs",
  target: "node20",
});
// Compile next to the test script so Node resolves node_modules correctly.
const tmp = path.join(__dirname, ".pos-auth.compiled.cjs");
fs.writeFileSync(tmp, compiled.code);
const { verifyPosSessionToken, PosAuthError } = require(tmp);
process.on("exit", () => { try { fs.unlinkSync(tmp); } catch {} });

const encoder = new TextEncoder();

async function mintToken(claims = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    dest: `https://${SHOP_DOMAIN}`,
    sub: "staff-42",
    sid: "sess-99",
    ...claims,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now)
    .setNotBefore(now - 10)
    .setExpirationTime(claims.exp ?? now + 60)
    .setAudience(claims.aud ?? API_KEY)
    .sign(encoder.encode(SECRET));
}

function makeReq(auth) {
  return new Request("http://localhost/api/funding/calc", {
    method: "POST",
    headers: auth ? { Authorization: `Bearer ${auth}` } : {},
  });
}

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`✓ PASS  ${name}`); pass++; }
  else { console.log(`✗ FAIL  ${name}  ${detail || ''}`); fail++; }
}

async function run() {
  process.env.SHOPIFY_API_SECRET = SECRET;
  process.env.SHOPIFY_API_KEY = API_KEY;
  process.env.ALLOW_UNAUTH_POS_CALC = "false";

  // 1. valid token
  const good = await mintToken();
  const r1 = await verifyPosSessionToken(makeReq(good));
  check("valid token → shopDomain extracted", r1?.shopDomain === SHOP_DOMAIN, `got ${r1?.shopDomain}`);
  check("valid token → userId extracted", r1?.userId === "staff-42", `got ${r1?.userId}`);

  // 2. missing header, bypass off
  try {
    await verifyPosSessionToken(makeReq(null));
    check("no header + bypass off → rejects", false, "did not throw");
  } catch (e) {
    check("no header + bypass off → rejects 401", e instanceof PosAuthError && e.status === 401);
  }

  // 3. missing header, bypass on
  process.env.ALLOW_UNAUTH_POS_CALC = "true";
  const r3 = await verifyPosSessionToken(makeReq(null));
  check("no header + bypass on → null (dev fallback)", r3 === null);
  process.env.ALLOW_UNAUTH_POS_CALC = "false";

  // 4. wrong audience
  const wrongAud = await mintToken({ aud: "different-api-key" });
  try {
    await verifyPosSessionToken(makeReq(wrongAud));
    check("wrong aud → rejects", false, "did not throw");
  } catch (e) {
    check("wrong aud → rejects 401", e instanceof PosAuthError && e.status === 401);
  }

  // 5. expired token
  const expired = await mintToken({ exp: Math.floor(Date.now() / 1000) - 3600 });
  try {
    await verifyPosSessionToken(makeReq(expired));
    check("expired → rejects", false, "did not throw");
  } catch (e) {
    check("expired → rejects 401", e instanceof PosAuthError && e.status === 401);
  }

  // 6. non-myshopify dest
  const now = Math.floor(Date.now() / 1000);
  const badDest = await new SignJWT({
    dest: "https://evil.example.com",
    sub: "x",
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .setAudience(API_KEY)
    .sign(encoder.encode(SECRET));
  try {
    await verifyPosSessionToken(makeReq(badDest));
    check("non-myshopify dest → rejects", false, "did not throw");
  } catch (e) {
    check("non-myshopify dest → rejects 401", e instanceof PosAuthError && e.status === 401);
  }

  // 7. tampered signature
  const tampered = good.slice(0, -5) + "XXXXX";
  try {
    await verifyPosSessionToken(makeReq(tampered));
    check("tampered signature → rejects", false, "did not throw");
  } catch (e) {
    check("tampered signature → rejects 401", e instanceof PosAuthError && e.status === 401);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

run().catch((e) => { console.error(e); process.exit(1); });
