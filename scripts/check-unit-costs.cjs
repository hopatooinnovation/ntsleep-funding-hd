const { PrismaClient } = require("@prisma/client");
const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

async function refresh(prisma, session) {
  const r = await fetch(`https://${SHOP}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.SHOPIFY_API_KEY,
      client_secret: process.env.SHOPIFY_API_SECRET,
      grant_type: "refresh_token",
      refresh_token: session.refreshToken,
    }),
  });
  if (!r.ok) throw new Error(`refresh failed: ${r.status}`);
  const data = await r.json();
  await prisma.session.update({
    where: { id: session.id },
    data: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? session.refreshToken,
      expires: new Date(Date.now() + (data.expires_in || 86400) * 1000),
    },
  });
  return data.access_token;
}

(async () => {
  const prisma = new PrismaClient();
  const s = await prisma.session.findFirst({
    where: { shop: SHOP, isOnline: false },
    orderBy: { expires: { sort: "desc", nulls: "last" } },
  });
  let token = s.accessToken;
  const probe = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, {
    headers: { "X-Shopify-Access-Token": token },
  });
  if (!probe.ok) token = await refresh(prisma, s);
  await prisma.$disconnect();

  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({
      query: `{ products(first:10, query:"status:active") { nodes { title variants(first:1) { nodes { id price inventoryItem { unitCost { amount } } } } } } }`,
    }),
  });
  const j = await r.json();
  if (j.errors) { console.error(JSON.stringify(j.errors)); return; }
  for (const p of j.data.products.nodes) {
    const v = p.variants.nodes[0];
    const cost = v.inventoryItem?.unitCost?.amount;
    console.log(p.title.padEnd(50), `price=$${v.price}`, `cost=${cost ? "$" + cost : "NOT SET"}`);
  }
})();
