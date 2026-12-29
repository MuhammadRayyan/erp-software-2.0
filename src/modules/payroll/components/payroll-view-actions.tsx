"use client";

import { DetourLink } from "@/components/detour-link";
import { useRouter } from "next/navigation";
import { Banknote } from "lucide-react";
import { AskApprover } from "@/components/documents/ask-approver";
import { DocumentViewActions } from "@/components/document-view-actions";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { useMayEditDocument } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";
import {
  deleteDraftAdvanceAction, deleteDraftPayslipAction, deleteDraftSalaryPaymentAction, postAdvanceAction, postPayslipAction, postSalaryPaymentAction, voidAdvanceAction, voidPayslipAction, voidSalaryPaymentAction,
} from "../actions/payroll-actions";

type Status = "draft" | "posted" | "void";
type Call = (businessId: string, id: string) => Promise<{ error?: string }>;

const KINDS = {
  payslip: { type: "Payslip", noun: "payslip", path: "payslips", post: postPayslipAction, void: voidPayslipAction, remove: deleteDraftPayslipAction, voidText: "Its journal entry is reversed and any advance it deducted is owed again. This can't be undone." },
  advance: { type: "Advance", noun: "advance", path: "advances", post: postAdvanceAction, void: voidAdvanceAction, remove: deleteDraftAdvanceAction, voidText: "Its journal entry is reversed. This can't be undone." },
  payment: { type: "Salary payment", noun: "salary payment", path: "payments", post: postSalaryPaymentAction, void: voidSalaryPaymentAction, remove: deleteDraftSalaryPaymentAction, voidText: "Its journal entry is reversed and its payslips are unpaid again. This can't be undone." },
} satisfies Record<string, { type: string; noun: string; path: string; post: Call; void: Call; remove: Call; voidText: string }>;

/** The buttons of a payslip, an advance or a salary payment: edit, post, PDF, void, delete, and what each adds. */
export function PayrollViewActions({ businessId, kind, id, number, status, pdfHref, payHref, isFinal, needsApproval, voidNote, children }: {
  businessId: string;
  kind: keyof typeof KINDS;
  id: string;
  number: string;
  status: Status;
  pdfHref?: string;
  /** A final payslip, which put the leaving date on the employee. */
  isFinal?: boolean;
  /** A draft this person may not post alone. */
  needsApproval?: boolean;
  /** What voiding it does to the bank line it is matched with (`voidMatchText`). */
  voidNote?: string;
  /** An unpaid payslip: where it is paid. */
  payHref?: string;
  /** More buttons, before the others. */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const mayEdit = useMayEditDocument();
  const config = KINDS[kind];
  const listHref = `/b/${businessId}/payroll/${config.path}`;
  const run = async (call: Call, done: string, next?: () => void) => {
    const result = await call(businessId, id);
    if (result.error) return result;
    toast.success(done);
    if (next) next();
    else router.refresh();
  };
  return (
    <DocumentViewActions
      documentNumber={number}
      editHref={status !== "void" && mayEdit(status) ? `${listHref}/${id}/edit` : undefined}
      pdfHref={pdfHref}
      extraPrimaryActions={
        <>
          {children}
          {payHref && <Button permission="create" asChild><DetourLink back="cancel" href={payHref}><Banknote className="size-4" /> Pay</DetourLink></Button>}
          {status === "draft" && needsApproval && <AskApprover />}
          {status === "draft" && !needsApproval && <PostDocumentButton label={`Post ${config.noun}`} success={`${config.type} posted`} action={() => config.post(businessId, id)} />}
        </>
      }
      onVoid={status === "posted" ? { label: "Void", description: `${config.voidText}${isFinal ? " The leaving date stays on the employee." : ""}${voidNote ? ` ${voidNote}` : ""}`, action: () => run(config.void, `${config.type} voided`) } : undefined}
      onDelete={status === "draft" ? { label: "Delete draft", description: "This permanently removes the draft.", action: () => run(config.remove, "Draft deleted", () => router.push(listHref)) } : undefined}
    />
  );
}
