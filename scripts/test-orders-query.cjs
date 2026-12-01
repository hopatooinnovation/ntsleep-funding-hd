const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
(async () => {
  const s = await prisma.session.findFirst({
    where: { shop: "cpap-corner-dev.myshopify.com", isOnline: false },
  });
  const r = await fetch("https://cpap-corner-dev.myshopify.com/admin/api/2026-10/graphql.json", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": s.accessToken },
    body: JSON.stringify({ query: `{ orders(first: 3, reverse: true) { nodes { id name customer { displayName } totalPriceSet { shopMoney { amount } } } } }` }),
  });
  console.log("status:", r.status);
  const j = await r.json();
  if (j.errors) console.log("ERRORS:", JSON.stringify(j.errors, null, 2));
  else console.log("OK:", j.data?.orders?.nodes?.length, "orders returned");
  await prisma.$disconnect();
})();
