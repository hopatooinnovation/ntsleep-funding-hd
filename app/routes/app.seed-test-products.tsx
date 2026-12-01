// One-click audit + fix for test-store products. Ensures every product is
// ACTIVE, has a non-zero price, has inventory ≥ 50 at the primary location,
// and is published to the Online Store + POS channels. Safe to re-run.
// Only wired in the admin NavMenu on dev stores — do NOT add to live.

import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { Form, useActionData, useNavigation } from "@remix-run/react";
import {
  BlockStack, Box, Button, Card, InlineStack, Layout, Page, Text,
} from "@shopify/polaris";

import { authenticate } from "../shopify.server";

const PLACEHOLDER_PRICE = "199.00";
const TARGET_QTY = 100;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return null;
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);

  const initResp = await admin.graphql(`#graphql
    query Init {
      shop { name }
      locations(first: 20) { nodes { id name isActive fulfillsOnlineOrders } }
      publications(first: 20) { nodes { id name } }
      products(first: 100) {
        nodes {
          id title handle status
          variants(first: 50) {
            nodes { id sku price inventoryQuantity inventoryItem { id tracked } }
          }
          resourcePublicationsV2(first: 20) {
            nodes { publication { id name } isPublished }
          }
        }
      }
    }
  `);
  const init: any = await initResp.json();

  const locations = (init.data?.locations?.nodes || []).filter((l: any) => l.isActive);
  const primaryLoc = locations.find((l: any) => l.fulfillsOnlineOrders) || locations[0];
  if (!primaryLoc) {
    return { error: "No active location found" };
  }
  const pubs = init.data?.publications?.nodes || [];
  const onlinePub = pubs.find((p: any) => /online store/i.test(p.name));
  const posPub = pubs.find((p: any) => /point of sale|pos/i.test(p.name));

  const products = init.data?.products?.nodes || [];
  const results: Array<{ title: string; changes: string[] }> = [];

  for (const p of products) {
    const changes: string[] = [];

    if (p.status !== "ACTIVE") {
      const r: any = await (await admin.graphql(`#graphql
        mutation ProdUpd($product: ProductUpdateInput!) {
          productUpdate(product: $product) { product { id status } userErrors { message } }
        }
      `, { variables: { product: { id: p.id, status: "ACTIVE" } } })).json();
      const errs = r.data?.productUpdate?.userErrors || [];
      changes.push(errs.length ? `status FAILED: ${errs.map((e: any) => e.message).join("; ")}` : `status ${p.status}→ACTIVE`);
    }

    const zeroPriced = p.variants.nodes.filter((v: any) =>
      v.price === null || v.price === undefined || Number(v.price) === 0,
    );
    if (zeroPriced.length > 0) {
      const r: any = await (await admin.graphql(`#graphql
        mutation PriceFix($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            productVariants { id price } userErrors { message }
          }
        }
      `, { variables: {
        productId: p.id,
        variants: zeroPriced.map((v: any) => ({ id: v.id, price: PLACEHOLDER_PRICE })),
      } })).json();
      const errs = r.data?.productVariantsBulkUpdate?.userErrors || [];
      changes.push(errs.length ? `price FAILED: ${errs.map((e: any) => e.message).join("; ")}` : `price=$${PLACEHOLDER_PRICE} on ${zeroPriced.length} variant(s)`);
    }

    const untracked = p.variants.nodes.filter((v: any) => v.inventoryItem && v.inventoryItem.tracked === false);
    for (const v of untracked) {
      await admin.graphql(`#graphql
        mutation TrackOn($id: ID!, $input: InventoryItemInput!) {
          inventoryItemUpdate(id: $id, input: $input) {
            inventoryItem { id tracked } userErrors { message }
          }
        }
      `, { variables: { id: v.inventoryItem.id, input: { tracked: true } } });
    }
    if (untracked.length) changes.push(`tracked=true on ${untracked.length} variant(s)`);

    const lowStock = p.variants.nodes.filter((v: any) => Number(v.inventoryQuantity ?? 0) < 50);
    if (lowStock.length) {
      const r: any = await (await admin.graphql(`#graphql
        mutation SetQty($input: InventorySetQuantitiesInput!) {
          inventorySetQuantities(input: $input) {
            inventoryAdjustmentGroup { id } userErrors { message code }
          }
        }
      `, { variables: {
        input: {
          name: "available",
          reason: "correction",
          ignoreCompareQuantity: true,
          quantities: lowStock.map((v: any) => ({
            inventoryItemId: v.inventoryItem.id,
            locationId: primaryLoc.id,
            quantity: TARGET_QTY,
          })),
        },
      } })).json();
      const errs = r.data?.inventorySetQuantities?.userErrors || [];
      changes.push(errs.length ? `inventory FAILED: ${errs.map((e: any) => e.message).join("; ")}` : `inventory=${TARGET_QTY} on ${lowStock.length} variant(s)`);
    }

    const publishedOn = new Set(
      p.resourcePublicationsV2.nodes.filter((n: any) => n.isPublished).map((n: any) => n.publication.id),
    );
    const toPublish: Array<{ publicationId: string }> = [];
    if (onlinePub && !publishedOn.has(onlinePub.id)) toPublish.push({ publicationId: onlinePub.id });
    if (posPub && !publishedOn.has(posPub.id)) toPublish.push({ publicationId: posPub.id });
    if (toPublish.length) {
      const r: any = await (await admin.graphql(`#graphql
        mutation Pub($id: ID!, $input: [PublicationInput!]!) {
          publishablePublish(id: $id, input: $input) {
            publishable { ... on Product { id } } userErrors { message }
          }
        }
      `, { variables: { id: p.id, input: toPublish } })).json();
      const errs = r.data?.publishablePublish?.userErrors || [];
      changes.push(errs.length ? `publish FAILED: ${errs.map((e: any) => e.message).join("; ")}` : `published to ${toPublish.length} channel(s)`);
    }

    if (changes.length === 0) changes.push("already OK");
    results.push({ title: p.title, changes });
  }

  return {
    primaryLocation: primaryLoc.name,
    productCount: products.length,
    results,
  };
};

