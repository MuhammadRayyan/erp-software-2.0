import { z } from "zod";

/** A colour as templates store it: #rrggbb. */
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** Title and column labels: set per document type inside a template (typeWording). */
const WORDING_KEYS = [
  "customDocumentTitle",
  "customPartyLabel",
  "customDescriptionLabel",
  "customQuantityLabel",
  "customUnitPriceLabel",
  "customDiscountLabel",
  "customAmountLabel",
  "customTaxLabel",
  "customTotalLabel",
] as const;

const wordingSchema = z
  .object({
    customDocumentTitle: z.string().max(80),
    customPartyLabel: z.string().max(60),
    customDescriptionLabel: z.string().max(60),
    customQuantityLabel: z.string().max(40),
    customUnitPriceLabel: z.string().max(40),
    customDiscountLabel: z.string().max(40),
    customAmountLabel: z.string().max(40),
    customTaxLabel: z.string().max(40),
    customTotalLabel: z.string().max(60),
  })
  .partial();
type TemplateWording = z.infer<typeof wordingSchema>;

/** The row padding (px) unset prints with, and the most a template or document can set. */
export const ROW_PADDING_DEFAULT = 5;
export const ROW_PADDING_MAX = 24;

/** Where the text of a table row sits when another cell of the row is taller. Unset: the middle. */
export const ROW_ALIGNS = ["top", "middle", "bottom"] as const;
export const ROW_ALIGN_DEFAULT = "middle";

/**
 * Row height before it was a number (commit c40b4899, 2026-12-18): Compact,
 * Normal and Roomy as row padding. Normal is the default (unset). Read once
 * when a stored template is parsed; delete once no template stores rowHeight.
 */
export const LEGACY_ROW_HEIGHT_PADDING: Record<string, number> = { compact: 2, normal: ROW_PADDING_DEFAULT, roomy: 9 };

/** Stored template JSON with a legacy rowHeight turned into rowPadding (an explicit rowPadding wins). */
export function withLegacyRowHeight(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("rowHeight" in raw)) return raw;
  const { rowHeight, ...rest } = raw as Record<string, unknown>;
  const padding = typeof rowHeight === "string" && Object.hasOwn(LEGACY_ROW_HEIGHT_PADDING, rowHeight) ? LEGACY_ROW_HEIGHT_PADDING[rowHeight] : undefined;
  if (rest.rowPadding !== undefined || padding === undefined || padding === ROW_PADDING_DEFAULT) return rest;
  return { ...rest, rowPadding: padding };
}

