"use client";

import * as React from "react";
import { AlertTriangle, HelpCircle, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogRoot,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormError } from "@/components/form-error";
import { cn } from "@/lib/cn";
import { KEEP_IT } from "@/lib/undo-words";
import { actionErrorMessage, isRedirectError } from "@/lib/action-result";

type ConfirmDialogTone = "danger" | "warning" | "primary";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Null: nothing can be confirmed, the window only says why. */
  confirmLabel?: string | null;
  cancelLabel?: string;
  tone?: ConfirmDialogTone;
  pending?: boolean;
  error?: string;
  /** For the way out beside the error (`FormError`). */
  record?: string;
  contentClassName?: string;
  overlayClassName?: string;
  /** Fields the confirmation needs (e.g. a reason), shown under the description. */
  children?: React.ReactNode;
  /** Left out when there is nothing to confirm: the window only says why, and closes. */
  onConfirm?: () => void | Promise<void>;
}

const TONE_ICON_STYLES: Record<ConfirmDialogTone, string> = {
  danger: "bg-danger/12 text-danger",
  warning: "bg-warning/15 text-warning",
  primary: "bg-primary/12 text-primary",
};

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel,
  tone = "danger",
  pending = false,
  error,
  record,
  contentClassName,
  overlayClassName,
  children,
  onConfirm,
}: ConfirmDialogProps) {
  const Icon =
    tone === "danger"
      ? ShieldAlert
      : tone === "warning"
        ? AlertTriangle
        : HelpCircle;
  const confirms = Boolean(onConfirm) && confirmLabel !== null;

  return (
    <DialogRoot
      open={open}
      unsaved={false}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent
        role="alertdialog"
        className={contentClassName}
        overlayClassName={overlayClassName}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onPointerDownOutside={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <div className="flex items-start gap-3.5 pr-6">
          <div
            className={cn(
              "mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full",
              TONE_ICON_STYLES[tone],
            )}
          >
            <Icon className="size-4.5" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1">
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </div>
        </div>

        {children ? <div className="mt-4">{children}</div> : null}

        {error ? (
          <div className="mt-4">
            <FormError message={error} record={record} />
          </div>
        ) : null}

        <div className="mt-5 flex justify-end gap-2">
          <Button press
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {cancelLabel ?? (!confirms ? "Close" : confirmLabel?.startsWith("Cancel") ? KEEP_IT : "Cancel")}
          </Button>
          {confirms && (
            <Button
              type="button"
              variant={tone === "danger" ? "danger" : "primary"}
              loading={pending}
              onClick={() => void onConfirm?.()}
            >
              {confirmLabel}
            </Button>
          )}
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

export type ConfirmDialogRequest = {
  title: React.ReactNode;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmDialogTone;
  /** The id of what it is about, where that isn't the record of the page. */
  record?: string;
  /** Left out when there is nothing to confirm: the window only says why, and closes. */
  onConfirm?: () => void | Promise<void>;
};

export function useConfirmDialog() {
  const [request, setRequest] = React.useState<ConfirmDialogRequest | null>(null);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState("");
  const pendingRef = React.useRef(false);

  const ask = React.useCallback((next: ConfirmDialogRequest) => {
    pendingRef.current = false;
    setError("");
    setPending(false);
    setRequest(next);
  }, []);

  const close = React.useCallback(() => {
    if (!pendingRef.current && !pending) {
      setError("");
      setRequest(null);
    }
  }, [pending]);

  const handleConfirm = React.useCallback(async () => {
    if (!request?.onConfirm || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      await request.onConfirm();
      setRequest(null);
    } catch (err) {
      if (isRedirectError(err)) return;
      setError(actionErrorMessage(err, "Something went wrong. Try again."));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  }, [request]);

  const dialog = request ? (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={request.title}
      description={request.description}
      confirmLabel={request.confirmLabel}
      cancelLabel={request.cancelLabel}
      tone={request.tone}
      pending={pending}
      error={error}
      record={request.record}
      onConfirm={request.onConfirm && handleConfirm}
    />
  ) : null;

  return { ask, close, dialog };
}
