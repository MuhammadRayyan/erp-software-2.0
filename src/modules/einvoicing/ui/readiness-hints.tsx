"use client";

import { useWatch, type Control, type FieldValues } from "react-hook-form";
import { buyerFromCustomerRow } from "@/modules/einvoicing/mapping/parties";
import { buyerIssues, lineIssues, type ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { Callout } from "@/components/ui/callout";

/**
 * Live e-invoice readiness on master-data forms (plan principle 6): the same
 * rules the mapper applies at posting, run on the values being edited.
 */
function ReadinessList({ issues, title = "Needed for e-invoices" }: { issues: ReadinessIssue[]; title?: string }) {
  const blocking = issues.filter((issue) => issue.severity === "error");
  if (!blocking.length) return <p className="text-xs text-success">Ready for e-invoices.</p>;
  return (
    <Callout tone="warning" role="status">
      <p className="text-xs font-semibold text-warning">{title}</p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {blocking.map((issue) => <li key={issue.ruleId}>{issue.message}</li>)}
      </ul>
    </Callout>
  );
}

/** Customer form: buyer checks on the current form values. */
export function CustomerReadinessHints<T extends FieldValues>({ control }: { control: Control<T> }) {
  const values = useWatch({ control }) as Record<string, string | undefined>;
  const sameTaxGroup = Boolean((values as Record<string, unknown>).einvoiceSameTaxGroup);
  if (values.einvoicePartyKind === "consumer") return <p className="text-xs text-muted-foreground">Consumers do not receive e-invoices.</p>;
  if (sameTaxGroup) return <p className="text-xs text-muted-foreground">No e-invoice within a tax group.</p>;
  const buyer = buyerFromCustomerRow({
    id: "form", name: values.name ?? "", trn: values.trn ?? null,
    legal_registration_identifier: values.legalRegistrationIdentifier ?? null, legal_registration_type: values.legalRegistrationType ?? null,
    legal_registration_authority: values.legalRegistrationAuthority ?? null, electronic_address: values.electronicAddress ?? null,
    electronic_address_scheme: values.electronicAddressScheme ?? null, tin: values.tin ?? null, einvoice_delivery: values.einvoiceDelivery ?? "network",
    address_line_1: values.addressLine1 ?? null, address_line_2: values.addressLine2 ?? null,
    city: values.city ?? null, country_subdivision: values.countrySubdivision ?? null, postal_code: values.postalCode ?? null,
    country_code: values.countryCode ?? null, buyer_reference: values.buyerReference ?? null, einvoice_party_kind: values.einvoicePartyKind ?? "business",
  });
  // An export needs no tax number of the buyer; any other sale abroad does, and the form cannot know which will come.
  const abroad = Boolean(values.countryCode && values.countryCode !== "AE");
  const issues = buyerIssues(buyer).map((issue) => (abroad && issue.ruleId === "BUYER_IDENTIFIER" ? { ...issue, message: "Add the customer's VAT number or tax number, unless you only export to this customer." } : issue));
  return <ReadinessList issues={issues} />;
}

/** Item form: goods need an HS code, services a service accounting code. */
export function ItemReadinessHints<T extends FieldValues>({ control }: { control: Control<T> }) {
  const values = useWatch({ control }) as Record<string, string | undefined>;
  const type = (values.itemType ?? "G") as "G" | "S" | "B";
  const issues = lineIssues({
    id: "1", unitCode: "C62", unitLabel: null, vat: { category: "S", rate: "5.00", exemptionReasonCode: null, exemptionReason: null },
    item: { name: values.name || "Item", description: values.name || "Item", sellerItemId: null, type, hsCode: values.hsCode || null, serviceAccountingCode: values.serviceAccountingCode || null, itemId: "form" },
  }, 0).map((issue) => ({ ...issue, message: issue.message.replace(/^Line 1: /, "").replace(" on the item", "") }));
  return <ReadinessList issues={issues} />;
}
