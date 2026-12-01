// End-to-end test: write cost_invoice_url metafield to order #1013,
// read it back, then HTTP-fetch the signed URL to verify the public
// invoice route renders (status 200) instead of spinning.
//
// Uses the same signCostInvoiceUrl logic as the webhook / API route.

const { PrismaClient } = require("@prisma/client");
const crypto = require("node:crypto");

const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";
const ORDER_GID = "gid://shopify/Order/19037749477597";
const ORDER_NUMERIC = "19037749477597";
const BACKEND = "https://ntsleep-funding-platform.vercel.app";

function signCostInvoiceUrl(orderId, shop, ttl = 10 * 365 * 24 * 60 * 60) {
  const secret = process.env.SHOPIFY_API_SECRET || "";
  const exp = Math.floor(Date.now() / 1000) + ttl;
  const payload = `${orderId}|${shop}|${exp}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  const u = new URL(`${BACKEND}/invoice/cost/${orderId}`);
  u.searchParams.set("shop", shop);
  u.searchParams.set("exp", String(exp));
  u.searchParams.set("sig", sig);
  return u.toString();
}

async function refresh(prisma, s) {
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.SHOPIFY_API_KEY,
      client_secret: process.env.SHOPIFY_API_SECRET,
      grant_type: "refresh_token",
      refresh_token: s.refreshToken,
    }),
  });
  if (!r.ok) throw new Error(`refresh ${r.status}`);
  const data = await r.json();
  await prisma.session.update({
    where: { id: s.id },
    data: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? s.refreshToken,
      expires: new Date(Date.now() + (data.expires_in || 86400) * 1000),
    },
  });
  return data.access_token;
}

async function gql(token, query, variables = {}) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  return r.json();
}

(async () => {
  console.log("── 1. Minting signed URL ──");
  const signed = signCostInvoiceUrl(ORDER_NUMERIC, SHOP);
  console.log("URL ends with sig:", signed.slice(-80));

  console.log("\n── 2. Writing metafield to order #1013 ──");
  const prisma = new PrismaClient();
  const s = await prisma.session.findFirst({ where: { shop: SHOP, isOnline: false }, orderBy: { expires: { sort: "desc", nulls: "last" } } });
  let token = s.accessToken;
  const probe = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, { headers: { "X-Shopify-Access-Token": token } });
  if (!probe.ok) token = await refresh(prisma, s);
  await prisma.$disconnect();

  const write = await gql(token, `mutation($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields { id key namespace type value }
      userErrors { field message code }
    }
  }`, {
    metafields: [{
      ownerId: ORDER_GID,
      namespace: "custom",
      key: "cost_invoice_url",
      type: "url",
      value: signed,
    }],
  });
  if (!write.data?.metafieldsSet) {
    console.error("MUTATION FAILED. Raw response:", JSON.stringify(write, null, 2));
    process.exit(1);
  }
  if (write.data.metafieldsSet.userErrors?.length) {
    console.error("WRITE ERRORS:", JSON.stringify(write.data.metafieldsSet.userErrors, null, 2));
    process.exit(1);
  }
  console.log("Wrote:", write.data.metafieldsSet.metafields[0]);

  console.log("\n── 3. Reading it back ──");
  const read = await gql(token, `{
    order(id: "${ORDER_GID}") {
      name
      metafield(namespace: "custom", key: "cost_invoice_url") { id namespace key type value }
    }
  }`);
  const mf = read.data?.order?.metafield;
  if (!mf) { console.error("Not found on order"); process.exit(1); }
  console.log(`${read.data.order.name}:`, mf.namespace + "." + mf.key, "=", mf.value.slice(0, 80) + "...");

  console.log("\n── 4. HTTP-fetching the signed invoice URL ──");
  const resp = await fetch(mf.value);
  console.log(`HTTP ${resp.status} ${resp.statusText}`);
  const body = await resp.text();
  const hasBrand = body.includes("CPAP Corner") && body.includes("Hospital Division");
  const hasOrderName = body.includes("#1013");
  const hasCost = body.includes("Cost") || body.includes("cost");
  console.log(`  Body size: ${body.length} bytes`);
  console.log(`  Contains "CPAP Corner" + "Hospital Division": ${hasBrand ? "YES" : "NO"}`);
  console.log(`  Contains "#1013": ${hasOrderName ? "YES" : "NO"}`);
  console.log(`  Contains "Cost": ${hasCost ? "YES" : "NO"}`);
  if (resp.status === 200 && hasBrand && hasOrderName) {
    console.log("\n✓ END-TO-END PASS — invoice renders, no spinner, brand + order correct.");
  } else {
    console.log("\n✗ FAIL — see above.");
    process.exit(1);
  }
})();
