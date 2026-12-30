import "server-only";

import { EditLockNotice } from "@/components/documents/held-fields";
import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { MONEY_LISTS, MONEY_DOCUMENTS } from "@/components/documents/settlement-document-config";
import { PageHeader } from "@/components/page-header";
import { requirePermission } from "@/core/permissions/require-module";
import { BankMatchNote } from "@/modules/banking/bank-match-note";
import type { PartySide } from "./credit-sources";
import { RefundForm } from "./refund-form";
import { getRefundFormData, refundToInput } from "./refund-form-data";
import { getRefund } from "./refund-service";

/** Editing a draft or posted refund, of either side. */
export async function RefundEditPage({ side, params }: { side: PartySide; params: Promise<{ businessId: string; refundId: string }> }) {
  const { businessId, refundId } = await params;
  const { user, access } = await requirePermission(businessId, side === "customer" ? "sales" : "purchases", "edit");
  const record = getRefund(businessId, user.id, side, refundId);
  if (!record || !["draft", "posted"].includes(record.refund.document_status)) notFound();
  const { minorUnitOf, ...form } = getRefundFormData(businessId, user.id, side, access.business.currency, record);
  const { refund_number: number, currency_code: currency } = record.refund;
  const list = MONEY_LISTS[side === "customer" ? "payments" : "receipts"];
  return (
    <div className="page-container">
      <Breadcrumbs
        businessId={businessId}
        items={[
          { label: `${list.numberHeader}s`, href: `/b/${businessId}${list.basePath}` },
          { label: number, href: `/b/${businessId}${MONEY_DOCUMENTS[`${side}-refund`].basePath}/${refundId}` },
          { label: "Edit" },
        ]}
      />
      <PageHeader title={`Edit refund ${number}`} />
      <BankMatchNote businessId={businessId} userId={user.id} type={side === "customer" ? "customer_refund" : "supplier_refund"} id={refundId} />
      <EditLockNotice lock={form.editing?.lock} />
      <RefundForm businessId={businessId} side={side} {...form} initial={refundToInput(record, minorUnitOf(currency))} />
    </div>
  );
}
