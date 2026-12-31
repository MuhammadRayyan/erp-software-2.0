"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { ChevronDown, ChevronUp, Copy, ExternalLink, FileText, Trash2, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/lib/toast";
import type { CustomFieldInputDefinition } from "@/modules/custom-fields/custom-field-inputs";
import { partyIdentityFormValues } from "@/modules/shared/party-identity";
import { announceSupplierCreated, createdSupplier } from "@/modules/suppliers/supplier-events";
import type { PaymentTermRules } from "@/modules/payment-terms/terms";
import { discardBillScanAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";

/** Only a bill from a supplier who is not in the list yet needs it. */
const SupplierForm = dynamic(() => import("@/modules/suppliers/supplier-form").then((module) => module.SupplierForm), { ssr: false });

type SupplierFromBill = { name: string; trn: string; address: string; email: string; phone: string; paymentTermsDays: number | null };

const UAE_ADDRESS = /\b(u\.?a\.?e\.?|united arab emirates|dubai|sharjah|abu dhabi|ajman|fujairah|ras al khaimah|umm al quwain|al ain)\b/i;

/** The supplier form's starting values, from what the bill says about its supplier. */
function supplierInitial(read: SupplierFromBill, terms: PaymentTermRules) {
  const term = read.paymentTermsDays ? terms.terms.find((entry) => !entry.isEom && entry.days === read.paymentTermsDays) : undefined;
  const inUae = /^1\d{14}$/.test(read.trn) || UAE_ADDRESS.test(read.address);
  return {
    name: read.name.slice(0, 160),
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(read.email) ? read.email : "",
    phone: read.phone,
    ...partyIdentityFormValues({ trn: read.trn, addressLine1: read.address.slice(0, 160), countryCode: inUae ? "AE" : "" }),
    notes: "",
    paymentTermsId: term?.id ?? "",
    paymentTermsDays: read.paymentTermsDays ?? 0,
    isActive: true,
  };
}

type Amounts = { subtotal: number | null; vat: number | null; total: number | null };

function amount(value: number | null | undefined) {
  return value === null || value === undefined ? "—" : value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });
}

