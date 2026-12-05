"use client";

import * as React from "react";
import { Controller, type Control, type FieldPath, type FieldValues } from "react-hook-form";
import { COMBOBOX_SEARCH_THRESHOLD, Combobox, type ComboboxOption, type ComboboxProps } from "./combobox";

/**
 * The app's dropdown for choosing one value from a list (see DESIGN_SYSTEM.md
 * "Dropdowns"). It is the Combobox popover: the same look everywhere, with a
 * search box only when the list is long enough to need one.
 *
 * - An option with the empty value ("All", "None", "Not set") becomes the
 *   placeholder and the "clear" row, as in a native select.
 * - Controlled (`value` + `onValueChange`) or uncontrolled (`defaultValue`).
 * - `name` submits the value with a plain HTML form (e.g. report filters).
 * - In react-hook-form use `FormSelect`.
 *
 * Use DropdownMenu instead for menus of actions, not for picking a value.
 */

export type SelectOption = ComboboxOption;

/** Lists longer than this get a search box (the Combobox rule). */
export const SELECT_SEARCH_THRESHOLD = COMBOBOX_SEARCH_THRESHOLD;

export type SelectProps = Omit<ComboboxProps, "value" | "onValueChange" | "searchable" | "options"> & {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** Force the search box on or off (default: on for long lists). */
  searchable?: boolean;
};

export function Select({ options, value, defaultValue = "", onValueChange, searchable, placeholder, allowClear, clearLabel, ...props }: SelectProps) {
  const [inner, setInner] = React.useState(defaultValue);
  const current = value ?? inner;
  const empty = options.find((option) => option.value === "");
  const choices = empty ? options.filter((option) => option.value !== "") : options;
  return (
    <Combobox
      {...props}
      options={choices}
      value={current}
      onValueChange={(next) => {
        if (value === undefined) setInner(next);
        onValueChange?.(next);
      }}
      searchable={searchable ?? choices.length > SELECT_SEARCH_THRESHOLD}
      placeholder={placeholder ?? empty?.label ?? "Select…"}
      allowClear={allowClear ?? Boolean(empty)}
      clearLabel={clearLabel ?? empty?.label ?? "Clear selection"}
    />
  );
}

/** `Select` bound to a react-hook-form field (focuses on error, marks dirty). */
export function FormSelect<TFieldValues extends FieldValues, TName extends FieldPath<TFieldValues>>({
  control,
  name,
  onValueChange,
  ...props
}: Omit<SelectProps, "value" | "defaultValue" | "name" | "ref"> & {
  control: Control<TFieldValues>;
  name: TName;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Select
          {...props}
          ref={field.ref}
          value={(field.value as string | null | undefined) ?? ""}
          ariaInvalid={props.ariaInvalid ?? Boolean(fieldState.error)}
          onValueChange={(next) => {
            field.onChange(next);
            onValueChange?.(next);
          }}
        />
      )}
    />
  );
}
