"use client";

import Link from "@/components/ui/link";
import { useState } from "react";
import { Download, FileEdit, FileInput, MoreHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { useActionPermission } from "@/components/permissions-provider";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import type { InventoryDocumentStatus } from "./inventory-document";

/** The new invoice a delivery note (goods receipt) can be made into; its module is the one that has to allow it. */
export type InvoiceAction = { href: string; label: string; module: "sales" | "purchases" };

/** The new invoice form, filled from a delivery note (goods receipt). */
export const invoiceActionOf = (kind: "delivery-note" | "goods-receipt", businessId: string, documentId: string): InvoiceAction => (kind === "delivery-note"
  ? { href: `/b/${businessId}/sales/invoices/new?deliveryId=${documentId}`, label: "New sales invoice", module: "sales" }
  : { href: `/b/${businessId}/purchases/invoices/new?receiptId=${documentId}`, label: "New purchase invoice", module: "purchases" });

/** A draft, and a posted one for who may post: saving that posts it again. The same in the lists and on the page. */
const canEditStockDocument = (status: string, canPost: boolean) => status === "draft" || (status === "posted" && canPost);

/** List-row menu shared by delivery notes and goods receipts: edit, invoice a posted one, download the PDF. */
export function StockDocumentRowActions({
  number,
  documentStatus,
  editHref,
  editLabel,
  pdfHref,
  invoiceAction,
}: {
  number: string;
  documentStatus: string;
  editHref: string;
  editLabel: string;
  pdfHref: string;
  /** Set while an invoice can be made from it. */
  invoiceAction?: InvoiceAction;
}) {
  const canEdit = canEditStockDocument(documentStatus, useActionPermission("post"));
  const canEditPerm = useActionPermission("edit");
  const canExportPerm = useActionPermission("export");
  const canInvoice = useActionPermission("create", invoiceAction?.module) && Boolean(invoiceAction);
  if (!(canEdit && canEditPerm) && !canInvoice && !canExportPerm) return null;
  return (
    <div className="flex items-center justify-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground"
            aria-label={`Actions for ${number}`}
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {canEdit && (
            <DropdownMenuItem permission="edit" asChild>
              <Link href={editHref}>
                <FileEdit className="size-4 text-muted-foreground" /> {editLabel}
              </Link>
            </DropdownMenuItem>
          )}
          {invoiceAction && (
            <DropdownMenuItem permission="create" permissionModule={invoiceAction.module} asChild>
              <Link href={invoiceAction.href}>
                <FileInput className="size-4 text-muted-foreground" /> {invoiceAction.label}
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem permission="export" asChild>
            <a href={pdfHref} target="_blank" rel="noreferrer">
              <Download className="size-4 text-muted-foreground" /> Download PDF
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

type CommandResult = { error?: string };

/** Detail-page actions shared by delivery notes and goods receipts: edit, email, PDF, void a posted document, delete a draft. */
export function StockDocumentViewActions({
  number,
  status,
  basePath,
  documentId,
  pdfHref,
  email,
  invoiceAction,
  voidAction,
  deleteAction,
  text,
}: {
  number: string;
  status: InventoryDocumentStatus;
  /** List path, e.g. `/b/<id>/sales/delivery-notes`. */
  basePath: string;
  documentId: string;
  pdfHref: string;
  /** For documents that can be emailed, to people who may. */
  email?: { businessId: string; documentType: "delivery-note" | "goods-receipt"; defaults: DocumentEmailDefaults };
  /** Set while an invoice can be made from it. */
  invoiceAction?: InvoiceAction;
  voidAction: () => Promise<CommandResult>;
  deleteAction: () => Promise<CommandResult>;
  text: { deleted: string; voided: string; voidDescription: string };
}) {
  const router = useRouter();
  const [emailOpen, setEmailOpen] = useState(false);
  const canEdit = canEditStockDocument(status, useActionPermission("post"));
  const canInvoice = useActionPermission("create", invoiceAction?.module);

  return (
    <>
      <DocumentViewActions
        documentNumber={number}
        documentType="Document"
        editHref={canEdit ? `${basePath}/${documentId}/edit` : undefined}
        pdfHref={pdfHref}
        extraPrimaryActions={invoiceAction && canInvoice ? (
          <Button permission="create" permissionModule={invoiceAction.module} asChild>
            <Link href={invoiceAction.href}><FileInput className="size-4" /> {invoiceAction.label}</Link>
          </Button>
        ) : undefined}
        onEmail={email ? () => { setEmailOpen(true); } : undefined}
        onVoid={status === "posted" ? {
          label: "Void",
          description: text.voidDescription,
          action: async () => {
            const result = await voidAction();
            if (result.error) return result;
            toast.success(text.voided);
            router.refresh();
          },
        } : undefined}
        onDelete={status === "draft" ? {
          label: "Delete draft",
          description: "This permanently removes the draft.",
          action: async () => {
            const result = await deleteAction();
            if (result.error) return result;
            toast.success(text.deleted);
            router.push(basePath);
          },
        } : undefined}
      />
      {email && (
        <DocumentEmailDialog
          open={emailOpen}
          onOpenChange={setEmailOpen}
          businessId={email.businessId}
          documentType={email.documentType}
          documentId={documentId}
          documentNumber={number}
          defaults={email.defaults}
        />
      )}
    </>
  );
}
