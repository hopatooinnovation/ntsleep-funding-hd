// scripts/import-cpapcorner-products.cjs
//
// Imports CPAP Corner's public product showcase into cpap-corner-dev as real
// Shopify products, creates 3 POS-friendly collections, links products, and
// publishes everything to the Point of Sale sales channel.
//
// Reads the installed NTSleep app's access token from the Prisma Session
// table (local DB access only — token never leaves this machine).
//
// Run:   cd ~/Projects/ntsleep && node scripts/import-cpapcorner-products.cjs
// Re-run safe: existing products (matched by title) are skipped.

const { PrismaClient } = require("@prisma/client");

const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

// ─── Product catalog (sourced from cpapcorner.ca/blank-1-1) ─────────────────
// Prices are demo defaults — adjust in Admin or edit and rerun.
const PRODUCTS = [
  // --- CPAP machines ---
  { title: "AirSense 11 AutoSet",
    vendor: "ResMed", type: "CPAP Machine", price: "1299.00",
    tags: ["cpap-package","machine","brand-resmed","adp-eligible","starter"],
    sku: "RES-AS11-AS",
    desc: "Newest generation ResMed CPAP with quiet operation, integrated humidification, and advanced tracking." },
  { title: "AirSense 10 AutoSet",
    vendor: "ResMed", type: "CPAP Machine", price: "1099.00",
    tags: ["cpap-package","machine","brand-resmed","adp-eligible","starter"],
    sku: "RES-AS10-AS",
    desc: "Long-time favorite known for reliable performance, a user-friendly design, and proven comfort." },
  { title: "DreamStation 2 Auto Advanced",
    vendor: "Philips Respironics", type: "CPAP Machine", price: "1199.00",
    tags: ["cpap-package","machine","brand-philips","adp-eligible","starter"],
    sku: "PHI-DS2-AA",
    desc: "A compact, easy-to-use CPAP machine with automatic pressure adjustments and a modern touchscreen interface." },
  { title: "AirMini Auto Travel System",
    vendor: "ResMed", type: "CPAP Machine", price: "1499.00",
    tags: ["cpap-package","machine","brand-resmed","travel","adp-eligible"],
    sku: "RES-AIRMINI",
    desc: "ResMed's smallest CPAP machine, designed for exceptional portability and convenience — take your sleep therapy wherever you go." },

  // --- BiPAP machines ---
  { title: "iBreeze BiPAP ST",
    vendor: "React Health (RX)", type: "BiPAP Machine", price: "2499.00",
    tags: ["bipap-package","machine","brand-rx","adp-bipap-eligible","starter"],
    sku: "RX-IBREEZE-ST",
    desc: "Provides personalized breathing support with intelligent therapy features for comfort." },
  { title: "AirCurve 11 BiPAP",
    vendor: "ResMed", type: "BiPAP Machine", price: "2799.00",
    tags: ["bipap-package","machine","brand-resmed","adp-bipap-eligible","starter"],
    sku: "RES-AC11",
    desc: "ResMed's newest BiPAP for personalized bilevel therapy with advanced comfort features." },

  // --- Masks ---
  { title: "AirFit N20 Nasal Mask",
    vendor: "ResMed", type: "CPAP Mask", price: "249.00",
    tags: ["replacement-pack","mask","nasal","brand-resmed"],
    sku: "RES-N20",
    desc: "ResMed nasal mask with InfinitySeal cushion for a secure fit and quiet therapy." },
  { title: "AirFit N30i Nasal Mask",
    vendor: "ResMed", type: "CPAP Mask", price: "279.00",
    tags: ["replacement-pack","mask","nasal","brand-resmed"],
    sku: "RES-N30I",
    desc: "An under-the-nose mask with a top-of-head hose connection, designed to provide a natural fit and greater freedom of movement while you sleep." },
  { title: "AirFit F40 Full Face Mask",
    vendor: "ResMed", type: "CPAP Mask", price: "289.00",
    tags: ["replacement-pack","mask","full-face","brand-resmed"],
    sku: "RES-F40",
    desc: "One of ResMed's newest full-face masks, designed with a low-profile cushion for greater comfort and freedom of movement." },
  { title: "AirFit F30i Full Face Mask",
    vendor: "ResMed", type: "CPAP Mask", price: "289.00",
    tags: ["replacement-pack","mask","full-face","brand-resmed"],
    sku: "RES-F30I",
    desc: "A minimal-contact mask with an under-the-nose cushion and top-of-head tubing providing freedom of movement while keeping the mask unobtrusive." },
  { title: "AirFit P10 Nasal Pillow Mask",
    vendor: "ResMed", type: "CPAP Mask", price: "229.00",
    tags: ["replacement-pack","mask","pillow","brand-resmed"],
    sku: "RES-P10",
    desc: "An ultra-lightweight nasal pillow mask with a minimalist design that provides a secure, comfortable fit while allowing for a quiet and natural sleep experience." },
  { title: "DreamWear Nasal Mask",
    vendor: "Philips Respironics", type: "CPAP Mask", price: "249.00",
    tags: ["replacement-pack","mask","nasal","brand-philips"],
    sku: "PHI-DREAMWEAR",
    desc: "A lightweight new cradle-style mask with a top-of-head hose connection for greater sleeping flexibility." },
  { title: "Evora Nasal Mask",
    vendor: "Fisher & Paykel", type: "CPAP Mask", price: "239.00",
    tags: ["replacement-pack","mask","nasal","brand-fp"],
    sku: "FP-EVORA",
    desc: "A compact mask with an under-the-nose seal and CapFit headgear that provides freedom of movement while minimizing facial contact." },
  { title: "Eson 2 Nasal Mask",
    vendor: "Fisher & Paykel", type: "CPAP Mask", price: "229.00",
    tags: ["replacement-pack","mask","nasal","brand-fp"],
    sku: "FP-ESON2",
    desc: "A lightweight nasal mask featuring RollFit seal technology that provides a secure fit while minimizing pressure on the bridge of the nose." },
  { title: "Solo Nasal Pillow Mask",
    vendor: "React Health (RX)", type: "CPAP Mask", price: "189.00",
    tags: ["replacement-pack","mask","pillow","brand-rx"],
    sku: "RX-SOLO",
    desc: "An innovative mask featuring AutoFit technology, allowing users to achieve a comfortable fit without traditional headgear adjustments." },
];

