import { emirateLabels, emirates, type Emirate } from "@/modules/tax/uae-vat-config";

/**
 * The single mapping between the emirate slug the app stores (`dubai`), the
 * PINT AE country-subdivision code (`DXB`, rule ibr-128-ae) and the display
 * label ("Dubai"). Every emirate field in the app stores the slug.
 */
export const EMIRATE_PINT_CODES: Record<Emirate, string> = {
  abu_dhabi: "AUH",
  dubai: "DXB",
  sharjah: "SHJ",
  ajman: "AJM",
  umm_al_quwain: "UAQ",
  ras_al_khaimah: "RAK",
  fujairah: "FUJ",
};

const PINT_CODE_TO_SLUG = Object.fromEntries(
  Object.entries(EMIRATE_PINT_CODES).map(([slug, code]) => [code, slug as Emirate]),
) as Record<string, Emirate>;

const LABEL_TO_SLUG = Object.fromEntries(
  Object.entries(emirateLabels).map(([slug, label]) => [label.toLowerCase(), slug as Emirate]),
) as Record<string, Emirate>;

/** Common spellings people type for an emirate, mapped to the slug. */
const ALIASES: Record<string, Emirate> = {
  "abu dhabi": "abu_dhabi",
  abudhabi: "abu_dhabi",
  "ras al-khaimah": "ras_al_khaimah",
  "ras al khaima": "ras_al_khaimah",
  rak: "ras_al_khaimah",
  "umm al-quwain": "umm_al_quwain",
  "umm al qaiwain": "umm_al_quwain",
  fujeirah: "fujairah",
  "al fujairah": "fujairah",
  aj: "ajman", // the removed prototype stored AJ; the spec code is AJM
};

export const EMIRATE_OPTIONS = emirates.map((slug) => ({ value: slug, label: emirateLabels[slug], pintCode: EMIRATE_PINT_CODES[slug] }));

export function isEmirateSlug(value: unknown): value is Emirate {
  return typeof value === "string" && (emirates as readonly string[]).includes(value);
}

/**
 * Parses a slug, a PINT code or a label ("Dubai", "DXB", "dubai") into the slug.
 * Returns null when the value does not name an emirate.
 */
export function parseEmirate(value: string | null | undefined): Emirate | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (isEmirateSlug(trimmed)) return trimmed;
  const upper = trimmed.toUpperCase();
  if (PINT_CODE_TO_SLUG[upper]) return PINT_CODE_TO_SLUG[upper];
  const lower = trimmed.toLowerCase().replace(/\s+/g, " ");
  return LABEL_TO_SLUG[lower] ?? ALIASES[lower] ?? ALIASES[lower.replace(/[^a-z]/g, "")] ?? null;
}

export function emirateLabel(value: string | null | undefined): string {
  const slug = parseEmirate(value);
  return slug ? emirateLabels[slug] : (value ?? "").trim();
}

export function emiratePintCode(value: string | null | undefined): string | null {
  const slug = parseEmirate(value);
  return slug ? EMIRATE_PINT_CODES[slug] : null;
}
