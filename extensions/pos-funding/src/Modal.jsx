// NTSleep — Funding modal (v20)
//
// Multi-category, stackable funding flow per Zubin's specification.
// - 4 top-level categories: ADP, ADP BiPAP, Insurance, Other
// - Government sources show fixed reference amounts
// - Insurance + Other sources take manual entry
// - Multiple sources stack on one invoice
// - Government cap warning (CPAP $554 / BiPAP $950 on sum of govt sources)
// - Prompt on every invoice; clinician picks or dismisses
//
// v19 fixes v18's silently-failing discount call: Shopify POS 2026-10 signature
// is applyCartDiscount(type, TITLE, amount) — v18 passed (type, amount, title)
// so every fallback threw and was swallowed. The native POS cart renders the
// discount line between Subtotal and Taxes; title is the only styling lever
// we have, so we use UPPERCASE + bullet prefix to make it stand out.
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

  // "prompt" → "category" → "source" → "details" → "review"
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

  function confirmDraft() {
    if (!draft || !draft.source) return;
    const amount = Number(draft.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return; // button should be disabled; guard anyway
    }
    const newSource = {
      categoryLabel: draft.categoryLabel,
      categoryKey: FUNDING_CATALOG[draft.categoryLabel].key,
      sourceKey: draft.source.key,
      sourceLabel: draft.source.label,
      amount: round2(amount),
      isGovt: !!draft.source.isGovt,
      approvalNumber: draft.approvalNumber.trim(),
      clientNumber: draft.clientNumber.trim(),
      notes: draft.notes.trim(),
      insurerName: draft.insurerName.trim(),
      description: draft.description.trim(),
    };
    setAppliedSources((arr) => [...arr, newSource]);
    setDraft(null);
    setScreen("review");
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
        funding_sources_json: JSON.stringify(appliedSources),
        funding_total: String(totalFunded),
        funding_programs: appliedSources.map((s) => s.sourceKey).join(","),
        funding_approval_numbers: appliedSources.map((s) => s.approvalNumber).filter(Boolean).join(" | "),
        funding_client_numbers: appliedSources.map((s) => s.clientNumber).filter(Boolean).join(" | "),
        funding_applied_at: new Date().toISOString(),
        created_by: String(session?.currentSession?.userId ?? ""),
        pos_location_id: String(session?.currentSession?.locationId ?? ""),
        pos_shop_domain: String(session?.currentSession?.shopDomain ?? ""),
      };
      // Also write per-source numbered fields for easy visibility on the order
      appliedSources.forEach((s, i) => {
        const n = i + 1;
        props[`funding_${n}_source`] = s.sourceKey;
        props[`funding_${n}_amount`] = String(s.amount);
        props[`funding_${n}_approval`] = s.approvalNumber;
        props[`funding_${n}_client`] = s.clientNumber;
      });
      await cart.addCartProperties(props);

      // Apply a cart-level discount for the total funded amount so the POS
      // cart widget shows the funding line between Subtotal and Taxes, and
      // the Checkout button total reflects the patient balance.
      // v19: no swallowing — if the discount call fails, surface it.
      await applyFundingDiscount(cart, appliedSources, totalFunded);

      setApplyStatus("success");
    } catch (e) {
      setApplyError(e?.message || String(e));
      setApplyStatus("error");
    }
  }

  // ─── render ───

  return (
    <s-page heading={`${i18n.translate("modal_heading")}  [v20]`}>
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

  const approvalOk = draft.approvalNumber.trim().length >= 1;
  const clientOk = draft.clientNumber.trim().length >= 1;
  const amountOk = Number.isFinite(Number(draft.amount)) && Number(draft.amount) > 0;
  const canConfirm = approvalOk && clientOk && amountOk;

  function patch(field, value) {
    setDraft((d) => ({ ...d, [field]: value }));
  }

  return (
    <s-box padding="base">
      <s-stack direction="block" gap="base">
        <s-text variant="headingLg">{source.label}</s-text>
        <s-text color="subdued">Enter the approval details for this funding source.</s-text>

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
          label="Approval number"
          value={draft.approvalNumber}
          required
          onInput={(e) => patch("approvalNumber", readValue(e))}
          onChange={(e) => patch("approvalNumber", readValue(e))}
        />
        <s-text-field
          label="Client number"
          value={draft.clientNumber}
          required
          onInput={(e) => patch("clientNumber", readValue(e))}
          onChange={(e) => patch("clientNumber", readValue(e))}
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
                {!applied && (
                  <s-button variant="secondary" onClick={() => onRemove(i)}>Remove</s-button>
                )}
              </s-stack>
              <s-text variant="bodySm" color="subdued">
                Approval: {s.approvalNumber} · Client: {s.clientNumber}
                {s.insurerName && ` · Insurer: ${s.insurerName}`}
                {s.description && ` · ${s.description}`}
              </s-text>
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
                The POS cart now shows <s-text emphasis="bold">"Funding — …" −${totalFunded.toFixed(2)}</s-text> between Subtotal and Taxes, and the <s-text emphasis="bold">Checkout</s-text> button total is the patient balance <s-text emphasis="bold">${customerBalance.toFixed(2)}</s-text>.
              </s-text>
              <s-text variant="bodySm">
                Close this modal → tap <s-text emphasis="bold">Checkout</s-text> → take payment for the patient balance on credit card or cash.
              </s-text>
              <s-text variant="bodySm" color="subdued">
                Funding approval numbers + client numbers are saved on the order (Additional details) and feed the receivables dashboard — submit the ADP/insurance claim through your billing system separately.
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
              {s.approvalNumber ? ` (#${s.approvalNumber})` : ""}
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
          Approval numbers and client numbers are saved on the order for the
          receivables dashboard.
        </s-text>
      </s-stack>
    </s-box>
  );
}

