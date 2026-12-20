"use client";

import { useId } from "react";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { PRINT_OPTIONS, type PrintOptionChoices, type PrintOptionKey, type PrintOptionValue } from "../print-fields";
import { SECTION_GAP_MAX, SPACE_ABOVE_MAX, betweenKey, type PageSection } from "../layout/spacing";

/**
 * Spacing controls, shared by the template editor's Page panel and a
 * document's Fields list: row height and filling the page (print-fields.ts
 * PRINT_OPTIONS), then the space above each part of the page and between a
 * part's sections (layout/spacing.ts). Sliders say what they change as they
 * move (`commit` false) and once more when let go (`commit` true).
 */

/** A slider with its name above it. */
export function SpacingSlider({
  label,
  value,
  max,
  unit,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  unit: string;
  disabled?: boolean;
  onChange: (value: number, commit: boolean) => void;
}) {
  const id = useId();
  return (
    <FormField label={label} htmlFor={id}>
      <Slider id={id} aria-label={label} value={value} max={max} unit={unit} disabled={disabled} onValueChange={(next) => onChange(next, false)} onValueCommit={(next) => onChange(next, true)} />
    </FormField>
  );
}

function OptionControl({ optionKey, value, disabled, onChange }: { optionKey: PrintOptionKey; value: PrintOptionValue; disabled?: boolean; onChange: (value: PrintOptionValue, commit: boolean) => void }) {
  const id = useId();
  const option = PRINT_OPTIONS.find((candidate) => candidate.key === optionKey)!;
  if (option.kind === "number") {
    return <SpacingSlider label={option.label} value={Number(value)} max={option.max} unit={option.unit} disabled={disabled} onChange={onChange} />;
  }
  return (
    <FormField label={option.label} htmlFor={id}>
      <Select id={id} ariaLabel={option.label} size="sm" value={String(value)} allowClear={false} disabled={disabled} onValueChange={(next) => next && onChange(next, true)} options={[...option.choices]} />
    </FormField>
  );
}

export function SpacingControls({
  options,
  sections,
  between = false,
  disabled,
  onOption,
  onGap,
}: {
  /** Each print option's value as it prints now. */
  options: Required<PrintOptionChoices>;
  /** The parts whose space above can be set (layout/spacing.ts pageSections). */
  sections: PageSection[];
  /** Also the space between a part's sections (the template sets it on the part's own panel). */
  between?: boolean;
  disabled?: boolean;
  onOption: (key: PrintOptionKey, value: PrintOptionValue, commit: boolean) => void;
  /** A part's space above (its id) or between its sections (betweenKey). */
  onGap: (key: string, value: number, commit: boolean) => void;
}) {
  return (
    <div className="space-y-3">
      {PRINT_OPTIONS.map((option) => (
        <OptionControl key={option.key} optionKey={option.key} value={options[option.key]} disabled={disabled} onChange={(value, commit) => onOption(option.key, value, commit)} />
      ))}
      {between
        ? sections
            .filter((section) => section.between !== null)
            .map((section) => (
              <SpacingSlider
                key={betweenKey(section.id)}
                label={sections.filter((other) => other.between !== null).length > 1 ? `Between sections: ${section.label}` : "Between sections"}
                value={section.between!}
                max={SECTION_GAP_MAX}
                unit="pt"
                disabled={disabled}
                onChange={(value, commit) => onGap(betweenKey(section.id), value, commit)}
              />
            ))
        : null}
      {sections.length ? (
        <div className="space-y-3">
          <p className="text-xs font-medium text-muted-foreground">Space above</p>
          {sections.map((section) => (
            <SpacingSlider key={section.id} label={section.label} value={section.spaceAbove} max={SPACE_ABOVE_MAX} unit="pt" disabled={disabled} onChange={(value, commit) => onGap(section.id, value, commit)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
