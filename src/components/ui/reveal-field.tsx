"use client";

import * as React from "react";
import { useWatch, type Control, type FieldValues, type Path, type PathValue, type UseFormSetValue } from "react-hook-form";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { cn } from "@/lib/cn";

/**
 * The Manager-style optional field: a checkbox that, when ticked, reveals the
 * field(s) underneath it. Rarely used options stay out of the way until someone
 * needs them, so forms stay short.
 *
 * Use `RevealField` with your own state, or `FormRevealField` to bind it to
 * react-hook-form fields: it starts ticked when any of them has a value, and
 * unticking clears them so nothing hidden is saved.
 */
/**
 * Settings → Document defaults → Form defaults → "Optional fields as tick boxes".
 * On (the default): each optional field hides behind its tick box. Off: every
 * optional field is always shown, with its name as a normal label.
 */
const OptionalFieldsContext = React.createContext(true);

export function OptionalFieldsProvider({ asTickBoxes, children }: { asTickBoxes: boolean; children: React.ReactNode }) {
  return <OptionalFieldsContext.Provider value={asTickBoxes}>{children}</OptionalFieldsContext.Provider>;
}

export function useOptionalFieldsAsTickBoxes() {
  return React.useContext(OptionalFieldsContext);
}

export function RevealField({
  label,
  checked,
  onCheckedChange,
  disabled,
  id,
  className,
  contentClassName,
  children,
}: {
  label: React.ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
  /** Classes for the revealed block (e.g. a width cap). */
  contentClassName?: string;
  children: React.ReactNode;
}) {
  const autoId = React.useId();
  const checkboxId = id ?? `reveal-${autoId}`;
  const contentId = `${checkboxId}-content`;
  const contentRef = React.useRef<HTMLDivElement>(null);
  const userToggled = React.useRef(false);
  const asTickBoxes = useOptionalFieldsAsTickBoxes();

  React.useEffect(() => {
    // Ticking the box moves the cursor into the field it revealed.
    if (!checked || !userToggled.current) return;
    userToggled.current = false;
    contentRef.current?.querySelector<HTMLElement>("input:not([type=hidden]), textarea, select, button[role=combobox]")?.focus();
  }, [checked]);

  if (!asTickBoxes) {
    // Always-shown style: a plain labelled field, never cleared.
    return (
      <div className={cn("space-y-1.5", className)}>
        <div id={`${checkboxId}-label`} className="text-[13px] font-medium text-foreground">{label}</div>
        <div id={contentId} className={contentClassName}>{children}</div>
      </div>
    );
  }

  return (
    <div className={cn("space-y-2", className)}>
      <CheckboxField
        id={checkboxId}
        label={<span className="font-medium">{label}</span>}
        checked={checked}
        disabled={disabled}
        aria-expanded={checked}
        aria-controls={checked ? contentId : undefined}
        onCheckedChange={(value) => {
          userToggled.current = true;
          onCheckedChange(value === true);
        }}
      />
      {checked ? (
        <div id={contentId} ref={contentRef} className={cn("erp-reveal ps-6", contentClassName)}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

type Emptyable = string | number | null | undefined | boolean;

/** A field counts as filled in when it differs from what unticking would reset it to. */
function hasValue(value: unknown, empty: Emptyable = ""): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (Array.isArray(value)) return value.length > 0;
  return String(value).trim() !== String(empty ?? "").trim();
}

export function FormRevealField<T extends FieldValues>({
  control,
  setValue,
  names,
  emptyValues,
  defaultChecked,
  ...rest
}: Omit<React.ComponentProps<typeof RevealField>, "checked" | "onCheckedChange"> & {
  control: Control<T>;
  setValue: UseFormSetValue<T>;
  /** The fields behind the checkbox. */
  names: Path<T>[];
  /** What each field is reset to when unticked (default: empty text). */
  emptyValues?: Partial<Record<Path<T>, Emptyable>>;
  /** Start ticked even when the fields are empty. */
  defaultChecked?: boolean;
}) {
  const values = useWatch({ control, name: names }) as unknown[];
  const filled = values.some((value, i) => hasValue(value, emptyValues?.[names[i]]));
  const [checked, setChecked] = React.useState(() => Boolean(defaultChecked) || filled);
  // A value filled in from elsewhere (an item picked, a draft restored) shows its field.
  const anyValue = filled;
  const [hadValue, setHadValue] = React.useState(anyValue);
  if (anyValue !== hadValue) {
    setHadValue(anyValue);
    if (anyValue && !checked) setChecked(true);
  }

  return (
    <RevealField
      {...rest}
      checked={checked}
      onCheckedChange={(next) => {
        setChecked(next);
        if (!next) {
          for (const name of names) {
            const empty = (emptyValues?.[name] ?? "") as PathValue<T, Path<T>>;
            setValue(name, empty, { shouldDirty: true, shouldValidate: false });
          }
        }
      }}
    />
  );
}
