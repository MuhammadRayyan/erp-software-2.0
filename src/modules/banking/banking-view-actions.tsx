"use client";

import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { DocumentViewActions } from "@/components/document-view-actions";
import { AskApprover } from "@/components/documents/ask-approver";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { deleteDraftBankTransactionAction, postDraftBankTransactionAction, voidBankTransactionAction, voidBankTransferAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";

type BankingDocument =
  | { kind: "transaction"; type: "money_in" | "money_out"; status: "draft" | "posted" | "void"; /** Where a deleted draft leads back to. */ listHref: string; /** A draft this person may not post alone. */ needsApproval: boolean }
  | { kind: "transfer"; status: "draft" | "posted" | "void" };

/** Header actions of a bank transaction or transfer: edit, post or delete a draft, void a posted one. A transaction prints as a receipt or a payment. */
export function BankingDocumentActions({ businessId, id, number, voidNote, ...document }: { businessId: string; id: string; number: string; /** What voiding it does to the bank lines it is matched with (`voidMatchText`). */ voidNote?: string } & BankingDocument) {
  const router = useRouter();
  const draft = document.kind === "transaction" && document.status === "draft" ? document : null;
  const label = document.kind === "transfer" ? "Bank transfer" : document.type === "money_in" ? "Receipt" : "Payment";
  const pdfHref = document.kind === "transaction" ? `/api/businesses/${businessId}/documents/${document.type === "money_in" ? "money-in" : "money-out"}/${id}/pdf` : undefined;
  if (!draft && !pdfHref && document.status !== "posted") return null;

  return (
    <DocumentViewActions
      documentNumber={number}
      pdfHref={pdfHref}
      editHref={draft ? `/b/${businessId}/banking/transactions/${id}/edit` : undefined}
      extraPrimaryActions={draft && (draft.needsApproval
        ? <AskApprover />
        : <PostDocumentButton label={draft.type === "money_in" ? "Post receipt" : "Post payment"} success={`${label} posted`} action={() => postDraftBankTransactionAction(businessId, id)} />)}
      onVoid={document.status === "posted" ? {
        label: "Void",
        description: ["Its amounts are reversed in your books.", voidNote].filter(Boolean).join(" "),
        action: async () => {
          const result = document.kind === "transaction" ? await saveAnswer(voidBankTransactionAction(businessId, id)) : await saveAnswer(voidBankTransferAction(businessId, id));
          if (result.error) return result;
          toast.success(`${label} voided`);
          router.refresh();
        },
      } : undefined}
      onDelete={draft ? {
        label: "Delete draft",
        description: "This permanently removes the draft.",
        action: async () => {
          const result = await saveAnswer(deleteDraftBankTransactionAction(businessId, id));
          if (result.error) return result;
          toast.success(`Draft ${label.toLowerCase()} deleted`);
          router.push(draft.listHref);
        },
      } : undefined}
    />
  );
}
