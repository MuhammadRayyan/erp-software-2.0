/** "INV-0004", "INV-0004 and DEL-0002", "INV-0004, PF-0001 and DEL-0002". */
export const andList = (names: readonly string[]) => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");

/** The same, naming at most three: "INV-0004, INV-0005, INV-0006 and 4 more". */
export const shortList = (names: readonly string[]) => (names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : andList(names));
