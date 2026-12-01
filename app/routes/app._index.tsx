// App home — redirect to Orders.
//
// The scaffolded template page ("Congrats on creating a Shopify app") was
// replaced with a redirect so opening the app lands on something useful
// (the Orders list, which is where staff start — pick an order, open its
// cost invoice, review funding, etc.).

import { redirect, type LoaderFunctionArgs } from "@remix-run/node";

import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  // Preserve the embedded-app query string (shop, host, embedded, id_token)
  // so the redirected route's authenticate.admin() keeps the session instead
  // of bouncing to /auth/login.
  const search = new URL(request.url).search;
  return redirect("/app/orders" + search);
};

export default function AppIndex() {
  return null;
}
