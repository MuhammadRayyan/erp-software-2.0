"use client";

import type { CSSProperties } from "react";
import { useTheme } from "next-themes";
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert } from "lucide-react";
import { Toaster } from "sonner";

// Neutral app surface; the icon carries the status colour.
const toasterVars = {
  "--normal-bg": "var(--surface-raised)",
  "--normal-text": "var(--foreground)",
  "--normal-border": "var(--border-strong)",
  "--border-radius": "10px",
  "--width": "340px",
} as CSSProperties;

export function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      // Bottom-right, the owner's choice. Toasts there can sit over the row "⋯"
      // menus at the right edge of lists, so they are narrow, have a close
      // button and success toasts leave after 4 s (lifetimes in src/lib/toast.ts).
      position="bottom-right"
      offset={{ bottom: 20, right: 20 }}
      mobileOffset={{ bottom: 16, right: 16, left: 16 }}
      // A readable list instead of the collapsed card deck that hides older toasts.
      expand
      visibleToasts={4}
      gap={8}
      closeButton
      style={toasterVars}
      icons={{
        success: <CircleCheck className="size-[18px] text-success" aria-hidden="true" />,
        error: <CircleAlert className="size-[18px] text-danger" aria-hidden="true" />,
        warning: <TriangleAlert className="size-[18px] text-warning" aria-hidden="true" />,
        info: <Info className="size-[18px] text-info" aria-hidden="true" />,
        loading: <LoaderCircle className="size-[18px] animate-spin text-muted-foreground" aria-hidden="true" />,
      }}
      toastOptions={{ className: "erp-toast" }}
    />
  );
}
