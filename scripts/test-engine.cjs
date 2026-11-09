/**
 * Rules Engine test harness — runs the engine against the seeded rules
 * and prints the result for a few realistic carts.
 *
 * Imports the compiled engine indirectly: the engine itself is TS, so we
 * require it via tsx's transparent require loader, or we fall back to a
 * CommonJS re-export shim. For a quick smoke test we'll run the TS source
 * through esbuild inline.
 */

const path = require("path");
const fs = require("fs");
const esbuild = require(path.join(process.cwd(), "node_modules/esbuild"));
const { PrismaClient } = require("@prisma/client");

// Compile the TS engine to a temp CJS file
const engineSrc = fs.readFileSync(
  path.join(process.cwd(), "app/lib/rules-engine.ts"),
  "utf8",
);
const compiled = esbuild.transformSync(engineSrc, {
  loader: "ts",
  format: "cjs",
  target: "node20",
});
const tmp = "/tmp/claude-501/-Users-terryarsenault/c985c225-4b5a-40d7-af59-7f457d920f40/scratchpad/rules-engine.compiled.cjs";
fs.writeFileSync(tmp, compiled.code);
const { calcFunding } = require(tmp);

const prisma = new PrismaClient();

const SHOP_DOMAIN = "cpap-corner-dev.myshopify.com";

const CARTS = [
  {
    name: "ADP — $1000 CPAP machine (under cap)",
    program: "ADP",
    lines: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: ["adp-eligible"], quantity: 1, unit_price: 1000 },
    ],
    expect: 750,
  },
  {
    name: "ADP — $1200 CPAP machine (hits $780 unit cap)",
    program: "ADP",
    lines: [
      { id: "l1", sku: "RESMED-AIRS11", product_type: "CPAP Machine", tags: ["adp-eligible"], quantity: 1, unit_price: 1200 },
    ],
    expect: 780,
  },
  {
    name: "ADP — mask under cap ($200 * 75% = $150)",
    program: "ADP",
    lines: [
      { id: "l1", sku: "F30i", product_type: "CPAP Mask", tags: ["adp-eligible"], quantity: 1, unit_price: 200 },
    ],
    expect: 150,
  },
  {
    name: "ADP — mask hits cap ($300 * 75% = $225 → capped to $150)",
    program: "ADP",
    lines: [
      { id: "l1", sku: "F40", product_type: "CPAP Mask", tags: ["adp-eligible"], quantity: 1, unit_price: 300 },
    ],
    expect: 150,
  },
  {
    name: "ADP — mixed cart: machine + mask + untagged accessory",
    program: "ADP",
    lines: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: ["adp-eligible"], quantity: 1, unit_price: 1000 },
      { id: "l2", sku: "F30i", product_type: "CPAP Mask", tags: ["adp-eligible"], quantity: 1, unit_price: 200 },
      { id: "l3", sku: "FILTER-5PK", product_type: "Accessory", tags: [], quantity: 2, unit_price: 25 },
    ],
    expect: 900, // 750 + 150 + 0
  },
  {
    name: "ADP — accessory only (no scope match)",
    program: "ADP",
    lines: [
      { id: "l1", sku: "FILTER-5PK", product_type: "Accessory", tags: [], quantity: 2, unit_price: 25 },
    ],
    expect: 0,
  },
  {
    name: "ODSP — any cart 100%",
    program: "ODSP",
    lines: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: [], quantity: 1, unit_price: 1000 },
      { id: "l2", sku: "F30i", product_type: "CPAP Mask", tags: [], quantity: 1, unit_price: 200 },
    ],
    expect: 1200,
  },
  {
    name: "ONTARIO_WORKS — 100%",
    program: "ONTARIO_WORKS",
    lines: [
      { id: "l1", sku: "RESMED-AC11", product_type: "CPAP Machine", tags: [], quantity: 1, unit_price: 1000 },
    ],
    expect: 1000,
  },
];

async function run() {
  const shop = await prisma.shop.findUnique({ where: { shopifyDomain: SHOP_DOMAIN } });
  if (!shop) throw new Error(`Shop ${SHOP_DOMAIN} not found (did seed run?)`);

  const rules = await prisma.fundingRule.findMany({
    where: { shopId: shop.id, active: true },
  });
  console.log(`Loaded ${rules.length} active rules for shop ${SHOP_DOMAIN}\n`);

  let pass = 0;
  let fail = 0;

  for (const cart of CARTS) {
    const relevantRules = rules.filter((r) => r.program === cart.program);
    const result = calcFunding(
      { program: cart.program, line_items: cart.lines },
      relevantRules,
    );
    const ok = Math.abs(result.funding_amount - cart.expect) < 0.01;
    const badge = ok ? "✓ PASS" : "✗ FAIL";
    const line = `${badge}  ${cart.name}`;
    console.log(line);
    console.log(
      `       cart=$${result.cart_total}  funded=$${result.funding_amount}  balance=$${result.customer_balance}  pct=${result.percentage}%  expected=$${cart.expect}`,
    );
    console.log(`       → ${result.explanation}`);
    console.log();
    if (ok) pass++;
    else fail++;
  }

  console.log(`\n${pass} passed, ${fail} failed (${CARTS.length} total)`);
  await prisma.$disconnect();
  if (fail > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  prisma.$disconnect();
  process.exit(1);
});
