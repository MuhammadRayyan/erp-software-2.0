"use client";

import type { ReactNode } from "react";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { RECEIPT_CONFIG } from "@/components/documents/settlement-document-config";
import { SettlementDocumentTable } from "@/modules/shared/settlement-document-table";
import type { CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import type { CashDocumentListSummary } from "@/modules/shared/list-query-helpers";
import type { ReceiptListRow } from "./receipt-service";
import { batchDeleteDraftReceiptsAction, batchVoidReceiptsAction } from "./actions";

export function ReceiptTable({
  businessId,
  baseCurrency,
  receipts,
  customFields,
  summary,
  serverSnapshot,
  footer,
}: {
  businessId: string;
  baseCurrency: string;
  receipts: ReceiptListRow[];
  customFields: CustomFieldColumn[];
  summary: CashDocumentListSummary;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  return (
    <SettlementDocumentTable
      config={RECEIPT_CONFIG}
      businessId={businessId}
      baseCurrency={baseCurrency}
      rows={receipts}
      customFields={customFields}
      summary={summary}
      serverSnapshot={serverSnapshot}
      footer={footer}
      numberKey="receipt_number"
      partyIdKey="customer_id"
      partyNameKey="customer_name"
      batchVoid={(ids) => batchVoidReceiptsAction(businessId, ids)}
      batchDeleteDrafts={(ids) => batchDeleteDraftReceiptsAction(businessId, ids)}
    />
  );
}
