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
  optional?: boolean;
  /** Always-visible text under the control. Use only for what the user must know. */
  hint?: React.ReactNode;
  /** Optional background shown behind an info icon next to the label. */
  info?: React.ReactNode;
  error?: string;
  className?: string;
  children: React.ReactNode;
}

export function FormField({
  label,
  htmlFor,
  required = false,
  optional = false,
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
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-center gap-1.5">
        <Label htmlFor={htmlFor}>
          {label}
          {required ? (
            <span className="ml-0.5 text-danger" aria-hidden="true">
              *
            </span>
          ) : null}
          {!required && optional ? <span className="ml-1 font-normal text-muted-foreground">(optional)</span> : null}
        </Label>
        {info ? (
          <InfoTip label={typeof label === "string" ? `About ${label.toLowerCase()}` : "More information"}>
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
