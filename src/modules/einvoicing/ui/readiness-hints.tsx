"use client";

import { useMemo, type ReactNode } from "react";
import { useWatch, type Control, type FieldValues } from "react-hook-form";
import { buyerFromCustomerRow } from "@/modules/einvoicing/mapping/parties";
import { buyerIssues } from "@/modules/einvoicing/readiness/rules";
import { NeededForEInvoices } from "@/modules/shared/party-identity-fields";
import { FIELD_OF_RULE } from "./fix-href";

/**
 * Customer form, while e-invoicing is on: marks the fields that his e-invoices
 * still need (plan principle 6). The same rules the mapper applies at posting,
 * run on the values being edited. Nothing for a private person, and nothing
 * within a tax group.
 */
export function CustomerNeeds<T extends FieldValues>({ control, active, onPrivate, children }: { control: Control<T>; active: boolean; /** "Private person" beside the missing TRN. */ onPrivate: () => void; children: ReactNode }) {
  const values = useWatch({ control, disabled: !active }) as Record<string, string | undefined>;
  const needed = useMemo(() => {
    const notes = new Map<string, ReactNode>();
    if (!active || values.einvoicePartyKind === "consumer" || Boolean((values as Record<string, unknown>).einvoiceSameTaxGroup)) return notes;
    const buyer = buyerFromCustomerRow({
      id: "form", name: values.name ?? "", trn: values.trn ?? null,
      legal_registration_identifier: values.legalRegistrationIdentifier ?? null, legal_registration_type: values.legalRegistrationType ?? null,
      legal_registration_authority: values.legalRegistrationAuthority ?? null, electronic_address: values.electronicAddress ?? null,
      electronic_address_scheme: values.electronicAddressScheme ?? null, tin: values.tin ?? null, einvoice_delivery: values.einvoiceDelivery ?? "network",
      address_line_1: values.addressLine1 ?? null, address_line_2: values.addressLine2 ?? null,
      city: values.city ?? null, country_subdivision: values.countrySubdivision ?? null, postal_code: values.postalCode ?? null,
      country_code: values.countryCode ?? null, buyer_reference: values.buyerReference ?? null, einvoice_party_kind: values.einvoicePartyKind ?? "business",
    });
    for (const issue of buyerIssues(buyer)) {
      const field = FIELD_OF_RULE[issue.ruleId];
      if (!field || notes.has(field)) continue;
      notes.set(field, issue.missing === "TRN"
        ? <>Needed for e-invoices, or the TIN if not VAT registered. <button type="button" onClick={onPrivate} className="font-medium text-primary hover:underline">Private person</button></>
        // An export needs no tax number of the buyer; any other sale abroad does, and the form cannot know which will come.
        : issue.ruleId === "BUYER_IDENTIFIER" ? "Needed for e-invoices, except on exports."
        : issue.missing ? "Needed for e-invoices." : issue.message);
    }
    return notes;
  }, [active, values, onPrivate]);
  return <NeededForEInvoices value={needed}>{children}</NeededForEInvoices>;
}
