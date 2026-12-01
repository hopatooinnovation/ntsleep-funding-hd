// Create pinned order metafield definitions on cpap-corner-dev so
// funding_programs / funding_total / funding_approval_numbers appear as
// native sortable/filterable columns in Shopify's Orders list + Reports.
//
// Reuses the expiring-offline-access-token refresh pattern.

const { PrismaClient } = require("@prisma/client");

const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

const DEFINITIONS = [
  {
    namespace: "custom",
    key: "funding_programs",
    name: "Funding programs",
    description: "Comma-separated list of funding sources applied at POS (ADP, ODSP, OW, Green Shield, etc.)",
    type: "single_line_text_field",
    ownerType: "ORDER",
    pin: true,
  },
  {
    namespace: "custom",
    key: "funding_total",
    name: "Funding total",
    description: "Total funded amount (sum of all programs) applied at POS, in CAD",
    type: "number_decimal",
    ownerType: "ORDER",
    pin: true,
  },
  {
    namespace: "custom",
    key: "funding_approval_numbers",
    name: "Funding approval numbers",
    description: "Pipe-separated approval numbers from each applied funding source",
    type: "single_line_text_field",
    ownerType: "ORDER",
    pin: true,
  },
  {
    namespace: "custom",
    key: "patient_balance",
    name: "Patient balance",
    description: "Patient copay collected at POS (order total minus total funding)",
    type: "number_decimal",
    ownerType: "ORDER",
    pin: true,
  },
  {
    namespace: "custom",
    key: "cost_invoice_url",
    name: "Cost Invoice (CPAP Corner)",
    description: "Signed URL to the branded cost-basis invoice (vendor cost + HST). Click to open — opens in a new tab.",
    type: "url",
    ownerType: "ORDER",
    pin: true,
  },
  {
    namespace: "custom",
    key: "checkout_decision",
    name: "Checkout decision",
    description: "Which Patient Checkout branch the staff member chose at POS: funded (funding applied), cash_sale (no funding needed, decided explicitly), or empty (bypassed the gate — see needs-funding-review tag).",
    type: "single_line_text_field",
    ownerType: "ORDER",
    pin: true,
  },
];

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

(async () => {
  const token = await getAccessToken();
  console.log(`→ Creating ${DEFINITIONS.length} metafield definitions on ${SHOP}`);
  for (const def of DEFINITIONS) {
    try {
      const d = await gql(token, `
        mutation defCreate($definition: MetafieldDefinitionInput!) {
          metafieldDefinitionCreate(definition: $definition) {
            createdDefinition { id namespace key name pinnedPosition }
            userErrors { field message code }
          }
        }`, { definition: def });
      const errs = d.metafieldDefinitionCreate.userErrors;
      if (errs && errs.length) {
        const taken = errs.find((e) => e.code === "TAKEN");
        if (taken) {
          console.log(`  = already exists: ${def.namespace}.${def.key}`);
          continue;
        }
        throw new Error(JSON.stringify(errs));
      }
      const created = d.metafieldDefinitionCreate.createdDefinition;
      console.log(`  ✓ ${created.namespace}.${created.key} (${created.name})  pin=${created.pinnedPosition}`);
    } catch (e) {
      console.error(`  ✗ ${def.namespace}.${def.key}: ${e.message}`);
    }
  }
  console.log("\n✓ Done.");
})().catch((e) => { console.error(e); process.exit(1); });
