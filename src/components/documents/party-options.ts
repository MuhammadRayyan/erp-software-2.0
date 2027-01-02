import type { ComboboxOption } from "@/components/ui/combobox";

type Party = { id: string; name: string; isActive?: boolean };

/**
 * Customers or suppliers as picker options. An inactive one can't be chosen for
 * a new document, but typing its name finds it, marked "Inactive", so nobody
 * thinks it is missing and adds it again. `usable`: still to choose anyway
 * (it owes money). The one a document has already is shown by name.
 */
export const partyOptions = (parties: readonly Party[], usable?: (id: string) => boolean): ComboboxOption[] =>
  parties.map(({ id, name, isActive }) => {
    if (isActive !== false) return { value: id, label: name };
    const open = Boolean(usable?.(id));
    return { value: id, label: name, badge: "Inactive", disabled: !open, onlyWhenTyped: !open };
  });
