// NTSleep — Funding modal (v21)
//
// Multi-category, stackable funding flow per Zubin's specification.
// - 4 top-level categories: ADP, ADP BiPAP, Insurance, Other
// - Government sources show fixed reference amounts
// - Insurance + Other sources take manual entry
// - Multiple sources stack on one invoice
// - Government cap warning (CPAP $554 / BiPAP $950 on sum of govt sources)
// - Prompt on every invoice; clinician picks or dismisses
//
// v21 (client feedback 2026-11-27):
// - ScreenDetails now captures an Approval # per source (feeds the order
//   metafield `custom.funding_approval_numbers`, pipe-separated in source
//   order so the admin and invoice can render one line per source).
// - Discount title renamed to "FUNDING — <per-source breakdown>" so the
//   row that shows under Subtotal reads "Funding" rather than just the
//   collapsed category list. Shopify renders this under a hard-coded
//   "Discount" column header that we cannot change from the app.
// - Writes _funding_approval_numbers cart attr so the webhook can mirror
//   it to the order metafield.
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useState, useEffect } from "preact/hooks";

export default async () => {
  render(<Modal />, document.body);
};

// ─────────────────── Funding catalog (per Zubin) ───────────────────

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

  // "prompt" → "category" → "source" → "details" → "lines" (v22, multi-item carts only) → "review"
  const [screen, setScreen] = useState("prompt");

  // All completed funding sources on this invoice (array of objects)
  const [appliedSources, setAppliedSources] = useState([]);

  // Currently-in-progress source
  const [draft, setDraft] = useState(null);
  // draft shape:
  // { categoryKey, source, amount, approvalNumber, clientNumber, notes, insurerName, description }

  // Apply status
  const [applyStatus, setApplyStatus] = useState("idle"); // idle | applying | success | error
  const [applyError, setApplyError] = useState(null);

  // Cart snapshot (for showing cart total)
  const [cartSnapshot, setCartSnapshot] = useState(null);
  useEffect(() => {
    const signal = cart?.current;
    if (signal && typeof signal.subscribe === "function") {
      const unsub = signal.subscribe((state) => setCartSnapshot(state));
      return () => { if (typeof unsub === "function") unsub(); };
    }
  }, []);
  const cartTotal = Number(cartSnapshot?.subtotalAmount ?? cartSnapshot?.totalAmount ?? cartSnapshot?.grandTotal ?? 0);

  // ─── derived totals ───
  const totalFunded = round2(appliedSources.reduce((s, a) => s + Number(a.amount || 0), 0));
  const govTotal = round2(appliedSources.filter((a) => a.isGovt).reduce((s, a) => s + Number(a.amount || 0), 0));
  const customerBalance = round2(cartTotal - totalFunded);
  // Determine applicable govt cap (if any govt sources applied)
  const govCap = (() => {
    const govSources = appliedSources.filter((a) => a.isGovt);
    if (govSources.length === 0) return null;
    // Find most restrictive cap among categories used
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

  // v22: between Details and Review, if the cart has multiple line items we
  // show a Select-lines step so staff can declare which product(s) this
  // source funds (ADP → CPAP machine only, Green Shield → humidifier, etc).
  // Single-item carts skip the step: they auto-apply to the one line.
  function goFromDetails() {
    const lines = Array.isArray(cartSnapshot?.lineItems) ? cartSnapshot.lineItems : [];
    if (lines.length <= 1) {
      // Single-item cart: default appliesTo to the one line (or leave empty
      // which v22 allocation treats as "all lines" — equivalent here).
      const only = lines[0];
      setDraft((d) => ({
        ...d,
        appliesTo: only?.uuid ? [only.uuid] : [],
        appliesToSkus: only?.sku ? [only.sku] : [],
      }));
      finalizeSource(draft);
    } else {
      // Default: all cart lines ticked. Backward-compatible with old flow.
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
    // v22: Details step now hands off to goFromDetails which decides whether
    // to show the Select-lines step. The old confirmDraft name is kept so
    // existing wires still call the right entry point.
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
      // Every key is prefixed with `_` so POS hides them from the
      // "Additional details" strip in the cart. The webhook still reads
      // them through the order's note_attributes.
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
      };
      await cart.addCartProperties(props);

      // v21: apply funding as PER-LINE-ITEM discounts (pro-rated across
      // the cart) instead of one cart-level discount. This frees the
      // cart-level discount slot for an additional discount (e.g. 20%
      // off) that staff can layer on top. Patient balance in the POS
      // cart = subtotal − per-line funding − any cart-level discount.
      await applyFundingAsLineDiscounts(cart, cartSnapshot, appliedSources, totalFunded);

      setApplyStatus("success");
    } catch (e) {
      setApplyError(e?.message || String(e));
      setApplyStatus("error");
    }
  }

  // ─── render ───

  return (
    <s-page heading={i18n.translate("modal_heading")}>
      <s-scroll-box>
        {screen === "prompt" && (
          <ScreenPrompt
            cartTotal={cartTotal}
            appliedSources={appliedSources}
            totalFunded={totalFunded}
            customerBalance={customerBalance}
            onApply={() => setScreen("category")}
            onReview={() => setScreen("review")}
          />
        )}

        {screen === "category" && (
          <ScreenCategory
            appliedSources={appliedSources}
            totalFunded={totalFunded}
            customerBalance={customerBalance}
            onPick={startNewSource}
            onReview={() => setScreen("review")}
            onBack={() => setScreen("prompt")}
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

function ScreenPrompt({ cartTotal, appliedSources, totalFunded, customerBalance, onApply, onReview }) {
  const hasApplied = appliedSources.length > 0;

  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">
          {hasApplied ? "Funding applied" : "Funding required?"}
        </s-text>

        {hasApplied ? (
          <BreakdownPanel
            cartTotal={cartTotal}
            appliedSources={appliedSources}
            totalFunded={totalFunded}
            customerBalance={customerBalance}
          />
        ) : (
          <s-text color="subdued">
            Cart total: <s-text emphasis="bold">${cartTotal.toFixed(2)}</s-text>
          </s-text>
        )}

        <s-text>
          {hasApplied
            ? "Add another funding source, review what's applied, or close this modal to proceed to payment."
            : "Choose \"Apply funding\" to add a funding source (ADP, ODSP, Ontario Works, insurance, or other), or close this modal to proceed without funding."}
        </s-text>

        <s-stack direction="inline" gap="base">
          <s-button variant="primary" onClick={onApply}>
            {hasApplied ? "+ Add another source" : "Apply funding"}
          </s-button>
          {hasApplied && (
            <s-button variant="secondary" onClick={onReview}>Review ({appliedSources.length})</s-button>
          )}
        </s-stack>
      </s-stack>
    </s-box>
  );
}

function ScreenCategory({ appliedSources, totalFunded, customerBalance, onPick, onReview, onBack }) {
  const hasApplied = appliedSources.length > 0;
  const cartTotalFromDerived = round2(customerBalance + totalFunded);
  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">Pick funding category</s-text>

        {hasApplied && (
          <BreakdownPanel
            cartTotal={cartTotalFromDerived}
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

// v22: Select which cart line(s) this funding source covers. Staff tick only
// the product(s) that this specific ADP / insurance / etc. actually funds.
// When applied, the source's dollar amount only reduces those ticked lines,
// pro-rated by subtotal share. Lines not ticked are never touched by this
// source — which is the client requirement ("no cross-contamination").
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
                You can now apply an additional cart-level discount (e.g. 20% off) on top of funding — funding sits on the line items, not the cart.
              </s-text>
              <s-text variant="bodySm">
                Close this modal → tap <s-text emphasis="bold">Checkout</s-text> → take payment for the patient balance on credit card or cash.
              </s-text>
              <s-text variant="bodySm" color="subdued">
                Funding program + total funded are saved on the order and feed the receivables dashboard — submit the ADP/insurance claim through your billing system separately.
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
          Funding program, total funded, and patient balance are saved on
          the order for the receivables dashboard.
        </s-text>
      </s-stack>
    </s-box>
  );
}

// ───────────────────── POS line-item discount helper ─────────────────────

// Shopify POS 2026-10 Cart API (per docs):
//   shopify.cart.setLineItemDiscount(uuid, type, title, amount)
//   shopify.cart.bulkSetLineItemDiscounts(inputs)
//   - type: "FixedAmount" | "Percentage"
//   - FixedAmount `amount` is PER-UNIT, not line total — a line with qty 2
//     and amount "5.00" gets a $10.00 discount in total.
//
// Each line item carries its own discount, leaving the single cart-level
// discount slot free for staff to apply an additional discount (e.g. a
// store-wide "20% off" promo) on top of funding.
// v23 title convention: the bottom Discount row on the order stays short and
// generic ("Insurance funding"), and the per-source detail lives under each
// line item as line-item PROPERTIES (see bulkAddLineItemProperties below).
const FUNDING_DISCOUNT_TITLE = "Insurance funding";

async function applyFundingAsLineDiscounts(cart, snapshot, appliedSources, _totalFundedIgnored) {
  const lineItems = Array.isArray(snapshot?.lineItems) ? snapshot.lineItems : [];
  if (lineItems.length === 0 || !Array.isArray(appliedSources) || appliedSources.length === 0) return;

  // v22: Per-source allocation. Each source is distributed only across the
  // line items it was tagged to (source.appliesTo). Sources with no
  // appliesTo (legacy / "add to all") fall back to every cart line.
  //
  // Then we aggregate per line: a line's total funding discount is the sum
  // of each source's contribution to it. Line discount TITLE is a constant
  // ("Insurance funding") so the order's Discount row stays clean; the
  // per-source breakdown goes under each line as PROPERTIES (v23).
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

  // --- 2. Line-item properties (visible under each product on the order) ---
  // On re-apply, clear any stale "Funding — ..." keys first so we don't
  // accumulate ghosts from a prior approval number set.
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
  // If neither exists, the discount still landed — the breakdown just won't
  // be visible under the line. Not fatal.
}

// v23: Returns { "Funding — ADP (#ABC-123)": "$350.00", ... } for a line.
// Keys include the approval # (when present) so multiple sources on the same
// line stay distinct even if two carry the same label. Values are dollars.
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

// v22: Returns `[{ uuid, perUnitAmount, title }]` per affected line, where
// each line's title names only the sources that actually fund it, and the
// amount is the sum of per-source contributions capped at the line's own
// subtotal.
//
// Per-source allocation rules:
//   - selectedLines = cart lines in source.appliesTo (falls back to all
//     cart lines if appliesTo is empty — single-item / legacy carts).
//   - source's contribution to a selectedLine
//       = round( source.amount × (line.subtotal / sum of selectedLines' subtotals) )
//   - capped at line's own subtotal share so the line never goes negative.
//
// Stacking: if two sources both include the same line, their contributions
// SUM into one line-item discount whose title names every contributing
// source with its per-line contribution and approval #. POS only supports
// one discount per line, so the stacking happens in the title string.
function buildPerLineFunding(lineItems, appliedSources) {
  // Normalize cart lines.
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

  // Per-line accumulator:
  //   { uuid, qty, lineSubCents, totalCents, sourceContribs: [{label, amount, approvalNumber}] }
  const accum = new Map();
  for (const l of lines) {
    accum.set(l.uuid, {
      uuid: l.uuid,
      qty: l.qty,
      lineSubCents: l.lineSubCents,
      totalCents: 0,
      sourceContribs: [],
    });
  }

  // Allocate each source across its own selected lines.
  for (const s of appliedSources) {
    const srcCents = Math.round(Number(s.amount || 0) * 100);
    if (srcCents <= 0) continue;

    const appliesToList = Array.isArray(s.appliesTo) ? s.appliesTo.filter((u) => linesByUuid.has(u)) : [];
    const targetUuids = appliesToList.length > 0 ? appliesToList : lines.map((l) => l.uuid);

    const selected = targetUuids.map((u) => linesByUuid.get(u)).filter(Boolean);
    const selectedSubCents = selected.reduce((sum, l) => sum + l.lineSubCents, 0);
    if (selectedSubCents <= 0) continue;

    // Cap this source at the sum of its own selected lines' subtotals.
    const capped = Math.min(srcCents, selectedSubCents);

    // Pro-rate across selected lines. Last selected line absorbs the
    // rounding residual so per-source totals exactly hit `capped`.
    let allocated = 0;
    selected.forEach((l, idx) => {
      let shareCents;
      if (idx === selected.length - 1) {
        shareCents = Math.max(0, capped - allocated);
      } else {
        shareCents = Math.round((l.lineSubCents * capped) / selectedSubCents);
        allocated += shareCents;
      }

      // Cap this source's contribution so the line's running total never
      // exceeds its own subtotal (another source may have already taken part).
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

  // Build the output: only lines that actually got funding.
  const out = [];
  for (const row of accum.values()) {
    if (row.totalCents <= 0 || row.sourceContribs.length === 0) continue;
    // Per-unit amount, 2-decimal string. qty always ≥ 1.
    const perUnitDollars = row.totalCents / row.qty / 100;
    out.push({
      uuid: row.uuid,
      perUnitAmount: perUnitDollars.toFixed(2),
      // Kept for backward compat / debugging; v23 no longer uses it as the
      // discount title — see FUNDING_DISCOUNT_TITLE + line item properties.
      title: buildPerLineTitle(row.sourceContribs),
      // v23: exposed so the properties builder reuses the same allocation.
      sourceContribs: row.sourceContribs,
    });
  }
  return out;
}

// Per-line title format:
//   "Funding — ADP $415.50 (#123)"
//   "Funding — ADP $415.50 (#123) + Green Shield $165.50 (#789)"
// where each piece shows this source's CONTRIBUTION TO THIS LINE (not the
// source's own total — that may have been split across multiple lines).
function buildPerLineTitle(contribs) {
  if (!contribs || contribs.length === 0) return "Funding";
  const parts = contribs.map((c) => {
    const amt = `$${(c.amountCents / 100).toFixed(2)}`;
    const ref = c.approvalNumber ? ` (#${c.approvalNumber})` : "";
    return `${c.label} ${amt}${ref}`;
  });
  return `Funding — ${parts.join(" + ")}`;
}

// Kept for backward compatibility with existing imports / text in the UI.
// NOTE: this joins across ALL sources on the invoice regardless of which
// line they target; use buildPerLineTitle for per-line stacking.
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