export const templateSettingsSchema = z.object({
  templateType: z.enum(["modern", "classic", "minimal", "custom-html", "layout", "designer"]).default("modern"),

  // Letterhead & Paper Layout
  /**
   * digital: the app draws everything; images: a header and/or footer image;
   * background: a full-page image behind every page; preprinted: nothing is
   * drawn, the margins keep the paper's own letterhead clear. Images uploaded
   * stay stored whatever is chosen, and print again when "images" is chosen.
   */
  letterheadMode: z.enum(["digital", "images", "background", "preprinted"]).default("digital"),
  /** Header and footer images on every page, or the header on the first page and the footer on the last. */
  imagesRepeat: z.enum(["every-page", "first-last"]).default("every-page"),
  /** "reserve": text stays clear of the header/footer images; "overlap": text may run over them (corner artwork), from the top and bottom margins. */
  imagesSpace: z.enum(["reserve", "overlap"]).default("reserve"),
  letterheadBackgroundUrl: z.string().nullable().optional().default(null),
  marginTop: z.number().min(0).max(300).default(40),
  marginBottom: z.number().min(0).max(300).default(40),
  marginLeft: z.number().min(0).max(150).default(40),
  marginRight: z.number().min(0).max(150).default(40),
  hideDigitalHeader: z.boolean().default(false),
  hideDigitalFooter: z.boolean().default(false),
  /**
   * Page templates (and a document's own choice, field-overrides.ts): the space above and below
   * the text of each table row, in px (unset = 5; the header row keeps 5), and how a one-page
   * document fills its page: its line table stretching down to the totals, or the footer pushed
   * to the bottom (unset = off; layout/layout-html.ts), and where a row's values sit beside a longer
   * description (unset = the middle). An unknown stored value reads as unset.
   */
  rowPadding: z.number().int().min(0).max(ROW_PADDING_MAX).optional().catch(undefined),
  pageFill: z.enum(["none", "lines", "footer"]).optional().catch(undefined),
  rowAlign: z.enum(ROW_ALIGNS).optional().catch(undefined),

  // Branding & Assets
  logoUrl: z.string().nullable().optional(),
  logoPosition: z.enum(["left", "center", "right"]).default("left"),
  logoSize: z.enum(["small", "medium", "large"]).default("medium"),
  headerImageUrl: z.string().nullable().optional(),
  footerImageUrl: z.string().nullable().optional(),
  primaryColor: z.string().regex(HEX_COLOR).default("#356fd0"),
  accentColor: z.string().regex(HEX_COLOR).optional().default("#64748b"),
  fontName: z.enum(["Inter", "Roboto", "Open Sans", "Lato"]).default("Inter"),
  fontSize: z.enum(["small", "normal", "large"]).default("normal"),
  headerText: z.string().max(250).optional().default(""),
  footerText: z.string().max(250).optional().default("Thank you for your business"),

  // Custom Labels & Wording (Zero-code Localization)
  customDocumentTitle: z.string().max(80).optional().default(""),
  customPartyLabel: z.string().max(60).optional().default(""),
  customDescriptionLabel: z.string().max(60).optional().default(""),
  customQuantityLabel: z.string().max(40).optional().default(""),
  customUnitPriceLabel: z.string().max(40).optional().default(""),
  customDiscountLabel: z.string().max(40).optional().default(""),
  customAmountLabel: z.string().max(40).optional().default(""),
  customTaxLabel: z.string().max(40).optional().default(""),
  customTotalLabel: z.string().max(60).optional().default(""),

  // Visibility Toggles
  showCompanyAddress: z.boolean().default(true),
  showCompanyTrn: z.boolean().default(true),
  showProjectColumn: z.boolean().default(false),
  showTaxColumn: z.boolean().default(true),
  showDiscountColumn: z.boolean().default(true),
  showCustomerTrn: z.boolean().default(true),
  showPaymentTerms: z.boolean().default(true),
  showNotes: z.boolean().default(true),
  showCustomFields: z.boolean().default(true),
  /** Page numbers on the page model are off unless ticked (unset = off); converted Standard templates keep theirs on. */
  showPageNumbers: z.boolean().optional(),

  // Bank details: printed from Banking → Accounts (bank-details.ts); the template only shows them and adds a note.
  showPaymentInstructions: z.boolean().default(false),
  paymentInstructions: z.string().max(1000).optional().default(""),

  // Signatures & Stamps (Single & Dual)
  showSignatureBlock: z.boolean().default(false),
  signatureLayout: z.enum(["single", "dual"]).default("single"),
  signatureLabel: z.string().max(100).optional().default("Authorized Signatory"),
  signatureImageUrl: z.string().nullable().optional(),
  secondarySignatureLabel: z.string().max(100).optional().default("Prepared By"),
  secondarySignatureImageUrl: z.string().nullable().optional(),

  // Watermark & Custom HTML
  watermarkText: z.string().max(30).optional().default(""),
  customHtml: z.string().max(50000).optional().default(""),

  /**
   * Wording per document type ("sales-quote" → title, labels). A template is
   * shared by several document types; the flat custom* fields above are what
   * one document type prints (see settingsForDocumentType).
   */
  typeWording: z.record(z.string().max(40), wordingSchema).optional().default({}),

  /** Print fields set for one document type alone, where the type has a default of its own ("delivery-note" → { "lines.amount": true }; print-fields.ts applyTypeFields). */
  typeFields: z.record(z.string().max(40), z.record(z.string().max(61), z.boolean())).optional(),

  /** The page (templateType "layout"): smart parts and plain blocks as Puck data (layout/parts.ts, layout/layout-html.ts). */
  layout: z
    .object({ content: z.array(z.unknown()).max(200), root: z.unknown().optional() })
    .passthrough()
    .refine((layout) => JSON.stringify(layout).length <= 500_000, "The page is too large to save.")
    .nullable()
    .optional()
    .default(null),

  /**
   * The print-field registry version the template was saved at
   * (print-fields.ts PRINT_FIELDS_VERSION); absent on templates saved before
   * it (read as 0). Fields added since take their value for older templates
   * when it is read (layout/parts.ts normalizeTemplateSettings).
   */
  fieldsVersion: z.number().int().min(0).max(1_000_000).optional(),

  /** Older Designer templates' design, read only to convert them to the page (layout/design.ts, parts.ts). */
  design: z.record(z.string(), z.unknown()).nullable().optional().default(null),
});

