/**
 * Compares names the way people read them, without regard to case. One shared
 * collator: `localeCompare` with options builds a new one on every call, which
 * made sorting a few thousand rows take half a second.
 */
export const compareNames = new Intl.Collator(undefined, { sensitivity: "base" }).compare;

/** As `compareNames`, with numbers in order: "Item 2" before "Item 10". */
export const compareNamesNumeric = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;
