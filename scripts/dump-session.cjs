const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();
(async () => {
  const s = await prisma.session.findFirst({
    where: { shop: "cpap-corner-dev.myshopify.com", isOnline: false },
  });
  if (!s) { console.log("no session"); return; }
  console.log("Scopes granted:", s.scope);
  console.log("Expires:", s.expires?.toISOString());
  console.log("Has access token:", !!s.accessToken);
  console.log("Has refresh token:", !!s.refreshToken);
  await prisma.$disconnect();
})();
