// NTSleep — Patient Checkout modal (gate-first, Option D)
//
// Flow:
//   gate           — "Does this patient have funding?" (Yes / No)
//                    Yes → jump to category picker (funding wizard)
//                    No  → write _funding_declined=true + staff ID + ts,
//                          show cash_confirm
//   category       — same 4-way picker as pos-funding wizard
//   source         — pick source within category
//   details        — amount / approval / notes
//   review         — list + apply to cart
//   cash_confirm   — "Cash sale recorded, close and tap Checkout"
//   already_decided — shown if staff reopens after a decision; lets them
//                     change their mind (unlocks the gate again)
//
// The funding wizard screens are duplicated here (not shared) so this
// extension is fully self-contained — Terry wants both tiles live for
// the demo and asked to not touch pos-funding.
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useState, useEffect } from "preact/hooks";

export default async () => {
  render(<Modal />, document.body);
};

// ─────────────────── Funding catalog (mirror of pos-funding) ───────────────────

const FUNDING_CATALOG = {
  ADP: {
    key: "ADP",
    label: "ADP",
    description: "CPAP / APAP — Ontario government programs",
    govCap: 554,
    deviceType: "CPAP_APAP",
    sources: [
      { key: "ADP",  label: "ADP",  amount: 415.50, type: "fixed", isGovt: true },
      { key: "ODSP", label: "ODSP", amount: 554.00, type: "fixed", isGovt: true },
      { key: "OW",   label: "OW",   amount: 554.00, type: "fixed", isGovt: true },
    ],
  },
  "ADP BiPAP": {
    key: "ADP_BIPAP",
    label: "ADP BiPAP",
    description: "BiPAP — Ontario government programs",
    govCap: 950,
    deviceType: "BIPAP",
    sources: [
      { key: "ADP-BiPAP",  label: "ADP-BiPAP",  amount: 712.50, type: "fixed", isGovt: true },
      { key: "ODSP-BiPAP", label: "ODSP-BiPAP", amount: 950.00, type: "fixed", isGovt: true },
      { key: "OW-BiPAP",   label: "OW-BiPAP",   amount: 950.00, type: "fixed", isGovt: true },
    ],
  },
  Insurance: {
    key: "Insurance",
    label: "Insurance",
    description: "Private insurers — enter amount from approval letter",
    govCap: null,
    sources: [
      { key: "GreenShield",  label: "Green Shield",  type: "manual", isGovt: false },
      { key: "OtherInsurer", label: "Other insurer", type: "manual", isGovt: false, needsName: true },
    ],
  },
  Other: {
    key: "Other",
    label: "Other",
    description: "Other funding source — manual amount",
    govCap: null,
    sources: [
      { key: "Other", label: "Other", type: "manual", isGovt: false, needsDescription: true },
    ],
  },
};

// ─────────────────── Modal component ───────────────────

