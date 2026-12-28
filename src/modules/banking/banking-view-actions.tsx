"use client";

import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { DocumentViewActions } from "@/components/document-view-actions";
import { deleteDraftBankTransactionAction, voidBankTransactionAction, voidBankTransferAction } from "./actions";

type BankingDocument =
  | { kind: "transaction"; type: "money_in" | "money_out"; status: "draft" | "posted" | "void"; /** Where a deleted draft leads back to. */ accountId: string }
  | { kind: "transfer"; status: "draft" | "posted" | "void" };

/** Header actions of a bank transaction or transfer: edit or delete a draft, void a posted one. A transaction prints as a receipt or a payment. */
export function BankingDocumentActions({ businessId, id, number, ...document }: { businessId: string; id: string; number: string } & BankingDocument) {
  const router = useRouter();
  const draft = document.kind === "transaction" && document.status === "draft" ? document : null;
  const label = document.kind === "transaction" ? "Bank transaction" : "Bank transfer";
  const pdfHref = document.kind === "transaction" ? `/api/businesses/${businessId}/documents/${document.type === "money_in" ? "money-in" : "money-out"}/${id}/pdf` : undefined;
  if (!draft && !pdfHref && document.status !== "posted") return null;

  return (
    <DocumentViewActions
      documentNumber={number}
      documentType={label}
      pdfHref={pdfHref}
      editHref={draft ? `/b/${businessId}/banking/transactions/${id}/edit` : undefined}
      onVoid={document.status === "posted" ? {
        label: "Void",
        description: "Its amounts are reversed in your books. Items in a completed reconciliation can’t be voided.",
        action: async () => {
          const result = document.kind === "transaction" ? await voidBankTransactionAction(businessId, id) : await voidBankTransferAction(businessId, id);
          if (result.error) return result;
          toast.success(`${label} voided`);
          router.refresh();
        },
      } : undefined}
      onDelete={draft ? {
        label: "Delete draft",
        description: "This permanently removes the draft.",
        action: async () => {
          const result = await deleteDraftBankTransactionAction(businessId, id);
          if (result.error) return result;
          toast.success("Draft bank transaction deleted");
          router.push(`/b/${businessId}/banking/accounts/${draft.accountId}`);
        },
      } : undefined}
    />
  );
}
