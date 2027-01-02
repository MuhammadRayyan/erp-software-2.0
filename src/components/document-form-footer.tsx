"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";
import { DocumentWorkflowPermissions } from "@/components/permissions-provider";
import { REPLACE_ATTRIBUTE, requestGuardedNavigation } from "@/hooks/use-unsaved-changes";
import { useWayBack } from "@/hooks/use-way-back";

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
  floating,
  className,
}: {
  children: React.ReactNode;
  /** Where Cancel leads when the form was opened on its own; opened from another page it goes back there. */
  cancelHref?: string;
  /** Instead, for a form in a window (guarded when it has unsaved changes). */
  onCancel?: () => void;
  cancelLabel?: string;
  /** Workflow status, for the permission rules of the buttons (not shown). */
  status?: string;
  /**
   * What is ticked in the form's list ("3 payslips · AED 9,000.00"). While there
   * is something, the buttons float over the bottom of the window, so nobody has
   * to scroll a long list for them; they settle here once this place is on screen.
   */
  floating?: React.ReactNode;
  className?: string;
}) {
  const back = useWayBack();
  const place = React.useRef<HTMLDivElement>(null);
  const [inView, setInView] = React.useState(true);
  const watches = Boolean(floating);
  React.useEffect(() => {
    if (!watches || !place.current) return;
    const seen = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    seen.observe(place.current);
    return () => seen.disconnect();
  }, [watches]);
  const floats = watches && !inView;
  return (
    <div ref={place} className={floats ? "h-9" : undefined}>
    <div data-toast-clear="" data-floating={floats || undefined} className={cn(
      "flex flex-wrap items-center justify-end gap-2",
      floats && "erp-rise-in fixed inset-x-3 bottom-4 z-40 rounded-xl border border-border-strong bg-surface/95 px-4 py-2.5 shadow-2xl backdrop-blur-md lg:inset-x-auto lg:bottom-6 lg:left-1/2 lg:-translate-x-1/2 lg:flex-nowrap",
      className,
    )}>
      {floats && <span className="mr-auto pr-3 text-sm font-semibold whitespace-nowrap">{floating}</span>}
      {cancelHref ? (
        <Button press asChild variant="ghost">
          <Link href={back?.href ?? cancelHref} replace {...{ [REPLACE_ATTRIBUTE]: "" }}>{cancelLabel}</Link>
        </Button>
      ) : (
        <Button press variant="ghost" type="button" onClick={() => onCancel && requestGuardedNavigation("#cancel", onCancel)}>
          {cancelLabel}
        </Button>
      )}
      <DocumentWorkflowPermissions status={status}>{children}</DocumentWorkflowPermissions>
    </div>
    </div>
  );
}

/**
 * The one save button of a commercial document form. A draft is saved as a
 * draft ("Save draft"); issuing or posting happens on the document's
 * page. An issued or posted document is saved in place ("Save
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
  /** Left out when what is saved needs no more than the right to edit. */
  issuedPermission?: "approve" | "post";
  isSubmitting: boolean;
  onSaveDraft: () => void;
  onSaveChanges: () => void;
}) {
  return (
    <Button press permission={issued && issuedPermission ? ["save", issuedPermission] : "save"} type="button" loading={isSubmitting} onClick={issued ? onSaveChanges : onSaveDraft}>
      {issued ? "Save changes" : "Save draft"}
    </Button>
  );
}