function Modal() {
  const { i18n, cart, action, session } = shopify;

  // Cart snapshot — needed up-front to pick the initial screen based on
  // any prior decision stored in cart properties.
  const [cartSnapshot, setCartSnapshot] = useState(null);
  useEffect(() => {
    const signal = cart?.current;
    if (signal && typeof signal.subscribe === "function") {
      const unsub = signal.subscribe((state) => setCartSnapshot(state));
      return () => { if (typeof unsub === "function") unsub(); };
    }
  }, []);
  const cartProps = cartSnapshot?.properties || {};
  const cartTotal = Number(cartSnapshot?.subtotalAmount ?? cartSnapshot?.totalAmount ?? cartSnapshot?.grandTotal ?? 0);
  const priorFundingTotal = Number(cartProps._funding_total ?? 0);
  const priorDeclined = String(cartProps._funding_declined ?? "").toLowerCase() === "true";

  // Screen state. Initial screen is decided once we have a cart snapshot;
  // until then we show a neutral loading-ish version of the gate.
  const [screen, setScreen] = useState("gate");
  const [screenInitialized, setScreenInitialized] = useState(false);
  useEffect(() => {
    if (screenInitialized || !cartSnapshot) return;
    if (priorFundingTotal > 0 || priorDeclined) {
      setScreen("already_decided");
    } else {
      setScreen("gate");
    }
    setScreenInitialized(true);
  }, [cartSnapshot, screenInitialized]);

  // Wizard state
  const [appliedSources, setAppliedSources] = useState([]);
  const [draft, setDraft] = useState(null);
  const [applyStatus, setApplyStatus] = useState("idle");
  const [applyError, setApplyError] = useState(null);

  // Cash-sale state
  const [cashStatus, setCashStatus] = useState("idle"); // idle | saving | saved | error
  const [cashError, setCashError] = useState(null);

  // ─── derived totals ───
  const totalFunded = round2(appliedSources.reduce((s, a) => s + Number(a.amount || 0), 0));
  const govTotal = round2(appliedSources.filter((a) => a.isGovt).reduce((s, a) => s + Number(a.amount || 0), 0));
  const customerBalance = round2(cartTotal - totalFunded);
  const govCap = (() => {
    const govSources = appliedSources.filter((a) => a.isGovt);
    if (govSources.length === 0) return null;
    const caps = govSources.map((a) => FUNDING_CATALOG[a.categoryLabel]?.govCap).filter(Boolean);
    return caps.length ? Math.min(...caps) : null;
  })();
  const capExceeded = govCap !== null && govTotal > govCap;

  // ─── actions ───

  function startNewSource(categoryLabel) {
    setDraft({
      categoryLabel,
      source: null,
      amount: "",
      approvalNumber: "",
      clientNumber: "",
      notes: "",
      insurerName: "",
      description: "",
      appliesTo: [],       // v22: line UUIDs this source funds (empty = all)
      appliesToSkus: [],   // v22: denormalized for invoice template
    });
    setScreen("source");
  }

  function pickSource(src) {
    setDraft((d) => ({
      ...d,
      source: src,
      amount: src.type === "fixed" ? String(src.amount) : "",
    }));
    setScreen("details");
  }

  // v22: between Details and Review, show the Select-lines step if the cart
  // has >1 line items. Single-item carts auto-apply to the one line and go
  // straight to Review (backward compatible with old flow).
  function goFromDetails() {
    const lines = Array.isArray(cartSnapshot?.lineItems) ? cartSnapshot.lineItems : [];
    if (lines.length <= 1) {
      const only = lines[0];
      setDraft((d) => ({
        ...d,
        appliesTo: only?.uuid ? [only.uuid] : [],
        appliesToSkus: only?.sku ? [only.sku] : [],
      }));
      finalizeSource(draft);
    } else {
      setDraft((d) => ({
        ...d,
        appliesTo: lines.map((li) => li.uuid).filter(Boolean),
        appliesToSkus: lines.map((li) => li.sku).filter(Boolean),
      }));
      setScreen("lines");
    }
  }

  function toggleLineInDraft(lineUuid, lineSku) {
    setDraft((d) => {
      const has = d.appliesTo.includes(lineUuid);
      const nextUuids = has ? d.appliesTo.filter((u) => u !== lineUuid) : [...d.appliesTo, lineUuid];
      const nextSkus = has
        ? d.appliesToSkus.filter((s) => s !== lineSku)
        : lineSku ? [...d.appliesToSkus, lineSku] : d.appliesToSkus;
      return { ...d, appliesTo: nextUuids, appliesToSkus: nextSkus };
    });
  }

  function finalizeSource(d) {
    const useDraft = d || draft;
    if (!useDraft || !useDraft.source) return;
    const amount = Number(useDraft.amount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const newSource = {
      categoryLabel: useDraft.categoryLabel,
      categoryKey: FUNDING_CATALOG[useDraft.categoryLabel].key,
      sourceKey: useDraft.source.key,
      sourceLabel: useDraft.source.label,
      amount: round2(amount),
      isGovt: !!useDraft.source.isGovt,
      approvalNumber: (useDraft.approvalNumber || "").trim(),
      clientNumber: (useDraft.clientNumber || "").trim(),
      notes: (useDraft.notes || "").trim(),
      insurerName: (useDraft.insurerName || "").trim(),
      description: (useDraft.description || "").trim(),
      appliesTo: Array.isArray(useDraft.appliesTo) ? useDraft.appliesTo : [],
      appliesToSkus: Array.isArray(useDraft.appliesToSkus) ? useDraft.appliesToSkus : [],
    };
    setAppliedSources((arr) => [...arr, newSource]);
    setDraft(null);
    setScreen("review");
  }

  function confirmDraft() {
    goFromDetails();
  }

  function removeSource(idx) {
    setAppliedSources((arr) => arr.filter((_, i) => i !== idx));
  }

  async function applyToCart() {
    if (appliedSources.length === 0) return;
    setApplyStatus("applying");
    setApplyError(null);
    try {
      if (typeof cart?.addCartProperties !== "function") {
        throw new Error("cart.addCartProperties not available on this POS version");
      }
      const props = {
        _funding_sources_json: JSON.stringify(appliedSources),
        _funding_total: String(totalFunded),
        _funding_programs: appliedSources.map((s) => s.sourceLabel).join(", "),
        _funding_approval_numbers: appliedSources
          .map((s) => s.approvalNumber || "")
          .join(" | "),
        _funding_applied_at: new Date().toISOString(),
        _created_by: String(session?.currentSession?.userId ?? ""),
        _pos_location_id: String(session?.currentSession?.locationId ?? ""),
        _pos_shop_domain: String(session?.currentSession?.shopDomain ?? ""),
        // Entered via the gate flow — stamp how the sale got here so we
        // can distinguish Option D orders in reporting later.
        _checkout_gate: "patient_checkout_v1",
        // Clear any prior cash-sale stamp — this invoice now has funding.
        _funding_declined: "",
      };
      await cart.addCartProperties(props);
      // v21: per-line funding so the cart-level discount slot stays free
      // for an additional discount (e.g. 20% off) layered on top.
      await applyFundingAsLineDiscounts(cart, cartSnapshot, appliedSources, totalFunded);
      setApplyStatus("success");
    } catch (e) {
      setApplyError(e?.message || String(e));
      setApplyStatus("error");
    }
  }

  async function recordCashSale() {
    setCashStatus("saving");
    setCashError(null);
    try {
      if (typeof cart?.addCartProperties !== "function") {
        throw new Error("cart.addCartProperties not available on this POS version");
      }
      await cart.addCartProperties({
        _funding_declined: "true",
        _funding_declined_at: new Date().toISOString(),
        _funding_declined_by: String(session?.currentSession?.userId ?? ""),
        _pos_location_id: String(session?.currentSession?.locationId ?? ""),
        _pos_shop_domain: String(session?.currentSession?.shopDomain ?? ""),
        _checkout_gate: "patient_checkout_v1",
      });
      setCashStatus("saved");
      setScreen("cash_confirm");
    } catch (e) {
      setCashError(e?.message || String(e));
      setCashStatus("error");
    }
  }

  async function clearPriorDecision() {
    // User changed their mind — wipe the prior stamps and send them back
    // to the gate. v21: funding lives on line-item discounts now, so we
    // zero-out any line discount titled "Funding —" to undo it. Any
    // cart-level discount (e.g. a layered 20% off) is left alone.
    try {
      if (typeof cart?.addCartProperties === "function") {
        await cart.addCartProperties({
          _funding_declined: "",
          _funding_total: "",
          _funding_programs: "",
          _funding_approval_numbers: "",
          _funding_sources_json: "",
        });
      }
      const priorLines = Array.isArray(cartSnapshot?.lineItems) ? cartSnapshot.lineItems : [];
      const fundedLines = priorLines.filter((li) => {
        const d = li?.discount;
        const title = typeof d?.title === "string" ? d.title : "";
        // v23 title "Insurance funding" + legacy v22 "Funding — …" + v20 "● FUNDING".
        return title === "Insurance funding" || title.startsWith("Funding") || title.startsWith("● FUNDING");
      });
      if (fundedLines.length > 0) {
        if (typeof cart?.bulkSetLineItemDiscounts === "function") {
          try {
            await cart.bulkSetLineItemDiscounts(fundedLines.map((li) => ({
              lineItemUuid: li.uuid,
              lineItemDiscount: {
                type: "FixedAmount",
                title: "",
                amount: "0.00",
              },
            })));
          } catch { /* best effort */ }
        } else if (typeof cart?.setLineItemDiscount === "function") {
          for (const li of fundedLines) {
            try { await cart.setLineItemDiscount(li.uuid, "FixedAmount", "", "0.00"); }
            catch { /* best effort */ }
          }
        }
        // v23: also wipe the per-source "Funding — …" line item properties.
        if (typeof cart?.removeLineItemProperties === "function") {
          for (const li of fundedLines) {
            const keys = Object.keys(li?.properties || {}).filter((k) => k.startsWith("Funding — "));
            if (keys.length > 0) {
              try { await cart.removeLineItemProperties(li.uuid, keys); } catch { /* best effort */ }
            }
          }
        }
      }
      // Old v20 orders may still have a cart-level discount — clear it too.
      if (typeof cart?.removeCartDiscount === "function") {
        try { await cart.removeCartDiscount(); } catch { /* best effort */ }
      }
    } finally {
      setAppliedSources([]);
      setApplyStatus("idle");
      setCashStatus("idle");
      setScreen("gate");
    }
  }

  // ─── render ───

  return (
    <s-page heading={i18n.translate("modal_heading")}>
      <s-scroll-box>
        {screen === "gate" && (
          <ScreenGate
            cartTotal={cartTotal}
            cashStatus={cashStatus}
            cashError={cashError}
            onYes={() => setScreen("category")}
            onNo={recordCashSale}
          />
        )}

        {screen === "already_decided" && (
          <ScreenAlreadyDecided
            cartTotal={cartTotal}
            priorFundingTotal={priorFundingTotal}
            priorDeclined={priorDeclined}
            onChange={clearPriorDecision}
          />
        )}

        {screen === "cash_confirm" && (
          <ScreenCashConfirm cartTotal={cartTotal} />
        )}

        {screen === "category" && (
          <ScreenCategory
            appliedSources={appliedSources}
            totalFunded={totalFunded}
            customerBalance={customerBalance}
            cartTotal={cartTotal}
            onPick={startNewSource}
            onReview={() => setScreen("review")}
            onBack={() => setScreen("gate")}
          />
        )}

        {screen === "source" && draft && (
          <ScreenSource
            category={FUNDING_CATALOG[draft.categoryLabel]}
            onPick={pickSource}
            onBack={() => { setDraft(null); setScreen("category"); }}
          />
        )}

        {screen === "details" && draft && draft.source && (
          <ScreenDetails
            draft={draft}
            setDraft={setDraft}
            onBack={() => setScreen("source")}
            onConfirm={confirmDraft}
          />
        )}

        {screen === "lines" && draft && draft.source && (
          <ScreenSelectLines
            draft={draft}
            cartLineItems={Array.isArray(cartSnapshot?.lineItems) ? cartSnapshot.lineItems : []}
            onToggle={toggleLineInDraft}
            onBack={() => setScreen("details")}
            onConfirm={() => finalizeSource()}
          />
        )}

        {screen === "review" && (
          <ScreenReview
            appliedSources={appliedSources}
            cartTotal={cartTotal}
            totalFunded={totalFunded}
            govTotal={govTotal}
            govCap={govCap}
            capExceeded={capExceeded}
            customerBalance={customerBalance}
            applyStatus={applyStatus}
            applyError={applyError}
            onRemove={removeSource}
            onAddAnother={() => setScreen("category")}
            onApply={applyToCart}
          />
        )}
      </s-scroll-box>
    </s-page>
  );
}

// ───────────────────── Screens ─────────────────────

function ScreenGate({ cartTotal, cashStatus, cashError, onYes, onNo }) {
  const saving = cashStatus === "saving";
  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">Does this patient have funding?</s-text>
        <s-text color="subdued">
          Confirm before taking payment. ADP, ODSP, Ontario Works, private
          insurance all count as funding.
        </s-text>

        <s-box padding="base" background="subdued">
          <s-stack direction="inline" gap="base">
            <s-text>Cart total</s-text>
            <s-text emphasis="bold">${cartTotal.toFixed(2)}</s-text>
          </s-stack>
        </s-box>

        <s-button variant="primary" onClick={onYes} disabled={saving}>
          Yes — apply funding
        </s-button>
        <s-text variant="bodySm" color="subdued">
          Opens the funding wizard (ADP, ODSP, OW, insurance, other).
        </s-text>

        <s-button variant="secondary" onClick={onNo} loading={saving} disabled={saving}>
          {saving ? "Recording…" : "No — cash sale"}
        </s-button>
        <s-text variant="bodySm" color="subdued">
          Confirms no funding required. Your staff ID and timestamp are
          stamped on the order for audit.
        </s-text>

        {cashError && (
          <s-box padding="base" background="critical">
            <s-text emphasis="bold">Could not record cash sale</s-text>
            <s-text variant="bodySm">{cashError}</s-text>
          </s-box>
        )}
      </s-stack>
    </s-box>
  );
}

