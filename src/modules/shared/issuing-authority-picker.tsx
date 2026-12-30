"use client";

import type { Ref } from "react";
import { Combobox } from "@/components/ui/combobox";
import { issuingAuthoritiesFor, UAE_ISSUING_AUTHORITIES } from "@/modules/einvoicing/domain/codelists/issuing-authorities";

/** Who issued a trade licence: from the list, or typed when it isn't there. The authority of `emirate` (its PINT code) comes first. */
export function IssuingAuthorityPicker({ id, value, onChange, emirate, disabled, ref, invalid, describedBy }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  emirate?: string | null;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
  invalid?: boolean;
  describedBy?: string;
}) {
  const listed = issuingAuthoritiesFor(emirate);
  const options = [...(value && !(UAE_ISSUING_AUTHORITIES as readonly string[]).includes(value) ? [value] : []), ...listed].map((authority) => ({ value: authority, label: authority }));
  return (
    <Combobox
      id={id}
      ref={ref}
      options={options}
      value={value}
      onValueChange={onChange}
      disabled={disabled}
      placeholder="Not specified"
      allowClear
      clearLabel="Not specified"
      emptyText="Not in the list."
      createAction={{ label: "Use", requiresQuery: true, onTrigger: (query) => { if (query) onChange(query.slice(0, 80)); } }}
      ariaInvalid={invalid}
      ariaDescribedBy={describedBy}
    />
  );
}
