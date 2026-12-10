import { z } from "zod";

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

export const templateSettingsSchema = z.object({
  templateType: z.enum(["modern", "classic", "minimal", "custom-html", "layout", "designer"]).default("modern"),

  // Letterhead & Paper Layout
  letterheadMode: z.enum(["digital", "preprinted", "background"]).default("digital"),
  letterheadBackgroundUrl: z.string().nullable().optional().default(null),
  marginTop: z.number().min(0).max(300).default(40),
  marginBottom: z.number().min(0).max(300).default(40),
  marginLeft: z.number().min(0).max(150).default(40),
  marginRight: z.number().min(0).max(150).default(40),
  hideDigitalHeader: z.boolean().default(false),
  hideDigitalFooter: z.boolean().default(false),

  // Branding & Assets
  logoUrl: z.string().nullable().optional(),
  logoPosition: z.enum(["left", "center", "right"]).default("left"),
  logoSize: z.enum(["small", "medium", "large"]).default("medium"),
  headerImageUrl: z.string().nullable().optional(),
  footerImageUrl: z.string().nullable().optional(),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#356fd0"),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional().default("#64748b"),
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
  showPageNumbers: z.boolean().default(true),

  // Payment, Bank & Remittance Box
  showPaymentInstructions: z.boolean().default(false),
  paymentInstructions: z.string().max(1000).optional().default(""),
  bankName: z.string().max(100).optional().default(""),
  bankAccountName: z.string().max(100).optional().default(""),
  bankAccountNumber: z.string().max(50).optional().default(""),
  bankIban: z.string().max(50).optional().default(""),
  bankSwiftBic: z.string().max(30).optional().default(""),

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

  /** "Layout (beta)": the page as blocks in rows and columns (Puck data; see layout/layout-html.ts). */
  layout: z
    .object({ content: z.array(z.unknown()).max(200), root: z.unknown().optional() })
    .passthrough()
    .nullable()
    .optional()
    .default(null),

  /** "Designer (beta)": parts, order and options picked in the click-to-edit designer (layout/design.ts). */
  design: z.record(z.string(), z.unknown()).nullable().optional().default(null),
});

export type TemplateSettings = z.infer<typeof templateSettingsSchema>;

export const defaultSettings: TemplateSettings = {
  templateType: "modern",
  letterheadMode: "digital",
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
  showPageNumbers: true,
  showPaymentInstructions: false,
  paymentInstructions: "",
  bankName: "",
  bankAccountName: "",
  bankAccountNumber: "",
  bankIban: "",
  bankSwiftBic: "",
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
