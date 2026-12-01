/**
 * Orders — /app/orders
 *
 * Lightweight list of recent orders with a one-click "Cost Invoice" button
 * per row. Bypasses the Shopify admin UI extension surface (which has some
 * rough edges around preact signals on this API version) and lives inside
 * the embedded app, so auth is handled by the standard admin session.
 */

import type { LoaderFunctionArgs } from "@remix-run/node";
import { json } from "@remix-run/node";
import { Link, useLoaderData } from "@remix-run/react";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  Text,
  Button,
  Badge,
  IndexTable,
  EmptyState,
  TextField,
  Form,
} from "@shopify/polaris";
import { useState } from "react";

import { authenticate } from "../shopify.server";

type OrderRow = {
  id: string;
  gidNumeric: string;
  name: string;
  createdAt: string;
  customer: string;
  total: string;
  displayFinancialStatus: string;
  hasCostInvoice: boolean;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";

  const resp = await admin.graphql(
    `#graphql
    query RecentOrders($q: String) {
      orders(first: 25, reverse: true, query: $q) {
        nodes {
          id
          name
          createdAt
          displayFinancialStatus
          customer { displayName }
          totalPriceSet { shopMoney { amount currencyCode } }
          customAttributes { key value }
        }
      }
    }`,
    { variables: { q: q || undefined } },
  );
  const payload = (await resp.json()) as any;

  const rows: OrderRow[] = (payload?.data?.orders?.nodes ?? []).map((o: any) => {
    const gid = String(o.id);
    const attrs: Array<{ key: string; value: string }> = o.customAttributes ?? [];
    const has = attrs.some((a) => a.key === "_cost_price_applied" && a.value === "true");
    return {
      id: gid,
      gidNumeric: gid.split("/").pop() ?? "",
      name: o.name,
      createdAt: o.createdAt,
      customer: o.customer?.displayName ?? "—",
      total: `${o.totalPriceSet.shopMoney.amount} ${o.totalPriceSet.shopMoney.currencyCode}`,
      displayFinancialStatus: o.displayFinancialStatus ?? "",
      hasCostInvoice: has,
    };
  });

  return json({ rows, q });
};

export default function OrdersIndex() {
  const { rows, q } = useLoaderData<typeof loader>();
  const [search, setSearch] = useState(q);

  const empty = (
    <EmptyState heading="No orders found" image="https://cdn.shopify.com/s/files/1/0757/9955/files/empty-state.svg">
      <p>Create a draft order or test POS sale to see it here.</p>
    </EmptyState>
  );

  return (
    <Page
      title="Orders"
      subtitle="Open a cost-basis invoice for any order"
    >
      <BlockStack gap="400">
        <Card>
          <Form method="get" onSubmit={() => {}}>
            <InlineStack gap="200" align="start" blockAlign="center">
              <div style={{ flex: 1 }}>
                <TextField
                  label="Search"
                  labelHidden
                  placeholder='Filter by name, SKU, email, tag… ("#1013" also works)'
                  name="q"
                  value={search}
                  onChange={setSearch}
                  autoComplete="off"
                />
              </div>
              <Button submit variant="primary">Search</Button>
            </InlineStack>
          </Form>
        </Card>

        <Card padding="0">
          {rows.length === 0 ? (
            <div style={{ padding: 24 }}>{empty}</div>
          ) : (
            <IndexTable
              resourceName={{ singular: "order", plural: "orders" }}
              itemCount={rows.length}
              headings={[
                { title: "Order" },
                { title: "Customer" },
                { title: "Date" },
                { title: "Total" },
                { title: "Status" },
                { title: "" },
              ]}
              selectable={false}
            >
              {rows.map((r, i) => (
                <IndexTable.Row id={r.id} key={r.id} position={i}>
                  <IndexTable.Cell>
                    <Text variant="bodyMd" fontWeight="semibold" as="span">{r.name}</Text>
                  </IndexTable.Cell>
                  <IndexTable.Cell>{r.customer}</IndexTable.Cell>
                  <IndexTable.Cell>{new Date(r.createdAt).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" })}</IndexTable.Cell>
                  <IndexTable.Cell>{r.total}</IndexTable.Cell>
                  <IndexTable.Cell>
                    <InlineStack gap="100">
                      <Badge tone={r.displayFinancialStatus === "PAID" ? "success" : undefined}>
                        {r.displayFinancialStatus || "—"}
                      </Badge>
                      {r.hasCostInvoice ? <Badge tone="info">Cost pricing</Badge> : null}
                    </InlineStack>
                  </IndexTable.Cell>
                  <IndexTable.Cell>
                    <Link
                      to={`/app/orders/${r.gidNumeric}/cost-invoice`}
                      target="_blank"
                      rel="noreferrer"
                      style={{ textDecoration: "none" }}
                    >
                      <Button size="slim">Cost invoice</Button>
                    </Link>
                  </IndexTable.Cell>
                </IndexTable.Row>
              ))}
            </IndexTable>
          )}
        </Card>
      </BlockStack>
    </Page>
  );
}
