"use client";

import { useState } from "react";
import { andList } from "@/lib/and-list";
import { Button } from "@/components/ui/button";
import { ConvertMenu } from "@/components/documents/convert-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DetourLink } from "@/components/detour-link";
import { DocumentViewActions, type TakeBack } from "@/components/document-view-actions";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import type { ActionKey } from "@/core/permissions/module-access";
import type { CancelBlock } from "@/modules/documents/engine/order-cancel";
import { CONVERSIONS, type DocumentKind, type StepName } from "@/modules/documents/document-steps";
import { DocumentEmailDialog } from "@/modules/email/email-compose-lazy";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";

type TradeKind = Extract<DocumentKind, "sales-quote" | "purchase-quote" | "sales-order" | "purchase-order" | "sales-proforma" | "purchase-proforma">;

/**
 * Header actions of a quote, order or pro forma: the steps of its kind and
 * status (`document-steps.ts`), as the menu of its row in the list has them.
 * The page knows more than the list, so it leaves out (`without`) what would
 * be refused, and adds what its own figures allow (`also`).
 */
export function TradeDocumentViewActions({
  businessId, documentId, documentNumber, kind, steps = kind, status, without = [], also = [], emailDefaults, cancelText, cancelBlock, reopenPermission, convertNext = false,
}: {
  businessId: string;
  documentId: string;
  documentNumber: string;
  kind: TradeKind;
  /** The steps it is offered, when they are not its kind's. */
  steps?: DocumentKind;
  status: string;
  without?: readonly (StepName | false)[];
  also?: readonly (StepName | false)[];
  /** Without it nothing is sent: the supplier's own paper. */
  emailDefaults?: DocumentEmailDefaults;
  /** Said when cancelling, before what cancelling means: what was delivered on it. */
  cancelText?: string;
  /** Orders: what was made from it holds it, so it is completed instead, or a draft goes first. */
  cancelBlock?: CancelBlock | null;
  /** "approve" when reopening brings it back in force. */
  reopenPermission?: ActionKey;
  /** Something is left to make from it, so that is the next step and its button is blue. */
  convertNext?: boolean;
}) {
  const { offered, stepOf, hintOf, run, page, listHref, may } = useDocumentSteps(businessId, steps);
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
      : <DropdownMenuItem key={name} onSelect={() => void press(name)}>{content}</DropdownMenuItem>;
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
  const ends: "accept" | "complete" | null = has("accept") ? "accept" : has("complete") ? "complete" : null;
  const cancelling = (): TakeBack => {
    const step = asks("cancel");
    if (!cancelBlock) return { ...step, description: [cancelText, step.description].filter(Boolean).join(" ") };
    return {
      label: step.label, description: cancelBlock.text, links: cancelBlock.links,
      ...(cancelBlock.completes && has("complete") ? { action: asks("complete").action, confirmLabel: stepOf("complete").label, tone: "primary" as const } : { action: null }),
    };
  };
  // One blue button, the next step: issuing it, then what is made from it until all of it is invoiced.
  const conversions = CONVERSIONS.filter(has);
  // Accepting a quote asks nothing first: an entry like the others, without a window.
  const endings: ("accept" | "complete" | "decline" | "reopen")[] = [...(ends && !stepOf(ends).asks ? [ends] : []), "decline", "reopen"];
  const back = endings.filter((name) => has(name) && (name !== "reopen" || !reopenPermission || may(reopenPermission)));
  const buttons = [
    has("issue") && button("issue", { primary: true }),
    conversions.length > 0 && <ConvertMenu key="convert" next={!has("issue") && convertNext} conversions={conversions.map((name) => {
      const step = stepOf(name);
      return { key: name, label: step.label, icon: <step.icon className="size-4" />, href: `/b/${businessId}${step.form!(documentId)}` };
    })} />,
    has("current") && button("current", { warning: true }),
  ].filter(Boolean);

  return (
    <>
      <DocumentViewActions
        documentNumber={documentNumber}
        editHref={has("edit") ? `${page(documentId)}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${kind}/${documentId}/pdf`}
        onEmail={has("email") ? () => setEmailOpen(true) : undefined}
        onDuplicate={has("duplicate") ? async () => { await run("duplicate", documentId); } : undefined}
        extraActions={has("revise") ? entry("revise") : undefined}
        onClose={ends && stepOf(ends).asks ? { ...asks(ends), icon: "check" } : undefined}
        moreEndings={back.length ? back.map((name) => entry(name)) : undefined}
        onVoid={has("cancel") ? cancelling() : undefined}
        onDelete={has("deleteDraft") ? asks("deleteDraft", listHref) : has("delete") ? asks("delete", listHref) : undefined}
        extraPrimaryActions={buttons.length ? <>{buttons}</> : undefined}
        hint={hintOf(status)}
      />
      {emailDefaults && <DocumentEmailDialog
        open={emailOpen}
        onOpenChange={setEmailOpen}
        businessId={businessId}
        documentType={kind}
        documentId={documentId}
        documentNumber={documentNumber}
        defaults={emailDefaults}
        pdfAvailable
      />}
    </>
  );
}

/** Said when an order is cancelled that took along what was made from its quote. */
export const returnsToQuoteText = (numbers: readonly string[]) => (numbers.length ? `${andList(numbers)} ${numbers.length === 1 ? "goes" : "go"} back to the quote.` : undefined);
