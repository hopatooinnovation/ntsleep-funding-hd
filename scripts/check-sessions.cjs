const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
(async () => {
  const sessions = await prisma.session.findMany({
    where: { shop: "cpap-corner-dev.myshopify.com" },
    select: { id: true, shop: true, isOnline: true, scope: true, expires: true, state: true },
  });
  console.log(`Found ${sessions.length} sessions for cpap-corner-dev:`);
  for (const s of sessions) {
    console.log(`  ${s.isOnline ? "ONLINE " : "OFFLINE"} id=${s.id.slice(0, 20)}... scope=${(s.scope || "").split(",").length} scopes, expires=${s.expires?.toISOString() || "never"}, state=${s.state || "-"}`);
  }
  await prisma.$disconnect();
})();
