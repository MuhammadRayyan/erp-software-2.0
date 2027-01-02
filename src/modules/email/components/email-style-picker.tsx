"use client";

import { useState, useTransition } from "react";
import { toast } from "@/lib/toast";
import { InfoTip } from "@/components/ui/info-tip";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { EmailStyle } from "../email-layout";
import { saveEmailStyleAction } from "../email-signature-actions";
import { saveAnswer } from "@/lib/action-result";

const OPTIONS: { value: EmailStyle; label: string }[] = [{ value: "plain", label: "Plain" }, { value: "branded", label: "Branded" }];

export function EmailStylePicker({
  businessId,
  initialStyle,
  onChange,
  readOnly = false,
}: {
  businessId: string;
  initialStyle: EmailStyle;
  /** For the preview beside it; the choice is saved here at once. */
  onChange?: (style: EmailStyle) => void;
  readOnly?: boolean;
}) {
  const [style, setStyle] = useState<EmailStyle>(initialStyle);
  const [pending, startTransition] = useTransition();

  const choose = (next: EmailStyle) => {
    if (readOnly || next === style) return;
    const previous = style;
    const show = (value: EmailStyle) => { setStyle(value); onChange?.(value); };
    show(next);
    startTransition(async () => {
      const res = await saveAnswer(saveEmailStyleAction(businessId, next));
      if (!res.error) toast.success(next === "plain" ? "Emails will look like normal messages" : "Emails will use the branded layout");
      else {
        show(previous);
        toast.error("Email style not changed.", { description: res.error });
      }
    });
  };

  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-5 py-4 shadow-xs">
      <div className="flex items-center gap-1.5">
        <h2 className="text-base font-semibold text-foreground">Look</h2>
        <InfoTip label="About the look of emails">Plain looks like a normal email from Gmail or Outlook. Branded adds a header with the document, a frame and a short footer.</InfoTip>
      </div>
      <SegmentedControl ariaLabel="Look of emails" size="md" value={style} onValueChange={choose} options={OPTIONS.map((option) => ({ ...option, disabled: readOnly || pending }))} />
    </section>
  );
}
