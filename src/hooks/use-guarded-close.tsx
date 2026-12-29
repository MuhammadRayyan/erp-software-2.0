"use client";

import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { LEAVE_QUESTION, useUnsavedChanges } from "@/hooks/use-unsaved-changes";

/** Closing a dialog or side panel asks first while something typed in it is not saved. Render `dialog` beside it. */
export function useGuardedClose(dirty: boolean, onClose: () => void) {
  useUnsavedChanges(dirty);
  const { ask, dialog } = useConfirmDialog();
  const close = () => (dirty ? ask({ title: LEAVE_QUESTION.title, description: LEAVE_QUESTION.lost, confirmLabel: LEAVE_QUESTION.leave, cancelLabel: LEAVE_QUESTION.stay, tone: "warning", onConfirm: onClose }) : onClose());
  return { close, dialog };
}
