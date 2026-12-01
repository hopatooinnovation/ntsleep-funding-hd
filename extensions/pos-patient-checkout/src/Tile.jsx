// NTSleep — Patient Checkout tile (gate-first variant, Option D)
//
// This tile is the DEMO counterpart to pos-funding — a separate extension,
// so both live side-by-side on the Smart Grid. Zubin can tap either to
// compare the two UX flows:
//   • pos-funding            → opens the funding wizard directly
//   • pos-patient-checkout   → opens a 2-choice gate first (Yes funding /
//                              No cash sale), then the wizard or a stamp
//
// Tile states (reactive to cart snapshot):
//   • Cart empty                            → "Patient Checkout · No items in cart"
//   • Items, no decision yet                → tone=accent, badge "1",
//                                             "⚠ PATIENT CHECKOUT · Cart $X · decide funding"
//   • Items, funding applied                → "✓ Checkout ready · Funded $X · patient $Y"
//   • Items, cash sale decided (declined)   → "✓ Checkout ready · Cash sale — no funding"
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useState, useEffect } from "preact/hooks";

export default async () => {
  render(<Tile />, document.body);
};

function Tile() {
  const { cart, action } = shopify;
  const [snapshot, setSnapshot] = useState(null);

  useEffect(() => {
    const sub =
      cart?.subscribable?.subscribe ||
      cart?.current?.subscribe ||
      null;
    if (typeof sub !== "function") return;
    const unsub = sub((state) => setSnapshot(state));
    return () => { if (typeof unsub === "function") unsub(); };
  }, []);

  const subtotal = Number(
    snapshot?.subtotalAmount ??
    snapshot?.subtotal ??
    snapshot?.totalAmount ??
    snapshot?.grandTotal ??
    0,
  );
  const itemCount = Array.isArray(snapshot?.lineItems) ? snapshot.lineItems.length : 0;
  const props = snapshot?.properties || {};

  const fundingTotal = Number(props._funding_total ?? props.funding_total ?? 0);
  const hasFunding = fundingTotal > 0;
  const declined = String(props._funding_declined ?? "").toLowerCase() === "true";
  const copay = Math.max(0, subtotal - fundingTotal);

  // Always tappable — the modal is a gate, but staff can reopen to change
  // the decision even after it's made (e.g. accidentally picked cash sale).
  const onClick = () => action.presentModal();

  if (itemCount === 0) {
    return (
      <s-tile
        heading="Patient Checkout"
        subheading="No items in cart"
        onClick={onClick}
      />
    );
  }

  if (hasFunding) {
    return (
      <s-tile
        heading="✓ Checkout ready"
        subheading={`Funded $${fundingTotal.toFixed(2)} · patient $${copay.toFixed(2)}`}
        onClick={onClick}
      />
    );
  }

  if (declined) {
    return (
      <s-tile
        heading="✓ Checkout ready"
        subheading="Cash sale — no funding"
        onClick={onClick}
      />
    );
  }

  return (
    <s-tile
      heading="⚠ PATIENT CHECKOUT"
      subheading={`Cart $${subtotal.toFixed(2)} · decide funding`}
      tone="accent"
      itemCount={itemCount}
      onClick={onClick}
    />
  );
}
