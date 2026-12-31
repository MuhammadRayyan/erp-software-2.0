"use client";

import { useRef } from "react";
import { VoidDayText } from "@/modules/history/void-day-text";
import { deletePostedDocumentAction } from "@/modules/history/actions";
import { DELETE_POSTED_TEXT } from "@/modules/history/deletable";
import { useRouter } from "next/navigation";
import { useActionPermission, useMayEditDocument } from "@/components/permissions-provider";
import { useDetour } from "@/hooks/use-way-back";
import { toast } from "@/lib/toast";
import { DocumentViewActions } from "@/components/document-view-actions";
import { someoneElseCan } from "@/core/permissions/module-access";
import { ASK_APPROVER_TO_POST } from "@/modules/approvals/approval-constants";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { deleteDraftBankTransactionAction, postDraftBankTransactionAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";

type BankingDocument =
  | { kind: "transaction"; type: "money_in" | "money_out"; status: "draft" | "posted" | "void"; /** Where a deleted draft leads back to. */ listHref: string; /** A draft this person may not post alone. */ needsApproval: boolean }
  | { kind: "transfer"; status: "draft" | "posted" | "void" };

/** Header actions of other money or a transfer: edit, duplicate (a void one too), post or delete a draft, void a posted one. Other money prints as a receipt or a payment. */
export function BankingDocumentActions({ businessId, id, number, voidNote, ...document }: { businessId: string; id: string; number: string; /** What voiding it does to the bank lines it is matched with (`voidMatchText`). */ voidNote?: string } & BankingDocument) {
  const router = useRouter();
  const day = useRef<string | undefined>(undefined);
  const posted = document.kind === "transaction" ? "bank_transaction" as const : "bank_transfer" as const;
  const detour = useDetour();
  const mayEdit = useMayEditDocument();
  const canPost = useActionPermission("post");
  const draft = document.kind === "transaction" && document.status === "draft" ? document : null;
  const label = document.kind === "transfer" ? "Bank transfer" : document.type === "money_in" ? "Receipt" : "Payment";
  const pdfHref = document.kind === "transaction" ? `/api/businesses/${businessId}/documents/${document.type === "money_in" ? "money-in" : "money-out"}/${id}/pdf` : undefined;
  const copyHref = `/b/${businessId}${document.kind === "transfer" ? "/banking/transfers/new?" : document.type === "money_in" ? "/sales/receipts/new?from=other&" : "/purchases/payments/new?to=other&"}copyOf=${id}`;

  return (
    <DocumentViewActions
      documentNumber={number}
      pdfHref={pdfHref}
      editHref={document.status !== "void" && mayEdit(document.status) ? `/b/${businessId}/banking/${document.kind === "transfer" ? "transfers" : "transactions"}/${id}/edit` : undefined}
      // Its form opens filled in; nothing is saved until it is posted or kept as a draft.
      onDuplicate={async () => router.push(detour(copyHref, "cancel"))}
      hint={draft?.needsApproval ? ASK_APPROVER_TO_POST : draft && !canPost ? someoneElseCan(draft.type === "money_out" ? "expenses" : "banking", "Post") : undefined}
      extraPrimaryActions={draft && canPost && !draft.needsApproval && <PostDocumentButton label={draft.type === "money_in" ? "Post receipt" : "Post payment"} success={`${label} posted`} action={() => postDraftBankTransactionAction(businessId, id)} />}
      onDelete={draft ? {
        label: "Delete draft",
        description: "This permanently removes the draft.",
        action: async () => {
          const result = await saveAnswer(deleteDraftBankTransactionAction(businessId, id));
          if (result.error) return result;
          toast.success(`Draft ${label.toLowerCase()} deleted`);
          router.push(draft.listHref);
        },
      } : document.status === "void" ? undefined : {
        label: "Delete",
        description: [voidNote, DELETE_POSTED_TEXT].filter(Boolean).join(" "),
        content: <VoidDayText businessId={businessId} type={posted} id={id} text={[voidNote, DELETE_POSTED_TEXT].filter(Boolean).join(" ")} dayRef={day} deletes />,
        action: async () => {
          const result = await saveAnswer(deletePostedDocumentAction(businessId, posted, id, { day: day.current }));
          if (result.error) return result;
          toast.success(result.done ?? `${label} deleted`);
          router.push(document.kind === "transaction" ? `/b/${businessId}${document.type === "money_in" ? "/sales/receipts" : "/purchases/payments"}` : `/b/${businessId}/banking/transfers`);
        },
      }}
    />
  );
}
