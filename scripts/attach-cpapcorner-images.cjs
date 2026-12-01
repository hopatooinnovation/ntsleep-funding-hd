// scripts/attach-cpapcorner-images.cjs
//
// Attaches CPAP Corner's product images (sourced from cpapcorner.ca Wix CDN)
// to each imported product on cpap-corner-dev.
//
// Reuses the same offline session + refresh-token flow as the import script.
//
// Run: cd ~/Projects/ntsleep && node -r dotenv/config scripts/attach-cpapcorner-images.cjs
// Idempotent-ish: if a product already has images, this skips it.

const { PrismaClient } = require("@prisma/client");

const SHOP = "cpap-corner-dev.myshopify.com";
const API_VERSION = "2026-10";

// Product title → cpapcorner.ca Wix CDN image URL (mapped from the public
// product-showcase page via positional pairing).
const IMAGE_MAP = {
  "AirSense 11 AutoSet":            "https://static.wixstatic.com/media/331504_091098d20067454db47c8ca3ab3a8eba~mv2.webp",
  "AirSense 10 AutoSet":            "https://static.wixstatic.com/media/331504_db899519d9124a17a87a2fa9f5f078d8~mv2.webp",
  "DreamStation 2 Auto Advanced":   "https://static.wixstatic.com/media/331504_862fda340f5d46b2b3ead1e9542e6de8~mv2.webp",
  "iBreeze BiPAP ST":               "https://static.wixstatic.com/media/331504_f0b449b4026b4ed59030d36ed3f63966~mv2.webp",
  "AirCurve 11 BiPAP":              "https://static.wixstatic.com/media/331504_3d37d1693fdf4df8b2ae87d113eea539~mv2.webp",
  "AirMini Auto Travel System":     "https://static.wixstatic.com/media/331504_6ce4ef993a9a4fd8a51f7242169a94f7~mv2.webp",
  "AirFit N30i Nasal Mask":         "https://static.wixstatic.com/media/331504_a46a6f897d0e4fcfb7f03ef945b87bf6~mv2.webp",
  "DreamWear Nasal Mask":           "https://static.wixstatic.com/media/331504_e0288f012858414b99f186fd3e961487~mv2.png",
  "AirFit P10 Nasal Pillow Mask":   "https://static.wixstatic.com/media/331504_434479210eef4b6cb45cd56b8de6747e~mv2.webp",
  "Solo Nasal Pillow Mask":         "https://static.wixstatic.com/media/331504_a5fcae128d4f46e18502365e88b2ee32~mv2.webp",
  "Evora Nasal Mask":               "https://static.wixstatic.com/media/331504_d060941be7284b3990de71bb795100ea~mv2.webp",
  "AirFit N20 Nasal Mask":          "https://static.wixstatic.com/media/331504_38b41d60405646f3a5343918a242bedf~mv2.webp",
  "Eson 2 Nasal Mask":              "https://static.wixstatic.com/media/331504_01f5fd917cf14aa3b7046605ecc620ad~mv2.png",
  "AirFit F40 Full Face Mask":      "https://static.wixstatic.com/media/331504_78bdf77722f34a58815ccca08a3f4297~mv2.webp",
  "AirFit F30i Full Face Mask":     "https://static.wixstatic.com/media/331504_cc18c85fa47f41fd83ba6d6e7f26d10f~mv2.png",
};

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
    let session = await prisma.session.findFirst({
      where: { shop: SHOP, isOnline: false },
      orderBy: { expires: { sort: "desc", nulls: "last" } },
    });
    if (!session) throw new Error(`No Prisma session for ${SHOP}`);
    const test = await fetch(`https://${SHOP}/admin/api/${API_VERSION}/shop.json`, {
      headers: { "X-Shopify-Access-Token": session.accessToken },
    });
    if (test.ok) return session.accessToken;
    console.log("  access token expired; refreshing…");
    return await refreshAccessToken(prisma, session);
  } finally {
    await prisma.$disconnect();
  }
}

async function findProduct(token, title) {
  const d = await gql(token, `
    query find($q: String!) {
      products(first: 1, query: $q) {
        nodes {
          id title
          media(first: 1) { nodes { id } }
        }
      }
    }`, { q: `title:"${title.replace(/"/g,'\\"')}"` });
  return d.products.nodes[0] ?? null;
}

async function attachImage(token, productId, url, alt) {
  const d = await gql(token, `
    mutation productCreateMedia($productId: ID!, $media: [CreateMediaInput!]!) {
      productCreateMedia(productId: $productId, media: $media) {
        media { ... on MediaImage { id alt } }
        mediaUserErrors { field message }
      }
    }`, {
    productId,
    media: [{ originalSource: url, alt, mediaContentType: "IMAGE" }],
  });
  const errs = d.productCreateMedia.mediaUserErrors;
  if (errs.length) throw new Error(JSON.stringify(errs));
  return d.productCreateMedia.media[0];
}

(async () => {
  const token = await getAccessToken();
  const entries = Object.entries(IMAGE_MAP);
  console.log(`→ Attaching ${entries.length} images on ${SHOP}`);
  let added = 0, skipped = 0, failed = 0;
  for (const [title, url] of entries) {
    try {
      const p = await findProduct(token, title);
      if (!p) { console.log(`  ✗ no product: ${title}`); failed++; continue; }
      if (p.media.nodes.length > 0) {
        console.log(`  = already has media: ${title}`);
        skipped++; continue;
      }
      const m = await attachImage(token, p.id, url, title);
      console.log(`  ✓ ${title}  ← ${url.split("/").pop().slice(0, 40)}…`);
      added++;
      await new Promise((r) => setTimeout(r, 400));
    } catch (e) {
      console.error(`  ✗ ${title}: ${e.message}`);
      failed++;
    }
  }
  console.log(`\n✓ Done. added=${added}  skipped=${skipped}  failed=${failed}`);
})().catch((e) => { console.error(e); process.exit(1); });
