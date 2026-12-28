"use client";

import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";

/** Closing a dialog or side panel asks first while something typed in it is not saved. Render `dialog` beside it. */
export function useGuardedClose(dirty: boolean, onClose: () => void) {
  useUnsavedChanges(dirty);
  const { ask, dialog } = useConfirmDialog();
  const close = () => (dirty ? ask({ title: "Discard what you typed?", description: "It is not saved yet.", confirmLabel: "Discard", tone: "danger", onConfirm: onClose }) : onClose());
  return { close, dialog };
}