export default function SeedTestProducts() {
  const data = useActionData<typeof action>();
  const nav = useNavigation();
  const running = nav.state !== "idle";

  return (
    <Page title="Seed test products">
      <Layout>
        <Layout.Section>
          <Card>
            <BlockStack gap="400">
              <Text as="p" variant="bodyMd">
                Activates every product, fills zero prices with ${PLACEHOLDER_PRICE},
                turns on inventory tracking, sets stock to {TARGET_QTY} at the primary
                location, and publishes to the Online Store + POS channels. Safe to re-run.
              </Text>
              <Form method="post">
                <Button submit variant="primary" loading={running}>
                  Run audit + fix
                </Button>
              </Form>
              {data && "error" in data && (
                <Text as="p" variant="bodyMd" tone="critical">{data.error}</Text>
              )}
              {data && "results" in data && (
                <BlockStack gap="200">
                  <Text as="p" variant="bodyMd" fontWeight="semibold">
                    Primary location: {data.primaryLocation} · {data.productCount} products
                  </Text>
                  {data.results.map((r, i) => (
                    <InlineStack key={i} gap="300" align="start">
                      <Box minWidth="260px">
                        <Text as="span" variant="bodyMd" fontWeight="semibold">{r.title}</Text>
                      </Box>
                      <Text as="span" variant="bodyMd" tone={r.changes.some((c) => c.includes("FAILED")) ? "critical" : "subdued"}>
                        {r.changes.join("; ")}
                      </Text>
                    </InlineStack>
                  ))}
                </BlockStack>
              )}
            </BlockStack>
          </Card>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
