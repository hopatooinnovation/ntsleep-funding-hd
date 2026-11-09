# Extensions

This folder holds Shopify app extensions. Generate them with the Shopify CLI — don't hand-write the `shopify.extension.toml` or `package.json` plumbing.

## POS UI Extension (Phase 1)

```bash
cd ~/Projects/ntsleep
shopify app generate extension --type pos_ui_extension --name pos-funding
```

After generation:

- Implement `src/Tile.tsx` per [`../docs/02-pos-extension.md#tile`](../docs/02-pos-extension.md#tile)
- Implement `src/Modal.tsx` (3 screens: program → approval → confirm) per [`../docs/02-pos-extension.md#modal`](../docs/02-pos-extension.md#modal)
- Wire the modal's calc call to `POST /api/funding/calc` in the Remix admin app
- On confirm, write cart attributes using `api.cart.addCartProperties(…)` per the docs

Target surface: `pos.home.tile.render` (tile) + `pos.home.modal.render` (modal).

## Future extensions

- `admin-link-funding` — Admin link on the order page to the receivables dashboard entry for that order (Phase 2).
- `customer-account-funding` — Customer account UI extension rendering a *My Funding Submissions* block (Phase 4).
