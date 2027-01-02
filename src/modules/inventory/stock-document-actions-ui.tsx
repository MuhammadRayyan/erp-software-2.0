"use client";

import { VoidDayText } from "@/modules/history/void-day-text";
import { useRef, useState } from "react";
import { DetourLink } from "@/components/detour-link";
import { DocumentViewActions } from "@/components/document-view-actions";
import { PostDocumentButton } from "@/components/documents/post-document-button";
import { useDocumentSteps } from "@/components/documents/use-document-steps";
import { Button } from "@/components/ui/button";
import type { StepName } from "@/modules/documents/document-steps";
import { NO_LONGER_COUNTS } from "@/lib/undo-words";
import { DocumentEmailDialog } from "@/modules/email/email-compose-lazy";
import type { DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { InventoryDocumentStatus } from "./inventory-document";

/** Header actions of a delivery note, goods receipt or stock adjustment: the steps of its status (`document-steps.ts`). */
export function StockDocumentViewActions({ kind, businessId, documentId, number, status, movedStock = true, canBeInvoiced = false, emailDefaults }: {
  kind: "delivery-note" | "goods-receipt" | "stock-adjustment";
  businessId: string;
  documentId: string;
  number: string;
  status: InventoryDocumentStatus;
  /** Its posting moved stock, so voiding it moves some back. */
  movedStock?: boolean;
  /** An invoice can be made from it. */
  canBeInvoiced?: boolean;
  /** For documents that can be emailed. */
  emailDefaults?: DocumentEmailDefaults | null;
}) {
  const { offered, stepOf, hintOf, run, page, listHref } = useDocumentSteps(businessId, kind);
  const [emailOpen, setEmailOpen] = useState(false);
  const day = useRef<string | undefined>(undefined);
  const has = (name: StepName) => offered(name, status);
  const edit = has("edit") ? `${page(documentId)}/edit` : undefined;
  const ask = (name: "void" | "deleteDraft" | "delete", after?: string) => ({
    label: stepOf(name).label,
    description: name === "void" && !movedStock ? NO_LONGER_COUNTS : stepOf(name).asks!.description,
    content: name === "void" && movedStock && <VoidDayText businessId={businessId} id={documentId} text={stepOf(name).asks!.description} dayRef={day} {...stepOf(name).asks!.day!} />,
    action: async () => run(name, documentId, { quiet: true, after, day: day.current }),
  });
  const invoice = has("invoice") && canBeInvoiced ? stepOf("invoice") : null;

  return (
    <>
      <DocumentViewActions
        documentNumber={number}
        hint={hintOf(status)}
        editHref={edit}
        pdfHref={has("pdf") ? `/api/businesses/${businessId}/documents/${kind}/${documentId}/pdf` : undefined}
        extraPrimaryActions={has("issue") ? (
          <PostDocumentButton label={stepOf("issue").label} action={() => run("issue", documentId, { quiet: true })} editHref={edit} />
        ) : invoice ? (
          <Button asChild>
            <DetourLink back="cancel" href={`/b/${businessId}${invoice.form!(documentId)}`}><invoice.icon className="size-4" /> {invoice.label}</DetourLink>
          </Button>
        ) : undefined}
        onEmail={emailDefaults && has("email") ? () => setEmailOpen(true) : undefined}
        onVoid={has("void") ? ask("void") : undefined}
        onDelete={has("deleteDraft") ? ask("deleteDraft", listHref) : has("delete") ? ask("delete", listHref) : undefined}
      />
      {emailDefaults && kind !== "stock-adjustment" && (
        <DocumentEmailDialog
          open={emailOpen}
          onOpenChange={setEmailOpen}
          businessId={businessId}
          documentType={kind}
          documentId={documentId}
          documentNumber={number}
          defaults={emailDefaults}
        />
      )}
    </>
  );
}