function ScreenAlreadyDecided({ cartTotal, priorFundingTotal, priorDeclined, onChange }) {
  const patientBalance = Math.max(0, cartTotal - priorFundingTotal);
  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">Checkout is ready</s-text>

        {priorFundingTotal > 0 ? (
          <s-box padding="base" background="success">
            <s-stack direction="block" gap="tight">
              <s-text emphasis="bold">✓ Funding applied</s-text>
              <s-text variant="bodySm">
                Funded <s-text emphasis="bold">${priorFundingTotal.toFixed(2)}</s-text> ·
                patient balance <s-text emphasis="bold">${patientBalance.toFixed(2)}</s-text>
              </s-text>
            </s-stack>
          </s-box>
        ) : priorDeclined ? (
          <s-box padding="base" background="success">
            <s-stack direction="block" gap="tight">
              <s-text emphasis="bold">✓ Cash sale — no funding</s-text>
              <s-text variant="bodySm">
                Patient will pay the full cart total <s-text emphasis="bold">${cartTotal.toFixed(2)}</s-text>.
              </s-text>
            </s-stack>
          </s-box>
        ) : null}

        <s-text>
          Close this modal → tap <s-text emphasis="bold">Checkout</s-text> on
          the POS cart to take payment.
        </s-text>

        <s-text color="subdued" variant="bodySm">
          Made the wrong choice? Change the decision below.
        </s-text>

        <s-button variant="secondary" onClick={onChange}>
          Change decision
        </s-button>
      </s-stack>
    </s-box>
  );
}

