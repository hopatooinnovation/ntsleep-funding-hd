// Scan every POS order and tag `needs-funding-review` if it's missing
// a funding_total attribute. Idempotent.
const { PrismaClient } = require("@prisma/client");
const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";
const TAG = "needs-funding-review";

async function gql(token, query, variables = {}) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query, variables }),
  });
  const j = await r.json();
  if (j.errors) throw new Error(JSON.stringify(j.errors));
  return j.data;
}
async function refreshAccessToken(prisma, session) {
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: process.env.SHOPIFY_API_KEY, client_secret: process.env.SHOPIFY_API_SECRET, grant_type: "refresh_token", refresh_token: session.refreshToken }),
  });
  if (!r.ok) throw new Error(`refresh failed: ${r.status}`);
  const data = await r.json();
  await prisma.session.update({ where: { id: session.id }, data: { accessToken: data.access_token, refreshToken: data.refresh_token ?? session.refreshToken, expires: new Date(Date.now() + (data.expires_in || 86400) * 1000) } });
  return data.access_token;
}
(async () => {
  const prisma = new PrismaClient();
  const session = await prisma.session.findFirst({ where: { shop: SHOP, isOnline: false }, orderBy: { expires: { sort: "desc", nulls: "last" } } });
  let token = session.accessToken;
  const test = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, { headers: { "X-Shopify-Access-Token": token } });
  if (!test.ok) token = await refreshAccessToken(prisma, session);

  const d = await gql(token, `{
    orders(first: 50, sortKey: CREATED_AT, reverse: true) {
      nodes {
        id name tags sourceName
        customAttributes { key value }
      }
    }
  }`);
  let tagged = 0, skipped = 0;
  for (const o of d.orders.nodes) {
    const attrs = Object.fromEntries((o.customAttributes || []).map((a) => [a.key, a.value]));
    const pick = (k) => attrs[`_${k}`] ?? attrs[k];
    const hasFunding = Number(pick("funding_total") || 0) > 0;
    const isPos = /^pos/i.test(o.sourceName || "");
    if (hasFunding) { skipped++; continue; }
    if (!isPos) { skipped++; continue; }
    if (o.tags.includes(TAG)) { console.log(`= ${o.name} already tagged`); continue; }
    const r = await gql(token, `mutation T($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`, { id: o.id, tags: [TAG] });
    if (r.tagsAdd.userErrors.length) { console.log(`✗ ${o.name}: ${JSON.stringify(r.tagsAdd.userErrors)}`); continue; }
    console.log(`✓ tagged ${o.name}`);
    tagged++;
  }
  console.log(`\nDone. tagged=${tagged}  skipped=${skipped}`);
  await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
