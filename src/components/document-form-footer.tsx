"use client";

import * as React from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";
import { DocumentWorkflowPermissions } from "@/components/permissions-provider";
import { requestGuardedNavigation } from "@/hooks/use-unsaved-changes";

/**
 * The actions at the end of a form: Cancel and the save button(s), right
 * aligned in the page (as on the customer form). Totals live in the totals
 * panel and the status on the document page, so neither is repeated here.
 */
export function DocumentFormFooter({
  children,
  onCancel,
  cancelHref,
  cancelLabel = "Cancel",
  status,
  className,
}: {
  children: React.ReactNode;
  /** Cancel goes back: a handler (guarded when the form has unsaved changes) or a link. */
  onCancel?: () => void;
  cancelHref?: string;
  cancelLabel?: string;
  /** Workflow status, for the permission rules of the buttons (not shown). */
  status?: string;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-center justify-end gap-2", className)}>
      {cancelHref ? (
        <Button press asChild variant="ghost">
          <Link href={cancelHref}>{cancelLabel}</Link>
        </Button>
      ) : (
        <Button press variant="ghost" type="button" onClick={() => onCancel && requestGuardedNavigation("#cancel", onCancel)}>
          {cancelLabel}
        </Button>
      )}
      <DocumentWorkflowPermissions status={status}>{children}</DocumentWorkflowPermissions>
    </div>
  );
}

/**
 * The one save button of a commercial document form. A draft is saved as a
 * draft ("Save draft"); issuing, posting or submitting for approval happens on
 * the document's page. An issued or posted document is saved in place ("Save
 * changes"), which needs the permission that issued it.
 */
export function DocumentSaveButton({
  issued,
  issuedPermission,
  isSubmitting,
  onSaveDraft,
  onSaveChanges,
}: {
  issued: boolean;
  issuedPermission: "approve" | "post";
  isSubmitting: boolean;
  onSaveDraft: () => void;
  onSaveChanges: () => void;
}) {
  return (
    <Button press permission={issued ? ["save", issuedPermission] : "save"} type="button" disabled={isSubmitting} onClick={issued ? onSaveChanges : onSaveDraft}>
      {isSubmitting && <LoaderCircle className="size-4 animate-spin" />} {issued ? "Save changes" : "Save draft"}
    </Button>
  );
}
