// NTSleep — Funding tile (v21)
//
// Reactive to cart state so staff can't miss the funding step:
//   • Cart empty          → neutral, disabled, "Add items first"
//   • Items + no funding  → accent + badge + "⚠ APPLY FUNDING"  (the nag)
//   • Funding applied     → neutral + "✓ Funding Applied — $X funded"
//
// Tap always opens the Funding modal; when the tile is red it's begging
// for a tap, when green it's a reassuring status indicator the staff can
// still open to edit.
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useState, useEffect } from "preact/hooks";

export default async () => {
  render(<Tile />, document.body);
};

function Tile() {
  const { i18n, cart, action } = shopify;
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
  const fundingTotal = Number(props.funding_total || 0);
  const fundingPrograms = String(props.funding_programs || "").trim();
  const hasFunding = fundingTotal > 0;
  const copay = Math.max(0, subtotal - fundingTotal);

  // ─── derive display state ───
  let heading, subheading, tone, disabled = false, badge;

  if (itemCount === 0) {
    heading = "Apply Funding";
    subheading = "No items in cart";
    tone = "neutral";
    disabled = true;
  } else if (!hasFunding) {
    // The nag: cart has items, no funding applied yet.
    heading = "⚠ APPLY FUNDING";
    subheading = `Cart $${subtotal.toFixed(2)} — tap to apply`;
    tone = "accent";
    badge = itemCount;
  } else {
    heading = "✓ Funding Applied";
    const programs = fundingPrograms ? ` • ${fundingPrograms}` : "";
    subheading = `$${fundingTotal.toFixed(2)} funded • $${copay.toFixed(2)} copay${programs}`;
    tone = "neutral";
  }

  const tileProps = {
    heading,
    subheading,
    tone,
    disabled,
    onClick: () => action.presentModal(),
  };
  if (typeof badge === "number") tileProps.itemCount = badge;

  return <s-tile {...tileProps} />;
}