function ScreenCashConfirm({ cartTotal }) {
  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">✓ Cash sale recorded</s-text>

        <s-box padding="base" background="success">
          <s-stack direction="block" gap="tight">
            <s-text emphasis="bold">No funding on this invoice</s-text>
            <s-text variant="bodySm">
              Patient will pay the full cart total <s-text emphasis="bold">${cartTotal.toFixed(2)}</s-text>.
              Your staff ID and timestamp are saved on the order.
            </s-text>
          </s-stack>
        </s-box>

        <s-text>
          Close this modal → tap <s-text emphasis="bold">Checkout</s-text> on
          the POS cart to take payment as normal.
        </s-text>
      </s-stack>
    </s-box>
  );
}

function ScreenCategory({ appliedSources, totalFunded, customerBalance, cartTotal, onPick, onReview, onBack }) {
  const hasApplied = appliedSources.length > 0;
  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">Pick funding category</s-text>

        {hasApplied && (
          <BreakdownPanel
            cartTotal={cartTotal}
            appliedSources={appliedSources}
            totalFunded={totalFunded}
            customerBalance={customerBalance}
          />
        )}

        {Object.entries(FUNDING_CATALOG).map(([label, cat]) => (
          <s-button key={label} variant="primary" onClick={() => onPick(label)}>
            {cat.label}
          </s-button>
        ))}

        <s-stack direction="block" gap="tight">
          {Object.entries(FUNDING_CATALOG).map(([label, cat]) => (
            <s-text key={label} color="subdued" variant="bodySm">
              <s-text variant="bodySm" emphasis="bold">{cat.label}:</s-text> {cat.description}
            </s-text>
          ))}
        </s-stack>

        <s-stack direction="inline" gap="base">
          <s-button variant="secondary" onClick={onBack}>Back</s-button>
          {hasApplied && (
            <s-button variant="primary" onClick={onReview}>Review and apply ({appliedSources.length})</s-button>
          )}
        </s-stack>
      </s-stack>
    </s-box>
  );
}

