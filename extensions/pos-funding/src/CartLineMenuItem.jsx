// NTSleep — Menu item on cart line-item details screen.
// Second entry point so staff can also open the funding wizard by
// tapping an item in the cart. Opens the same modal as the home tile.
import "@shopify/ui-extensions/preact";
import { render } from "preact";

export default async () => {
  render(<MenuItem />, document.body);
};

function MenuItem() {
  const { action } = shopify;
  return (
    <s-button onClick={() => action.presentModal()}>
      Apply funding
    </s-button>
  );
}
