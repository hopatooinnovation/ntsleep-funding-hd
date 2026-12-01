// NTSleep — Cost Price modal
//
// Reads current cart line items, fetches each variant's unit cost from the
// Admin API via our Vercel backend, shows the staff a per-line preview, and
// on confirm applies a single cart-level "COST PRICE" discount so the cart
// total equals the sum of (unitCost × quantity).
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useState, useEffect } from "preact/hooks";

export default async () => {
  render(<CostModal />, document.body);
};

const BACKEND_URL = "https://ntsleep-funding-platform.vercel.app";

function CostModal() {
  const { cart, action, session } = shopify;
  const [snapshot, setSnapshot] = useState(null);
  const [costs, setCosts] = useState(null); // { [variantId]: unitCost }
  const [error, setError] = useState("");
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    const sub = cart?.subscribable?.subscribe || cart?.current?.subscribe || null;
    if (typeof sub !== "function") return;
    const unsub = sub((state) => setSnapshot(state));
    return () => { if (typeof unsub === "function") unsub(); };
  }, []);

  const lineItems = Array.isArray(snapshot?.lineItems) ? snapshot.lineItems : [];
  const subtotal = Number(
    snapshot?.subtotalAmount ??
    snapshot?.subtotal ??
    snapshot?.totalAmount ??
    0,
  );
  const props = snapshot?.properties || {};
  const fundingApplied = Number(props._funding_total ?? props.funding_total ?? 0) > 0;
  const costApplied = String(props._cost_price_applied ?? "") === "true";

  // Variant ids present in cart. POS line items expose `variantId` as a bare
  // numeric string; we send them as-is and the backend prepends the gid prefix.
  const variantIds = lineItems
    .map((li) => String(li.variantId ?? li.productVariantId ?? "").trim())
    .filter(Boolean);
  const variantsKey = variantIds.join(",");

  useEffect(() => {
    if (variantIds.length === 0) { setCosts({}); return; }
    let cancelled = false;
    (async () => {
      try {
        setError("");
        const sessionToken =
          (session?.getSessionToken && (await session.getSessionToken())) ||
          (session?.sessionToken && (await session.sessionToken())) ||
          "";
        const qs = new URLSearchParams();
        variantIds.forEach((id) => qs.append("variantId", id));
        const r = await fetch(`${BACKEND_URL}/api/cart/costs?${qs.toString()}`, {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${sessionToken}`,
          },
        });
        if (!r.ok) throw new Error(`Backend ${r.status}`);
        const data = await r.json();
        if (!cancelled) setCosts(data.costs || {});
      } catch (e) {
        if (!cancelled) setError(String(e?.message || e));
      }
    })();
    return () => { cancelled = true; };
  }, [variantsKey]);

  function perLine(li) {
    const vId = String(li.variantId ?? li.productVariantId ?? "").trim();
    const unitPrice = Number(li.price ?? li.unitPrice ?? li.originalUnitPrice ?? 0);
    const qty = Number(li.quantity ?? 1);
    const unitCost = costs?.[vId];
    const hasCost = typeof unitCost === "number" && unitCost > 0;
    return {
      title: li.title || li.name || "Item",
      qty,
      unitPrice,
      unitCost: hasCost ? unitCost : null,
      lineRetail: unitPrice * qty,
      lineCost: hasCost ? unitCost * qty : null,
    };
  }

  const rows = lineItems.map(perLine);
  const missingCost = rows.filter((r) => r.unitCost === null);
  const costTotal = rows.reduce((s, r) => s + (r.lineCost ?? r.lineRetail), 0);
  const discountAmount = Math.max(0, subtotal - costTotal);

  async function apply() {
    if (!cart || typeof cart.applyCartDiscount !== "function") {
      setError("cart.applyCartDiscount not available on this POS version");
      return;
    }
    setApplying(true);
    try {
      await cart.applyCartDiscount(
        "FixedAmount",
        `● COST PRICE — at vendor cost ($${costTotal.toFixed(2)})`,
        discountAmount.toFixed(2),
      );
      await cart.addCartProperties({
        _cost_price_applied: "true",
        _cost_price_total: String(costTotal.toFixed(2)),
        _cost_price_discount: String(discountAmount.toFixed(2)),
        _cost_price_applied_at: new Date().toISOString(),
      });
      action.dismissModal();
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setApplying(false);
    }
  }

  async function clear() {
    setApplying(true);
    try {
      // Zero-amount discount effectively clears it; POS only holds one.
      await cart.applyCartDiscount("FixedAmount", "", "0.00");
      await cart.addCartProperties({
        _cost_price_applied: "",
        _cost_price_total: "",
        _cost_price_discount: "",
        _cost_price_applied_at: "",
      });
      action.dismissModal();
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setApplying(false);
    }
  }

  if (lineItems.length === 0) {
    return (
      <s-page heading="Cost Price">
        <s-text>Add items to the cart first.</s-text>
      </s-page>
    );
  }
  if (costs === null) {
    return (
      <s-page heading="Cost Price">
        <s-text>Loading cost prices…</s-text>
      </s-page>
    );
  }

  return (
    <s-page heading="Cost Price">
      <s-stack direction="vertical" gap="base">
        {fundingApplied ? (
          <s-banner tone="caution">
            A funding discount is currently applied. Applying Cost Price will
            REPLACE it (POS only allows one cart-level discount at a time).
          </s-banner>
        ) : null}

        {error ? <s-banner tone="critical">{error}</s-banner> : null}

        {missingCost.length > 0 ? (
          <s-banner tone="warning">
            {missingCost.length} line item{missingCost.length === 1 ? "" : "s"}{" "}
            {missingCost.length === 1 ? "has" : "have"} no cost set in Shopify.
            Those lines stay at retail. Set a unit cost on each variant to
            include them.
          </s-banner>
        ) : null}

        <s-stack direction="vertical" gap="tight">
          {rows.map((r, i) => (
            <s-stack key={i} direction="inline" gap="base" alignment="space-between">
              <s-text>
                {r.qty}× {r.title}
              </s-text>
              <s-text>
                {r.unitCost === null
                  ? `$${r.lineRetail.toFixed(2)} (no cost)`
                  : `$${r.lineRetail.toFixed(2)} → $${r.lineCost.toFixed(2)}`}
              </s-text>
            </s-stack>
          ))}
        </s-stack>

        <s-divider />

        <s-stack direction="inline" gap="base" alignment="space-between">
          <s-text>Subtotal (retail)</s-text>
          <s-text>${subtotal.toFixed(2)}</s-text>
        </s-stack>
        <s-stack direction="inline" gap="base" alignment="space-between">
          <s-text>Cost total</s-text>
          <s-text>${costTotal.toFixed(2)}</s-text>
        </s-stack>
        <s-stack direction="inline" gap="base" alignment="space-between">
          <s-text variant="headingMd">Discount to apply</s-text>
          <s-text variant="headingMd" emphasis="bold">
            ${discountAmount.toFixed(2)}
          </s-text>
        </s-stack>

        <s-stack direction="inline" gap="base">
          <s-button
            variant="primary"
            onClick={apply}
            disabled={applying || discountAmount <= 0}
          >
            {applying ? "Applying…" : costApplied ? "Re-apply cost price" : "Apply cost price"}
          </s-button>
          {costApplied ? (
            <s-button variant="secondary" onClick={clear} disabled={applying}>
              Clear
            </s-button>
          ) : null}
          <s-button variant="tertiary" onClick={() => action.dismissModal()} disabled={applying}>
            Cancel
          </s-button>
        </s-stack>
      </s-stack>
    </s-page>
  );
}
