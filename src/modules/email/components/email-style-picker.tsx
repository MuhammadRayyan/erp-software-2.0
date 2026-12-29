"use client";

import { useState, useTransition } from "react";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/cn";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import type { EmailStyle } from "../email-layout";
import { saveEmailStyleAction } from "../email-signature-actions";
import { saveAnswer } from "@/lib/action-result";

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
      const res = await saveAnswer(saveEmailStyleAction(businessId, next));
      if (!res.error) toast.success(next === "plain" ? "Emails will look like normal messages" : "Emails will use the branded layout");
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
      <ChoiceCardGroup ariaLabel="Email style" className="mt-4 max-w-2xl sm:grid-cols-2">
        {OPTIONS.map((option) => (
          <ChoiceCard
            key={option.value}
            selected={style === option.value}
            disabled={readOnly || pending}
            onSelect={() => choose(option.value)}
            className="p-3"
            title={
              <>
                {option.title}
                {option.value === "plain" ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">(recommended)</span> : null}
              </>
            }
            description={option.description}
          >
            <div className="mt-1.5 w-full">
              <Sketch style={option.value} />
            </div>
          </ChoiceCard>
        ))}
      </ChoiceCardGroup>
    </section>
  );
}
