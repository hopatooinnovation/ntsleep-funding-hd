/**
 * Funding Rules Engine
 *
 * Pure calculation layer: given a program + cart lines + the active ruleset,
 * returns the funding amount, the top rule that applied, a per-line
 * breakdown, and a human explanation the POS modal can render.
 *
 * Shaped so the POS extension can call it via /api/funding/calc and the
 * admin simulator (`/app/rules` → Simulate) can call the same function
 * directly server-side.
 *
 * See docs/04-funding-rules-engine.md for the design.
 */

import type { FundingRule, Program } from "@prisma/client";

// ───────────────────────── input / output types ─────────────────────────

export interface LineItem {
  id: string; // cart line id or SKU — anything stable per line
  variant_id?: string;
  sku?: string;
  product_type?: string;
  vendor?: string;
  tags?: string[];
  collection_ids?: string[];
  quantity: number;
  unit_price: number; // dollars (not cents)
}

export interface CalcInput {
  program: Program;
  line_items: LineItem[];
  now?: Date; // for deterministic tests
}

export interface LineBreakdown {
  line_id: string;
  sku?: string;
  rule_id: string | null;
  external_rule_id: string | null;
  eligible: boolean;
  line_total: number;
  funding_amount: number;
  percentage: number;
  capped: boolean;
}

export interface CalcResult {
  funding_amount: number;
  percentage: number; // effective weighted avg across eligible lines
  rule_id: string | null; // top-priority rule that contributed
  external_rule_id: string | null;
  cart_total: number;
  customer_balance: number;
  explanation: string;
  line_breakdown: LineBreakdown[];
  offline_calc: boolean;
}

interface ScopeShape {
  product_type?: string[];
  tags_any?: string[];
  tags_none?: string[];
  vendors?: string[];
  sku_prefixes?: string[];
  collection_ids?: string[];
}

interface TieredBand {
  up_to: number;
  percentage: number;
}

// ───────────────────────── scope matching ─────────────────────────

function scopeMatches(line: LineItem, scope: ScopeShape): boolean {
  if (scope.product_type?.length) {
    if (!line.product_type || !scope.product_type.includes(line.product_type)) return false;
  }
  if (scope.tags_any?.length) {
    const tags = line.tags ?? [];
    if (!scope.tags_any.some((t) => tags.includes(t))) return false;
  }
  if (scope.tags_none?.length) {
    const tags = line.tags ?? [];
    if (scope.tags_none.some((t) => tags.includes(t))) return false;
  }
  if (scope.vendors?.length) {
    if (!line.vendor || !scope.vendors.includes(line.vendor)) return false;
  }
  if (scope.sku_prefixes?.length) {
    if (!line.sku || !scope.sku_prefixes.some((p) => line.sku!.startsWith(p))) return false;
  }
  if (scope.collection_ids?.length) {
    const cols = line.collection_ids ?? [];
    if (!scope.collection_ids.some((c) => cols.includes(c))) return false;
  }
  return true;
}

// ───────────────────────── per-rule calc ─────────────────────────

function dec(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "string" ? Number(v) : (v as { toString(): string }).toString ? Number((v as { toString(): string }).toString()) : NaN;
  return Number.isFinite(n) ? n : null;
}

