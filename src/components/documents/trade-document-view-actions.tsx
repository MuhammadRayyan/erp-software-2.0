"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DetourLink } from "@/components/detour-link";
import { DocumentViewActions, type TakeBack } from "@/components/document-view-actions";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import type { ActionKey } from "@/core/permissions/module-access";
import type { CancelBlock } from "@/modules/documents/engine/order-cancel";
import type { DocumentKind, StepName } from "@/modules/documents/document-steps";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

type TradeKind = Extract<DocumentKind, "sales-quote" | "purchase-quote" | "sales-order" | "purchase-order" | "sales-proforma" | "purchase-proforma">;

/**
 * Header actions of a quote, order or pro forma: the steps of its kind and
 * status (`document-steps.ts`), as the menu of its row in the list has them.
 * The page knows more than the list, so it leaves out (`without`) what would
 * be refused, and adds what its own figures allow (`also`).
 */
export function TradeDocumentViewActions({
  businessId, documentId, documentNumber, kind, status, without = [], also = [], emailDefaults, menuItems, cancelText, cancelBlock, reopenPermission, onInvoice, invoiceButton,
}: {
  businessId: string;
  documentId: string;
  documentNumber: string;
  kind: TradeKind;
  status: string;
  without?: readonly (StepName | false)[];
  also?: readonly (StepName | false)[];
  emailDefaults: DocumentEmailDefaults;
  /** Entries of this page alone, among what is made from the document. */
  menuItems?: ReactNode;
  /** Said when cancelling, before what cancelling means: what was delivered on it. */
  cancelText?: string;
  /** Orders: what was made from it holds it, so it is completed instead, or a draft goes first. */
  cancelBlock?: CancelBlock | null;
  /** "approve" when reopening brings it back in force. */
  reopenPermission?: ActionKey;
  /** Opens the window that asks how much to invoice, from the menu … */
  onInvoice?: () => void;
  /** … or as a button of its own. */
  invoiceButton?: ReactNode;
}) {
  const { offered, stepOf, run, page, listHref, may } = useDocumentSteps(businessId, kind);
  const [emailOpen, setEmailOpen] = useState(false);
  const [pending, setPending] = useState<StepName | null>(null);
  const has = (name: StepName) => !without.includes(name) && (offered(name, status) || (also.includes(name) && may(stepOf(name).permission)));

  /** Busy until the page is there: a second click would make another. */
  async function press(name: StepName) {
    setPending(name);
    const answer = await run(name, documentId);
    if (!answer.left) setPending(null);
  }
  const button = (name: StepName, look: { primary?: boolean; warning?: boolean } = {}) => {
    const step = stepOf(name);
    return (
      <Button
        key={name}
        press={!look.primary}
        variant={look.primary ? undefined : "secondary"}
        className={look.warning ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/20 hover:text-warning" : undefined}
        loading={pending === name}
        onClick={() => press(name)}
      >
        <step.icon className="size-4" /> {step.label}
      </Button>
    );
  };
  const entry = (name: StepName) => {
    const step = stepOf(name);
    const content = <><step.icon className="size-4" /> {step.label}</>;
    return step.form
      ? <DropdownMenuItem key={name} asChild><DetourLink back="cancel" href={`/b/${businessId}${step.form(documentId)}`}>{content}</DetourLink></DropdownMenuItem>
      : <DropdownMenuItem key={name} onSelect={() => (name === "invoice" ? onInvoice?.() : void press(name))}>{content}</DropdownMenuItem>;
  };
  /** Asked first; a refusal stays in the window. */
  const asks = (name: StepName, after?: string) => {
    const step = stepOf(name);
    return {
      label: step.label,
      description: step.asks!.description,
      tone: step.asks!.tone,
      action: async () => {
        const { error } = await run(name, documentId, { quiet: true, after });
        if (error) throw new Error(error);
      },
    };
  };
  const ends = has("accept") ? "accept" : has("complete") ? "complete" : null;
  const cancelling = (): TakeBack => {
    const step = asks("cancel");
    if (!cancelBlock) return { ...step, description: [cancelText, step.description].filter(Boolean).join(" ") };
    return {
      label: step.label, description: cancelBlock.text, links: cancelBlock.links,
      ...(cancelBlock.completes && has("complete") ? { action: asks("complete").action, confirmLabel: stepOf("complete").label, tone: "primary" as const } : { action: null }),
    };
  };
  const made = [...(onInvoice ? ["invoice" as const] : []), "deliver" as const, "proforma" as const].filter(has);
  const back = (["decline", "reopen"] as const).filter((name) => has(name) && (name !== "reopen" || !reopenPermission || may(reopenPermission)));
  const buttons = [
    has("issue") && button("issue", { primary: true }),
    has("revise") && button("revise"),
    has("current") && button("current", { warning: true }),
    has("invoice") && invoiceButton,
    has("order") && button("order"),
  ].filter(Boolean);

  return (
    <>
      <DocumentViewActions
        documentNumber={documentNumber}
        editHref={has("edit") ? `${page(documentId)}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${kind}/${documentId}/pdf`}
        onEmail={has("email") ? () => setEmailOpen(true) : undefined}
        onDuplicate={has("duplicate") ? async () => { await run("duplicate", documentId); } : undefined}
        extraActions={made.length || menuItems ? <>{made.map(entry)}{menuItems}</> : undefined}
        onClose={ends ? { ...asks(ends), icon: ends === "accept" ? "check" : "ban" } : undefined}
        moreEndings={back.length ? back.map(entry) : undefined}
        onVoid={has("cancel") ? cancelling() : undefined}
        onDelete={has("deleteDraft") ? asks("deleteDraft", listHref) : has("delete") ? asks("delete", listHref) : undefined}
        extraPrimaryActions={buttons.length ? <>{buttons}</> : undefined}
      />
      <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentType={kind}
        documentId={documentId}
        documentNumber={documentNumber}
        defaults={emailDefaults}
        pdfAvailable
      />
    </>
  );
}
