"use client";

import { useState, useTransition } from "react";
import { toast } from "@/lib/toast";
import { Check } from "lucide-react";
import { cn } from "@/lib/cn";
import type { EmailStyle } from "../email-layout";
import { saveEmailStyleAction } from "../email-signature-actions";

const OPTIONS: { value: EmailStyle; title: string; description: string }[] = [
  {
    value: "plain",
    title: "Plain",
    description: "Looks like a normal email from Gmail or Outlook: your message and signature, nothing else.",
  },
  {
    value: "branded",
    title: "Branded",
    description: "Adds a header with the document name and number, a frame, and a short footer.",
  },
];

/** Small sketch of each style so the choice is visual, not just words. */
function Sketch({ style }: { style: EmailStyle }) {
  const line = "h-1.5 rounded-full bg-border-strong";
  if (style === "plain") {
    return (
      <div className="space-y-1.5 rounded-md border border-border bg-white p-3 dark:bg-surface" aria-hidden="true">
        <div className={cn(line, "w-1/3")} />
        <div className={cn(line, "w-11/12")} />
        <div className={cn(line, "w-4/5")} />
        <div className="pt-1.5">
          <div className={cn(line, "w-1/4")} />
          <div className="mt-1.5 h-3 w-10 rounded-sm bg-primary/40" />
        </div>
      </div>
    );
  }
  return (
    <div className="rounded-md border border-border bg-surface-muted p-2" aria-hidden="true">
      <div className="overflow-hidden rounded border border-border bg-white dark:bg-surface">
        <div className="space-y-1 border-b border-border px-2.5 py-1.5">
          <div className="h-1 w-1/5 rounded-full bg-muted-foreground/40" />
          <div className="h-2 w-1/3 rounded-full bg-foreground/50" />
        </div>
        <div className="space-y-1.5 px-2.5 py-2">
          <div className={cn(line, "w-11/12")} />
          <div className={cn(line, "w-3/4")} />
        </div>
        <div className="border-t border-border px-2.5 py-1">
          <div className="h-1 w-1/2 rounded-full bg-muted-foreground/30" />
        </div>
      </div>
    </div>
  );
}

export function EmailStylePicker({
  businessId,
  initialStyle,
  readOnly = false,
}: {
  businessId: string;
  initialStyle: EmailStyle;
  readOnly?: boolean;
}) {
  const [style, setStyle] = useState<EmailStyle>(initialStyle);
  const [pending, startTransition] = useTransition();

  const choose = (next: EmailStyle) => {
    if (readOnly || next === style) return;
    const previous = style;
    setStyle(next);
    startTransition(async () => {
      const res = await saveEmailStyleAction(businessId, next);
      if (res.ok) toast.success(next === "plain" ? "Emails will look like normal messages." : "Emails will use the branded layout.");
      else {
        setStyle(previous);
        toast.error("Email style not changed.", { description: res.error });
      }
    });
  };

  return (
    <section className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs sm:p-6">
      <h2 className="text-base font-semibold text-foreground">Email style</h2>
      <p className="mt-1 text-sm text-muted-foreground">How document emails look in your customer&apos;s inbox.</p>
      <div role="radiogroup" aria-label="Email style" className="mt-4 grid max-w-2xl gap-3 sm:grid-cols-2">
        {OPTIONS.map((option) => {
          const selected = style === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={readOnly || pending}
              onClick={() => choose(option.value)}
              className={cn(
                "relative flex flex-col gap-3 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
                selected ? "border-primary bg-accent/50" : "border-border bg-surface hover:border-border-strong",
              )}
            >
              <Sketch style={option.value} />
              <span>
                <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                  {option.title}
                  {option.value === "plain" ? <span className="text-xs font-normal text-muted-foreground">(recommended)</span> : null}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{option.description}</span>
              </span>
              {selected ? (
                <span className="absolute top-2 right-2 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-3.5" aria-hidden="true" />
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}
