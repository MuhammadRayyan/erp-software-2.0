/** "Demo Administrator" → "DA": the first letters of a name's first words, whole characters even for emoji. */
export function initials(name: string, words = 2) {
  return name.trim().split(/\s+/).slice(0, words).map((word) => Array.from(word)[0] ?? "").join("").toUpperCase() || "?";
}
