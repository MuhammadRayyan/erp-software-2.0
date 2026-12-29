/** "INV-0004", "INV-0004 and DEL-0002", "INV-0004, PF-0001 and DEL-0002". */
export const andList = (names: readonly string[]) => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");
