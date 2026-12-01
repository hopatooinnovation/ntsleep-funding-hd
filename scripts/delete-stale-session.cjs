const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
(async () => {
  const deleted = await prisma.session.deleteMany({
    where: { shop: "cpap-corner-dev.myshopify.com" },
  });
  console.log(`Deleted ${deleted.count} session row(s) for cpap-corner-dev.`);
  await prisma.$disconnect();
})();
