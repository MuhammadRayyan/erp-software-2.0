"use client";

import * as React from "react";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { cn } from "@/lib/cn";
import { fieldErrorId } from "@/lib/form-errors";

export interface FormFieldProps {
  label: React.ReactNode;
  htmlFor?: string;
  required?: boolean;
  /** Kept for old call sites; optional fields carry no tag (only required ones get *). */
  optional?: boolean;
  /**
   * How wide the control may grow. Short values get short boxes, as in Manager:
   * xs ≈ code/qty, sm ≈ date/number, md ≈ name/email (default full width).
   */
  width?: "xs" | "sm" | "md" | "lg" | "full";
  /** Always-visible text under the control. Use only for what the user must know. */
  hint?: React.ReactNode;
  /** Optional background shown behind an info icon next to the label. */
  info?: React.ReactNode;
  error?: string;
  className?: string;
  children: React.ReactNode;
}

/** Shared width steps so every form sizes fields the same way. */
export const FIELD_WIDTH = {
  xs: "w-full max-w-36",
  sm: "w-full max-w-52",
  md: "w-full max-w-sm",
  lg: "w-full max-w-xl",
  full: "",
} as const;

export function FormField({
  label,
  htmlFor,
  required = false,
  width = "full",
  hint,
  info,
  error,
  className,
  children,
}: FormFieldProps) {
  const errorId = htmlFor ? fieldErrorId(htmlFor) : undefined;
  const hintId = htmlFor ? `${htmlFor}-hint` : undefined;
  const infoId = htmlFor && info ? `${htmlFor}-info` : undefined;
  const describedBy = [error ? errorId : hint ? hintId : undefined, infoId].filter(Boolean).join(" ") || undefined;
  // Link the control to its hint/error so assistive tech announces them.
  const control =
    describedBy && React.isValidElement<{ "aria-describedby"?: string; "aria-invalid"?: boolean }>(children)
      ? React.cloneElement(children, {
          "aria-describedby": children.props["aria-describedby"] ?? describedBy,
          "aria-invalid": children.props["aria-invalid"] ?? (error ? true : undefined),
        })
      : children;
  return (
    <div className={cn("space-y-1.5", FIELD_WIDTH[width], className)}>
      <div className="flex items-center gap-1.5">
        <Label htmlFor={htmlFor} required={required}>
          {label}
        </Label>
        {info ? (
          <InfoTip label={typeof label === "string" ? `About ${label}` : "More information"}>
            {info}
          </InfoTip>
        ) : null}
      </div>
      {infoId ? (
        <span id={infoId} className="sr-only">
          {info}
        </span>
      ) : null}
      {control}
      {hint && !error ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
