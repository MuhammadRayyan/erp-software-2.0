"use client";
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { useActionPermission, useMayOpen } from "@/components/permissions-provider";
import type { ActionKey, PermissionScope } from "@/core/permissions/module-access";
import { hrefOf } from "@/lib/child-href";

const buttonVariants = cva(
  "relative inline-flex h-9 items-center justify-center gap-2 rounded-[6px] px-3 text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow,scale] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:bg-primary/90",
        secondary: "border border-border-strong bg-surface-raised text-foreground hover:bg-surface-muted",
        ghost: "text-foreground hover:bg-surface-muted",
        danger: "bg-danger text-danger-foreground hover:bg-danger/90",
      },
      size: {
        default: "h-9 px-3",
        sm: "h-8 px-2.5 text-[13px]",
        lg: "h-10 px-4",
        icon: "size-9 px-0",
      },
    },
    defaultVariants: { variant: "primary", size: "default" },
  },
);

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    loading?: boolean;
    /**
     * Slight press-in when clicked, for main actions (create, save, post, cancel…).
     * On by default for primary and danger buttons; pass `press` on a secondary or
     * ghost main action, `press={false}` on a primary filter/tool button. Never on
     * icon buttons or on buttons that open a menu or popup (see globals.css).
     */
    press?: boolean;
    permission?: ActionKey | ActionKey[];
    permissionModule?: PermissionScope | PermissionScope[];
  };

export function Button({
  className,
  variant,
  size,
  asChild,
  loading = false,
  press,
  disabled,
  permission,
  permissionModule,
  children,
  ...props
}: ButtonProps) {
  const allowed = useActionPermission(permission, permissionModule);
  const mayOpen = useMayOpen();
  if (!allowed || (asChild && !mayOpen(hrefOf(children)))) return null;
  // Waits while a date near it can't be read (lib/wrong-date.ts).
  const saves = variant == null || variant === "primary" || variant === "danger" || permission != null;
  const pressable = (press ?? (variant == null || variant === "primary" || variant === "danger")) && size !== "icon";
  const pressAttr = pressable ? { "data-press": "" } : undefined;
  if (asChild) {
    const isBlocked = Boolean(disabled || loading);
    return (
      <Slot
        className={cn(
          buttonVariants({ variant, size }),
          isBlocked && "pointer-events-none opacity-50",
          className,
        )}
        aria-disabled={isBlocked || undefined}
        aria-busy={loading || undefined}
        {...pressAttr}
        {...props}
      >
        {children}
      </Slot>
    );
  }
  return (
    <button
      // A `title` on a disabled button says why: the pointer has to reach it.
      className={cn(buttonVariants({ variant, size }), disabled && props.title && "disabled:pointer-events-auto disabled:cursor-not-allowed", className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-saves={saves ? "" : undefined}
      {...pressAttr}
      {...props}
    >
      {loading ? (
        <>
          {/* Keep the label's width so the button does not jump while busy. */}
          <span className="inline-flex items-center gap-2 opacity-0">{children}</span>
          <span className="absolute inset-0 flex items-center justify-center">
            <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

export { buttonVariants };