function ScreenSource({ category, onPick, onBack }) {
  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">{category.label}</s-text>
        <s-text color="subdued">{category.description}</s-text>
        {category.govCap !== null && (
          <s-text variant="bodySm" color="subdued">
            Government cap: ${category.govCap.toFixed(2)} on total government funding for this invoice.
          </s-text>
        )}

        {category.sources.map((src) => (
          <s-button key={src.key} variant="primary" onClick={() => onPick(src)}>
            {src.label}{src.type === "fixed" ? ` — $${src.amount.toFixed(2)}` : " — manual entry"}
          </s-button>
        ))}

        <s-button variant="secondary" onClick={onBack}>Back</s-button>
      </s-stack>
    </s-box>
  );
}

function ScreenDetails({ draft, setDraft, onBack, onConfirm }) {
  const { source } = draft;
  const isManual = source.type === "manual";

  const amountOk = Number.isFinite(Number(draft.amount)) && Number(draft.amount) > 0;
  const canConfirm = amountOk;

  function patch(field, value) {
    setDraft((d) => ({ ...d, [field]: value }));
  }

  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">{source.label}</s-text>
        <s-text color="subdued">Enter the funding amount for this source.</s-text>

        {isManual && (
          <s-text-field
            label="Amount ($)"
            value={draft.amount}
            required
            onInput={(e) => patch("amount", readValue(e))}
            onChange={(e) => patch("amount", readValue(e))}
          />
        )}

        {!isManual && (
          <s-box padding="base" background="subdued">
            <s-text>
              Reference amount: <s-text emphasis="bold">${Number(draft.amount).toFixed(2)}</s-text>
            </s-text>
          </s-box>
        )}

        {source.needsName && (
          <s-text-field
            label="Insurer name"
            value={draft.insurerName}
            onInput={(e) => patch("insurerName", readValue(e))}
            onChange={(e) => patch("insurerName", readValue(e))}
          />
        )}

        {source.needsDescription && (
          <s-text-field
            label="Description"
            value={draft.description}
            onInput={(e) => patch("description", readValue(e))}
            onChange={(e) => patch("description", readValue(e))}
          />
        )}

        <s-text-field
          label="Approval # (optional)"
          placeholder={source.isGovt ? "ADP / ODSP / OW file #" : "Insurer claim #"}
          value={draft.approvalNumber}
          onInput={(e) => patch("approvalNumber", readValue(e))}
          onChange={(e) => patch("approvalNumber", readValue(e))}
        />

        <s-text-field
          label="Notes (optional)"
          value={draft.notes}
          multiline
          onInput={(e) => patch("notes", readValue(e))}
          onChange={(e) => patch("notes", readValue(e))}
        />

        <s-stack direction="inline" gap="base">
          <s-button variant="secondary" onClick={onBack}>Back</s-button>
          <s-button variant="primary" disabled={!canConfirm} onClick={onConfirm}>
            Add this funding source
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}