/** The uploaded bill beside the purchase invoice it fills, with what to check. */
export function BillScanPanel({
  businessId,
  scanId,
  fileName,
  mimeType,
  warnings,
  printed,
  calculated,
  supplierToCreate,
  dueDatePrinted,
  paymentTerms,
  otherFields,
  supplierCustomFields = [],
}: {
  businessId: string;
  scanId: string;
  fileName: string;
  mimeType: string;
  warnings: string[];
  printed: Amounts & { currency: string | null };
  calculated: { subtotal: number; vat: number; total: number } | null;
  supplierToCreate: SupplierFromBill | null;
  /** Else the due date follows the terms of the supplier that is added. */
  dueDatePrinted: boolean;
  paymentTerms: PaymentTermRules;
  otherFields: { label: string; value: string }[];
  supplierCustomFields?: CustomFieldInputDefinition[];
}) {
  const [supplierOpen, setSupplierOpen] = useState(false);
  const [supplierAdded, setSupplierAdded] = useState(false);
  const [showBill, setShowBill] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [discardError, setDiscardError] = useState("");
  const fileUrl = `/api/businesses/${businessId}/bill-scans/${scanId}`;
  const fields = otherFields.filter((field) => field.label.trim() && field.value.trim());


  const hasDetails = printed.total !== null || Boolean(calculated) || fields.length > 0;

  return (
    <section aria-label="Uploaded bill" className="mb-5 overflow-hidden rounded-xl border border-border bg-surface-raised">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
        <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <p className="min-w-0 flex-1 truncate text-sm font-medium" title={fileName}>
          {fileName}
          {calculated && printed.total !== null && (
            <span className={`ml-2 text-xs font-normal ${Math.abs(calculated.total - printed.total) > 0.0051 ? "text-danger" : "text-muted-foreground"}`}>
              Total on the bill {amount(printed.total)}
            </span>
          )}
        </p>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" asChild>
            <a href={fileUrl} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" /> Open PDF</a>
          </Button>
          <Button variant="ghost" size="sm" aria-expanded={showBill} onClick={() => setShowBill((open) => !open)}>
            {showBill ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />} {showBill ? "Hide bill" : "Show bill"}
          </Button>
          <Button variant="ghost" size="sm" permission="create" onClick={() => { setDiscardError(""); setDiscardOpen(true); }}>
            <Trash2 className="size-4" /> Discard
          </Button>
        </div>
      </div>

      {((supplierToCreate && !supplierAdded) || warnings.length > 0) && (
        <div className="space-y-2 border-t border-border px-4 py-3">
          {supplierToCreate && !supplierAdded && (
            <Callout tone="info">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  <strong className="font-medium">{supplierToCreate.name}</strong>
                  {supplierToCreate.trn ? ` · TRN ${supplierToCreate.trn}` : ""} isn&apos;t a supplier yet.
                </span>
                <Button size="sm" variant="secondary" permission="create" onClick={() => setSupplierOpen(true)}>
                  <UserPlus className="size-4" /> Add supplier
                </Button>
              </div>
            </Callout>
          )}
          {warnings.length > 0 && (
            <Callout tone="warning">
              <ul className="list-disc space-y-1 pl-4">
                {warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            </Callout>
          )}
        </div>
      )}

      {showBill && (
        <div className={`grid gap-4 border-t border-border p-4 ${hasDetails ? "lg:grid-cols-[minmax(0,3fr)_minmax(18rem,2fr)]" : ""}`}>
          {mimeType === "application/pdf" ? (
            <iframe src={`${fileUrl}#view=FitH`} title={`Uploaded bill ${fileName}`} className="h-[65vh] w-full rounded-md border border-border bg-surface-muted" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- an uploaded file served by our own route
            <img src={fileUrl} alt={`Uploaded bill ${fileName}`} className="max-h-[65vh] w-full rounded-md border border-border object-contain bg-surface-muted" />
          )}
          {hasDetails && (
            <div className="space-y-4">
          {(printed.total !== null || calculated) && (
            <section className="rounded-xl border border-border bg-surface-raised p-4">
              <h2 className="mb-2 text-sm font-semibold">Totals</h2>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-foreground">
                    <th className="py-1 text-left font-normal" />
                    <th className="py-1 text-right font-normal">On the bill{printed.currency ? ` (${printed.currency})` : ""}</th>
                    <th className="py-1 text-right font-normal">Filled in</th>
                  </tr>
                </thead>
                <tbody>
                  {(["subtotal", "vat", "total"] as const).map((key) => {
                    const differs = calculated && printed[key] !== null && Math.abs(calculated[key] - printed[key]!) > 0.0051;
                    return (
                      <tr key={key} className={key === "total" ? "font-semibold" : undefined}>
                        <td className="py-1">{{ subtotal: DOCUMENT_WORDS.beforeVat, vat: "VAT", total: "Total" }[key]}</td>
                        <td className="money py-1 text-right">{amount(printed[key])}</td>
                        <td className={`money py-1 text-right ${differs ? "text-danger" : ""}`}>{amount(calculated?.[key])}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="mt-2 text-xs text-muted-foreground">Filled in: before your changes.</p>
            </section>
          )}

          {fields.length > 0 && (
            <section className="rounded-xl border border-border bg-surface-raised p-4">
              <h2 className="mb-2 text-sm font-semibold">Other details on the bill</h2>
              <dl className="space-y-1.5 text-sm">
                {fields.map((field, index) => (
                  <div key={`${field.label}-${index}`} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">{field.label}</dt>
                      <dd className="break-words">{field.value}</dd>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Copy ${field.label}`}
                      onClick={() => {
                        void navigator.clipboard?.writeText(field.value).then(() => toast.success("Copied"), () => toast.error("Couldn't copy"));
                      }}
                    >
                      <Copy className="size-3.5" />
                    </Button>
                  </div>
                ))}
              </dl>
            </section>
          )}
            </div>
          )}
        </div>
      )}

      {supplierToCreate && (
        <DialogRoot open={supplierOpen} onOpenChange={setSupplierOpen}>
          <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
            <DialogTitle>New supplier</DialogTitle>
            <div className="mt-4">
              <SupplierForm
                businessId={businessId}
                paymentTerms={paymentTerms}
                initial={supplierInitial(supplierToCreate, paymentTerms)}
                customFields={supplierCustomFields}
                onCancel={() => setSupplierOpen(false)}
                onCreated={(id, values) => {
                  setSupplierOpen(false);
                  setSupplierAdded(true);
                  // The form selects it in place, so nothing typed so far is lost.
                  announceSupplierCreated({ supplier: createdSupplier(id, values), keepDueDate: dueDatePrinted });
                  toast.success("Supplier added");
                }}
              />
            </div>
          </DialogContent>
        </DialogRoot>
      )}
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard the uploaded bill?"
        description="The file and what was read from it are deleted. Nothing was saved yet."
        confirmLabel="Discard"
        pending={discarding}
        error={discardError}
        onConfirm={async () => {
          setDiscarding(true);
          const result = await saveAnswer(discardBillScanAction(businessId, scanId));
          if (result?.error) {
            setDiscardError(result.error);
            setDiscarding(false);
          }
        }}
      />
    </section>
  );
}
