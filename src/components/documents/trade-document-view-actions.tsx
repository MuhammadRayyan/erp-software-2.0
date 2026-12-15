"use client";

import { useState, type ComponentType, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { GitBranch, RefreshCw, RotateCcw } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DocumentViewActions } from "@/components/document-view-actions";
import { MakeRevisionCurrentButton } from "@/components/documents/make-revision-current-button";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import type { ActionKey } from "@/core/permissions/module-access";
import { toast } from "@/lib/toast";
import { DocumentEmailDialog, type DocumentEmailDefaults } from "@/modules/email/email-compose-dialog";
import { actionErrorMessage, isRedirectError } from "@/lib/action-result";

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
 * `extraButtons` (ship / receive goods), then the linked document or convert.
 */
export function TradeDocumentViewActions({
  businessId,
  documentId,
  documentNumber,
  kind,
  documentType,
  basePath,
  editable,
  emailDefaults,
  autoOpenEmail,
  duplicate,
  menuItems,
  close,
  cancel,
  reopen,
  remove,
  issue,
  revise,
  makeCurrent,
  extraButtons,
  linked,
  convert,
}: {
  businessId: string;
  documentId: string;
  documentNumber: string;
  /** PDF and email document type. */
  kind: "sales-quote" | "purchase-quote" | "sales-order" | "purchase-order" | "sales-proforma" | "purchase-proforma";
  /** Shown in the menu and dialogs, e.g. "Sales Quote". */
  documentType: string;
  /** List path inside the business, e.g. "/sales/quotes". */
  basePath: string;
  editable: boolean;
  emailDefaults: DocumentEmailDefaults;
  autoOpenEmail?: boolean;
  duplicate: () => Promise<Result | undefined>;
  /** Extra overflow-menu items (new pro forma, record receipt…). */
  menuItems?: ReactNode;
  close?: TradeDocumentConfirmAction;
  /** Undoes a close made by hand (a menu item, no confirmation). */
  reopen?: { run: () => Promise<Result>; success: string };
  cancel?: TradeDocumentConfirmAction;
  /** Delete a draft, or a cancelled document nothing refers to. */
  remove?: TradeDocumentConfirmAction;
  issue?: { label: string; icon: Icon; permission: ActionKey; run: () => Promise<Result & { status?: string }>; success: (result: { status?: string }) => string };
  /** Creates the next revision; resolves to the new document's id. */
  revise?: { run: () => Promise<Result & { id?: string }>; success: string };
  makeCurrent?: () => Promise<Result>;
  extraButtons?: ReactNode;
  /** A document already made from this one (shown instead of `convert`). */
  linked?: { href: string; label: string; icon: Icon };
  /** Converts and resolves to the page to open (or just opens a prefilled form). */
  convert?: { label: string; run: () => Promise<Result & { href?: string }>; success?: string };
}) {
  const router = useRouter();
  const [emailOpen, setEmailOpen] = useState(false);
  const [pending, setPending] = useState<"issue" | "revise" | "convert" | null>(null);
  const listHref = `/b/${businessId}${basePath}`;

  // Runs a primary action; on success it either navigates (and keeps the
  // spinner until the next page) or refreshes this one.
  async function runPrimary(key: "issue" | "revise" | "convert", action: () => Promise<{ error?: string; href?: string; message?: string }>) {
    setPending(key);
    try {
      const result = await action();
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

  const hasExtraPrimary = Boolean(issue || revise || makeCurrent || extraButtons || linked || convert);
  const IssueIcon = issue?.icon;
  const LinkedIcon = linked?.icon;

  return (
    <>
      <DocumentViewActions
        documentNumber={documentNumber}
        documentType={documentType}
        editHref={editable ? `${listHref}/${documentId}/edit` : undefined}
        pdfHref={`/api/businesses/${businessId}/documents/${kind}/${documentId}/pdf`}
        onEmail={() => setEmailOpen(true)}
        autoOpenEmail={autoOpenEmail}
        onDuplicate={async () => {
          const result = await duplicate();
          if (result?.error) throw new Error(result.error);
        }}
        extraActions={
          menuItems || reopen ? (
            <>
              {menuItems}
              {reopen && (
                <DropdownMenuItem
                  permission="edit"
                  onSelect={async () => {
                    const result = await reopen.run();
                    if (result.error) return void toast.error(result.error);
                    broadcastLiveRefresh();
                    toast.success(reopen.success);
                    router.refresh();
                  }}
                >
                  <RotateCcw className="size-4" /> Reopen
                </DropdownMenuItem>
              )}
            </>
          ) : undefined
        }
        onClose={confirmAction(close, "refresh")}
        onVoid={confirmAction(cancel, "refresh")}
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
                      return { error: result.error, message: revise.success, href: result.id ? `${listHref}/${result.id}` : undefined };
                    })
                  }
                >
                  <GitBranch className="size-4" /> New revision
                </Button>
              )}
              {makeCurrent && <MakeRevisionCurrentButton documentNumber={documentNumber} action={makeCurrent} />}
              {extraButtons}
              {linked && LinkedIcon ? (
                <Button asChild variant="secondary" className="gap-1.5 text-primary hover:bg-primary/5">
                  <Link href={linked.href}>
                    <LinkedIcon className="size-4 text-primary" /> {linked.label}
                  </Link>
                </Button>
              ) : convert ? (
                <Button
                  press
                  permission="create"
                  variant="secondary"
                  loading={pending === "convert"}
                  onClick={() =>
                    runPrimary("convert", async () => {
                      const result = await convert.run();
                      return { error: result.error, href: result.href, message: result.error ? undefined : convert.success };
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
