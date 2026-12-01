const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
(async () => {
  const s = await prisma.session.findFirst({
    where: { shop: "cpap-corner-dev.myshopify.com", isOnline: false },
  });
  // Query the currentAppInstallation for extensions
  const r = await fetch("https://cpap-corner-dev.myshopify.com/admin/api/2026-10/graphql.json", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": s.accessToken },
    body: JSON.stringify({
      query: `{
        currentAppInstallation {
          id
          app { title handle }
          launchUrl
        }
      }`,
    }),
  });
  const j = await r.json();
  console.log("Install info:", JSON.stringify(j, null, 2));
  await prisma.$disconnect();
})();
