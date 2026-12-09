"use client";

import type { ReactNode } from "react";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { SUPPLIER_PAYMENT_CONFIG } from "@/components/documents/settlement-document-config";
import { SettlementDocumentTable } from "@/modules/shared/settlement-document-table";
import type { CashDocumentListSummary } from "@/modules/shared/list-query-helpers";
import type { SupplierPaymentListRow } from "./supplier-payment-service";
import { batchDeleteDraftSupplierPaymentsAction, batchVoidSupplierPaymentsAction } from "./actions";

export function SupplierPaymentTable({
  businessId,
  baseCurrency,
  payments,
  summary,
  serverSnapshot,
  footer,
}: {
  businessId: string;
  baseCurrency: string;
  payments: SupplierPaymentListRow[];
  summary: CashDocumentListSummary;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  return (
    <SettlementDocumentTable
      config={SUPPLIER_PAYMENT_CONFIG}
      businessId={businessId}
      baseCurrency={baseCurrency}
      rows={payments}
      summary={summary}
      serverSnapshot={serverSnapshot}
      footer={footer}
      numberKey="payment_number"
      partyIdKey="supplier_id"
      partyNameKey="supplier_name"
      batchVoid={(ids) => batchVoidSupplierPaymentsAction(businessId, ids)}
      batchDeleteDrafts={(ids) => batchDeleteDraftSupplierPaymentsAction(businessId, ids)}
    />
  );
}
