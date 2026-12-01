// Quick diagnostic: print the 5 newest orders with their funding
// cart attributes AND their metafield values, so we can see where
// the mirror broke.

const { PrismaClient } = require("@prisma/client");

const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

async function gql(token, query, variables = {}) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) { console.error("GraphQL errors:", JSON.stringify(j.errors, null, 2)); throw new Error("GraphQL failed"); }
  return j.data;
}

async function refreshAccessToken(prisma, session) {
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.SHOPIFY_API_KEY,
      client_secret: process.env.SHOPIFY_API_SECRET,
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    }),
  });
  if (!r.ok) throw new Error(`Token refresh failed (${r.status}): ${await r.text()}`);
  const data = await r.json();
  const expiresAt = new Date(Date.now() + (data.expires_in || 86400) * 1000);
  await prisma.session.update({ where: { id: session.id }, data: { accessToken: data.access_token, refreshToken: data.refresh_token ?? session.refreshToken, expires: expiresAt } });
  return data.access_token;
}

async function getAccessToken() {
  const prisma = new PrismaClient();
  try {
    const session = await prisma.session.findFirst({ where: { shop: SHOP, isOnline: false }, orderBy: { expires: { sort: "desc", nulls: "last" } } });
    if (!session) throw new Error(`No Prisma session for ${SHOP}`);
    const test = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, { headers: { "X-Shopify-Access-Token": session.accessToken } });
    if (test.ok) return session.accessToken;
    return await refreshAccessToken(prisma, session);
  } finally {
    await prisma.$disconnect();
  }
}

(async () => {
  const token = await getAccessToken();
  const d = await gql(token, `
    query {
      orders(first: 6, sortKey: CREATED_AT, reverse: true) {
        nodes {
          id name createdAt displayFinancialStatus
          subtotalPriceSet { shopMoney { amount } }
          totalPriceSet { shopMoney { amount } }
          customAttributes { key value }
          metafields(first: 10, namespace: "custom") { nodes { key value type } }
        }
      }
    }`);

  for (const o of d.orders.nodes) {
    console.log(`\n═══ ${o.name}  (${o.displayFinancialStatus})  created=${o.createdAt}`);
    console.log(`    subtotal=$${o.subtotalPriceSet?.shopMoney?.amount}  total=$${o.totalPriceSet?.shopMoney?.amount}`);
    console.log(`    id=${o.id}`);
    const attrs = o.customAttributes || [];
    const fundAttrs = attrs.filter((a) => /^_?funding|^_?pos_|^_?created_by/.test(a.key));
    console.log(`    cart funding attrs: ${fundAttrs.length === 0 ? "(none)" : ""}`);
    for (const a of fundAttrs) console.log(`      • ${a.key} = ${a.value}`);
    const mfs = o.metafields?.nodes || [];
    const fundMfs = mfs.filter((m) => /^funding|patient/.test(m.key));
    console.log(`    custom.* metafields: ${fundMfs.length === 0 ? "(NONE — mirror missing)" : ""}`);
    for (const m of fundMfs) console.log(`      • custom.${m.key} = ${m.value}  (${m.type})`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
