/** Names are the same whatever their capitals and spaces: "Shop rent", "shop  RENT". */
export const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Refuses a name another one of the list has. `current` is the one being
 * changed: doubles from before stay, and can be saved, until they are renamed.
 */
export function assertNameFree(others: { id: string; name: string; isActive?: boolean | number }[], noun: string, name: string, current?: { id: string; name: string }) {
  const key = nameKey(name);
  if (current && nameKey(current.name) === key) return;
  const same = others.filter((other) => other.id !== current?.id && nameKey(other.name) === key);
  if (same.length === 0) return;
  throw new Error(`There is already a ${noun} with this name${same.every((other) => other.isActive === false || other.isActive === 0) ? ", but it is inactive. Activate it instead." : "."}`);
}
