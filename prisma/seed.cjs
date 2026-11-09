/**
 * NTSleep funding rules — initial seed.
 *
 * Creates a Shop row (defaults to the dev-store domain) and upserts the four
 * starter funding rules so the POS extension's calc endpoint returns a sensible
 * answer from day one.
 *
 * Idempotent: safe to re-run. When installed on a real shop, override
 * SEED_SHOP_DOMAIN to that shop's myshopify.com domain and re-run.
 */

const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

const SHOP_DOMAIN = process.env.SEED_SHOP_DOMAIN || "cpap-corner-dev.myshopify.com";
const SHOP_NAME = process.env.SEED_SHOP_NAME || "CPAP Corner (dev)";
const SEED_ACTOR = "seed-script";

/** @type {Array<Omit<import('@prisma/client').Prisma.FundingRuleCreateManyInput, 'shopId' | 'createdBy'> & { scope: any, calcTiered?: any }>} */
const RULES = [
  {
    externalId: "rule_adp_cpap_machine_v1",
    version: 1,
    active: true,
    program: "ADP",
    name: "ADP — CPAP machines 75%",
    priority: 10,
    scope: { product_type: ["CPAP Machine"], tags_any: ["adp-eligible"] },
    calcKind: "PERCENTAGE",
    calcPercentage: "75.000",
    maxPerUnit: "780.00",
    maxPerOrder: "780.00",
    requiresApprovalNum: true,
    requiresClientNum: true,
    explanationTemplate:
      "ADP covers {{percentage}}% of eligible CPAP machines, capped at ${{maxPerUnit}} per machine.",
  },
  {
    externalId: "rule_adp_cpap_mask_v1",
    version: 1,
    active: true,
    program: "ADP",
    name: "ADP — CPAP masks 75%",
    priority: 20,
    scope: { product_type: ["CPAP Mask"], tags_any: ["adp-eligible"] },
    calcKind: "PERCENTAGE",
    calcPercentage: "75.000",
    maxPerUnit: "150.00",
    requiresApprovalNum: true,
    requiresClientNum: true,
    explanationTemplate:
      "ADP covers {{percentage}}% of eligible CPAP masks, capped at ${{maxPerUnit}} per mask.",
  },
  {
    externalId: "rule_odsp_full_v1",
    version: 1,
    active: true,
    program: "ODSP",
    name: "ODSP — full coverage up to approved amount",
    priority: 10,
    scope: {},
    calcKind: "PERCENTAGE",
    calcPercentage: "100.000",
    requiresApprovalNum: true,
    requiresClientNum: true,
    explanationTemplate:
      "ODSP covers {{percentage}}% up to the approved amount. Enter the approval letter cap on the modal.",
  },
  {
    externalId: "rule_ow_full_v1",
    version: 1,
    active: true,
    program: "ONTARIO_WORKS",
    name: "Ontario Works — full coverage up to approved amount",
    priority: 10,
    scope: {},
    calcKind: "PERCENTAGE",
    calcPercentage: "100.000",
    requiresApprovalNum: true,
    requiresClientNum: true,
    explanationTemplate:
      "Ontario Works covers {{percentage}}% up to the approved amount. Enter the approval letter cap on the modal.",
  },
];

async function main() {
  console.log(`→ ensuring Shop ${SHOP_DOMAIN}`);
  const shop = await prisma.shop.upsert({
    where: { shopifyDomain: SHOP_DOMAIN },
    update: { name: SHOP_NAME, active: true },
    create: { shopifyDomain: SHOP_DOMAIN, name: SHOP_NAME, active: true },
  });
  console.log(`  ✓ Shop id=${shop.id}`);

  console.log(`→ upserting ${RULES.length} funding rules`);
  for (const rule of RULES) {
    const r = await prisma.fundingRule.upsert({
      where: {
        shopId_externalId_version: {
          shopId: shop.id,
          externalId: rule.externalId,
          version: rule.version,
        },
      },
      update: { active: rule.active, name: rule.name },
      create: { ...rule, shopId: shop.id, createdBy: SEED_ACTOR },
    });
    console.log(`  ✓ ${r.program.padEnd(14)} ${r.externalId}`);
  }

  console.log(`→ enabling baseline feature flags`);
  await prisma.featureFlag.upsert({
    where: { shopId_key: { shopId: shop.id, key: "RULES_ENGINE_LIVE" } },
    update: { enabled: false },
    create: { shopId: shop.id, key: "RULES_ENGINE_LIVE", enabled: false },
  });
  console.log(`  ✓ RULES_ENGINE_LIVE = false (flip to true in Phase 3)`);

  console.log(`\nDone.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
