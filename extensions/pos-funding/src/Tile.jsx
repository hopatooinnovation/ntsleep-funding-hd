// NTSleep — Funding tile (v22)
//
// Always tappable. Reactive to cart state so the tile visually screams
// when funding hasn't been applied yet:
//   • Cart empty          → "Apply Funding — No items in cart"
//   • Items + no funding  → accent + badge "⚠ APPLY FUNDING"
//   • Funding applied     → "✓ Funding Applied — $X funded • $Y copay"
//
// Tap always opens the Funding modal (same behavior as before — never
// disabled, since staff may want to open the wizard to review or edit).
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
  const fundingPrograms = String(props._funding_programs ?? props.funding_programs ?? "").trim();
  const hasFunding = fundingTotal > 0;
  const copay = Math.max(0, subtotal - fundingTotal);

  // Always tappable — the wizard knows how to handle an empty cart.
  const onClick = () => action.presentModal();

  if (itemCount === 0) {
    return (
      <s-tile
        heading="Apply Funding"
        subheading="No items in cart"
        onClick={onClick}
      />
    );
  }

  if (!hasFunding) {
    return (
      <s-tile
        heading="⚠ APPLY FUNDING"
        subheading={`Cart $${subtotal.toFixed(2)} — tap to apply`}
        tone="accent"
        itemCount={itemCount}
        onClick={onClick}
      />
    );
  }

  const programs = fundingPrograms ? ` • ${fundingPrograms}` : "";
  return (
    <s-tile
      heading="✓ Funding Applied"
      subheading={`$${fundingTotal.toFixed(2)} funded • $${copay.toFixed(2)} copay${programs}`}
      onClick={onClick}
    />
  );
}
