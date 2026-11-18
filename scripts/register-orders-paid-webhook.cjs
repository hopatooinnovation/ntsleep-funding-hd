// Register the orders/paid webhook directly on the shop via Admin API,
// bypassing the app-config propagation path. Idempotent — if it already
// exists at this URL, it leaves it alone.

const { PrismaClient } = require("@prisma/client");
const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";
const SUBSCRIPTIONS = [
  { topic: "ORDERS_PAID",   callbackUrl: "https://ntsleep-funding-platform.vercel.app/webhooks/orders/paid" },
  { topic: "ORDERS_CREATE", callbackUrl: "https://ntsleep-funding-platform.vercel.app/webhooks/orders/paid" },
];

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
    body: JSON.stringify({ client_id: process.env.SHOPIFY_API_KEY, client_secret: process.env.SHOPIFY_API_SECRET, grant_type: "refresh_token", refresh_token: session.refreshToken }),
  });
  if (!r.ok) throw new Error(`refresh failed: ${r.status}`);
  const data = await r.json();
  await prisma.session.update({ where: { id: session.id }, data: { accessToken: data.access_token, refreshToken: data.refresh_token ?? session.refreshToken, expires: new Date(Date.now() + (data.expires_in || 86400) * 1000) } });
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

  const list = await gql(token, `{
    webhookSubscriptions(first: 50) {
      nodes {
        id topic
        endpoint { ... on WebhookHttpEndpoint { callbackUrl } }
      }
    }
  }`);
  const existing = list.webhookSubscriptions.nodes;

  for (const s of SUBSCRIPTIONS) {
    const hit = existing.find(
      (n) => n.topic === s.topic && n.endpoint?.callbackUrl === s.callbackUrl,
    );
    if (hit) {
      console.log(`= already registered: ${s.topic}  →  ${s.callbackUrl}`);
      continue;
    }
    const res = await gql(token, `
      mutation Create($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
        webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) {
          webhookSubscription { id topic endpoint { ... on WebhookHttpEndpoint { callbackUrl } } }
          userErrors { field message }
        }
      }`, {
      topic: s.topic,
      sub: { callbackUrl: s.callbackUrl, format: "JSON" },
    });
    const out = res.webhookSubscriptionCreate;
    if (out.userErrors.length) {
      console.error(`✗ ${s.topic}:`, JSON.stringify(out.userErrors, null, 2));
      continue;
    }
    const w = out.webhookSubscription;
    console.log(`✓ registered ${w.topic}  →  ${w.endpoint.callbackUrl}  (${w.id})`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
