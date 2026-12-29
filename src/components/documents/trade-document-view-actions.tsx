"use client";

import type { CancelBlock } from "@/modules/documents/engine/order-cancel";
import { useState, type ComponentType, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { GitBranch, RefreshCw, RotateCcw, ThumbsDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { MakeRevisionCurrentButton } from "@/components/documents/make-revision-current-button";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import type { ActionKey } from "@/core/permissions/module-access";
import { useActionPermission, useMayEditDocument } from "@/components/permissions-provider";
import { toast } from "@/lib/toast";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { actionErrorMessage, isRedirectError, saveAnswer } from "@/lib/action-result";

type Result = { error?: string };
type Icon = ComponentType<{ className?: string }>;

/** A menu action that asks first (close / cancel / delete). */
export type TradeDocumentConfirmAction = {
  label: string;
  description: string;
  run: () => Promise<Result>;
  success: string;
  tone?: "primary" | "danger";
  icon?: "check" | "ban";
};

/**
 * Delete for a draft, or for a cancelled document (the server refuses one
 * that something still refers to). Undefined in any other status.
 */
export function deleteAction(status: string, noun: string, run: () => Promise<Result>): TradeDocumentConfirmAction | undefined {
  if (status !== "draft" && status !== "cancelled") return undefined;
  const kind = status === "draft" ? "draft" : "cancelled";
  return {
    label: status === "draft" ? "Delete draft" : "Delete",
    description: `This permanently removes the ${kind} ${noun}${status === "cancelled" && /quote|order/.test(noun) ? " and its earlier revisions" : ""}.`,
    run,
    success: `${kind === "draft" ? "Draft" : "Cancelled"} ${noun} deleted`,
  };
}

/**
 * Header actions of a sales/purchase quote or order. The module decides which
 * actions apply (status, links and permissions) and passes only those; this
 * component renders them in one order, runs them with a pending state, shows
 * the toast, refreshes other tabs and navigates.
 *
 * Primary buttons, left to right: issue, new revision, make current,
 * `extraButtons` (ship / receive goods), then convert.
 */
export function TradeDocumentViewActions({
  businessId,
  documentId,
  documentNumber,
  kind,
  basePath,
  status,
  editable,
  emailDefaults,
  autoOpenEmail,
  duplicate,
  menuItems,
  close,
  cancel,
  cancelBlock,
  reopen,
  decline,
  remove,
  issue,
  revise,
  makeCurrent,
  extraButtons,
  convert,
}: {
  businessId: string;
  documentId: string;
  documentNumber: string;
  /** PDF and email document type. */
  kind: "sales-quote" | "purchase-quote" | "sales-order" | "purchase-order" | "sales-proforma" | "purchase-proforma";
  /** Shown in the menu and dialogs, e.g. "Sales Quote". */
  /** List path inside the business, e.g. "/sales/quotes". */
  basePath: string;
  status: string;
  /** Its status allows changes; whether this person may make them is checked here. */
  editable: boolean;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  duplicate: () => Promise<Result | undefined>;
  /** Extra overflow-menu items (new pro forma, record receipt…). */
  menuItems?: ReactNode;
  close?: TradeDocumentConfirmAction;
  /** Undoes a close made by hand, a decline or a cancellation (a menu item, no confirmation). `permission`: approve when it comes back in force. */
  reopen?: { run: () => Promise<Result>; success: string; permission?: ActionKey };
  /** The customer said no (a menu item: Reopen takes it back). */
  decline?: { run: () => Promise<Result>; success: string };
  cancel?: TradeDocumentConfirmAction;
  /** Orders: what was made from it holds it, so it is completed instead, or a draft goes first. */
  cancelBlock?: CancelBlock | null;
  /** Delete a draft, or a cancelled document nothing refers to. */
  remove?: TradeDocumentConfirmAction;
  issue?: { label: string; icon: Icon; permission: ActionKey; run: () => Promise<Result & { status?: string }>; success: (result: { status?: string }) => string };
  /** Creates the next revision; resolves to the new document's id. */
  revise?: { run: () => Promise<Result & { id?: string }>; success: string };
  makeCurrent?: () => Promise<Result>;
  extraButtons?: ReactNode;
  /** Converts and resolves to the page to open. `made`: refused, because this document was already made (another tab). */
  convert?: { label: string; run: () => Promise<Result & { href?: string; made?: { number: string; href: string } }>; success?: string };
}) {
  const router = useRouter();
  const mayEdit = useMayEditDocument();
  const canEdit = useActionPermission("edit");
  const [emailOpen, setEmailOpen] = useState(false);
  const [pending, setPending] = useState<"issue" | "revise" | "convert" | null>(null);
  const listHref = `/b/${businessId}${basePath}`;

  // Runs a primary action; on success it either navigates (and keeps the
  // spinner until the next page) or refreshes this one.
  async function runPrimary(key: "issue" | "revise" | "convert", action: () => Promise<{ error?: string; href?: string; message?: string; made?: { number: string; href: string } }>) {
    setPending(key);
    try {
      const result = await action();
      if (result.error && result.made) {
        const { number, href } = result.made;
        toast.error(result.error, { action: { label: `Open ${number}`, onClick: () => router.push(href) } });
        // The page is behind: it shows the document now.
        router.refresh();
        return setPending(null);
      }
      if (result.error) throw new Error(result.error);
      broadcastLiveRefresh();
      if (result.message) toast.success(result.message);
      if (result.href) {
        router.push(result.href);
        return;
      }
      router.refresh();
    } catch (error) {
      if (isRedirectError(error)) return;
      toast.error(actionErrorMessage(error, "Something went wrong. Try again."));
    }
    setPending(null);
  }

  async function runMenuAction(action: { run: () => Promise<Result>; success: string }) {
    const result = await saveAnswer(action.run());
    if (result.error) return void toast.error(result.error);
    broadcastLiveRefresh();
    toast.success(action.success);
    router.refresh();
  }

  const confirmAction = (action: TradeDocumentConfirmAction | undefined, after: "refresh" | "list") =>
    action
      ? {
          label: action.label,
          description: action.description,
          tone: action.tone,
          icon: action.icon,
          action: async () => {
            const result = await action.run();
            if (result.error) throw new Error(result.error);
            broadcastLiveRefresh();
            toast.success(action.success);
            if (after === "list") router.push(listHref);
            router.refresh();
          },
        }
      : undefined;

  const hasExtraPrimary = Boolean(issue || revise || makeCurrent || extraButtons || convert);
  const IssueIcon = issue?.icon;

  return (
    <>
      <DocumentViewActions
        documentNumber={documentNumber}
        editHref={editable && mayEdit(status) ? `${listHref}/${documentId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${kind}/${documentId}/pdf`}
        onEmail={status === "cancelled" ? undefined : () => setEmailOpen(true)}
        autoOpenEmail={autoOpenEmail}
        onDuplicate={async () => {
          const result = await duplicate();
          if (result?.error) throw new Error(result.error);
        }}
        extraActions={
          menuItems || reopen || decline ? (
            <>
              {menuItems}
              {decline && (
                <DropdownMenuItem permission="edit" onSelect={() => runMenuAction(decline)}>
                  <ThumbsDown className="size-4" /> Decline
                </DropdownMenuItem>
              )}
              {reopen && (
                <DropdownMenuItem permission={reopen.permission ?? "edit"} onSelect={() => runMenuAction(reopen)}>
                  <RotateCcw className="size-4" /> Reopen
                </DropdownMenuItem>
              )}
            </>
          ) : undefined
        }
        onClose={confirmAction(close, "refresh")}
        onVoid={cancel && cancelBlock ? {
          label: cancel.label, description: cancelBlock.text, links: cancelBlock.links,
          ...(cancelBlock.completes && close && canEdit
            ? { action: confirmAction(close, "refresh")!.action, confirmLabel: close.label, tone: "primary" as const }
            : { action: null }),
        } : confirmAction(cancel, "refresh")}
        onDelete={confirmAction(remove, "list")}
        extraPrimaryActions={
          hasExtraPrimary ? (
            <>
              {issue && IssueIcon && (
                <Button
                  permission={issue.permission}
                  loading={pending === "issue"}
                  className="gap-1.5"
                  onClick={() =>
                    runPrimary("issue", async () => {
                      const result = await issue.run();
                      return { error: result.error, message: result.error ? undefined : issue.success(result) };
                    })
                  }
                >
                  <IssueIcon className="size-4" /> {issue.label}
                </Button>
              )}
              {revise && (
                <Button
                  press
                  permission="create"
                  variant="secondary"
                  loading={pending === "revise"}
                  onClick={() =>
                    runPrimary("revise", async () => {
                      const result = await revise.run();
                      return { error: result.error, message: revise.success, href: result.id ? `${listHref}/${result.id}/edit` : undefined };
                    })
                  }
                >
                  <GitBranch className="size-4" /> New revision
                </Button>
              )}
              {makeCurrent && <MakeRevisionCurrentButton documentNumber={documentNumber} action={makeCurrent} />}
              {extraButtons}
              {convert ? (
                <Button
                  press
                  permission="create"
                  variant="secondary"
                  loading={pending === "convert"}
                  onClick={() =>
                    runPrimary("convert", async () => {
                      const result = await convert.run();
                      return { error: result.error, made: result.made, href: result.href, message: result.error ? undefined : convert.success };
                    })
                  }
                >
                  <RefreshCw className="size-4" /> {convert.label}
                </Button>
              ) : null}
            </>
          ) : undefined
        }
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