// v22: Select which cart line(s) this funding source covers. See the matching
// component in pos-funding/Modal.jsx — same contract.
function ScreenSelectLines({ draft, cartLineItems, onToggle, onBack, onConfirm }) {
  const sourceLabel = draft.source?.label || "Funding";
  const amount = Number(draft.amount || 0);
  const anySelected = Array.isArray(draft.appliesTo) && draft.appliesTo.length > 0;

  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">Which product(s) does this funding cover?</s-text>
        <s-text color="subdued">
          {sourceLabel} — ${amount.toFixed(2)}. Tick only the product(s) this source funds.
          The amount is split across ticked lines by price share. Unticked lines are not touched.
        </s-text>

        <s-stack direction="block" gap="tight">
          {cartLineItems.map((li) => {
            const unit = Number(
              li.pricePerUnit?.amount ?? li.pricePerUnit ?? li.price?.amount ?? li.price ?? li.unitPrice?.amount ?? li.unitPrice ?? 0,
            );
            const qty = Number(li.quantity || 1);
            const lineTotal = unit * qty;
            const checked = draft.appliesTo.includes(li.uuid);
            const titleText = [li.title, li.variantTitle && li.variantTitle !== "Default Title" ? `(${li.variantTitle})` : null]
              .filter(Boolean)
              .join(" ");
            return (
              <s-box key={li.uuid} padding="tight" background={checked ? "subdued" : undefined}>
                <s-stack direction="inline" gap="base">
                  <s-checkbox
                    checked={checked}
                    onChange={() => onToggle(li.uuid, li.sku)}
                    label=""
                  />
                  <s-stack direction="block" gap="none">
                    <s-text emphasis={checked ? "bold" : undefined}>{titleText || "Line item"}</s-text>
                    <s-text variant="bodySm" color="subdued">
                      {li.sku ? `SKU ${li.sku} · ` : ""}
                      {qty} × ${unit.toFixed(2)} = ${lineTotal.toFixed(2)}
                    </s-text>
                  </s-stack>
                </s-stack>
              </s-box>
            );
          })}
        </s-stack>

        {!anySelected && (
          <s-box padding="base" background="critical">
            <s-text variant="bodySm">Tick at least one line item for this funding source to apply to.</s-text>
          </s-box>
        )}

        <s-stack direction="inline" gap="base">
          <s-button variant="secondary" onClick={onBack}>Back</s-button>
          <s-button variant="primary" disabled={!anySelected} onClick={onConfirm}>
            Add this funding source
          </s-button>
        </s-stack>
      </s-stack>
    </s-box>
  );
}

function ScreenReview({
  appliedSources, cartTotal, totalFunded, govTotal, govCap, capExceeded,
  customerBalance, applyStatus, applyError, onRemove, onAddAnother, onApply,
}) {
  const applying = applyStatus === "applying";
  const applied = applyStatus === "success";
  const failed = applyStatus === "error";

  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">Review funding</s-text>

        {appliedSources.length === 0 && (
          <s-text color="subdued">No funding sources added yet. Tap "Add a source" to start.</s-text>
        )}

        {appliedSources.map((s, i) => (
          <s-box key={i} padding="base" background="subdued">
            <s-stack direction="block" gap="tight">
              <s-stack direction="inline" gap="base">
                <s-text emphasis="bold">{s.sourceLabel}</s-text>
                <s-text>${s.amount.toFixed(2)}</s-text>
                {s.approvalNumber && (
                  <s-text variant="bodySm" color="subdued">#{s.approvalNumber}</s-text>
                )}
                {!applied && (
                  <s-button variant="secondary" onClick={() => onRemove(i)}>Remove</s-button>
                )}
              </s-stack>
              {Array.isArray(s.appliesToSkus) && s.appliesToSkus.length > 0 && (
                <s-text variant="bodySm" color="subdued">
                  Covers: {s.appliesToSkus.join(", ")}
                </s-text>
              )}
              {(s.insurerName || s.description || s.notes) && (
                <s-text variant="bodySm" color="subdued">
                  {s.insurerName && `Insurer: ${s.insurerName}`}
                  {s.insurerName && (s.description || s.notes) && " · "}
                  {s.description && s.description}
                  {s.description && s.notes && " · "}
                  {s.notes && `Note: ${s.notes}`}
                </s-text>
              )}
            </s-stack>
          </s-box>
        ))}

        {capExceeded && (
          <s-box padding="base" background="critical">
            <s-stack direction="block" gap="tight">
              <s-text emphasis="bold">Government cap exceeded</s-text>
              <s-text variant="bodySm">
                Government total: ${govTotal.toFixed(2)} · cap: ${govCap.toFixed(2)}.
                Ontario caps combined ADP + ODSP + OW funding at ${govCap.toFixed(2)} for this device
                type. Remove a government source to proceed.
              </s-text>
            </s-stack>
          </s-box>
        )}

        <BreakdownPanel
          cartTotal={cartTotal}
          appliedSources={appliedSources}
          totalFunded={totalFunded}
          customerBalance={customerBalance}
          capExceeded={capExceeded}
        />

        {applied && (
          <s-box padding="base" background="success">
            <s-stack direction="block" gap="tight">
              <s-text emphasis="bold">✓ Funding applied to cart</s-text>
              <s-text variant="bodySm">
                Each cart line now carries a <s-text emphasis="bold">"Funding — &lt;per-source breakdown&gt;"</s-text> discount, totalling <s-text emphasis="bold">−${totalFunded.toFixed(2)}</s-text>. The <s-text emphasis="bold">Checkout</s-text> button total is the patient balance <s-text emphasis="bold">${customerBalance.toFixed(2)}</s-text>.
              </s-text>
              <s-text variant="bodySm" emphasis="bold">
                You can now apply an additional cart-level discount (e.g. 20% off) on top of funding.
              </s-text>
              <s-text variant="bodySm">
                Close this modal → tap <s-text emphasis="bold">Checkout</s-text> → take payment for the patient balance.
              </s-text>
            </s-stack>
          </s-box>
        )}

        {failed && (
          <s-box padding="base" background="critical">
            <s-text emphasis="bold">Apply failed</s-text>
            <s-text variant="bodySm">{applyError}</s-text>
          </s-box>
        )}

        <s-stack direction="inline" gap="base">
          {!applied && (
            <>
              <s-button variant="secondary" onClick={onAddAnother}>+ Add another source</s-button>
              <s-button
                variant="primary"
                onClick={onApply}
                loading={applying}
                disabled={applying || applied || appliedSources.length === 0 || capExceeded}
              >
                {applying ? "Applying…" : "Apply all to cart"}
              </s-button>
            </>
          )}
        </s-stack>
      </s-stack>
    </s-box>
  );
}