export type TemplateSettings = z.infer<typeof templateSettingsSchema>;

export const defaultSettings: TemplateSettings = {
  templateType: "modern",
  letterheadMode: "digital",
  imagesRepeat: "every-page",
  imagesSpace: "reserve",
  letterheadBackgroundUrl: null,
  marginTop: 40,
  marginBottom: 40,
  marginLeft: 40,
  marginRight: 40,
  hideDigitalHeader: false,
  hideDigitalFooter: false,
  logoUrl: null,
  logoPosition: "left",
  logoSize: "medium",
  headerImageUrl: null,
  footerImageUrl: null,
  primaryColor: "#356fd0",
  accentColor: "#64748b",
  fontName: "Inter",
  fontSize: "normal",
  headerText: "",
  footerText: "Thank you for your business",
  customDocumentTitle: "",
  customPartyLabel: "",
  customDescriptionLabel: "",
  customQuantityLabel: "",
  customUnitPriceLabel: "",
  customDiscountLabel: "",
  customAmountLabel: "",
  customTaxLabel: "",
  customTotalLabel: "",
  showCompanyAddress: true,
  showCompanyTrn: true,
  showProjectColumn: false,
  showTaxColumn: true,
  showDiscountColumn: true,
  showCustomerTrn: true,
  showPaymentTerms: true,
  showNotes: true,
  showCustomFields: true,
  showPaymentInstructions: false,
  paymentInstructions: "",
  showSignatureBlock: false,
  signatureLayout: "single",
  signatureLabel: "Authorized Signatory",
  signatureImageUrl: null,
  secondarySignatureLabel: "Prepared By",
  secondarySignatureImageUrl: null,
  watermarkText: "",
  customHtml: "",
  typeWording: {},
  layout: null,
  design: null,
};

/** The wording fields of flat settings (what the editor shows for one document type). */
function wordingOf(settings: TemplateSettings): TemplateWording {
  const wording: TemplateWording = {};
  for (const key of WORDING_KEYS) if (settings[key]) wording[key] = settings[key];
  return wording;
}

/**
 * A stored template as one document type prints it: the shared look, with the
 * title and labels saved for that type (empty = the type's standard wording).
 */
export function settingsForDocumentType(settings: TemplateSettings, documentType: string): TemplateSettings {
  const flat = { ...settings };
  for (const key of WORDING_KEYS) flat[key] = "";
  return { ...flat, ...(settings.typeWording?.[documentType] ?? {}) };
}

/** Puts flat wording back into the template's per-type wording (the editor saving one type's labels). */
export function withTypeWording(settings: TemplateSettings, documentType: string): TemplateSettings {
  const wording = wordingOf(settings);
  const typeWording = { ...(settings.typeWording ?? {}) };
  if (Object.keys(wording).length) typeWording[documentType] = wording;
  else delete typeWording[documentType];
  const flat = { ...settings, typeWording };
  for (const key of WORDING_KEYS) flat[key] = "";
  return flat;
}