const COLLECTIONS = [
  { title: "CPAP Machines",       tagMatch: "cpap-package" },
  { title: "BiPAP Machines",      tagMatch: "bipap-package" },
  { title: "Masks & Accessories", tagMatch: "replacement-pack" },
];

// ─── Admin GraphQL helpers ───────────────────────────────────────────────────

async function gql(token, query, variables = {}) {
  const r = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": token,
    },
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
  // Expiring offline access tokens — exchange refresh_token for a fresh pair.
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
  if (!r.ok) {
    const body = await r.text();
    throw new Error(`Token refresh failed (${r.status}): ${body}`);
  }
  const data = await r.json();
  const expiresAt = new Date(Date.now() + (data.expires_in || 86400) * 1000);
  const refreshExpiresAt = data.refresh_token_expires_in
    ? new Date(Date.now() + data.refresh_token_expires_in * 1000)
    : session.refreshTokenExpires;
  await prisma.session.update({
    where: { id: session.id },
    data: {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? session.refreshToken,
      expires: expiresAt,
      refreshTokenExpires: refreshExpiresAt,
      scope: data.scope ?? session.scope,
    },
  });
  return data.access_token;
}

async function getAccessToken() {
  const prisma = new PrismaClient();
  try {
    // Prefer offline (app-wide) session first — that's the Admin API token.
    let session = await prisma.session.findFirst({
      where: { shop: SHOP, isOnline: false },
      orderBy: { expires: { sort: "desc", nulls: "last" } },
    });
    if (!session) {
      session = await prisma.session.findFirst({
        where: { shop: SHOP },
        orderBy: { expires: { sort: "desc", nulls: "last" } },
      });
    }
    if (!session) throw new Error(`No Prisma session for shop=${SHOP}. Reinstall the app first.`);
    console.log(`  session id=${session.id}  isOnline=${session.isOnline}  scope=${(session.scope || "").slice(0, 60)}…`);

    // Test token first; refresh if dead.
    const testR = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, {
      headers: { "X-Shopify-Access-Token": session.accessToken },
    });
    if (testR.ok) return session.accessToken;

    console.log(`  → access token expired (HTTP ${testR.status}); refreshing with refresh_token…`);
    if (!session.refreshToken) throw new Error("No refresh_token on session — reinstall the app");
    return await refreshAccessToken(prisma, session);
  } finally {
    await prisma.$disconnect();
  }
}

async function findProductIdByTitle(token, title) {
  const d = await gql(token, `
    query find($q: String!) {
      products(first: 1, query: $q) { nodes { id title } }
    }`, { q: `title:"${title.replace(/"/g,'\\"')}"` });
  return d.products.nodes[0]?.id ?? null;
}

