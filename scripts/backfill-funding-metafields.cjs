// Backfill: find every existing order on cpap-corner-dev that has a
// funding_total cart attribute and mirror it + the related funding attrs
// into the pinned order metafields.
//
// Idempotent — metafieldsSet is upsert-style (overwrites if present).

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
  if (j.errors) {
    console.error("GraphQL errors:", JSON.stringify(j.errors, null, 2));
    throw new Error("GraphQL request failed");
  }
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
  await prisma.session.update({
    where: { id: session.id },
    data: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? session.refreshToken,
      expires: expiresAt,
    },
  });
  return data.access_token;
}

async function getAccessToken() {
  const prisma = new PrismaClient();
  try {
    const session = await prisma.session.findFirst({
      where: { shop: SHOP, isOnline: false },
      orderBy: { expires: { sort: "desc", nulls: "last" } },
    });
    if (!session) throw new Error(`No Prisma session for ${SHOP}`);
    const test = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, {
      headers: { "X-Shopify-Access-Token": session.accessToken },
    });
    if (test.ok) return session.accessToken;
    console.log("  refreshing access token…");
    return await refreshAccessToken(prisma, session);
  } finally {
    await prisma.$disconnect();
  }
}

async function run() {
  const token = await getAccessToken();
  console.log(`→ Backfilling funding metafields on ${SHOP}`);

  let cursor = null;
  let pages = 0;
  let touched = 0;
  let skipped = 0;
  let failed = 0;

  while (true) {
    const d = await gql(token, `
      query B($cursor: String) {
        orders(first: 100, after: $cursor, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id name
            subtotalPriceSet { shopMoney { amount } }
            customAttributes { key value }
          }
        }
      }`, { cursor });

    const page = d.orders;
    for (const o of page.nodes) {
      const attrs = Object.fromEntries((o.customAttributes || []).map((a) => [a.key, a.value]));
      const pick = (k) => attrs[`_${k}`] ?? attrs[k]; // new _-prefixed first, fall back to old
      const fundingTotal = Number(pick("funding_total") || 0);
      if (!fundingTotal) { skipped++; continue; }
      const subtotal = Number(o.subtotalPriceSet?.shopMoney?.amount || 0);
      const patientBalance = Math.max(0, subtotal - fundingTotal);

      const metafields = [
        { ownerId: o.id, namespace: "custom", key: "funding_programs",         type: "single_line_text_field", value: String(pick("funding_programs") || "") },
        { ownerId: o.id, namespace: "custom", key: "funding_total",            type: "number_decimal",         value: fundingTotal.toFixed(2) },
        { ownerId: o.id, namespace: "custom", key: "funding_approval_numbers", type: "single_line_text_field", value: String(pick("funding_approval_numbers") || "") },
        { ownerId: o.id, namespace: "custom", key: "patient_balance",          type: "number_decimal",         value: patientBalance.toFixed(2) },
      ].filter((m) => m.value !== "" && m.value != null);

      try {
        const w = await gql(token, `
          mutation Set($metafields: [MetafieldsSetInput!]!) {
            metafieldsSet(metafields: $metafields) {
              userErrors { field message code }
            }
          }`, { metafields });
        const errs = w.metafieldsSet.userErrors;
        if (errs.length) { console.log(`  ✗ ${o.name}: ${JSON.stringify(errs)}`); failed++; }
        else { console.log(`  ✓ ${o.name}  funding=${fundingTotal.toFixed(2)} patient=${patientBalance.toFixed(2)} programs="${attrs.funding_programs || ''}"`); touched++; }
      } catch (e) {
        console.log(`  ✗ ${o.name}: ${e.message}`); failed++;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    if (!page.pageInfo.hasNextPage) break;
    cursor = page.pageInfo.endCursor;
    pages++;
    if (pages > 25) { console.log("(stopping at 25 pages / 2,500 orders)"); break; }
  }

  console.log(`\n✓ Done. mirrored=${touched}  skipped-no-funding=${skipped}  failed=${failed}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
