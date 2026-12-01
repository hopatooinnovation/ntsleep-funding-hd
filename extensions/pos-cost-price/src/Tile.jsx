// NTSleep — Cost Price tile
//
// Companion to the Funding tile. Reprices the cart at cost (vendor cost,
// from inventoryItem.unitCost) by applying a single cart-level "Cost Price"
// discount that equals (subtotal - cost total).
//
// Mutually exclusive with the Funding discount: POS only allows ONE
// cart-level discount at a time, so applying Cost Price overwrites any
// Funding discount and vice versa. The modal warns before overwriting.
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
    const sub = cart?.subscribable?.subscribe || cart?.current?.subscribe || null;
    if (typeof sub !== "function") return;
    const unsub = sub((state) => setSnapshot(state));
    return () => { if (typeof unsub === "function") unsub(); };
  }, []);

  const itemCount = Array.isArray(snapshot?.lineItems) ? snapshot.lineItems.length : 0;
  const subtotal = Number(
    snapshot?.subtotalAmount ??
    snapshot?.subtotal ??
    snapshot?.totalAmount ??
    0,
  );
  const props = snapshot?.properties || {};
  const costApplied = String(props._cost_price_applied ?? "") === "true";

  const onClick = () => action.presentModal();

  if (itemCount === 0) {
    return <s-tile heading="Cost Price" subheading="No items in cart" onClick={onClick} />;
  }
  if (costApplied) {
    const costTotal = Number(props._cost_price_total ?? 0);
    return (
      <s-tile
        heading="✓ Cost Price Applied"
        subheading={`At cost: $${costTotal.toFixed(2)}`}
        onClick={onClick}
      />
    );
  }
  return (
    <s-tile
      heading="Cost Price"
      subheading={`Reprice cart ($${subtotal.toFixed(2)}) at cost`}
      onClick={onClick}
    />
  );
}