// ───────────────────── Shared breakdown panel ─────────────────────

function BreakdownPanel({ cartTotal, appliedSources, totalFunded, customerBalance, capExceeded }) {
  const bg = capExceeded ? "subdued" : "success";
  return (
    <s-box padding="base" background={bg}>
      <s-stack direction="block" gap="tight">
        <s-text variant="headingMd">Payment breakdown at checkout</s-text>

        <s-stack direction="inline" gap="base">
          <s-text>Cart subtotal (invoice amount)</s-text>
          <s-text emphasis="bold">${cartTotal.toFixed(2)}</s-text>
        </s-stack>

        {appliedSources.map((s, i) => (
          <s-stack key={i} direction="inline" gap="base">
            <s-text variant="bodySm">
              − Funding — {s.sourceLabel}
            </s-text>
            <s-text variant="bodySm" emphasis="bold">−${s.amount.toFixed(2)}</s-text>
          </s-stack>
        ))}

        <s-stack direction="inline" gap="base">
          <s-text variant="headingMd">Patient balance due*</s-text>
          <s-text variant="headingMd" emphasis="bold">${customerBalance.toFixed(2)}</s-text>
        </s-stack>

        <s-text variant="bodySm" color="subdued">
          *before HST. Funding is applied as a POS cart discount, so this
          amount flows through to the Checkout total that the patient pays.
        </s-text>
      </s-stack>
    </s-box>
  );
}

// ───────────────────── POS line-item discount helper ─────────────────────

// Per-line funding so the cart-level discount slot stays free for an
// additional discount (e.g. 20% off) layered on top. See
// pos-funding/Modal.jsx for the full rationale and allocation rules.
const FUNDING_DISCOUNT_TITLE = "Insurance funding";

async function applyFundingAsLineDiscounts(cart, snapshot, appliedSources, _totalFundedIgnored) {
  const lineItems = Array.isArray(snapshot?.lineItems) ? snapshot.lineItems : [];
  if (lineItems.length === 0 || !Array.isArray(appliedSources) || appliedSources.length === 0) return;

  // v23: discount title is a constant; per-source detail goes on each line
  // as line-item properties so it renders directly under the product in the
  // order view rather than crowding the Discount row.
  const lineAccum = buildPerLineFunding(lineItems, appliedSources);
  if (lineAccum.length === 0) return;

  // --- 1. Discounts (math) ---
  if (typeof cart.bulkSetLineItemDiscounts === "function") {
    const inputs = lineAccum.map((row) => ({
      lineItemUuid: row.uuid,
      lineItemDiscount: {
        type: "FixedAmount",
        title: FUNDING_DISCOUNT_TITLE,
        amount: row.perUnitAmount,
      },
    }));
    await cart.bulkSetLineItemDiscounts(inputs);
  } else if (typeof cart.setLineItemDiscount === "function") {
    for (const row of lineAccum) {
      await cart.setLineItemDiscount(row.uuid, "FixedAmount", FUNDING_DISCOUNT_TITLE, row.perUnitAmount);
    }
  } else {
    throw new Error("cart.setLineItemDiscount / bulkSetLineItemDiscounts not available on this POS version");
  }

  // --- 2. Line-item properties (per-source breakdown shown under each line) ---
  const liByUuid = new Map(lineItems.map((li) => [li.uuid, li]));
  if (typeof cart.removeLineItemProperties === "function") {
    for (const row of lineAccum) {
      const existing = liByUuid.get(row.uuid)?.properties || {};
      const staleKeys = Object.keys(existing).filter((k) => k.startsWith("Funding — "));
      if (staleKeys.length > 0) {
        try { await cart.removeLineItemProperties(row.uuid, staleKeys); } catch { /* best effort */ }
      }
    }
  }

  const propInputs = lineAccum
    .map((row) => ({
      lineItemUuid: row.uuid,
      properties: buildLineItemFundingProperties(row.sourceContribs),
    }))
    .filter((p) => Object.keys(p.properties).length > 0);
  if (propInputs.length === 0) return;

  if (typeof cart.bulkAddLineItemProperties === "function") {
    await cart.bulkAddLineItemProperties(propInputs);
  } else if (typeof cart.addLineItemProperties === "function") {
    for (const p of propInputs) {
      await cart.addLineItemProperties(p.lineItemUuid, p.properties);
    }
  }
}