function applyRuleToLine(line: LineItem, rule: FundingRule): { amount: number; percentage: number; capped: boolean } {
  const lineTotal = line.quantity * line.unit_price;
  let amount = 0;
  let percentage = 0;

  if (rule.calcKind === "PERCENTAGE") {
    const pct = dec(rule.calcPercentage) ?? 0;
    percentage = pct;
    amount = lineTotal * (pct / 100);
  } else if (rule.calcKind === "FIXED_PER_UNIT") {
    const perUnit = dec(rule.calcFixedPerUnit) ?? 0;
    amount = line.quantity * perUnit;
    percentage = lineTotal > 0 ? (amount / lineTotal) * 100 : 0;
  } else if (rule.calcKind === "TIERED") {
    const bands = (rule.calcTiered as TieredBand[] | null) ?? [];
    let remaining = lineTotal;
    for (const band of bands) {
      if (remaining <= 0) break;
      const slice = Math.min(remaining, band.up_to);
      amount += slice * (band.percentage / 100);
      remaining -= slice;
    }
    percentage = lineTotal > 0 ? (amount / lineTotal) * 100 : 0;
  }

  const unitCap = dec(rule.maxPerUnit);
  let capped = false;
  if (unitCap !== null && unitCap > 0) {
    const cap = unitCap * line.quantity;
    if (amount > cap) {
      amount = cap;
      capped = true;
    }
  }

  return { amount: round2(amount), percentage: round2(percentage), capped };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// ───────────────────────── main ─────────────────────────

/**
 * Pure, synchronous funding calc. The DB-aware wrapper is `calcFundingForShop`
 * in the API route (it loads active rules from Prisma and calls this).
 *
 * Algorithm (matches docs/04 §Evaluation algorithm):
 *   1. Filter rules to the right program + effective window + active.
 *   2. Sort by priority ascending (lower = earlier).
 *   3. For each line, first matching rule wins.
 *   4. Apply per-unit cap on the matching rule.
 *   5. Sum across lines, then apply per-order cap of the top-priority rule
 *      that contributed to this cart.
 */
export function calcFunding(input: CalcInput, rules: FundingRule[]): CalcResult {
  const now = input.now ?? new Date();
  const activeRules = rules
    .filter(
      (r) =>
        r.program === input.program &&
        r.active &&
        r.effectiveFrom <= now &&
        (r.effectiveTo === null || r.effectiveTo >= now),
    )
    .sort((a, b) => a.priority - b.priority);

  const cartTotal = input.line_items.reduce((s, l) => s + l.quantity * l.unit_price, 0);
  const breakdown: LineBreakdown[] = [];
  let runningTotal = 0;
  let topRule: FundingRule | null = null; // the lowest-priority (= highest) rule that contributed

  for (const line of input.line_items) {
    const lineTotal = round2(line.quantity * line.unit_price);
    let matched: FundingRule | null = null;
    let lineAmount = 0;
    let linePct = 0;
    let capped = false;

    for (const rule of activeRules) {
      const scope = (rule.scope as ScopeShape) ?? {};
      if (!scopeMatches(line, scope)) continue;
      const res = applyRuleToLine(line, rule);
      matched = rule;
      lineAmount = res.amount;
      linePct = res.percentage;
      capped = res.capped;
      break;
    }

    if (matched && (topRule === null || matched.priority < topRule.priority)) {
      topRule = matched;
    }

    breakdown.push({
      line_id: line.id,
      sku: line.sku,
      rule_id: matched?.id ?? null,
      external_rule_id: matched?.externalId ?? null,
      eligible: !!matched,
      line_total: lineTotal,
      funding_amount: lineAmount,
      percentage: linePct,
      capped,
    });
    runningTotal += lineAmount;
  }

  // Per-order cap: applied PER RULE, not across the whole cart.
  // Each rule's maxPerOrder caps the subtotal funded by that rule alone.
  // Lines funded by a different rule are untouched.
  const ruleSubtotals = new Map<string, number>();
  for (const b of breakdown) {
    if (!b.eligible || !b.rule_id) continue;
    ruleSubtotals.set(b.rule_id, (ruleSubtotals.get(b.rule_id) ?? 0) + b.funding_amount);
  }

  for (const [ruleId, subtotal] of ruleSubtotals) {
    const rule = activeRules.find((r) => r.id === ruleId);
    const cap = rule ? dec(rule.maxPerOrder) : null;
    if (cap === null || cap <= 0 || subtotal <= cap) continue;

    // Scale this rule's contributing lines down proportionally
    const scale = cap / subtotal;
    for (const b of breakdown) {
      if (b.rule_id === ruleId) {
        b.funding_amount = round2(b.funding_amount * scale);
        b.capped = true;
      }
    }
  }

  runningTotal = round2(breakdown.reduce((s, b) => s + b.funding_amount, 0));

  const fundingAmount = round2(runningTotal);
  const eligibleTotal = round2(
    breakdown.filter((b) => b.eligible).reduce((s, b) => s + b.line_total, 0),
  );
  const effectivePct = eligibleTotal > 0 ? round2((fundingAmount / eligibleTotal) * 100) : 0;

  const explanation = buildExplanation({
    program: input.program,
    topRule,
    fundingAmount,
    eligibleLineCount: breakdown.filter((b) => b.eligible).length,
    totalLineCount: breakdown.length,
  });

  return {
    funding_amount: fundingAmount,
    percentage: effectivePct,
    rule_id: topRule?.id ?? null,
    external_rule_id: topRule?.externalId ?? null,
    cart_total: round2(cartTotal),
    customer_balance: round2(cartTotal - fundingAmount),
    explanation,
    line_breakdown: breakdown,
    offline_calc: false,
  };
}

function buildExplanation(args: {
  program: Program;
  topRule: FundingRule | null;
  fundingAmount: number;
  eligibleLineCount: number;
  totalLineCount: number;
}): string {
  const { program, topRule, fundingAmount, eligibleLineCount, totalLineCount } = args;
  if (!topRule || fundingAmount === 0) {
    return `${program}: no eligible items in this cart. Confirm product tagging (adp-eligible, odsp-eligible) or program approval.`;
  }
  if (eligibleLineCount < totalLineCount) {
    return `${program}: ${eligibleLineCount} of ${totalLineCount} line${totalLineCount > 1 ? "s" : ""} covered. Ineligible items are the customer's responsibility.`;
  }
  return `${program}: funded via rule ${topRule.name}.`;
}
