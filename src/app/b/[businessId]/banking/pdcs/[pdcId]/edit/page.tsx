import { Breadcrumbs } from "@/components/breadcrumbs";
import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { minorToDecimalString } from "@/core/format";
import { getPdc } from "@/modules/banking/pdc-service";
import { ChequeForm } from "@/modules/banking/cheque-form";
import { loadChequeFormOptions } from "@/modules/banking/cheque-form-options";

export const metadata = { title: "Edit cheque" };

export default async function EditChequePage({ params }: { params: Promise<{ businessId: string; pdcId: string }> }) {
  const { businessId, pdcId } = await params;
  const { user } = await requireModule(businessId, "banking");
  const pdc = getPdc(businessId, user.id, pdcId);
  if (!pdc) notFound();
  if (pdc.status !== "held" || pdc.isLegacy) redirect(`/b/${businessId}/banking/pdcs/${pdcId}`);
  const isReceivable = pdc.direction === "receivable";
  // Keep the cheque's own choices selectable even if they are no longer open/active.
  const options = loadChequeFormOptions(businessId, user.id);
  if (!options.bankAccounts.some((a) => a.id === pdc.bankAccountId)) {
    options.bankAccounts.push({ id: pdc.bankAccountId, name: pdc.bankAccountName, currencyCode: pdc.currencyCode });
  }
  const partyId = (isReceivable ? pdc.customerId : pdc.supplierId) ?? "";
  const parties = isReceivable ? options.customers : options.suppliers;
  if (partyId && !parties.some((p) => p.id === partyId)) parties.push({ id: partyId, name: (isReceivable ? pdc.customerName : pdc.supplierName) ?? partyId });
  const invoiceId = (isReceivable ? pdc.salesInvoiceId : pdc.purchaseInvoiceId) ?? "";
  if (invoiceId && !options.invoices.some((i) => i.id === invoiceId)) {
    options.invoices.push({ id: invoiceId, number: pdc.invoiceNumber ?? invoiceId, direction: pdc.direction, partyId, currencyCode: pdc.currencyCode, balanceMinor: 0 });
  }

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Cheques", href: `/b/${businessId}/banking/pdcs` }, { label: pdc.pdcNumber, href: `/b/${businessId}/banking/pdcs/${pdcId}` }, { label: "Edit" }]} />
      <PageHeader title={<>Edit {pdc.pdcNumber}</>} />
      <ChequeForm
        businessId={businessId}
        pdcId={pdcId}
        {...options}
        initial={{
          version: recordVersion(businessId, user.id, "post_dated_cheques", pdcId),
          chequeType: pdc.chequeType,
          direction: pdc.direction,
          partyId,
          bankAccountId: pdc.bankAccountId,
          invoiceId,
          amount: minorToDecimalString(pdc.amountMinor, pdc.currencyCode),
          chequeNumber: pdc.chequeNumber,
          chequeBankName: pdc.chequeBankName ?? "",
          issueDate: pdc.issueDate,
          maturityDate: pdc.maturityDate,
          notes: pdc.notes ?? "",
        }}
      />
    </div>
  );
}
