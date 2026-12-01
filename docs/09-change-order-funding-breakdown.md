# Change Order #1 — Funding Breakdown on Invoice Line Items

**Project:** NTSleep × CPAP Corner — Funding Platform
**Prepared by:** Hopatoo
**Prepared for:** Zubin Noria, CPAP Corner Hospital Division
**Date:** 2026-11-27
**Status:** Awaiting client approval

---

## 1. Background

The original SOW (see `07-phases-and-estimate.md`) scoped funding as a single pooled amount that reduces the cart total at POS. Phase A + B of the client-feedback build (deployed to the test environment on 2026-11-27 as `ntsleep-funding-platform-v49`) delivered:

- Per-source labelling ("Funding — ADP $415.50 (#123) · Green Shield $165.50 (#789)")
- Approval-number capture per source
- Per-line-item discount application so an additional cart-level 20% off can layer on top of funding
- Order metafields that mirror the full funding breakdown (programs, totals, approval numbers, per-source JSON, patient balance)

During test-environment sign-off (2026-11-27), the following requirement was raised:

> *"Assess and design a funding breakdown that is displayed separately from discounts, associates funding with the appropriate product or invoice line, and prevents a single-product funding amount from being spread across unrelated products."*

This change order captures the scope, design, deliverables, and fee to meet that requirement.

---

## 2. What changes

### 2.1 Requirement decoded

The sentence carries three distinct deliverables:

1. **Separate from discounts.** On the customer invoice, funding sits in its own section and is not visually or semantically grouped with promotional discounts.
2. **Associated with the appropriate line.** When staff add a funding source, they declare which cart line(s) that source covers (e.g. ADP covers only the ResMed AirSense 11, not the DreamStation).
3. **No cross-contamination.** A funding source only ever reduces the line(s) it is tagged to. Current v21 pro-rates the pooled funding total across every cart line by subtotal share — this will be replaced.

### 2.2 What stays the same

- Funding catalog (ADP, ADP BiPAP, Insurance, Other), government caps, approval-number capture, patient-balance math.
- Order metafields that already exist (`funding_programs`, `funding_total`, `funding_approval_numbers`, `funding_sources` JSON, `patient_balance`, `checkout_decision`, `cost_invoice_url`).
- Ability to layer a 20% off (or any promo code) on top of funding, which Phase B unlocked.
- Payment collection path (Shopify Checkout, patient pays the balance on credit card / cash).

---

## 3. Design

### 3.1 POS wizard — one new step

Both tiles ("Apply Funding" and "Patient Checkout") gain one screen between **Details** and **Review**:

**Step 4 — Which product(s) does this funding cover?**

- Lists each cart line as a checkbox: product title, variant, $price, quantity
- Default: all lines ticked (behaves like today → backward-compatible for single-item carts)
- Staff untick lines that this specific source does not fund
- Single-item carts auto-skip this step and proceed to Review

The step repeats per source — staff can add ADP tied to the CPAP machine, then add Green Shield tied to the humidifier, each with its own line-item association.

### 3.2 Allocation logic

Each source carries an `appliesTo` array of cart-line UUIDs. The allocation algorithm becomes:

```
For each source:
  selectedLines = cart.lines filtered by source.appliesTo
  selectedSubtotal = sum(line.unitPrice × line.qty) across selectedLines
  For each selectedLine:
    source's contribution to line = source.amount × (line.subtotal / selectedSubtotal)
    cap at line.subtotal so no line goes negative

For each cart line:
  line.fundingTotal = sum of each source's contribution to this line
  line.fundingTitle = "Funding — " + each source labeled with its contribution + approval #
  write setLineItemDiscount(line.uuid, "FixedAmount", title, perUnitAmount)
```

If two sources both cover the same line (ADP + Green Shield both fund the CPAP machine), their contributions sum into one line-item discount whose title names every source.

### 3.3 Data model

`custom.funding_sources` JSON gains two fields per source:

```json
{
  "sourceLabel": "ADP",
  "amount": 415.50,
  "approvalNumber": "123",
  "appliesTo": ["gid://shopify/LineItem/12345"],
  "appliesToSkus": ["RES-AS11-CPAP"]
}
```

`appliesToSkus` is denormalized so the invoice template can render per-line funding without needing to resolve the line-item GID.

### 3.4 Custom invoice (Liquid template)

The printed/emailed invoice introduces two distinct blocks:

- **Line-item table** — each line shows its gross price. Nested under each line, one row per funding source tagged to that line: *"ADP — $415.50 (approval #123)"*. Styled as funding, not as a discount strikethrough.
- **Discounts applied** — only true promotional discounts (20% off, coupon codes). Never funding.
- **Funding summary** block below totals — aggregated per source across all lines: *"ADP total: $415.50 · Green Shield total: $165.50 · Patient balance: $1,783.50."*

### 3.5 What this does NOT change

- **Shopify POS native cart UI** still shows funding under its hard-coded "Discounts" column. That column name is baked into Shopify POS itself and cannot be renamed by any extension. The requirement is handled **on the invoice** (which is where the customer asked for it anyway), not in the POS cart UI.
- **Shopify Admin order detail page** also displays line discounts under its own native UI. The order metafields block continues to carry the structured funding data for internal use.

---

## 4. Deliverables

| # | Deliverable | Environment |
|---|---|---|
| 1 | POS wizard: new "Select cart lines" step in pos-funding tile | Test, then Live |
| 2 | POS wizard: same step in pos-patient-checkout tile | Test, then Live |
| 3 | Per-source allocation logic (replaces pooled pro-rata) | Test, then Live |
| 4 | Updated `_funding_sources_json` cart attr + `custom.funding_sources` metafield schema with `appliesTo` + `appliesToSkus` | Test, then Live |
| 5 | Custom invoice Liquid template — funding separated from discounts, per-line nesting, funding summary block | Test, then Live |
| 6 | Updated receivables metafields block in Shopify Admin order view | Test, then Live |
| 7 | Regression test: single-item cart, multi-item cart, overlapping sources, source that overshoots a line's price, layered 20% off on top | Test |
| 8 | Deployment guide update (`08-step-by-step-rollout.md`) | Documentation |

---

## 5. Fee + schedule

| Workstream | Hours |
|---|---|
| POS wizard new step (both tiles) | 4.0 |
| Allocation logic rewrite + per-line stacking of titles | 3.0 |
| Webhook + metafield schema additions | 1.5 |
| Custom invoice Liquid template (new build — funding block, per-line nesting, summary) | 5.0 |
| Testing across edge cases | 2.0 |
| Buffer | 1.5 |
| **Total** | **17.0 hours** |

The custom invoice Liquid template was already proposed as an open-loop item in the client email of 2026-11-27 at 4–5 hours. If bundled together (which this change order does), the invoice work counts once and the **net addition to the project fee is approximately 12 hours**.

**Rate:** per existing SOW.
**Timeline:** 5 business days from signed approval to test-environment delivery. Live deployment to follow once sign-off on test is received.

---

## 6. Payment

Per the existing Hopatoo SOW signing workflow:

- 50% deposit on signing (via Stripe, + HST)
- Balance on test-environment sign-off (via Stripe, + HST)

---

## 7. Approvals

**Zubin Noria** — CPAP Corner Hospital Division
Signature: ______________________________ Date: ______________

**Terry Arsenault** — Hopatoo
Signature: ______________________________ Date: ______________

---

*This change order modifies the original NTSleep × CPAP Corner SOW and is incorporated into it on execution. All other terms of the SOW remain in force.*
