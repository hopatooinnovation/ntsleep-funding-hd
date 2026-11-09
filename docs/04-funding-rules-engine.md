# 04 — Funding Rules Engine

> **This is the "don't hardcode percentages" recommendation.** It is the single highest-leverage design decision in the project. Without it, every program change — new category, new cap, a pilot private-insurance top-up, an ADP revision — is a developer ticket. With it, NTSleep's finance team edits a table in the admin UI.

## What it is

A declarative, admin-editable rule set that the POS extension queries at calculation time. Given a `program` and a set of `line_items`, the engine returns:

- `funding_amount` — the funding portion
- `percentage` — effective percentage (for display)
- `rule_id` — which rule applied, for auditability
- `explanation` — human-readable string the modal shows to the staff member
- `line_breakdown` — per-line eligibility, for finance

## Rule shape

Each rule is a row in `FundingRule`. Logically:

```ts
type FundingRule = {
  id: string;                      // "rule_adp_cpap_v3"
  program: 'ADP' | 'ODSP' | 'ONTARIO_WORKS' | string; // extensible
  name: string;                    // "ADP — CPAP machines & masks 75%"
  priority: number;                // lower = earlier evaluation
  effective_from: Date;
  effective_to: Date | null;
  scope: {
    // ALL of these are optional; ALL present must match for the rule to apply to a line
    product_type?: string[];       // ["CPAP Machine", "CPAP Mask"]
    tags_any?: string[];           // ["adp-eligible"]
    tags_none?: string[];          // ["accessory"]
    vendors?: string[];
    sku_prefixes?: string[];
    collection_ids?: string[];
  };
  calculation: {
    kind: 'percentage' | 'fixed_per_unit' | 'tiered';
    percentage?: number;           // 75 means 75%
    fixed_per_unit?: number;       // $600 flat for a CPAP machine
    tiered?: Array<{ up_to: number; percentage: number }>;
  };
  caps: {
    max_per_unit?: number;         // cap per line
    max_per_order?: number;        // cap across the cart for this rule
    max_per_client_per_year?: number; // enforced server-side via FundingSubmission history
  };
  requires: {
    approval_number?: boolean;     // default true
    client_number?: boolean;       // default true
    case_worker?: boolean;
    notes?: boolean;
  };
  explanation_template: string;    // "ADP covers {{percentage}}% of {{matched_lines_count}} eligible items up to ${{cap}}."
  active: boolean;
  created_by: string;
  created_at: Date;
};
```

## Example rules (seed set)

```json
[
  {
    "id": "rule_adp_cpap_machine_v1",
    "program": "ADP",
    "name": "ADP — CPAP machines 75% capped at $780",
    "priority": 10,
    "scope": { "product_type": ["CPAP Machine"], "tags_any": ["adp-eligible"] },
    "calculation": { "kind": "percentage", "percentage": 75 },
    "caps": { "max_per_unit": 780, "max_per_order": 780 },
    "requires": { "approval_number": true, "client_number": true }
  },
  {
    "id": "rule_adp_mask_v1",
    "program": "ADP",
    "name": "ADP — CPAP masks 75%",
    "priority": 20,
    "scope": { "product_type": ["CPAP Mask"], "tags_any": ["adp-eligible"] },
    "calculation": { "kind": "percentage", "percentage": 75 },
    "caps": { "max_per_unit": 150 }
  },
  {
    "id": "rule_odsp_full_v1",
    "program": "ODSP",
    "name": "ODSP — full coverage up to approved amount",
    "priority": 10,
    "scope": {},
    "calculation": { "kind": "percentage", "percentage": 100 },
    "caps": { "max_per_order": 0 }
  },
  {
    "id": "rule_ow_full_v1",
    "program": "ONTARIO_WORKS",
    "name": "Ontario Works — full coverage up to approved amount",
    "priority": 10,
    "scope": {},
    "calculation": { "kind": "percentage", "percentage": 100 },
    "caps": { "max_per_order": 0 }
  }
]
```

> `max_per_order: 0` on ODSP/OW means **"no engine-side cap — the approved amount is the cap and staff enter it in the modal."** The engine returns the eligible total; the modal lets staff cap it to the approval letter amount. This is the right shape for 100% programs.

## Evaluation algorithm

```
INPUT: program, line_items[]

matched_rules = FundingRule.where(program = program, active = true,
                                  today between effective_from and effective_to)
               .order_by(priority asc)

per_line_amount = { line_id: 0 }

for each line in line_items:
  for each rule in matched_rules:
    if scope_matches(line, rule.scope):
      amount = calc(line, rule.calculation)
      amount = apply_cap(amount, rule.caps.max_per_unit)
      per_line_amount[line_id] = amount
      line.rule_id = rule.id
      break   # first matching rule wins (hence priority)

total = sum(per_line_amount)
total = apply_cap(total, rule-specific max_per_order where present)

return { funding_amount: total, percentage: weighted_avg, rule_id: top_rule, line_breakdown }
```

A line matches a rule's scope when **every** present scope field matches (AND across fields, ANY within a field for list fields).

## Admin UI — rules editor (`/app/rules`)

Polaris table of active rules. Row actions: edit, deactivate, duplicate, view history. Edit is a modal with:

- Program (select)
- Name
- Effective window
- Scope builder (product types multi, tag includes, tag excludes, vendor, sku prefix, collections)
- Calculation (segmented: percentage / fixed per unit / tiered)
- Caps (per unit, per order, per client/year)
- Required fields (checkboxes)
- Explanation template (live preview)
- Simulator: paste a sample cart JSON → see what the engine would return

Every save creates a new rule **version** (`id` suffixed with `_vN`) rather than mutating in place. Prior versions stay queryable for audit — "what did we quote on March 3?"

## Why it matters in dollars

Three realistic scenarios this unlocks without a dev:

1. **ADP revises the cap** from $780 to $820 — Finance edits one number.
2. **Pilot private-insurance top-up** (say a Manulife 80% rule layered on top of ADP's 75%) — Finance adds a new rule with higher priority and scope by employer group tag.
3. **Seasonal supply-cost adjustment** on humidifier chambers — Finance adds a tag-scoped rule, effective for 60 days.

## Non-goals (v1)

- Multi-rule stacking (top-ups) within the same cart. v1 picks one rule per line. Stacking is a Phase 3 add once the single-rule case is boring.
- Backdating. Rules apply at calc time; past submissions are not recomputed by a new rule.
- Patient-level eligibility history enforcement in POS. The `max_per_client_per_year` cap is enforced server-side when the engine is called with a `client_number` — not on the POS device.
