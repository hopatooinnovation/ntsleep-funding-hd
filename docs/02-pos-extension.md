# 02 — Shopify POS UI Extension

## What this does

Adds a **Funding** tile on the POS cart screen. When staff tap it, a modal opens that captures program + approval data, calls the Rules Engine for the funding amount, and writes everything to the cart. The staff member then collects the funding portion via a **Custom Payment Method** keyed to the program.

## Shopify constraints — the important part

Shopify POS extensibility is **not** the web Checkout Extensibility surface. Three rules govern what we can and cannot do:

| Surface | Allowed | Not allowed |
|---|---|---|
| POS UI Extension (Tile + Modal) | Read cart, add/remove line items, add cart attributes, add line-item notes, open screens, scan barcodes, print receipts | Insert a payment, change tax, apply code-driven discounts the merchant hasn't configured |
| Shopify Custom Payment Methods | Record a payment of arbitrary type against an order | Validate against external systems in real time |
| Shopify Flow / webhooks | React after an order is placed/paid | Block a POS checkout mid-flow |

**Design consequence:** we cannot do "Funding = $750 → one tap, done." The **right** UX, and the one Shopify supports, is:

> **Modal captures + calculates → tells staff exactly which payment method to tap for exactly how much → staff taps the custom payment method → staff takes the remainder.**

This is a two-tap funding flow instead of one, and it is production-stable. Trying to simulate a programmatic payment via workarounds (e.g., fake line items, zero-dollar products) breaks tax, reporting, refunds, and gift cards. We are not going there.

---

## Required Shopify configuration

One-time setup in Shopify Admin before the extension is useful:

1. **Settings → Payments → Shopify POS → Manage → Custom payment methods**
   - Add `Funding — ADP`
   - Add `Funding — ODSP`
   - Add `Funding — Ontario Works`
2. **Settings → Apps and sales channels → Point of Sale → Manage**
   - For each POS location, pin the Funding tile in the smart grid so staff can always find it.
3. **Order metafield definitions** (Admin → Settings → Custom data → Orders): create definitions for the `funding` namespace fields listed in [`01-architecture.md`](01-architecture.md) so they render on the order detail page.
4. **Staff permissions** (Admin → Users): the POS extension scopes "record funding" to staff with the "process payments" permission.

---

## Tile

File: `extensions/pos-funding/src/Tile.tsx`

Behavior:
- Visible on the cart screen only.
- Disabled when cart is empty.
- Shows a subtitle = cart total so staff always see what they're funding against.
- Tapping opens the modal below.

Pseudocode:

```tsx
import { reactExtension, Tile, useCartSubscription } from '@shopify/ui-extensions-react/point-of-sale';

export default reactExtension('pos.home.tile.render', () => <FundingTile />);

function FundingTile() {
  const cart = useCartSubscription();
  const total = cart.subtotalAmount ?? 0;

  return (
    <Tile
      title="Funding"
      subtitle={total > 0 ? `Total: $${total.toFixed(2)}` : 'Add items first'}
      enabled={total > 0}
      onPress={() => api.action.presentModal()}
    />
  );
}
```

---

## Modal

File: `extensions/pos-funding/src/Modal.tsx`

Three screens, all inside one modal flow:

### Screen 1 — Program + eligibility

- Segmented control: **ADP / ODSP / Ontario Works**.
- Short help text under each option ("ADP covers approved CPAP machines and masks at 75%…").
- Next button is disabled until a program is picked.

### Screen 2 — Approval details

- `Approval Number` (required)
- `Client Number` (required)
- `Case Worker` (optional)
- `Notes` (optional, multiline)
- Validate: approval # length (program-specific regex if NTSleep provides one; else min length 3).

### Screen 3 — Confirmation

On entering this screen the extension calls our admin app:

```http
POST https://ntsleep.app/api/funding/calc
Authorization: Bearer <session token>
{
  "program": "ADP",
  "line_items": [
    { "variant_id": 1234, "sku": "RESMED-AC11", "quantity": 1, "price": 999.00, "product_type": "CPAP Machine", "tags": ["adp-eligible"] },
    …
  ],
  "cart_total": 1000.00
}
```

Response:

```json
{
  "funding_amount": 750.00,
  "percentage": 75.00,
  "rule_id": "rule_adp_cpap_v3",
  "customer_balance": 250.00,
  "explanation": "ADP covers 75% of eligible CPAP machines and masks. Accessories not eligible."
}
```

The modal then shows:

```
Funding Program:      ADP
Funding Amount:       $750.00
Customer Balance:     $250.00

Next step:
1. Tap "Funding — ADP" custom payment method.
2. Enter $750.00.
3. Take the remaining $250.00 from the customer.
```

**On confirm**, the extension writes to the cart:

```ts
await api.cart.applyCartCodeDiscount(/* never — we do not discount */);

await api.cart.addCartProperties({
  funding_program: 'ADP',
  funding_percentage: '75.00',
  funding_amount: '750.00',
  approval_number: approvalNumber,
  client_number: clientNumber,
  case_worker: caseWorker ?? '',
  funding_notes: notes ?? '',
  created_by: String(api.session.currentSession.staffMemberId),
  pos_location_id: String(api.session.currentSession.locationId),
  pos_terminal: String(api.session.currentSession.deviceId),
  funding_rule_id: rule_id,
});
```

Cart attributes are copied by Shopify to `order.note_attributes` at order creation. Our webhook then copies them to order metafields for queryability.

### Edge cases

- **Staff edits the cart after applying funding** → cart attributes persist, but amount may be stale. On modal re-open, detect existing funding attributes and offer `Recalculate` or `Remove`.
- **Partial refund later** → webhook `refunds/create` recomputes receivable balance (see [`03-admin-dashboard.md`](03-admin-dashboard.md)).
- **Network down** at calc time → modal falls back to a cached rule snapshot (last-known rules per program) and tags the submission `offline_calc = true` for finance review.
- **Staff forgets the custom payment tap** → Shopify Flow catches orders with `funding_program` attribute but no matching custom payment transaction, tags the order `funding_missing_payment`, and notifies the manager.

---

## Testing

- Dev store: `cpap-corner-dev.myshopify.com` (to be created).
- POS test device: iPad in dev mode, extension installed via `shopify app dev`.
- Scenarios: full ADP eligible cart, mixed cart (ADP-eligible + accessories), ODSP 100%, Ontario Works 100%, edit after apply, remove funding, offline calc fallback.
- UAT: run with NTSleep floor staff at one physical location for 1 week before full rollout. See [`07-phases-and-estimate.md`](07-phases-and-estimate.md) Phase 1.