async function createProduct(token, p) {
  const existing = await findProductIdByTitle(token, p.title);
  if (existing) {
    console.log(`  = exists: ${p.title}  (${existing})`);
    return { id: existing, created: false };
  }

  // Step 1: create product (no variants)
  const create = await gql(token, `
    mutation productCreate($input: ProductInput!) {
      productCreate(input: $input) {
        product { id title variants(first: 1) { nodes { id } } }
        userErrors { field message }
      }
    }`, {
    input: {
      title: p.title,
      vendor: p.vendor,
      productType: p.type,
      tags: p.tags,
      descriptionHtml: `<p>${p.desc}</p>`,
      status: "ACTIVE",
    },
  });
  const errs = create.productCreate.userErrors;
  if (errs.length) { console.error(`  ✗ ${p.title}:`, errs); return null; }
  const productId = create.productCreate.product.id;
  const variantId = create.productCreate.product.variants.nodes[0].id;

  // Step 2: set price + sku on default variant
  const vb = await gql(token, `
    mutation vUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) {
        productVariants { id price sku }
        userErrors { field message }
      }
    }`, {
    productId,
    variants: [{ id: variantId, price: p.price, inventoryItem: { sku: p.sku, tracked: true } }],
  });
  const vErrs = vb.productVariantsBulkUpdate.userErrors;
  if (vErrs.length) console.warn(`  ! variant update for ${p.title}:`, vErrs);

  console.log(`  ✓ created: ${p.title}  ($${p.price})  ${productId}`);
  return { id: productId, created: true };
}

async function findCollectionByTitle(token, title) {
  const d = await gql(token, `
    query find($q: String!) {
      collections(first: 1, query: $q) { nodes { id title } }
    }`, { q: `title:"${title.replace(/"/g,'\\"')}"` });
  return d.collections.nodes[0]?.id ?? null;
}

async function createCollection(token, title, tagMatch) {
  const existing = await findCollectionByTitle(token, title);
  if (existing) { console.log(`  = exists: collection "${title}" (${existing})`); return existing; }
  const d = await gql(token, `
    mutation collectionCreate($input: CollectionInput!) {
      collectionCreate(input: $input) {
        collection { id title }
        userErrors { field message }
      }
    }`, {
    input: {
      title,
      descriptionHtml: `<p>Smart collection auto-populated by tag <code>${tagMatch}</code>.</p>`,
      ruleSet: {
        appliedDisjunctively: false,
        rules: [{ column: "TAG", relation: "EQUALS", condition: tagMatch }],
      },
      sortOrder: "ALPHA_ASC",
    },
  });
  const errs = d.collectionCreate.userErrors;
  if (errs.length) { console.error(`  ✗ collection ${title}:`, errs); return null; }
  console.log(`  ✓ created: collection "${title}"`);
  return d.collectionCreate.collection.id;
}

async function getPublicationIds(token) {
  const d = await gql(token, `{ publications(first: 20) { nodes { id name } } }`);
  const want = ["Point of Sale", "Online Store"];
  const out = {};
  for (const p of d.publications.nodes) if (want.includes(p.name)) out[p.name] = p.id;
  return out;
}

async function publishMany(token, publishableIds, publicationIds) {
  for (const id of publishableIds) {
    await gql(token, `
      mutation pub($id: ID!, $input: [PublicationInput!]!) {
        publishablePublish(id: $id, input: $input) {
          publishable { ... on Product { id } ... on Collection { id } }
          userErrors { field message }
        }
      }`, {
      id,
      input: publicationIds.map((pid) => ({ publicationId: pid })),
    });
  }
}

// ─── main ────────────────────────────────────────────────────────────────────

(async () => {
  console.log(`→ Importing ${PRODUCTS.length} products into ${SHOP}`);
  const token = await getAccessToken();
  console.log(`→ Got app access token (${token.length} chars)`);

  console.log(`\n[1/4] Creating products…`);
  const results = [];
  for (const p of PRODUCTS) {
    try {
      const r = await createProduct(token, p);
      if (r) results.push({ title: p.title, id: r.id, created: r.created });
    } catch (e) {
      console.error(`  ✗ ${p.title}: ${e.message}`);
    }
    await new Promise((r) => setTimeout(r, 350));
  }

  console.log(`\n[2/4] Creating smart collections…`);
  const collectionIds = [];
  for (const c of COLLECTIONS) {
    const id = await createCollection(token, c.title, c.tagMatch);
    if (id) collectionIds.push(id);
    await new Promise((r) => setTimeout(r, 350));
  }

  console.log(`\n[3/4] Fetching Point of Sale + Online Store publications…`);
  const pubs = await getPublicationIds(token);
  console.log(`  publications:`, pubs);

  console.log(`\n[4/4] Publishing products + collections to POS and Online Store…`);
  const publicationIds = Object.values(pubs);
  if (publicationIds.length === 0) {
    console.warn(`  ! No Point of Sale / Online Store publications found — skip publishing.`);
  } else {
    const productIds = results.map((r) => r.id);
    await publishMany(token, [...productIds, ...collectionIds], publicationIds);
    console.log(`  ✓ published ${productIds.length} products + ${collectionIds.length} collections`);
  }

  console.log(`\n✓ Done. ${results.filter((r) => r.created).length} new / ${results.length - results.filter((r) => r.created).length} existing.`);
  console.log(`Open: https://admin.shopify.com/store/cpap-corner-dev/products`);
})().catch((e) => { console.error(e); process.exit(1); });
