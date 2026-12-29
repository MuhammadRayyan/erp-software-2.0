"use client";

import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { GuardProvider, GuardStart, useGuardedPanel, useWindowGuard } from "@/components/ui/window-guard";
import { cn } from "@/lib/cn";

/** Lists inside a window or side panel are drawn within it: outside, the page behind a modal answers no clicks. */
export const DialogPortalContainerContext = React.createContext<HTMLElement | null>(null);

export function useDialogPortalContainer() {
  return React.useContext(DialogPortalContainerContext);
}

/**
 * For the panel of a dialog: while it fades out it answers nothing more. Its buttons are still on
 * screen then, and the second click of a double click would record a payment or refund twice.
 */
function ignoreWhileClosing(event: React.SyntheticEvent<HTMLElement>) {
  if (event.currentTarget.dataset.state !== "closed") return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

/**
 * Escape and a click outside belong to an open list or explanation first; the
 * window stays. Popovers keep their own list of open layers, so ask the page.
 */
export function keepsLayerAbove(event: { preventDefault: () => void }) {
  if (document.querySelector('[data-radix-popper-content-wrapper] [role="dialog"]')) event.preventDefault();
}

/** What the panel of a dialog or sheet listens to; see also `window-guard.tsx`. */
export function usePanelGuard() {
  const { onInputCapture, asks } = useGuardedPanel();
  return {
    onInputCapture,
    onSubmitCapture: (event: React.FormEvent<HTMLElement>) => void ignoreWhileClosing(event),
    onClickCapture: (event: React.MouseEvent<HTMLElement>) => {
      if (ignoreWhileClosing(event) || !asks(event)) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}

export function DialogRoot({ onOpenChange, unsaved, children, ...props }: React.ComponentProps<typeof Dialog.Root> & { /** See `useWindowGuard`. */ unsaved?: boolean }) {
  const { change, guard } = useWindowGuard({ onOpenChange, unsaved });
  return <Dialog.Root {...props} onOpenChange={change}><GuardProvider guard={guard}>{children}</GuardProvider></Dialog.Root>;
}
export const DialogTrigger = Dialog.Trigger;
export const DialogClose = Dialog.Close;

export function DialogContent({
  className,
  overlayClassName,
  children,
  ...props
}: React.ComponentProps<typeof Dialog.Content> & { overlayClassName?: string }) {
  const [portalContainer, setPortalContainer] = React.useState<HTMLDivElement | null>(null);
  const guard = usePanelGuard();
  return (
    <Dialog.Portal>
      <Dialog.Overlay
        className={cn(
          "erp-overlay-animate fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px]",
          overlayClassName,
        )}
      />
      <Dialog.Content
        ref={setPortalContainer}
        {...guard}
        className={cn(
          "erp-dialog-animate fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-[10px] border border-border bg-surface-raised p-5 shadow-[0_24px_64px_rgb(15_23_42/0.22)] outline-none",
          className,
        )}
        {...props}
        onEscapeKeyDown={(event) => {
          keepsLayerAbove(event);
          props.onEscapeKeyDown?.(event);
        }}
        onPointerDownOutside={(event) => {
          keepsLayerAbove(event);
          props.onPointerDownOutside?.(event);
        }}
      >
        <GuardStart />
        <DialogPortalContainerContext.Provider value={portalContainer}>
          {children}
        </DialogPortalContainerContext.Provider>
        <Dialog.Close aria-label="Close" className="absolute top-3 right-3 grid size-8 place-items-center rounded-md text-muted-foreground hover:bg-surface-muted focus-visible:ring-2 focus-visible:ring-ring">
          <X className="size-4" />
        </Dialog.Close>
      </Dialog.Content>
    </Dialog.Portal>
  );
}

export function DialogTitle({ className, ...props }: React.ComponentProps<typeof Dialog.Title>) {
  return <Dialog.Title className={cn("text-base font-semibold", className)} {...props} />;
}

export function DialogDescription({ className, ...props }: React.ComponentProps<typeof Dialog.Description>) {
  return <Dialog.Description className={cn("mt-1 text-sm leading-6 text-muted-foreground", className)} {...props} />;
}
