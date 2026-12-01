// Create a test paid order on cpap-corner-dev with funding cart attributes,
// as if the POS extension had applied $150 ADP to a $499 CPAP machine.
// Exercises: orders/create + orders/paid webhook → metafield writes → review-tag removal.
//
//   node scripts/create-test-funding-order.cjs             # default: ADP $150 funded
//   node scripts/create-test-funding-order.cjs --no-funding # POS-style order w/ NO funding
//                                                            (should get needs-funding-review tag)

const { PrismaClient } = require("@prisma/client");
const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

const NO_FUNDING = process.argv.includes("--no-funding");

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
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.SHOPIFY_API_KEY, client_secret: process.env.SHOPIFY_API_SECRET,
      grant_type: "refresh_token", refresh_token: session.refreshToken,
    }),
  });
  if (!r.ok) throw new Error(`refresh failed: ${r.status}`);
  const data = await r.json();
  await prisma.session.update({ where: { id: session.id }, data: {
    accessToken: data.access_token, refreshToken: data.refresh_token ?? session.refreshToken,
    expires: new Date(Date.now() + (data.expires_in || 86400) * 1000),
  }});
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
  } finally { await prisma.$disconnect(); }
}

(async () => {
  const token = await getAccessToken();

  // 1. Find any active product variant to use as the line item.
  const q = await gql(token, `{
    products(first: 1, query: "status:active") {
      nodes {
        title
        variants(first: 1) { nodes { id title price } }
      }
    }
  }`);
  const product = q.products.nodes[0];
  if (!product || !product.variants.nodes[0]) throw new Error("No active products found on cpap-corner-dev");
  const variant = product.variants.nodes[0];
  const price = Number(variant.price);
  console.log(`Line item: ${product.title} — ${variant.title} @ $${price.toFixed(2)}`);

  // 2. Build cart attributes. These mimic what POS funding extension writes (post-v22, _ prefix).
  const fundingTotal = NO_FUNDING ? 0 : Math.min(150, price); // $150 ADP, capped at price
  const appliedSources = NO_FUNDING ? [] : [{
    sourceKey: "ADP",
    label: "ADP",
    amount: fundingTotal,
    approvalNumber: "",
    clientNumber: "",
  }];

  const attrs = {
    _funding_sources_json: JSON.stringify(appliedSources),
    _funding_total: String(fundingTotal),
    _funding_programs: appliedSources.map((s) => s.sourceKey).join(","),
    _funding_applied_at: fundingTotal > 0 ? new Date().toISOString() : "",
    _created_by: "test-script",
    _pos_location_id: "test-location",
    _pos_shop_domain: SHOP,
  };
  const customAttributes = Object.entries(attrs)
    .filter(([, v]) => v !== "")
    .map(([key, value]) => ({ key, value }));

  // 3. Create the order directly (write_orders scope). orderCreate creates
  // it as unpaid, then we mark the transaction paid via orderMarkAsPaid.
  const orderInput = {
    lineItems: [{ variantId: variant.id, quantity: 1 }],
    customAttributes,
    tags: ["test-funding-order"],
    financialStatus: "PAID",
  };
  if (fundingTotal > 0) {
    orderInput.discountCode = {
      itemFixedDiscountCode: {
        amountSet: { shopMoney: { amount: fundingTotal.toFixed(2), currencyCode: "USD" } },
        code: `FUNDING-ADP-${Date.now()}`,
      },
    };
  }
  // Add a transaction so the order is actually paid (fires orders/paid webhook).
  const netTotal = Math.max(0, price - fundingTotal);
  orderInput.transactions = [{
    kind: "SALE",
    status: "SUCCESS",
    amountSet: { shopMoney: { amount: netTotal.toFixed(2), currencyCode: "USD" } },
  }];

  const created = await gql(token, `
    mutation($order: OrderCreateOrderInput!) {
      orderCreate(order: $order) {
        order { id name sourceName tags totalPrice }
        userErrors { field message }
      }
    }`, { order: orderInput });
  if (created.orderCreate.userErrors.length) {
    console.error("orderCreate errors:", created.orderCreate.userErrors);
    process.exit(1);
  }
  const order = created.orderCreate.order;
  console.log("");
  console.log("Order created:");
  console.log(`  Name:     ${order.name}`);
  console.log(`  ID:       ${order.id}`);
  console.log(`  Source:   ${order.sourceName || "(admin)"}`);
  console.log(`  Tags:     ${order.tags.join(", ") || "(none)"}`);
  console.log(`  Funding:  ${NO_FUNDING ? "NONE (expect needs-funding-review tag)" : `$${fundingTotal.toFixed(2)} ADP`}`);
  console.log("");
  console.log(`Admin: https://${SHOP.replace(".myshopify.com", "")}.myshopify.com/admin/orders/${order.id.split("/").pop()}`);
  console.log("");
  console.log("Give the webhook ~5-10s, then check:");
  console.log("  node scripts/check-funding-metafields.cjs");
  console.log("  node scripts/check-order-tags.cjs");
})();
