// One-click installer for the 5 order metafield definitions that back
// the funding block. Idempotent — a definition that already exists is
// skipped (metafieldDefinitionCreate returns a TAKEN error we swallow).
// Every definition is pinned so it shows up natively in the admin order
// Metafields card and in Analytics filters. Run once per store.

import type { ActionFunctionArgs, LoaderFunctionArgs } from "@remix-run/node";
import { Form, useActionData, useNavigation } from "@remix-run/react";
import {
  BlockStack,
  Box,
  Button,
  Card,
  InlineStack,
  Layout,
  Page,
  Text,
} from "@shopify/polaris";

import { authenticate } from "../shopify.server";

type DefSpec = {
  key: string;
  name: string;
  description: string;
  type: "single_line_text_field" | "number_decimal" | "url" | "json";
};

const DEFS: DefSpec[] = [
  {
    key: "funding_programs",
    name: "Funding programs",
    description: "Comma-separated source labels (e.g. \"ADP, Green Shield\").",
    type: "single_line_text_field",
  },
  {
    key: "funding_total",
    name: "Funding total",
    description: "Total funded amount, before HST (sum of all sources).",
    type: "number_decimal",
  },
  {
    key: "funding_approval_numbers",
    name: "Funding approval #s",
    description: "Pipe-separated approval numbers in source order.",
    type: "single_line_text_field",
  },
  {
    key: "patient_balance",
    name: "Patient balance",
    description: "Cart subtotal minus funding total (what the patient pays).",
    type: "number_decimal",
  },
  {
    key: "checkout_decision",
    name: "Checkout decision",
    description: "funded | cash_sale (set by the Patient Checkout gate).",
    type: "single_line_text_field",
  },
  {
    key: "funding_sources",
    name: "Funding sources (JSON)",
    description: "Full per-source breakdown: amount, approval #, insurer, notes, appliesTo + appliesToSkus (v22).",
    type: "json",
  },
  {
    key: "funding_by_line",
    name: "Funding by line (JSON)",
    description: "v22: per-line-item funding allocation { lines: [...], source_totals: {...} } used by the custom invoice template.",
    type: "json",
  },
  {
    key: "cost_invoice_url",
    name: "Cost invoice URL",
    description: "Signed link to the internal cost invoice for this order.",
    type: "url",
  },
  {
    key: "patient_invoice_url",
    name: "Patient invoice URL",
    description: "v22: signed link to the customer-facing invoice with funding separated from discounts.",
    type: "url",
  },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return null;
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin } = await authenticate.admin(request);

  const results: Array<{ key: string; status: "created" | "already_exists" | "error"; message?: string }> = [];

  for (const def of DEFS) {
    const resp = await admin.graphql(
      `#graphql
      mutation CreateFundingDef($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          createdDefinition { id key pinnedPosition }
          userErrors { field message code }
        }
      }`,
      {
        variables: {
          definition: {
            name: def.name,
            namespace: "custom",
            key: def.key,
            description: def.description,
            type: def.type,
            ownerType: "ORDER",
            pin: true,
          },
        },
      },
    );
    const json: any = await resp.json();
    const errs = json.data?.metafieldDefinitionCreate?.userErrors || [];
    if (errs.length) {
      const taken = errs.find((e: any) => e.code === "TAKEN");
      if (taken) {
        results.push({ key: def.key, status: "already_exists" });
      } else {
        results.push({ key: def.key, status: "error", message: errs.map((e: any) => e.message).join("; ") });
      }
    } else {
      results.push({ key: def.key, status: "created" });
    }
  }

  return { results };
};

export default function InstallMetafields() {
  const data = useActionData<typeof action>();
  const nav = useNavigation();
  const installing = nav.state !== "idle";

  return (
    <Page title="Install funding metafields">
      <Layout>
        <Layout.Section>
          <Card>
            <BlockStack gap="400">
              <Text as="p" variant="bodyMd">
                Creates and pins the funding metafield definitions on this
                store. Safe to re-run — existing definitions are skipped.
              </Text>
              <Form method="post">
                <Button submit variant="primary" loading={installing}>
                  Install / verify
                </Button>
              </Form>
              {data?.results && (
                <BlockStack gap="200">
                  {data.results.map((r) => (
                    <InlineStack key={r.key} gap="300" align="start">
                      <Box minWidth="220px">
                        <Text as="span" variant="bodyMd" fontWeight="semibold">custom.{r.key}</Text>
                      </Box>
                      <Text
                        as="span"
                        variant="bodyMd"
                        tone={r.status === "error" ? "critical" : r.status === "created" ? "success" : "subdued"}
                      >
                        {r.status === "created" ? "created + pinned"
                          : r.status === "already_exists" ? "already exists"
                          : `error: ${r.message}`}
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