// ───────────────────── POS cart discount helper ─────────────────────

// Shopify POS 2026-10 Cart API (per docs):
//   shopify.cart.applyCartDiscount(type, title, amount)
//   - type: "FixedAmount" | "Percentage"
//   - title: string shown in the native cart UI (our only styling lever)
//   - amount: string (e.g. "415.50"), NOT a number
//
// The native POS cart renders this as a discount row between Subtotal and
// Taxes. Only one cart-level discount at a time, so every apply overwrites.
async function applyFundingDiscount(cart, appliedSources, totalFunded) {
  if (!cart || typeof cart.applyCartDiscount !== "function") {
    throw new Error("cart.applyCartDiscount not available on this POS version");
  }
  const title = buildFundingLabel(appliedSources);
  const amount = round2(totalFunded).toFixed(2);
  await cart.applyCartDiscount("FixedAmount", title, amount);
}

// Build a LOUD, stand-out title. The native POS discount row is a quiet
// grey line by default; uppercase + bullet prefix + explicit "FUNDING" tag
// makes it unmistakable at a glance. Format examples:
//   "● FUNDING APPLIED — ADP #11"
//   "● FUNDING APPLIED — ADP + GREEN SHIELD  (2 sources)"
function buildFundingLabel(appliedSources) {
  if (!appliedSources || appliedSources.length === 0) return "● FUNDING APPLIED";
  if (appliedSources.length === 1) {
    const s = appliedSources[0];
    const src = String(s.sourceLabel || "").toUpperCase();
    const ref = s.approvalNumber ? ` #${s.approvalNumber}` : "";
    return `● FUNDING APPLIED — ${src}${ref}`;
  }
  const names = appliedSources
    .map((s) => String(s.sourceLabel || "").toUpperCase())
    .join(" + ");
  return `● FUNDING APPLIED — ${names}  (${appliedSources.length} sources)`;
}

// ───────────────────── helpers ─────────────────────

function readValue(e) {
  return e?.currentTarget?.value ?? e?.target?.value ?? e?.detail?.value ?? "";
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}
