// Seed unit costs on a handful of cpap-corner-dev variants so the
// POS "Cost Price" tile has something to show. Costs are rough demo
// values (cost ≈ 50% of retail) — adjust for real testing.
const { PrismaClient } = require("@prisma/client");
const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

// product title → cost (demo)
const SEEDS = {
  "ResMed AirSense 11 CPAP Machine": 500.0,
  "ResMed AirFit F30i Mask": 90.0,
  "AirSense 11 AutoSet": 650.0,
  "AirSense 10 AutoSet": 540.0,
  "AirFit N20 Nasal Mask": 110.0,
};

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
  const s = await prisma.session.findFirst({
    where: { shop: SHOP, isOnline: false },
    orderBy: { expires: { sort: "desc", nulls: "last" } },
  });
  let token = s.accessToken;
  const probe = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, { headers: { "X-Shopify-Access-Token": token } });
  if (!probe.ok) token = await refresh(prisma, s);
  await prisma.$disconnect();

  // 1. Find the variants by product title.
  const titleQuery = Object.keys(SEEDS).map((t) => `title:"${t.replace(/"/g, '\\"')}"`).join(" OR ");
  const data = await gql(token, `query($q: String!) {
    products(first: 50, query: $q) {
      nodes { title variants(first: 1) { nodes { id inventoryItem { id unitCost { amount } } } } }
    }
  }`, { q: titleQuery });

  for (const p of data.products.nodes) {
    const target = SEEDS[p.title];
    if (target == null) continue;
    const v = p.variants.nodes[0];
    const inventoryItemId = v.inventoryItem.id;
    const existing = v.inventoryItem.unitCost?.amount;
    if (existing && Number(existing) === target) {
      console.log(`${p.title}: already $${target} — skip`);
      continue;
    }
    const upd = await gql(token, `mutation($id: ID!, $input: InventoryItemInput!) {
      inventoryItemUpdate(id: $id, input: $input) {
        inventoryItem { id unitCost { amount } }
        userErrors { field message }
      }
    }`, { id: inventoryItemId, input: { cost: target.toFixed(2) } });
    if (upd.inventoryItemUpdate.userErrors.length) {
      console.error(`${p.title}:`, upd.inventoryItemUpdate.userErrors);
    } else {
      console.log(`${p.title}: set cost → $${upd.inventoryItemUpdate.inventoryItem.unitCost.amount}`);
    }
  }
})();
