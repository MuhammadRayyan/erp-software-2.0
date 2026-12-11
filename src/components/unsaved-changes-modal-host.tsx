"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  CONFIRM_LEAVE_EVENT,
  GUARD_RELEASED_EVENT,
  markBypassBeforeUnload,
  type ConfirmLeaveDetail,
} from "@/hooks/use-unsaved-changes";

export function UnsavedChangesModalHost() {
  const router = useRouter();
  const [pendingLeave, setPendingLeave] = useState<ConfirmLeaveDetail | null>(null);

  useEffect(() => {
    const onConfirmLeave = (event: Event) => {
      const custom = event as CustomEvent<ConfirmLeaveDetail>;
      if (custom.detail?.href) {
        setPendingLeave(custom.detail);
      }
    };
    // Nothing unsaved is left (the save finished and the form went away): the warning no longer applies.
    const onGuardReleased = () => setPendingLeave(null);
    window.addEventListener(CONFIRM_LEAVE_EVENT, onConfirmLeave);
    window.addEventListener(GUARD_RELEASED_EVENT, onGuardReleased);
    return () => {
      window.removeEventListener(CONFIRM_LEAVE_EVENT, onConfirmLeave);
      window.removeEventListener(GUARD_RELEASED_EVENT, onGuardReleased);
    };
  }, []);

  function handleConfirm() {
    if (!pendingLeave) return;
    const next = pendingLeave;
    setPendingLeave(null);
    markBypassBeforeUnload();

    if (next.onConfirm) {
      next.onConfirm();
      return;
    }

    if (next.isSameOrigin) {
      router.push(next.href);
    } else {
      window.location.assign(next.href);
    }
  }

  return (
    <ConfirmDialog
      open={pendingLeave !== null}
      onOpenChange={(open) => {
        if (!open) setPendingLeave(null);
      }}
      tone="warning"
      title={pendingLeave?.draftKept ? "Leave this page?" : "Leave with unsaved changes?"}
      description={
        pendingLeave?.draftKept
          ? "Your changes aren't saved yet. Open this form again in this tab to restore them."
          : "You have unsaved changes on this page. Leaving now will discard them."
      }
      confirmLabel="Leave page"
      cancelLabel="Stay"
      contentClassName="z-[80]"
      overlayClassName="z-[80]"
      onConfirm={handleConfirm}
    />
  );
}
