type UnitRow = { id: string; code: string; name: string };

/** Common ways bills and item lists write a unit, mapped to the codes businesses use. */
const UNIT_SYNONYMS: Record<string, string[]> = {
  ea: ["ea", "each", "unit", "units", "u", "no", "nos", "no.", "nos.", "number", "numbers", "item", "items"],
  pcs: ["pcs", "pc", "pcs.", "piece", "pieces", "no", "nos", "nos."],
  hrs: ["hrs", "hrs.", "hr", "hr.", "hour", "hours", "h"],
  days: ["days", "day", "d"],
  kg: ["kg", "kgs", "kilo", "kilos", "kilogram", "kilograms"],
  m: ["m", "mtr", "mtrs", "meter", "meters", "metre", "metres", "lm", "rm", "running meter", "running metre"],
  box: ["box", "boxes", "bx", "ctn", "carton", "cartons"],
  set: ["set", "sets"],
  ltr: ["ltr", "ltrs", "l", "litre", "litres", "liter", "liters"],
  ton: ["ton", "tons", "tonne", "tonnes", "mt"],
  sqm: ["sqm", "sq.m", "sq m", "m2", "m²", "sqmtr", "sq mtr", "sq. m", "square meter", "square meters", "square metre", "square metres"],
};

/** The unit a printed or typed word stands for, or "". */
export function matchUnit(units: readonly UnitRow[], printed: string | null): string {
  const text = (printed ?? "").trim().toLowerCase();
  if (!text) return "";
  const exact = units.find((unit) => unit.code.toLowerCase() === text || unit.name.toLowerCase() === text);
  if (exact) return exact.id;
  for (const [code, names] of Object.entries(UNIT_SYNONYMS)) {
    if (!names.includes(text)) continue;
    const unit = units.find((entry) => entry.code.toLowerCase() === code);
    if (unit) return unit.id;
  }
  return "";
}