function buildLineItemFundingProperties(contribs) {
  const out = {};
  if (!Array.isArray(contribs)) return out;
  for (const c of contribs) {
    if (!c || !(c.amountCents > 0)) continue;
    const label = (c.label || "Funding").trim();
    const ref = (c.approvalNumber || "").trim();
    const key = ref ? `Funding — ${label} (#${ref})` : `Funding — ${label}`;
    out[key] = `$${(c.amountCents / 100).toFixed(2)}`;
  }
  return out;
}

function buildPerLineFunding(lineItems, appliedSources) {
  const lines = lineItems
    .map((li) => {
      const qty = Math.max(1, Number(li.quantity || 1));
      const unitPrice = Number(
        li.pricePerUnit?.amount ??
        li.pricePerUnit ??
        li.price?.amount ??
        li.price ??
        li.unitPrice?.amount ??
        li.unitPrice ??
        0,
      );
      return { uuid: li.uuid, qty, lineSubCents: Math.round(unitPrice * qty * 100) };
    })
    .filter((l) => l.uuid && l.lineSubCents > 0);
  if (lines.length === 0) return [];

  const linesByUuid = new Map(lines.map((l) => [l.uuid, l]));
  const accum = new Map();
  for (const l of lines) {
    accum.set(l.uuid, {
      uuid: l.uuid, qty: l.qty, lineSubCents: l.lineSubCents,
      totalCents: 0, sourceContribs: [],
    });
  }

  for (const s of appliedSources) {
    const srcCents = Math.round(Number(s.amount || 0) * 100);
    if (srcCents <= 0) continue;
    const appliesToList = Array.isArray(s.appliesTo) ? s.appliesTo.filter((u) => linesByUuid.has(u)) : [];
    const targetUuids = appliesToList.length > 0 ? appliesToList : lines.map((l) => l.uuid);
    const selected = targetUuids.map((u) => linesByUuid.get(u)).filter(Boolean);
    const selectedSubCents = selected.reduce((sum, l) => sum + l.lineSubCents, 0);
    if (selectedSubCents <= 0) continue;
    const capped = Math.min(srcCents, selectedSubCents);

    let allocated = 0;
    selected.forEach((l, idx) => {
      let shareCents;
      if (idx === selected.length - 1) {
        shareCents = Math.max(0, capped - allocated);
      } else {
        shareCents = Math.round((l.lineSubCents * capped) / selectedSubCents);
        allocated += shareCents;
      }
      const row = accum.get(l.uuid);
      const headroom = row.lineSubCents - row.totalCents;
      const contribCents = Math.max(0, Math.min(shareCents, headroom));
      row.totalCents += contribCents;
      if (contribCents > 0) {
        row.sourceContribs.push({
          label: s.sourceLabel || s.sourceKey || "Funding",
          amountCents: contribCents,
          approvalNumber: (s.approvalNumber || "").trim(),
        });
      }
    });
  }

  const out = [];
  for (const row of accum.values()) {
    if (row.totalCents <= 0 || row.sourceContribs.length === 0) continue;
    const perUnitDollars = row.totalCents / row.qty / 100;
    out.push({
      uuid: row.uuid,
      perUnitAmount: perUnitDollars.toFixed(2),
      title: buildPerLineTitle(row.sourceContribs),
      sourceContribs: row.sourceContribs,
    });
  }
  return out;
}

function buildPerLineTitle(contribs) {
  if (!contribs || contribs.length === 0) return "Funding";
  const parts = contribs.map((c) => {
    const amt = `$${(c.amountCents / 100).toFixed(2)}`;
    const ref = c.approvalNumber ? ` (#${c.approvalNumber})` : "";
    return `${c.label} ${amt}${ref}`;
  });
  return `Funding — ${parts.join(" + ")}`;
}

function buildFundingLabel(appliedSources) {
  if (!appliedSources || appliedSources.length === 0) return "Funding";
  const parts = appliedSources.map((s) => {
    const name = String(s.sourceLabel || "").trim();
    const amt = `$${round2(Number(s.amount || 0)).toFixed(2)}`;
    const ref = s.approvalNumber ? ` (#${String(s.approvalNumber).trim()})` : "";
    return `${name} ${amt}${ref}`;
  });
  return `Funding — ${parts.join(" · ")}`;
}

// ───────────────────── helpers ─────────────────────

function readValue(e) {
  return e?.currentTarget?.value ?? e?.target?.value ?? e?.detail?.value ?? "";
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}
