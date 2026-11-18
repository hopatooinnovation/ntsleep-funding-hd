// Verify the orders/paid subscription is actually registered on Shopify.
const { PrismaClient } = require("@prisma/client");
const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

async function gql(token, query) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query }),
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
    webhookSubscriptions(first: 50) {
      nodes {
        id topic createdAt
        endpoint {
          __typename
          ... on WebhookHttpEndpoint { callbackUrl }
          ... on WebhookEventBridgeEndpoint { arn }
          ... on WebhookPubSubEndpoint { pubSubProject pubSubTopic }
        }
      }
    }
    currentAppInstallation {
      id
    }
  }`);

  console.log("All webhookSubscriptions on shop:");
  console.log(JSON.stringify(d.webhookSubscriptions, null, 2));
  console.log("\ncurrentAppInstallation:", d.currentAppInstallation?.id);
  await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
