// Backfill custom.cost_invoice_url metafield on every existing order on
// cpap-corner-dev. One row per order; value is an HMAC-signed public URL
// to the branded cost-basis invoice renderer (10-year TTL).
//
// Idempotent: metafieldsSet with the same (ownerId, namespace, key) just
// overwrites, which is what we want when re-running after a secret rotation.

const { PrismaClient } = require("@prisma/client");
const crypto = require("node:crypto");

const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";
const BACKEND = "https://ntsleep-funding-platform.vercel.app";

function signCostInvoiceUrl(orderId, shop, ttl = 10 * 365 * 24 * 60 * 60) {
  const secret = process.env.SHOPIFY_API_SECRET;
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
  const j = await r.json();
  if (j.errors) { console.error(JSON.stringify(j.errors, null, 2)); throw new Error("GraphQL failed"); }
  return j.data;
}

(async () => {
  const prisma = new PrismaClient();
  const s = await prisma.session.findFirst({ where: { shop: SHOP, isOnline: false }, orderBy: { expires: { sort: "desc", nulls: "last" } } });
  let token = s.accessToken;
  const probe = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, { headers: { "X-Shopify-Access-Token": token } });
  if (!probe.ok) token = await refresh(prisma, s);
  await prisma.$disconnect();

  const data = await gql(token, `{ orders(first: 50, reverse: true) { nodes { id name } } }`);
  const orders = data.orders.nodes;
  console.log(`Backfilling ${orders.length} orders…\n`);

  for (const o of orders) {
    const numeric = o.id.split("/").pop();
    const url = signCostInvoiceUrl(numeric, SHOP);
    const res = await gql(token, `mutation($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id }
        userErrors { field message code }
      }
    }`, {
      metafields: [{
        ownerId: o.id,
        namespace: "custom",
        key: "cost_invoice_url",
        type: "url",
        value: url,
      }],
    });
    const errs = res.metafieldsSet.userErrors;
    if (errs.length) {
      console.log(`${o.name.padEnd(8)} ✗  ${errs[0].message}`);
    } else {
      console.log(`${o.name.padEnd(8)} ✓  ${res.metafieldsSet.metafields[0]?.id}`);
    }
  }
})();
