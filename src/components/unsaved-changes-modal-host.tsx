"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { connectionFailure } from "@/lib/save-failure";
import { toast } from "@/lib/toast";
import {
  CONFIRM_LEAVE_EVENT,
  LEAVE_QUESTION,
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

  // The last net under every button: without a connection or a session nothing fails without a word.
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      const failure = connectionFailure(event.reason);
      if (failure) toast.error(failure);
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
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
      if (next.replace) router.replace(next.href);
      else router.push(next.href);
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
      title={LEAVE_QUESTION.title}
      description={pendingLeave && !pendingLeave.textKept ? LEAVE_QUESTION.lost : LEAVE_QUESTION.kept}
      confirmLabel={LEAVE_QUESTION.leave}
      cancelLabel={LEAVE_QUESTION.stay}
      contentClassName="z-[80]"
      overlayClassName="z-[80]"
      onConfirm={handleConfirm}
    />
  );
}
