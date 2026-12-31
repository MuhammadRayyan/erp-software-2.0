import "server-only";

import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text, unique, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { accountSections, accountSubtypes, accountTypes } from "./account-types";

export { accountSections, accountSubtypes, accountTypes };

/** Custom sections and terms & conditions sections (JSON; v58 quotes, v60 all documents). */
const documentSectionColumns = () => ({
  /** Custom tables and text blocks printed above or below the line items (JSON). */
  contentSections: text("content_sections"),
  /** Terms & conditions sections (JSON); the terms column keeps them as plain text. */
  termsSections: text("terms_sections"),
});

/** Discount on the whole document (v59): what was entered and its amount. */
const documentDiscountHeaderColumns = () => ({
  documentDiscountType: text("document_discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
  documentDiscountValue: text("document_discount_value").notNull().default("0"),
  /** In the document's price terms: net when amounts exclude tax, gross when they include it. */
  documentDiscountMinor: integer("document_discount_minor").notNull().default(0),
});

/** Invoice lines: what part of the agreement the line is (src/modules/documents/line-part.ts). */
const linePartColumns = () => ({
  partQuantityMicros: integer("part_quantity_micros"),
  partUnitPriceMinor: integer("part_unit_price_minor"),
  /** Of the line's discount in money: what an earlier invoice asked for already. */
  alreadyInvoicedMinor: integer("already_invoiced_minor").notNull().default(0),
});

/** How much the document discount took off this line (before − after). */
const documentDiscountLineColumns = () => ({
  documentDiscountNetMinor: integer("document_discount_net_minor").notNull().default(0),
  documentDiscountTaxMinor: integer("document_discount_tax_minor").notNull().default(0),
  documentDiscountGrossMinor: integer("document_discount_gross_minor").notNull().default(0),
});

export const schemaMigrations = sqliteTable("schema_migrations", {
  version: integer("version").primaryKey(),
  name: text("name").notNull(),
  appliedAt: text("applied_at").notNull(),
});

export const currencies = sqliteTable(
  "currencies",
  {
    code: text("code").primaryKey(),
    name: text("name").notNull(),
    symbol: text("symbol"),
    minorUnit: integer("minor_unit").notNull(),
    isBase: integer("is_base", { mode: "boolean" }).notNull().default(false),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("currency_active_idx").on(table.isActive, table.code),
    uniqueIndex("currency_single_base_idx").on(table.isBase).where(sql`${table.isBase} = 1`),
  ],
);

export const businessCurrencySettings = sqliteTable("business_currency_settings", {
  id: text("id").primaryKey(),
  baseCurrencyCode: text("base_currency_code").notNull().references(() => currencies.code),
  metadataSource: text("metadata_source", {
    enum: ["migration_default", "registry", "configured", "backup"],
  }).notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** Off: only the base currency is on offer (`otherCurrenciesOn`). */
  otherCurrencies: integer("other_currencies", { mode: "boolean" }).notNull().default(false),
});

export const exchangeRates = sqliteTable(
  "exchange_rates",
  {
    id: text("id").primaryKey(),
    currencyCode: text("currency_code").notNull().references(() => currencies.code),
    rateDate: text("rate_date").notNull(),
    rateToBase: text("rate_to_base").notNull(),
    source: text("source", { enum: ["Manual", "CBUAE", "Imported", "FutureProvider"] }).notNull(),
    sourceReference: text("source_reference"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("exchange_rate_currency_date_source_idx").on(table.currencyCode, table.rateDate, table.source),
    index("exchange_rate_date_idx").on(table.rateDate, table.currencyCode),
  ],
);

export const customers = sqliteTable("customers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
  trn: text("trn"),
  legalRegistrationIdentifier: text("legal_registration_identifier"),
  legalRegistrationType: text("legal_registration_type"),
  legalRegistrationAuthority: text("legal_registration_authority"),
  electronicAddress: text("electronic_address"),
  electronicAddressScheme: text("electronic_address_scheme"),
  addressLine1: text("address_line_1"),
  addressLine2: text("address_line_2"),
  city: text("city"),
  countrySubdivision: text("country_subdivision"),
  postalCode: text("postal_code"),
  countryCode: text("country_code"),
  buyerReference: text("buyer_reference"),
  einvoicePartyKind: text("einvoice_party_kind", { enum: ["business", "government", "consumer"] }).notNull().default("business"),
  /** A UAE buyer's 10-digit TIN when it is not the first 10 digits of the TRN, or the buyer has no TRN (v79); a buyer abroad: its own tax number (v88). */
  tin: text("tin"),
  /** Whether the buyer is on the UAE e-invoicing network (v79, buyer-delivery.ts). v88 moved the two other values the column's CHECK still allows to `not_on_einvoicing`. */
  einvoiceDelivery: text("einvoice_delivery", { enum: ["network", "not_on_einvoicing"] }).notNull().default("network"),
  /** In the seller's own Tax Group: no e-invoice (Ministerial Decision 269 of 2026; v88). */
  einvoiceSameTaxGroup: integer("einvoice_same_tax_group", { mode: "boolean" }).notNull().default(false),
  defaultCurrencyCode: text("default_currency_code").notNull().default("AED").references(() => currencies.code),
  paymentTermsDays: integer("payment_terms_days").notNull().default(0),
  paymentTermsId: text("payment_terms_id"),
  creditLimitMinor: integer("credit_limit_minor"),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  deliveryAddress: text("delivery_address"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const suppliers = sqliteTable("suppliers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
  trn: text("trn"),
  legalRegistrationIdentifier: text("legal_registration_identifier"),
  legalRegistrationType: text("legal_registration_type"),
  legalRegistrationAuthority: text("legal_registration_authority"),
  electronicAddress: text("electronic_address"),
  electronicAddressScheme: text("electronic_address_scheme"),
  addressLine1: text("address_line_1"),
  addressLine2: text("address_line_2"),
  city: text("city"),
  countrySubdivision: text("country_subdivision"),
  postalCode: text("postal_code"),
  countryCode: text("country_code"),
  notes: text("notes"),
  defaultCurrencyCode: text("default_currency_code").notNull().default("AED").references(() => currencies.code),
  paymentTermsDays: integer("payment_terms_days").notNull().default(0),
  paymentTermsId: text("payment_terms_id"),
  creditLimitMinor: integer("credit_limit_minor"),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("supplier_einvoice_registration_idx").on(table.legalRegistrationIdentifier).where(sql`${table.legalRegistrationIdentifier} IS NOT NULL`),
  index("supplier_einvoice_trn_idx").on(table.trn).where(sql`${table.trn} IS NOT NULL`),
  index("supplier_einvoice_endpoint_idx").on(table.electronicAddressScheme, table.electronicAddress).where(sql`${table.electronicAddress} IS NOT NULL`),
]);

/**
 * Groups of the chart of accounts (v82): headings accounts are arranged
 * under, one level, each in one section (accountSections). Presentation only:
 * posting, VAT and banking go by account type, subtype and settings.
 */
export const accountGroups = sqliteTable(
  "account_groups",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    section: text("section", { enum: accountSections }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("account_groups_section_check", sql`${table.section} IN ('asset', 'liability', 'equity', 'income', 'cost_of_sales', 'expense')`),
  ],
);

export const accounts = sqliteTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    type: text("type", { enum: accountTypes }).notNull(),
    subtype: text("subtype", { enum: accountSubtypes }).notNull(),
    isSystem: integer("is_system", { mode: "boolean" }).notNull().default(false),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** The group it is listed under (v82); null shows it under "Other" in its section. */
    groupId: text("group_id").references(() => accountGroups.id),
    /** Position within its group (v82), 1..n. */
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (table) => [index("accounts_group_idx").on(table.groupId)],
);

export const taxCodes = sqliteTable("tax_codes", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  rateBasisPoints: integer("rate_basis_points").notNull(),
  direction: text("direction", { enum: ["sales", "purchases", "both"] }).notNull().default("both"),
  vatCategory: text("vat_category", {
    enum: ["standard", "zero_rated", "exempt", "out_of_scope", "reverse_charge", "import"],
  }),
  salesTaxAccountId: text("sales_tax_account_id").references(() => accounts.id),
  purchaseTaxAccountId: text("purchase_tax_account_id").references(() => accounts.id),
  isRecoverable: integer("is_recoverable", { mode: "boolean" }).notNull().default(false),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** PINT AE exemption reason (DL8.46.x), required for exempt codes on e-invoices. */
  exemptionReasonCode: text("exemption_reason_code"),
  /** A zero-rated sales code for exports: a sale with it is an export on its e-invoice (BTAE-02, v88). */
  isExport: integer("is_export", { mode: "boolean" }).notNull().default(false),
});

export const accountingSettings = sqliteTable("business_accounting_settings", {
  id: text("id").primaryKey(),
  accountsReceivableAccountId: text("accounts_receivable_account_id")
    .notNull()
    .references(() => accounts.id),
  defaultSalesAccountId: text("default_sales_account_id")
    .notNull()
    .references(() => accounts.id),
  defaultBankAccountId: text("default_bank_account_id")
    .notNull()
    .references(() => accounts.id),
  vatOutputAccountId: text("vat_output_account_id")
    .notNull()
    .references(() => accounts.id),
  accountsPayableAccountId: text("accounts_payable_account_id")
    .notNull()
    .references(() => accounts.id),
  inputVatAccountId: text("input_vat_account_id")
    .notNull()
    .references(() => accounts.id),
  defaultPurchaseExpenseAccountId: text("default_purchase_expense_account_id")
    .notNull()
    .references(() => accounts.id),
  /** Draft reference series (D1): drafts are numbered here; the fiscal number is allocated at posting. */
  purchaseInvoiceDraftPrefix: text("purchase_invoice_draft_prefix").notNull().default("DRAFT-PI-"),
  purchaseInvoiceDraftNextNumber: integer("purchase_invoice_draft_next_number").notNull().default(1),
  purchaseInvoiceDraftPadding: integer("purchase_invoice_draft_padding").notNull().default(4),
  debitNoteDraftPrefix: text("debit_note_draft_prefix").notNull().default("DRAFT-DN-"),
  debitNoteDraftNextNumber: integer("debit_note_draft_next_number").notNull().default(1),
  debitNoteDraftPadding: integer("debit_note_draft_padding").notNull().default(4),
  receiptDraftPrefix: text("receipt_draft_prefix").notNull().default("DRAFT-RCT-"),
  receiptDraftNextNumber: integer("receipt_draft_next_number").notNull().default(1),
  receiptDraftPadding: integer("receipt_draft_padding").notNull().default(4),
  supplierPaymentDraftPrefix: text("supplier_payment_draft_prefix").notNull().default("DRAFT-PAY-"),
  supplierPaymentDraftNextNumber: integer("supplier_payment_draft_next_number").notNull().default(1),
  supplierPaymentDraftPadding: integer("supplier_payment_draft_padding").notNull().default(4),
  invoiceDraftPrefix: text("invoice_draft_prefix").notNull().default("DRAFT-INV-"),
  invoiceDraftNextNumber: integer("invoice_draft_next_number").notNull().default(1),
  invoiceDraftPadding: integer("invoice_draft_padding").notNull().default(4),
  creditNoteDraftPrefix: text("credit_note_draft_prefix").notNull().default("DRAFT-CN-"),
  creditNoteDraftNextNumber: integer("credit_note_draft_next_number").notNull().default(1),
  creditNoteDraftPadding: integer("credit_note_draft_padding").notNull().default(4),
  invoicePrefix: text("invoice_prefix").notNull(),
  invoiceNextNumber: integer("invoice_next_number").notNull(),
  invoicePadding: integer("invoice_padding").notNull(),
  receiptPrefix: text("receipt_prefix").notNull(),
  receiptNextNumber: integer("receipt_next_number").notNull(),
  receiptPadding: integer("receipt_padding").notNull().default(4),
  creditNotePrefix: text("credit_note_prefix").notNull(),
  creditNoteNextNumber: integer("credit_note_next_number").notNull(),
  creditNotePadding: integer("credit_note_padding").notNull().default(4),
  purchaseOrderPrefix: text("purchase_order_prefix").notNull(),
  purchaseOrderNextNumber: integer("purchase_order_next_number").notNull(),
  purchaseOrderPadding: integer("purchase_order_padding").notNull().default(4),
  purchaseInvoicePrefix: text("purchase_invoice_prefix").notNull(),
  purchaseInvoiceNextNumber: integer("purchase_invoice_next_number").notNull(),
  purchaseInvoicePadding: integer("purchase_invoice_padding").notNull().default(4),
  supplierPaymentPrefix: text("supplier_payment_prefix").notNull(),
  supplierPaymentNextNumber: integer("supplier_payment_next_number").notNull(),
  supplierPaymentPadding: integer("supplier_payment_padding").notNull().default(4),
  salesQuotePrefix: text("sales_quote_prefix").notNull().default("SQ-"),
  salesQuoteNextNumber: integer("sales_quote_next_number").notNull().default(1),
  salesQuotePadding: integer("sales_quote_padding").notNull().default(4),
  purchaseQuotePrefix: text("purchase_quote_prefix").notNull().default("PQ-"),
  purchaseQuoteNextNumber: integer("purchase_quote_next_number").notNull().default(1),
  purchaseQuotePadding: integer("purchase_quote_padding").notNull().default(4),
  salesOrderPrefix: text("sales_order_prefix").notNull().default("SO-"),
  salesOrderNextNumber: integer("sales_order_next_number").notNull().default(1),
  salesOrderPadding: integer("sales_order_padding").notNull().default(4),
  salesQuoteDraftPrefix: text("sales_quote_draft_prefix").notNull().default("DRAFT-SQ-"),
  salesQuoteDraftNextNumber: integer("sales_quote_draft_next_number").notNull().default(1),
  salesQuoteDraftPadding: integer("sales_quote_draft_padding").notNull().default(4),
  salesOrderDraftPrefix: text("sales_order_draft_prefix").notNull().default("DRAFT-SO-"),
  salesOrderDraftNextNumber: integer("sales_order_draft_next_number").notNull().default(1),
  salesOrderDraftPadding: integer("sales_order_draft_padding").notNull().default(4),
  purchaseQuoteDraftPrefix: text("purchase_quote_draft_prefix").notNull().default("DRAFT-PQ-"),
  purchaseQuoteDraftNextNumber: integer("purchase_quote_draft_next_number").notNull().default(1),
  purchaseQuoteDraftPadding: integer("purchase_quote_draft_padding").notNull().default(4),
  purchaseOrderDraftPrefix: text("purchase_order_draft_prefix").notNull().default("DRAFT-PO-"),
  purchaseOrderDraftNextNumber: integer("purchase_order_draft_next_number").notNull().default(1),
  purchaseOrderDraftPadding: integer("purchase_order_draft_padding").notNull().default(4),
  salesProformaPrefix: text("sales_proforma_prefix").notNull().default("PF-"),
  salesProformaNextNumber: integer("sales_proforma_next_number").notNull().default(1),
  salesProformaPadding: integer("sales_proforma_padding").notNull().default(4),
  salesProformaDraftPrefix: text("sales_proforma_draft_prefix").notNull().default("DRAFT-PF-"),
  salesProformaDraftNextNumber: integer("sales_proforma_draft_next_number").notNull().default(1),
  salesProformaDraftPadding: integer("sales_proforma_draft_padding").notNull().default(4),
  purchaseProformaPrefix: text("purchase_proforma_prefix").notNull().default("PPF-"),
  purchaseProformaNextNumber: integer("purchase_proforma_next_number").notNull().default(1),
  purchaseProformaPadding: integer("purchase_proforma_padding").notNull().default(4),
  purchaseProformaDraftPrefix: text("purchase_proforma_draft_prefix").notNull().default("DRAFT-PPF-"),
  purchaseProformaDraftNextNumber: integer("purchase_proforma_draft_next_number").notNull().default(1),
  purchaseProformaDraftPadding: integer("purchase_proforma_draft_padding").notNull().default(4),
  projectPrefix: text("project_prefix").notNull().default("PRJ-"),
  projectNextNumber: integer("project_next_number").notNull().default(1),
  projectPadding: integer("project_padding").notNull().default(4),
  goodsReceiptPrefix: text("goods_receipt_prefix").notNull().default("GR-"),
  goodsReceiptNextNumber: integer("goods_receipt_next_number").notNull().default(1),
  goodsReceiptPadding: integer("goods_receipt_padding").notNull().default(4),
  deliveryNotePrefix: text("delivery_note_prefix").notNull().default("DN-"),
  deliveryNoteNextNumber: integer("delivery_note_next_number").notNull().default(1),
  deliveryNotePadding: integer("delivery_note_padding").notNull().default(4),
  stockAdjustmentPrefix: text("stock_adjustment_prefix").notNull().default("SA-"),
  stockAdjustmentNextNumber: integer("stock_adjustment_next_number").notNull().default(1),
  stockAdjustmentPadding: integer("stock_adjustment_padding").notNull().default(4),
  bankTransactionPrefix: text("bank_transaction_prefix").notNull().default("BT-"),
  bankTransactionNextNumber: integer("bank_transaction_next_number").notNull().default(1),
  bankTransactionPadding: integer("bank_transaction_padding").notNull().default(4),
  bankTransferPrefix: text("bank_transfer_prefix").notNull().default("TRF-"),
  bankTransferNextNumber: integer("bank_transfer_next_number").notNull().default(1),
  bankTransferPadding: integer("bank_transfer_padding").notNull().default(4),
  customerRefundPrefix: text("customer_refund_prefix").notNull().default("CRF-"),
  customerRefundNextNumber: integer("customer_refund_next_number").notNull().default(1),
  customerRefundPadding: integer("customer_refund_padding").notNull().default(4),
  supplierRefundPrefix: text("supplier_refund_prefix").notNull().default("SRF-"),
  supplierRefundNextNumber: integer("supplier_refund_next_number").notNull().default(1),
  supplierRefundPadding: integer("supplier_refund_padding").notNull().default(4),
  debitNotePrefix: text("debit_note_prefix").notNull().default("DN-"),
  debitNoteNextNumber: integer("debit_note_next_number").notNull().default(1),
  debitNotePadding: integer("debit_note_padding").notNull().default(4),
  defaultInventoryAssetAccountId: text("default_inventory_asset_account_id")
    .notNull()
    .default("acct-inventory-1210")
    .references(() => accounts.id),
  defaultCostOfSalesAccountId: text("default_cost_of_sales_account_id")
    .notNull()
    .default("acct-cost-sales-5000")
    .references(() => accounts.id),
  inventoryAdjustmentAccountId: text("inventory_adjustment_account_id")
    .notNull()
    .default("acct-inventory-adjustment-5010")
    .references(() => accounts.id),
  realizedFxGainAccountId: text("realized_fx_gain_account_id").references(() => accounts.id),
  realizedFxLossAccountId: text("realized_fx_loss_account_id").references(() => accounts.id),
  unrealizedFxAccountId: text("unrealized_fx_account_id").references(() => accounts.id),
  /** Journal entries made by hand; journal_* numbers the entries documents post. */
  manualJournalPrefix: text("manual_journal_prefix").notNull().default("MJ-"),
  manualJournalNextNumber: integer("manual_journal_next_number").notNull().default(1),
  manualJournalPadding: integer("manual_journal_padding").notNull().default(4),
  journalPrefix: text("journal_prefix").notNull(),
  journalNextNumber: integer("journal_next_number").notNull(),
  journalPadding: integer("journal_padding").notNull().default(4),
  payslipPrefix: text("payslip_prefix").notNull().default("PS-"),
  payslipNextNumber: integer("payslip_next_number").notNull().default(1),
  payslipPadding: integer("payslip_padding").notNull().default(4),
  /** Employee IDs, given to a new employee whose ID is left empty. */
  employeePrefix: text("employee_prefix").notNull().default("EMP-"),
  employeeNextNumber: integer("employee_next_number").notNull().default(1),
  employeePadding: integer("employee_padding").notNull().default(4),
  employeeAdvancePrefix: text("employee_advance_prefix").notNull().default("ADV-"),
  employeeAdvanceNextNumber: integer("employee_advance_next_number").notNull().default(1),
  employeeAdvancePadding: integer("employee_advance_padding").notNull().default(4),
  salaryPaymentPrefix: text("salary_payment_prefix").notNull().default("SAL-"),
  salaryPaymentNextNumber: integer("salary_payment_next_number").notNull().default(1),
  salaryPaymentPadding: integer("salary_payment_padding").notNull().default(4),
  pdcReceivableAccountId: text("pdc_receivable_account_id").references(() => accounts.id),
  pdcPayableAccountId: text("pdc_payable_account_id").references(() => accounts.id),
  pdcPrefix: text("pdc_prefix").notNull().default("PDC-"),
  pdcNextNumber: integer("pdc_next_number").notNull().default(1),
  pdcPadding: integer("pdc_padding").notNull().default(4),
  financialLockDate: text("financial_lock_date"),
  openingBalancesDate: text("opening_balances_date"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** Upload a supplier's bill and have AI fill in a draft purchase invoice (off by default). */
  aiBillReadingEnabled: integer("ai_bill_reading_enabled", { mode: "boolean" }).notNull().default(false),
  optionalFieldsAsTickBoxes: integer("optional_fields_as_tick_boxes", { mode: "boolean" }).notNull().default(true),
});

export const unitsOfMeasure = sqliteTable("units_of_measure", {
  id: text("id").primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** UN/ECE Recommendation 20 code (IBT-130), required for active units. */
  uneceCode: text("unece_code"),
  /** The unit used for lines without an inventory item. Exactly one. */
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
}, (table) => [
  uniqueIndex("units_of_measure_default_idx").on(table.isDefault).where(sql`${table.isDefault} = 1`),
]);

export const paymentTerms = sqliteTable("payment_terms", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  days: integer("days").notNull().default(30),
  isEom: integer("is_eom", { mode: "boolean" }).notNull().default(false),
  isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/** Terms & conditions sections offered on quotes (Payment Terms, Warranty, ...). */
export const documentTermsSections = sqliteTable("document_terms_sections", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** Default text (formatted-text JSON) copied onto a document when the section is ticked. */
  defaultBody: text("default_body"),
  /** The new sales documents it is on from the start: 0 none, 1 all, else 2 quotes + 4 orders + 8 invoices (see terms-settings-service). */
  defaultOn: integer("default_on").notNull().default(0),
  position: integer("position").notNull().default(0),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const emailTemplates = sqliteTable("email_templates", {
  id: text("id").primaryKey(),
  documentType: text("document_type").notNull().unique(),
  name: text("name").notNull(),
  subject: text("subject").notNull(),
  body: text("body").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const businessProfile = sqliteTable("business_profile", {
  id: text("id").primaryKey(),
  legalName: text("legal_name"),
  tradingName: text("trading_name"),
  companyRegistrationNumber: text("company_registration_number"),
  email: text("email"),
  phone: text("phone"),
  website: text("website"),
  addressLine1: text("address_line_1"),
  addressLine2: text("address_line_2"),
  city: text("city"),
  stateOrEmirate: text("state_or_emirate"),
  postalCode: text("postal_code"),
  country: text("country").notNull().default("United Arab Emirates"),
  countryCode: text("country_code").notNull().default("AE"),
  logoUrl: text("logo_url"),
  /** How documents, statements, report PDFs and emails write a date (document-dates.ts); screens always write "23 Dec 2026". */
  dateFormat: text("date_format").notNull().default("DD/MM/YYYY"),
  /** Not used since v90. */
  timeFormat: text("time_format").notNull().default("12h"),
  financialYearStartMonth: integer("financial_year_start_month").notNull().default(1),
  molEstablishmentId: text("mol_establishment_id"),
  wpsBankRoutingCode: text("wps_bank_routing_code"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    customerId: text("customer_id").references(() => customers.id),
    status: text("status", {
      enum: ["draft", "active", "on_hold", "completed", "cancelled"],
    })
      .notNull()
      .default("draft"),
    description: text("description"),
    startDate: text("start_date"),
    targetEndDate: text("target_end_date"),
    actualEndDate: text("actual_end_date"),
    budgetRevenueMinor: integer("budget_revenue_minor"),
    budgetCostMinor: integer("budget_cost_minor"),
    managerName: text("manager_name"),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    unique("project_code_idx").on(table.code),
    index("project_customer_idx").on(table.customerId),
    index("project_status_idx").on(table.status),
  ],
);

export const projectCustomers = sqliteTable(
  "project_customers",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    role: text("role", {
      enum: ["primary_client", "co_client", "joint_venture", "tenant", "bill_to", "sponsor", "consultant"],
    })
      .notNull()
      .default("co_client"),
    billingPercentage: real("billing_percentage"),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    notes: text("notes"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("project_customer_unique_idx").on(table.projectId, table.customerId),
    index("project_customers_project_idx").on(table.projectId),
    index("project_customers_customer_idx").on(table.customerId),
  ],
);

export const projectNotes = sqliteTable(
  "project_notes",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
  },
  (table) => [index("project_notes_project_idx").on(table.projectId)],
);

export const projectAttachments = sqliteTable(
  "project_attachments",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    originalName: text("original_name").notNull(),
    storagePath: text("storage_path").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("project_attachments_project_idx").on(table.projectId),
    unique("project_attachment_storage_path_idx").on(table.storagePath),
  ],
);

export const inventoryItems = sqliteTable(
  "inventory_items",
  {
    id: text("id").primaryKey(),
    sku: text("sku"),
    name: text("name").notNull(),
    description: text("description"),
    salesPriceMinor: integer("sales_price_minor"),
    purchasePriceMinor: integer("purchase_price_minor"),
    salesAccountId: text("sales_account_id").notNull().references(() => accounts.id),
    inventoryAssetAccountId: text("inventory_asset_account_id").notNull().references(() => accounts.id),
    costOfSalesAccountId: text("cost_of_sales_account_id").notNull().references(() => accounts.id),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
    /** PINT AE item type (BTAE-13): G goods, S services, B both. */
    itemType: text("item_type", { enum: ["G", "S", "B"] }).notNull().default("G"),
    /** Harmonized System code (IBT-158, listID HS), required for goods on e-invoices. */
    hsCode: text("hs_code"),
    /** Service accounting code (BTAE-17, scheme SAC), required for services on e-invoices. */
    serviceAccountingCode: text("service_accounting_code"),
    /** Bought into stock; off: buying it is a cost at once, and it is in no stock. Never on for a service. */
    trackStock: integer("track_stock", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [
    uniqueIndex("inventory_item_sku_idx").on(table.sku).where(sql`${table.sku} IS NOT NULL`),
    index("inventory_item_name_idx").on(table.name),
    index("inventory_item_unit_idx").on(table.unitId),
  ],
);

export const inventoryLocations = sqliteTable(
  "inventory_locations",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    address: text("address"),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [unique("inventory_location_code_idx").on(table.code)],
);

export const salesInvoices = sqliteTable(
  "sales_invoices",
  {
    id: text("id").primaryKey(),
    invoiceNumber: text("invoice_number").notNull(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    projectId: text("project_id").references(() => projects.id),
    invoiceDate: text("invoice_date").notNull(),
    taxDate: text("tax_date").notNull(),
    supplyEmirate: text("supply_emirate", {
      enum: ["abu_dhabi", "dubai", "sharjah", "ajman", "umm_al_quwain", "ras_al_khaimah", "fujairah"],
    }),
    dueDate: text("due_date").notNull(),
    reference: text("reference"),
    /** One-line subject printed under the customer details. */
    subject: text("subject"),
    /** Draft reference the invoice carried before posting (D1); null for invoices posted directly. */
    draftNumber: text("draft_number"),
    /** Payment means code (IBT-081, UNCL4461), e.g. 30 credit transfer. */
    paymentMeansCode: text("payment_means_code"),
    /** Bank account the customer pays into (IBT-084 from its IBAN). */
    paymentBankAccountId: text("payment_bank_account_id").references(() => bankAccounts.id),
    eInvoiceTransactionFlagsJson: text("einvoice_transaction_flags_json")
      .notNull()
      .default('{"freeTradeZone":false,"deemedSupply":false,"marginScheme":false,"summaryInvoice":false,"continuousSupply":false,"agentBilling":false,"eCommerce":false,"export":false}'),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] })
      .notNull()
      .default("draft"),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    salesOrderId: text("sales_order_id"),
    quoteId: text("quote_id"),
    sellerLegalName: text("seller_legal_name"),
    sellerTrn: text("seller_trn"),
    sellerAddress: text("seller_address"),
    customerLegalName: text("customer_legal_name"),
    customerTrn: text("customer_trn"),
    customerAddress: text("customer_address"),
    /** VAT rounding method the document was calculated with (1 per line, 2 per category). */
    calculationVersion: integer("calculation_version").notNull().default(2),
    /** Why the invoice was voided (e.g. rejected on the customer's portal). */
    voidReason: text("void_reason"),
    /** The voided or credit-noted invoice this one is the corrected copy of. */
    replacesInvoiceId: text("replaces_invoice_id"),
    /** The pro forma it was made from: a pro forma can be invoiced in parts and itself names the last one only. */
    salesProformaId: text("sales_proforma_id").references((): AnySQLiteColumn => salesProformas.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("sales_invoice_number_idx").on(table.invoiceNumber),
    uniqueIndex("sales_invoice_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    unique().on(table.invoiceNumber), // inline UNIQUE in CREATE TABLE (duplicates sales_invoice_number_idx)
    index("sales_invoice_customer_idx").on(table.customerId),
    index("sales_invoice_project_idx").on(table.projectId),
    index("sales_invoice_status_date_idx").on(table.documentStatus, table.invoiceDate),
    index("sales_invoice_customer_status_idx").on(table.customerId, table.documentStatus),
    index("sales_invoice_currency_idx").on(table.currencyCode, table.documentStatus),
    index("sales_invoices_quote_idx").on(table.quoteId).where(sql`${table.quoteId} IS NOT NULL`),
    index("sales_invoices_sales_order_idx").on(table.salesOrderId).where(sql`${table.salesOrderId} IS NOT NULL`),
    index("sales_invoices_replaces_idx").on(table.replacesInvoiceId).where(sql`${table.replacesInvoiceId} IS NOT NULL`),
    index("sales_invoices_proforma_idx").on(table.salesProformaId).where(sql`${table.salesProformaId} IS NOT NULL`),
  ],
);


export const salesInvoiceLines = sqliteTable(
  "sales_invoice_lines",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => salesInvoices.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    salesAccountId: text("sales_account_id")
      .notNull()
      .references(() => accounts.id),
    taxCodeId: text("tax_code_id")
      .notNull()
      .references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    ...linePartColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    /** Unit of measure (IBT-130): the item's unit, or the default unit for free-text lines. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("sales_invoice_lines_invoice_idx").on(table.invoiceId),
    index("sales_invoice_lines_project_idx").on(table.projectId),
    index("sales_invoice_lines_item_idx").on(table.itemId),
  ],
);

export const journalEntries = sqliteTable(
  "journal_entries",
  {
    id: text("id").primaryKey(),
    entryNumber: text("entry_number").notNull(),
    date: text("date").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    description: text("description").notNull(),
    status: text("status", { enum: ["posted"] }).notNull().default("posted"),
    createdAt: text("created_at").notNull(),
    postedAt: text("posted_at").notNull(),
  },
  (table) => [
    unique("journal_entry_number_idx").on(table.entryNumber),
    unique("journal_source_idx").on(table.sourceType, table.sourceId),
    index("journal_entries_date_status_idx").on(table.date, table.status),
  ],
);

export const journalLines = sqliteTable(
  "journal_lines",
  {
    id: text("id").primaryKey(),
    journalEntryId: text("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    description: text("description").notNull(),
    debitMinor: integer("debit_minor").notNull().default(0),
    creditMinor: integer("credit_minor").notNull().default(0),
    customerId: text("customer_id").references(() => customers.id),
    supplierId: text("supplier_id").references(() => suppliers.id),
    projectId: text("project_id").references(() => projects.id),
    reference: text("reference"),
    position: integer("position").notNull(),
    /** Signed amount in a foreign-currency bank ledger's own currency (NULL on other lines). */
    currencyAmountMinor: integer("currency_amount_minor"),
  },
  (table) => [
    index("journal_lines_entry_idx").on(table.journalEntryId),
    index("journal_lines_account_entry_idx").on(table.accountId, table.journalEntryId),
    index("journal_lines_customer_idx").on(table.customerId),
    index("journal_lines_supplier_idx").on(table.supplierId),
    index("journal_lines_project_idx").on(table.projectId),
    check("journal_line_non_negative", sql`${table.debitMinor} >= 0 AND ${table.creditMinor} >= 0`),
    check(
      "journal_line_one_side",
      sql`(${table.debitMinor} > 0 AND ${table.creditMinor} = 0) OR (${table.creditMinor} > 0 AND ${table.debitMinor} = 0)`,
    ),
  ],
);

/** A journal entry made by hand. Posting copies it to the ledger (source type "manual_journal") under the same number. */
export const manualJournals = sqliteTable(
  "manual_journals",
  {
    id: text("id").primaryKey(),
    journalNumber: text("journal_number").notNull(),
    date: text("date").notNull(),
    reference: text("reference"),
    narration: text("narration"),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
    /** The VAT period this entry clears (Clear VAT): one that is not void per period. */
    vatPeriodId: text("vat_period_id").references((): AnySQLiteColumn => vatPeriods.id),
  },
  (table) => [
    unique().on(table.journalNumber),
    index("manual_journal_status_date_idx").on(table.documentStatus, table.date),
    uniqueIndex("manual_journal_vat_period_idx").on(table.vatPeriodId).where(sql`vat_period_id IS NOT NULL AND document_status <> 'void'`),
  ],
);

export const manualJournalLines = sqliteTable(
  "manual_journal_lines",
  {
    id: text("id").primaryKey(),
    manualJournalId: text("manual_journal_id").notNull().references(() => manualJournals.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => accounts.id),
    description: text("description"),
    debitMinor: integer("debit_minor").notNull().default(0),
    creditMinor: integer("credit_minor").notNull().default(0),
    projectId: text("project_id").references(() => projects.id),
    position: integer("position").notNull(),
  },
  (table) => [
    index("manual_journal_lines_journal_idx").on(table.manualJournalId),
    index("manual_journal_lines_account_idx").on(table.accountId),
    index("manual_journal_lines_project_idx").on(table.projectId),
    check(
      "manual_journal_line_one_side",
      sql`(${table.debitMinor} > 0 AND ${table.creditMinor} = 0) OR (${table.creditMinor} > 0 AND ${table.debitMinor} = 0)`,
    ),
  ],
);


export const receipts = sqliteTable(
  "receipts",
  {
    id: text("id").primaryKey(),
    receiptNumber: text("receipt_number").notNull(),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    date: text("date").notNull(),
    bankAccountId: text("bank_account_id")
      .notNull()
      .references(() => accounts.id),
    amountMinor: integer("amount_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseAmountMinor: integer("base_amount_minor").notNull(),
    releasedCarryingAmountMinor: integer("released_carrying_amount_minor").notNull(),
    realizedFxAmountMinor: integer("realized_fx_amount_minor").notNull(),
    /** The rest of `closedDocumentId` closed without money: a bank charge, or not worth chasing. Part of what the invoice counts as settled, never of `amountMinor`. */
    closedMinor: integer("closed_minor").notNull().default(0),
    baseClosedMinor: integer("base_closed_minor").notNull().default(0),
    closedAs: text("closed_as", { enum: ["bank_charge", "write_off"] }),
    closedAccountId: text("closed_account_id").references(() => accounts.id),
    closedDocumentId: text("closed_document_id"),
    reference: text("reference"),
    description: text("description"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] })
      .notNull()
      .default("posted"),
    /** Unused since v83 (always null): a receipt is never linked to a pro forma. The column and its index stay. */
    salesProformaId: text("sales_proforma_id").references((): AnySQLiteColumn => salesProformas.id),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  
    /** Draft reference held before posting (D1). */
    draftNumber: text("draft_number"),
  },
  (table) => [
    uniqueIndex("receipts_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    unique("receipt_number_idx").on(table.receiptNumber),
    index("receipt_customer_idx").on(table.customerId),
    index("receipt_date_idx").on(table.date),
    index("receipt_status_date_idx").on(table.documentStatus, table.date),
    index("receipt_currency_idx").on(table.currencyCode, table.documentStatus),
    index("receipt_sales_proforma_idx").on(table.salesProformaId),
  ],
);

export const receiptAllocations = sqliteTable(
  "receipt_allocations",
  {
    id: text("id").primaryKey(),
    receiptId: text("receipt_id")
      .notNull()
      .references(() => receipts.id, { onDelete: "cascade" }),
    salesInvoiceId: text("sales_invoice_id")
      .notNull()
      .references(() => salesInvoices.id),
    amountMinor: integer("amount_minor").notNull(),
    foreignAmountAllocated: integer("foreign_amount_allocated").notNull(),
    baseCarryingAmountReleased: integer("base_carrying_amount_released").notNull(),
    settlementBaseAmount: integer("settlement_base_amount").notNull(),
    realizedFxAmount: integer("realized_fx_amount").notNull(),
  },
  (table) => [
    unique("receipt_invoice_allocation_idx").on(table.receiptId, table.salesInvoiceId),
    index("receipt_allocation_invoice_idx").on(table.salesInvoiceId),
    check("receipt_allocation_positive", sql`${table.amountMinor} > 0`),
  ],
);

export const purchaseOrders = sqliteTable(
  "purchase_orders",
  {
    id: text("id").primaryKey(),
    orderNumber: text("order_number").notNull(),
    baseOrderNumber: text("base_order_number"),
    rootOrderId: text("root_order_id"),
    revisionNumber: integer("revision_number").notNull().default(0),
    isLatestRevision: integer("is_latest_revision", { mode: "boolean" }).notNull().default(true),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id),
    projectId: text("project_id").references(() => projects.id),
    date: text("date").notNull(),
    expectedDate: text("expected_date"),
    reference: text("reference"),
    /** One-line subject printed under the supplier details. */
    subject: text("subject"),
    status: text("status", { enum: ["draft", "pending_approval", "issued", "closed", "cancelled", "superseded"] }).notNull().default("draft"),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    issuedAt: text("issued_at"),
    closedAt: text("closed_at"),
    cancelledAt: text("cancelled_at"),
  
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    purchaseQuoteId: text("purchase_quote_id"),
    /** Draft reference while the document is a draft; kept after it is issued. */
    draftNumber: text("draft_number"),
    /** Status the revision had when a newer revision superseded it (restored by "Make current"). */
    supersededFromStatus: text("superseded_from_status"),
    /** Revision that was current when this revision was created (restored when this draft is deleted). */
    previousRevisionId: text("previous_revision_id"),
    /** Closed because its bills cover it in full (reopens if they no longer do); 0 when closed by hand. */
    closedByInvoicing: integer("closed_by_invoicing", { mode: "boolean" }).notNull().default(false),
    /** Ids of the invoices, pro formas and deliveries it took over from its quote; they go back there when it is cancelled. */
    takenFromQuoteJson: text("taken_from_quote_json"),
  },
  (table) => [
    uniqueIndex("purchase_orders_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    unique("purchase_order_number_idx").on(table.orderNumber),
    index("purchase_order_supplier_idx").on(table.supplierId),
    index("purchase_order_project_idx").on(table.projectId),
    index("purchase_orders_quote_idx").on(table.purchaseQuoteId).where(sql`${table.purchaseQuoteId} IS NOT NULL`),
    index("purchase_order_status_date_idx").on(table.status, table.date),
  ],
);

export const purchaseOrderLines = sqliteTable(
  "purchase_order_lines",
  {
    id: text("id").primaryKey(),
    purchaseOrderId: text("purchase_order_id").notNull().references(() => purchaseOrders.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    taxCodeId: text("tax_code_id").notNull().references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("purchase_order_lines_order_idx").on(table.purchaseOrderId),
    index("purchase_order_lines_project_idx").on(table.projectId),
    index("purchase_order_lines_item_idx").on(table.itemId),
  ],
);

export const purchaseInvoices = sqliteTable(
  "purchase_invoices",
  {
    id: text("id").primaryKey(),
    internalNumber: text("internal_number").notNull(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id),
    projectId: text("project_id").references(() => projects.id),
    supplierInvoiceNumber: text("supplier_invoice_number").notNull(),
    /** The day the books have it on. */
    invoiceDate: text("invoice_date").notNull(),
    /** The day on the paper, when that was closed and it is booked later (late-bill.ts); else null. */
    supplierInvoiceDate: text("supplier_invoice_date"),
    taxDate: text("tax_date").notNull(),
    dueDate: text("due_date").notNull(),
    reference: text("reference"),
    /** One-line subject printed under the supplier details. */
    subject: text("subject"),
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] }).notNull().default("draft"),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
    voidReason: text("void_reason"),
    /** The bill this one is the corrected copy of. */
    replacesInvoiceId: text("replaces_invoice_id"),
    inboundEInvoiceDocumentId: text("inbound_einvoice_document_id"),
  
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    /** VAT rounding method the document was calculated with (1 per line, 2 per category). */
    calculationVersion: integer("calculation_version").notNull().default(2),
  
    /** Draft reference held before posting (D1). */
    draftNumber: text("draft_number"),
    /** The supplier's pro forma it was made from: one can be invoiced in parts and itself names the last one only. */
    purchaseProformaId: text("purchase_proforma_id").references((): AnySQLiteColumn => purchaseProformas.id, { onDelete: "set null" }),
  },
  (table) => [
    uniqueIndex("purchase_invoices_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    unique("purchase_invoice_number_idx").on(table.internalNumber),
    index("purchase_invoice_supplier_idx").on(table.supplierId),
    index("purchase_invoice_order_idx").on(table.purchaseOrderId),
    index("purchase_invoice_replaces_idx").on(table.replacesInvoiceId).where(sql`${table.replacesInvoiceId} IS NOT NULL`),
    index("purchase_invoice_proforma_idx").on(table.purchaseProformaId).where(sql`${table.purchaseProformaId} IS NOT NULL`),
    index("purchase_invoice_project_idx").on(table.projectId),
    uniqueIndex("purchase_invoice_inbound_source_idx").on(table.inboundEInvoiceDocumentId).where(sql`${table.inboundEInvoiceDocumentId} IS NOT NULL`),
    index("purchase_invoice_supplier_document_idx").on(table.supplierId, table.supplierInvoiceNumber, table.documentStatus),
    index("purchase_invoice_status_date_idx").on(table.documentStatus, table.invoiceDate),
    index("purchase_invoice_supplier_status_idx").on(table.supplierId, table.documentStatus),
    index("purchase_invoice_currency_idx").on(table.currencyCode, table.documentStatus),
  ],
);

/**
 * Files attached to a document, stored under the business's attachments
 * folder. `document_type` is a key of ATTACHMENT_DOCUMENTS
 * (src/modules/attachments/attachment-documents.ts, a test keeps the two
 * lists equal); the column has no CHECK, so a new type needs no migration.
 */
export const documentAttachments = sqliteTable(
  "document_attachments",
  {
    id: text("id").primaryKey(),
    documentType: text("document_type", {
      enum: [
        "sales_quote", "sales_order", "sales_proforma", "sales_invoice", "sales_credit_note", "receipt", "customer_refund",
        "purchase_quote", "purchase_order", "purchase_proforma", "purchase_invoice", "debit_note", "supplier_payment", "supplier_refund",
        "delivery_note", "goods_receipt", "manual_journal", "bank_transaction", "bank_transfer",
        "employee", "payslip", "employee_advance", "salary_payment",
      ],
    }).notNull(),
    documentId: text("document_id").notNull(),
    originalName: text("original_name").notNull(),
    storagePath: text("storage_path").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    unique("document_attachments_storage_path_idx").on(table.storagePath),
    index("document_attachments_document_idx").on(table.documentType, table.documentId),
  ],
);

/** A picture in the sections of documents: the section names it by id (document-image-service.ts). */
export const documentImages = sqliteTable("document_images", {
  id: text("id").primaryKey(),
  originalName: text("original_name").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  uploadedBy: text("uploaded_by").notNull(),
  createdAt: text("created_at").notNull(),
  /** Since when no document names it; removed after a while. */
  unusedSince: text("unused_since"),
});

/** A supplier's bill uploaded for AI reading; the file stays as the purchase invoice's source document. */
export const billScans = sqliteTable(
  "bill_scans",
  {
    id: text("id").primaryKey(),
    originalName: text("original_name").notNull(),
    storagePath: text("storage_path").notNull(),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    status: text("status", { enum: ["read", "used"] }).notNull(),
    /** What the reader found (BillExtraction JSON), or null when reading failed. */
    extractedJson: text("extracted_json"),
    error: text("error"),
    model: text("model"),
    purchaseInvoiceId: text("purchase_invoice_id").references(() => purchaseInvoices.id, { onDelete: "set null" }),
    uploadedBy: text("uploaded_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    unique("bill_scans_storage_path_idx").on(table.storagePath),
    index("bill_scans_purchase_invoice_idx").on(table.purchaseInvoiceId).where(sql`${table.purchaseInvoiceId} IS NOT NULL`),
  ],
);


export const purchaseInvoiceLines = sqliteTable(
  "purchase_invoice_lines",
  {
    id: text("id").primaryKey(),
    purchaseInvoiceId: text("purchase_invoice_id").notNull().references(() => purchaseInvoices.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    expenseAccountId: text("expense_account_id").notNull().references(() => accounts.id),
    taxCodeId: text("tax_code_id").notNull().references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    ...linePartColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("purchase_invoice_lines_invoice_idx").on(table.purchaseInvoiceId),
    index("purchase_invoice_lines_project_idx").on(table.projectId),
    index("purchase_invoice_lines_item_idx").on(table.itemId),
  ],
);

export const supplierPayments = sqliteTable(
  "supplier_payments",
  {
    id: text("id").primaryKey(),
    paymentNumber: text("payment_number").notNull(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id),
    date: text("date").notNull(),
    bankAccountId: text("bank_account_id").notNull().references(() => accounts.id),
    amountMinor: integer("amount_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseAmountMinor: integer("base_amount_minor").notNull(),
    releasedCarryingAmountMinor: integer("released_carrying_amount_minor").notNull(),
    realizedFxAmountMinor: integer("realized_fx_amount_minor").notNull(),
    /** The rest of `closedDocumentId` closed without money: a bank charge, or not worth chasing. Part of what the invoice counts as settled, never of `amountMinor`. */
    closedMinor: integer("closed_minor").notNull().default(0),
    baseClosedMinor: integer("base_closed_minor").notNull().default(0),
    closedAs: text("closed_as", { enum: ["bank_charge", "write_off"] }),
    closedAccountId: text("closed_account_id").references(() => accounts.id),
    closedDocumentId: text("closed_document_id"),
    reference: text("reference"),
    description: text("description"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] }).notNull().default("posted"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  
    /** Draft reference held before posting (D1). */
    draftNumber: text("draft_number"),
    /** Unused since v83 (always null): a supplier payment is never linked to a pro forma. The column and its index stay. */
    purchaseProformaId: text("purchase_proforma_id").references((): AnySQLiteColumn => purchaseProformas.id),
  },
  (table) => [
    uniqueIndex("supplier_payments_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    unique("supplier_payment_number_idx").on(table.paymentNumber),
    index("supplier_payment_supplier_idx").on(table.supplierId),
    index("supplier_payment_date_idx").on(table.date),
    index("supplier_payment_status_date_idx").on(table.documentStatus, table.date),
    index("supplier_payment_currency_idx").on(table.currencyCode, table.documentStatus),
    index("supplier_payment_purchase_proforma_idx").on(table.purchaseProformaId),
  ],
);

export const supplierPaymentAllocations = sqliteTable(
  "supplier_payment_allocations",
  {
    id: text("id").primaryKey(),
    paymentId: text("payment_id").notNull().references(() => supplierPayments.id, { onDelete: "cascade" }),
    purchaseInvoiceId: text("purchase_invoice_id").notNull().references(() => purchaseInvoices.id),
    amountMinor: integer("amount_minor").notNull(),
    foreignAmountAllocated: integer("foreign_amount_allocated").notNull(),
    baseCarryingAmountReleased: integer("base_carrying_amount_released").notNull(),
    settlementBaseAmount: integer("settlement_base_amount").notNull(),
    realizedFxAmount: integer("realized_fx_amount").notNull(),
  },
  (table) => [
    unique("supplier_payment_invoice_allocation_idx").on(table.paymentId, table.purchaseInvoiceId),
    index("supplier_payment_allocation_invoice_idx").on(table.purchaseInvoiceId),
    check("supplier_payment_allocation_positive", sql`${table.amountMinor} > 0`),
  ],
);

export const salesCreditNotes = sqliteTable(
  "sales_credit_notes",
  {
    id: text("id").primaryKey(),
    creditNoteNumber: text("credit_note_number").notNull(),
    /** Draft reference the credit note carried before posting (D1). */
    draftNumber: text("draft_number"),
    customerId: text("customer_id").notNull().references(() => customers.id),
    projectId: text("project_id").references(() => projects.id),
    sourceInvoiceId: text("source_invoice_id").notNull().references(() => salesInvoices.id),
    date: text("date").notNull(),
    taxDate: text("tax_date").notNull(),
    supplyEmirate: text("supply_emirate", {
      enum: ["abu_dhabi", "dubai", "sharjah", "ajman", "umm_al_quwain", "ras_al_khaimah", "fujairah"],
    }),
    reference: text("reference"),
    reason: text("reason"),
    eInvoiceReasonCode: text("einvoice_reason_code"),
    eInvoiceTransactionFlagsJson: text("einvoice_transaction_flags_json")
      .notNull()
      .default('{"freeTradeZone":false,"deemedSupply":false,"marginScheme":false,"summaryInvoice":false,"continuousSupply":false,"agentBilling":false,"eCommerce":false,"export":false}'),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    sellerLegalName: text("seller_legal_name"),
    sellerTrn: text("seller_trn"),
    sellerAddress: text("seller_address"),
    customerLegalName: text("customer_legal_name"),
    customerTrn: text("customer_trn"),
    customerAddress: text("customer_address"),
    /** VAT rounding method the document was calculated with (1 per line, 2 per category). */
    calculationVersion: integer("calculation_version").notNull().default(2),
  },
  (table) => [
    unique("sales_credit_note_number_idx").on(table.creditNoteNumber),
    uniqueIndex("sales_credit_note_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    index("sales_credit_note_customer_idx").on(table.customerId),
    index("sales_credit_note_invoice_idx").on(table.sourceInvoiceId),
    index("sales_credit_note_project_idx").on(table.projectId),
    index("sales_credit_note_date_idx").on(table.date),
    index("sales_credit_note_status_date_idx").on(table.documentStatus, table.date),
  ],
);

export const salesCreditNoteLines = sqliteTable(
  "sales_credit_note_lines",
  {
    id: text("id").primaryKey(),
    creditNoteId: text("credit_note_id").notNull().references(() => salesCreditNotes.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    salesAccountId: text("sales_account_id").notNull().references(() => accounts.id),
    taxCodeId: text("tax_code_id").notNull().references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
    itemId: text("item_id").references(() => inventoryItems.id),
  },
  (table) => [
    index("sales_credit_note_lines_note_idx").on(table.creditNoteId),
    index("sales_credit_note_lines_project_idx").on(table.projectId),
    index("sales_credit_note_lines_item_idx").on(table.itemId),
  ],
);

export const salesCreditNoteAllocations = sqliteTable(
  "sales_credit_note_allocations",
  {
    id: text("id").primaryKey(),
    creditNoteId: text("credit_note_id").notNull().references(() => salesCreditNotes.id, { onDelete: "cascade" }),
    salesInvoiceId: text("sales_invoice_id").notNull().references(() => salesInvoices.id),
    amountMinor: integer("amount_minor").notNull(),
    foreignAmountAllocated: integer("foreign_amount_allocated").notNull(),
    baseCarryingAmountReleased: integer("base_carrying_amount_released").notNull(),
    settlementBaseAmount: integer("settlement_base_amount"),
    realizedFxAmount: integer("realized_fx_amount").notNull().default(0),
  },
  (table) => [
    unique("sales_credit_note_invoice_allocation_idx").on(table.creditNoteId, table.salesInvoiceId),
    index("sales_credit_note_allocation_invoice_idx").on(table.salesInvoiceId),
    check("sales_credit_note_allocation_positive", sql`${table.amountMinor} > 0`),
  ],
);

export const goodsReceipts = sqliteTable(
  "goods_receipts",
  {
    id: text("id").primaryKey(),
    receiptNumber: text("receipt_number").notNull(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id),
    purchaseQuoteId: text("purchase_quote_id").references(() => purchaseQuotes.id, { onDelete: "set null" }),
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    purchaseInvoiceId: text("purchase_invoice_id").references(() => purchaseInvoices.id),
    date: text("date").notNull(),
    locationId: text("location_id").references(() => inventoryLocations.id),
    /** False: recorded without moving stock. */
    updatesStock: integer("updates_stock", { mode: "boolean" }).notNull().default(true),
    reference: text("reference"),
    subject: text("subject"),
    projectId: text("project_id").references(() => projects.id),
    notes: text("notes"),
    terms: text("terms"),
    contentSections: text("content_sections"),
    termsSections: text("terms_sections"),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    unique("goods_receipt_number_idx").on(table.receiptNumber),
    index("goods_receipt_supplier_idx").on(table.supplierId),
    index("goods_receipt_quote_idx").on(table.purchaseQuoteId).where(sql`${table.purchaseQuoteId} IS NOT NULL`),
    index("goods_receipt_order_idx").on(table.purchaseOrderId),
    index("goods_receipt_invoice_idx").on(table.purchaseInvoiceId),
    index("goods_receipt_status_date_idx").on(table.documentStatus, table.date),
  ],
);

export const goodsReceiptLines = sqliteTable(
  "goods_receipt_lines",
  {
    id: text("id").primaryKey(),
    goodsReceiptId: text("goods_receipt_id").notNull().references(() => goodsReceipts.id, { onDelete: "cascade" }),
    itemId: text("item_id").references(() => inventoryItems.id),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitCostMinor: integer("unit_cost_minor").notNull(),
    projectId: text("project_id").references(() => projects.id),
    purchaseOrderLineId: text("purchase_order_line_id").references(() => purchaseOrderLines.id),
    purchaseInvoiceLineId: text("purchase_invoice_line_id").references(() => purchaseInvoiceLines.id),
    position: integer("position").notNull(),
  
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("goods_receipt_lines_receipt_idx").on(table.goodsReceiptId),
    index("goods_receipt_lines_order_line_idx").on(table.purchaseOrderLineId),
  ],
);

export const deliveryNotes = sqliteTable(
  "delivery_notes",
  {
    id: text("id").primaryKey(),
    deliveryNumber: text("delivery_number").notNull(),
    customerId: text("customer_id").notNull().references(() => customers.id),
    salesQuoteId: text("sales_quote_id").references(() => salesQuotes.id, { onDelete: "set null" }),
    /** The sales order the goods were shipped against. */
    salesOrderId: text("sales_order_id"),
    salesInvoiceId: text("sales_invoice_id").references(() => salesInvoices.id),
    /** Currency of the line prices. */
    currencyCode: text("currency_code"),
    date: text("date").notNull(),
    locationId: text("location_id").references(() => inventoryLocations.id),
    /** False: recorded without moving stock. */
    updatesStock: integer("updates_stock", { mode: "boolean" }).notNull().default(true),
    reference: text("reference"),
    subject: text("subject"),
    projectId: text("project_id").references(() => projects.id),
    notes: text("notes"),
    terms: text("terms"),
    contentSections: text("content_sections"),
    termsSections: text("terms_sections"),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    unique("delivery_note_number_idx").on(table.deliveryNumber),
    index("delivery_note_customer_idx").on(table.customerId),
    index("delivery_note_quote_idx").on(table.salesQuoteId).where(sql`${table.salesQuoteId} IS NOT NULL`),
    index("delivery_note_invoice_idx").on(table.salesInvoiceId),
    index("delivery_note_sales_order_idx").on(table.salesOrderId).where(sql`${table.salesOrderId} IS NOT NULL`),
    index("delivery_note_status_date_idx").on(table.documentStatus, table.date),
  ],
);

export const deliveryNoteLines = sqliteTable(
  "delivery_note_lines",
  {
    id: text("id").primaryKey(),
    deliveryNoteId: text("delivery_note_id").notNull().references(() => deliveryNotes.id, { onDelete: "cascade" }),
    itemId: text("item_id").references(() => inventoryItems.id),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    /** Per unit, before VAT; printed only when the document shows amounts. */
    unitPriceMinor: integer("unit_price_minor"),
    projectId: text("project_id").references(() => projects.id),
    salesInvoiceLineId: text("sales_invoice_line_id").references(() => salesInvoiceLines.id),
    position: integer("position").notNull(),
  
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("delivery_note_lines_note_idx").on(table.deliveryNoteId),
    index("delivery_note_lines_invoice_line_idx").on(table.salesInvoiceLineId),
  ],
);

export const stockAdjustments = sqliteTable(
  "stock_adjustments",
  {
    id: text("id").primaryKey(),
    adjustmentNumber: text("adjustment_number").notNull(),
    date: text("date").notNull(),
    locationId: text("location_id").notNull().references(() => inventoryLocations.id),
    itemId: text("item_id").notNull().references(() => inventoryItems.id),
    quantityDeltaMicros: integer("quantity_delta_micros").notNull(),
    unitCostMinor: integer("unit_cost_minor"),
    reason: text("reason").notNull(),
    projectId: text("project_id").references(() => projects.id),
    notes: text("notes"),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
    /** The expense account it posts to (v89); null: the inventory adjustment account. Never set for an opening balance, which posts to Opening Balance Equity. */
    accountId: text("account_id").references(() => accounts.id),
  },
  (table) => [unique("stock_adjustment_number_idx").on(table.adjustmentNumber)],
);

export const inventoryMovements = sqliteTable(
  "inventory_movements",
  {
    id: text("id").primaryKey(),
    date: text("date").notNull(),
    itemId: text("item_id").notNull().references(() => inventoryItems.id),
    locationId: text("location_id").notNull().references(() => inventoryLocations.id),
    movementType: text("movement_type", {
      enum: ["goods_receipt", "delivery", "adjustment_in", "adjustment_out", "opening_balance"],
    }).notNull(),
    quantityDeltaMicros: integer("quantity_delta_micros").notNull(),
    unitCostMicros: integer("unit_cost_micros").notNull(),
    valueDeltaMinor: integer("value_delta_minor").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    sourceLineId: text("source_line_id"),
    projectId: text("project_id").references(() => projects.id),
    description: text("description"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("inventory_movement_item_location_idx").on(table.itemId, table.locationId),
    index("inventory_movement_source_idx").on(table.sourceType, table.sourceId),
    index("inventory_movement_date_idx").on(table.date),
    index("inventory_movement_project_idx").on(table.projectId),
    check("inventory_movement_non_zero_quantity", sql`${table.quantityDeltaMicros} <> 0`),
    check("inventory_movement_non_negative_cost", sql`${table.unitCostMicros} >= 0`),
  ],
);

export const bankAccounts = sqliteTable(
  "bank_accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    accountCode: text("account_code"),
    bankName: text("bank_name"),
    accountNumberMasked: text("account_number_masked"),
    /** Full IBAN, printed on invoices as the payment account (IBT-084). */
    iban: text("iban"),
    /** SWIFT/BIC printed with the IBAN on invoices. */
    swiftBic: text("swift_bic"),
    currencyCode: text("currency_code").notNull(),
    ledgerAccountId: text("ledger_account_id").notNull().references(() => accounts.id),
    isCashAccount: integer("is_cash_account", { mode: "boolean" }).notNull().default(false),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    /** The one row that stands for the owner's own money (`OWNER_MONEY_ACCOUNT_ID`): on no list of accounts. */
    isOwner: integer("is_owner", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("bank_account_ledger_idx").on(table.ledgerAccountId),
    index("bank_account_active_idx").on(table.isActive),
    check("bank_account_currency_code", sql`length(${table.currencyCode}) = 3`),
  ],
);

export const bankStatementImports = sqliteTable(
  "bank_statement_imports",
  {
    id: text("id").primaryKey(),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    fileName: text("file_name").notNull(),
    rowCount: integer("row_count").notNull(),
    importedCount: integer("imported_count").notNull(),
    duplicateCount: integer("duplicate_count").notNull(),
    mappingJson: text("mapping_json").notNull(),
    status: text("status", { enum: ["completed"] }).notNull().default("completed"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("bank_statement_import_account_idx").on(table.bankAccountId),
    check("bank_statement_import_counts", sql`${table.rowCount} > 0 AND ${table.importedCount} >= 0 AND ${table.duplicateCount} >= 0`),
  ],
);

export const bankStatementLines = sqliteTable(
  "bank_statement_lines",
  {
    id: text("id").primaryKey(),
    importId: text("import_id").notNull().references(() => bankStatementImports.id, { onDelete: "cascade" }),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    transactionDate: text("transaction_date").notNull(),
    valueDate: text("value_date"),
    description: text("description").notNull(),
    reference: text("reference"),
    amountMinor: integer("amount_minor").notNull(),
    externalId: text("external_id"),
    fingerprint: text("fingerprint").notNull(),
    matchStatus: text("match_status", { enum: ["unmatched", "matched", "created", "ignored"] })
      .notNull()
      .default("unmatched"),
    matchedSourceType: text("matched_source_type"),
    matchedSourceId: text("matched_source_id"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("bank_statement_line_fingerprint_idx").on(table.bankAccountId, table.fingerprint),
    index("bank_statement_line_account_status_idx").on(table.bankAccountId, table.matchStatus),
    index("bank_statement_line_source_idx").on(table.matchedSourceType, table.matchedSourceId),
    check("bank_statement_line_non_zero_amount", sql`${table.amountMinor} <> 0`),
  ],
);

/** Book entries matched to a statement line (one or many per line). */
export const bankStatementMatchItems = sqliteTable(
  "bank_statement_match_items",
  {
    id: text("id").primaryKey(),
    statementLineId: text("statement_line_id").notNull().references(() => bankStatementLines.id, { onDelete: "cascade" }),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("bank_statement_match_item_unique_idx").on(table.statementLineId, table.sourceType, table.sourceId),
    uniqueIndex("bank_statement_match_item_source_idx").on(table.bankAccountId, table.sourceType, table.sourceId),
  ],
);

export const bankTransactions = sqliteTable(
  "bank_transactions",
  {
    id: text("id").primaryKey(),
    transactionNumber: text("transaction_number").notNull(),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    date: text("date").notNull(),
    taxDate: text("tax_date").notNull(),
    supplyEmirate: text("supply_emirate", {
      enum: ["abu_dhabi", "dubai", "sharjah", "ajman", "umm_al_quwain", "ras_al_khaimah", "fujairah"],
    }),
    type: text("type", { enum: ["money_in", "money_out"] }).notNull(),
    /** Who the money is from or for, as typed. */
    contactName: text("contact_name"),
    /** Of an expense with VAT: the supplier's TRN. */
    contactTrn: text("contact_trn"),
    reference: text("reference"),
    description: text("description").notNull(),
    totalMinor: integer("total_minor").notNull(),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date"),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseTotalMinor: integer("base_total_minor").notNull().default(0),
    statementLineId: text("statement_line_id").references(() => bankStatementLines.id),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] })
      .notNull()
      .default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    uniqueIndex("bank_transaction_number_idx").on(table.transactionNumber),
    unique().on(table.transactionNumber), // inline UNIQUE in CREATE TABLE (duplicates bank_transaction_number_idx)
    uniqueIndex("bank_transaction_statement_line_idx").on(table.statementLineId).where(sql`${table.statementLineId} IS NOT NULL`),
    index("bank_transaction_account_idx").on(table.bankAccountId),
    index("bank_transaction_account_date_status_idx").on(table.bankAccountId, table.date, table.documentStatus),
    check("bank_transaction_positive_total", sql`${table.totalMinor} > 0`),
  ],
);


export const bankTransactionLines = sqliteTable(
  "bank_transaction_lines",
  {
    id: text("id").primaryKey(),
    bankTransactionId: text("bank_transaction_id").notNull().references(() => bankTransactions.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull().references(() => accounts.id),
    taxCodeId: text("tax_code_id").references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    description: text("description").notNull(),
    netAmountMinor: integer("net_amount_minor").notNull(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  },
  (table) => [
    index("bank_transaction_line_transaction_idx").on(table.bankTransactionId),
    index("bank_transaction_line_project_idx").on(table.projectId),
    check("bank_transaction_line_positive_net", sql`${table.netAmountMinor} > 0`),
    check("bank_transaction_line_non_negative_tax", sql`${table.taxAmountMinor} >= 0`),
    check("bank_transaction_line_positive_gross", sql`${table.grossAmountMinor} > 0`),
    check("bank_transaction_line_total", sql`${table.grossAmountMinor} = ${table.netAmountMinor} + ${table.taxAmountMinor}`),
  ],
);

export const bankTransfers = sqliteTable(
  "bank_transfers",
  {
    id: text("id").primaryKey(),
    transferNumber: text("transfer_number").notNull(),
    fromBankAccountId: text("from_bank_account_id").notNull().references(() => bankAccounts.id),
    toBankAccountId: text("to_bank_account_id").notNull().references(() => bankAccounts.id),
    date: text("date").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    toAmountMinor: integer("to_amount_minor").notNull().default(0),
    fromRateToBase: text("from_rate_to_base").notNull().default("1"),
    toRateToBase: text("to_rate_to_base").notNull().default("1"),
    fromBaseAmountMinor: integer("from_base_amount_minor").notNull().default(0),
    toBaseAmountMinor: integer("to_base_amount_minor").notNull().default(0),
    realizedFxAmountMinor: integer("realized_fx_amount_minor").notNull().default(0),
    reference: text("reference"),
    description: text("description"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] }).notNull().default("posted"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    uniqueIndex("bank_transfer_number_idx").on(table.transferNumber),
    unique().on(table.transferNumber), // inline UNIQUE in CREATE TABLE (duplicates bank_transfer_number_idx)
    index("bank_transfer_from_idx").on(table.fromBankAccountId),
    index("bank_transfer_to_idx").on(table.toBankAccountId),
    check("bank_transfer_positive_amount", sql`${table.amountMinor} > 0`),
    check("bank_transfer_different_accounts", sql`${table.fromBankAccountId} <> ${table.toBankAccountId}`),
  ],
);

export const bankReconciliations = sqliteTable(
  "bank_reconciliations",
  {
    id: text("id").primaryKey(),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    statementDate: text("statement_date").notNull(),
    statementEndingBalanceMinor: integer("statement_ending_balance_minor").notNull(),
    status: text("status", { enum: ["draft", "completed"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [index("bank_reconciliation_account_date_idx").on(table.bankAccountId, table.statementDate)],
);

export const bankReconciliationItems = sqliteTable(
  "bank_reconciliation_items",
  {
    id: text("id").primaryKey(),
    reconciliationId: text("reconciliation_id").notNull().references(() => bankReconciliations.id, { onDelete: "cascade" }),
    /** Empty: the entry was ticked by hand, without a bank file. */
    statementLineId: text("statement_line_id").references(() => bankStatementLines.id),
    journalEntryId: text("journal_entry_id").notNull().references(() => journalEntries.id),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("bank_reconciliation_line_journal_idx").on(table.statementLineId, table.journalEntryId),
    index("bank_reconciliation_statement_line_idx2").on(table.statementLineId),
    index("bank_reconciliation_item_reconciliation_idx").on(table.reconciliationId),
    index("bank_reconciliation_item_journal_idx").on(table.journalEntryId),
    uniqueIndex("bank_reconciliation_ticked_idx").on(table.reconciliationId, table.journalEntryId).where(sql`${table.statementLineId} IS NULL`),
  ],
);

export const businessTaxSettings = sqliteTable("business_tax_settings", {
  id: text("id").primaryKey(),
  vatRegistered: integer("vat_registered", { mode: "boolean" }).notNull().default(false),
  trn: text("trn"),
  vatRegistrationEffectiveDate: text("vat_registration_effective_date"),
  vatDeregistrationDate: text("vat_deregistration_date"),
  defaultSupplyEmirate: text("default_supply_emirate", {
    enum: ["abu_dhabi", "dubai", "sharjah", "ajman", "umm_al_quwain", "ras_al_khaimah", "fujairah"],
  }),
  taxLockDate: text("tax_lock_date"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const vatPeriods = sqliteTable(
  "vat_periods",
  {
    id: text("id").primaryKey(),
    periodReference: text("period_reference").notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    filingDueDate: text("filing_due_date").notNull(),
    status: text("status", { enum: ["open", "prepared", "finalized", "filed_externally", "reopened"] }).notNull().default("open"),
    finalizedAt: text("finalized_at"),
    finalizedBy: text("finalized_by"),
    filedAt: text("filed_at"),
    filedBy: text("filed_by"),
    filingReference: text("filing_reference"),
    reopenedAt: text("reopened_at"),
    reopenedBy: text("reopened_by"),
    reopenReason: text("reopen_reason"),
    notes: text("notes"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("vat_period_reference_idx").on(table.periodReference),
    unique().on(table.periodReference), // inline UNIQUE in CREATE TABLE (duplicates vat_period_reference_idx)
    index("vat_period_date_idx").on(table.startDate, table.endDate),
    index("vat_period_status_idx").on(table.status),
  ],
);

export const taxEntries = sqliteTable(
  "tax_entries",
  {
    id: text("id").primaryKey(),
    taxDate: text("tax_date").notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    sourceLineId: text("source_line_id").notNull(),
    sourceNumber: text("source_number").notNull(),
    partyName: text("party_name"),
    taxCodeId: text("tax_code_id").notNull().references(() => taxCodes.id),
    taxCodeName: text("tax_code_name").notNull(),
    rateBasisPoints: integer("rate_basis_points").notNull(),
    vatCategory: text("vat_category", {
      enum: ["standard", "zero_rated", "exempt", "out_of_scope", "reverse_charge", "import"],
    }).notNull(),
    direction: text("direction", { enum: ["sales", "purchases"] }).notNull(),
    netAmountMinor: integer("net_amount_minor").notNull(),
    vatAmountMinor: integer("vat_amount_minor").notNull(),
    documentCurrency: text("document_currency").notNull().default("AED"),
    foreignNetMinor: integer("foreign_net_minor").notNull(),
    foreignVatMinor: integer("foreign_vat_minor").notNull(),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    baseNetMinor: integer("base_net_minor").notNull(),
    baseVatMinor: integer("base_vat_minor").notNull(),
    rateDate: text("rate_date").notNull(),
    rateSource: text("rate_source").notNull().default("Base"),
    outputVatMinor: integer("output_vat_minor").notNull().default(0),
    recoverableVatMinor: integer("recoverable_vat_minor").notNull().default(0),
    supplyEmirate: text("supply_emirate", {
      enum: ["abu_dhabi", "dubai", "sharjah", "ajman", "umm_al_quwain", "ras_al_khaimah", "fujairah"],
    }),
    projectId: text("project_id").references(() => projects.id),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("tax_entry_source_line_idx").on(table.sourceType, table.sourceId, table.sourceLineId),
    unique().on(table.sourceType, table.sourceId, table.sourceLineId), // inline UNIQUE in CREATE TABLE (duplicates tax_entry_source_line_idx)
    index("tax_entry_date_idx").on(table.taxDate),
    index("tax_entry_source_idx").on(table.sourceType, table.sourceId),
    index("tax_entry_bucket_idx").on(table.direction, table.vatCategory, table.taxDate),
    index("tax_entry_emirate_idx").on(table.supplyEmirate, table.taxDate),
    index("tax_entry_tax_code_idx").on(table.taxCodeId),
  ],
);

export const vatAdjustments = sqliteTable(
  "vat_adjustments",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id").notNull().references(() => vatPeriods.id, { onDelete: "cascade" }),
    reportBucket: text("report_bucket").notNull(),
    amountMinor: integer("amount_minor").notNull().default(0),
    vatAmountMinor: integer("vat_amount_minor").notNull().default(0),
    reason: text("reason").notNull(),
    reference: text("reference"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("vat_adjustment_period_idx").on(table.periodId)],
);

export const vatPeriodSnapshots = sqliteTable(
  "vat_period_snapshots",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id").notNull().references(() => vatPeriods.id, { onDelete: "cascade" }),
    snapshotKind: text("snapshot_kind", { enum: ["finalized", "filed_externally"] }).notNull(),
    snapshotJson: text("snapshot_json").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("vat_snapshot_period_idx").on(table.periodId, table.createdAt)],
);

export const vatPeriodAudit = sqliteTable(
  "vat_period_audit",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id").notNull().references(() => vatPeriods.id, { onDelete: "cascade" }),
    action: text("action", { enum: ["created", "prepared", "finalized", "reopened", "filed_externally", "adjustment_added"] }).notNull(),
    reasonOrReference: text("reason_or_reference"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("vat_period_audit_period_idx").on(table.periodId, table.createdAt)],
);

export const vatDataReview = sqliteTable(
  "vat_data_review",
  {
    id: text("id").primaryKey(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    sourceLineId: text("source_line_id").notNull(),
    taxDate: text("tax_date").notNull(),
    issueType: text("issue_type", { enum: ["ambiguous_zero_rate", "missing_emirate", "missing_classification"] }).notNull(),
    details: text("details").notNull(),
    status: text("status", { enum: ["open", "resolved"] }).notNull().default("open"),
    resolvedAt: text("resolved_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("vat_data_review_source_issue_idx").on(table.sourceType, table.sourceId, table.sourceLineId, table.issueType),
    unique().on(table.sourceType, table.sourceId, table.sourceLineId, table.issueType), // inline UNIQUE in CREATE TABLE (duplicates vat_data_review_source_issue_idx)
    index("vat_data_review_date_idx").on(table.taxDate, table.status),
    index("vat_data_review_source_idx").on(table.sourceType, table.sourceId),
  ],
);

export const businessEInvoiceSettings = sqliteTable("business_einvoice_settings", {
  id: text("id").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  /** Optional override of the endpoint derived from the TRN (tax-group edge cases). */
  endpointIdentifier: text("endpoint_identifier"),
  /** The 10-digit TIN of a business that is not VAT registered (IBT-032 and its electronic address); typed, never derived (v88). */
  sellerTin: text("seller_tin"),
  aspProviderKey: text("asp_provider_key"),
  aspEnvironment: text("asp_environment", {
    enum: ["disabled", "mock", "sandbox", "production"],
  }).notNull().default("disabled"),
  specificationVersion: text("specification_version").notNull().default("1.0.4"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  /** Provider credentials sealed with core/security/secret-box. */
  aspCredentials: text("asp_credentials"),
  legalRegistrationType: text("legal_registration_type"),
  legalRegistrationAuthority: text("legal_registration_authority"),
  defaultPaymentMeansCode: text("default_payment_means_code"),
  defaultPaymentBankAccountId: text("default_payment_bank_account_id").references(() => bankAccounts.id),
  submissionMode: text("submission_mode", { enum: ["manual", "auto_on_post"] }).notNull().default("manual"),
  /** Non-secret provider options as JSON (the mock scenario in Phase 1). */
  aspConfigJson: text("asp_config_json"),
  /** Documents dated before it need no e-invoice; earlier posted ones from it on are listed, never sent by themselves. */
  startDate: text("start_date"),
});

/** Values discarded by data migrations (kept for audit and the before/after report). */
export const dataMigrationLog = sqliteTable(
  "data_migration_log",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    migrationVersion: integer("migration_version").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    field: text("field").notNull(),
    keptValue: text("kept_value"),
    droppedValue: text("dropped_value"),
    note: text("note"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [index("data_migration_log_entity_idx").on(table.entityType, table.entityId)],
);

export const eInvoiceDocuments = sqliteTable(
  "einvoice_documents",
  {
    id: text("id").primaryKey(),
    sourceType: text("source_type", { enum: ["sales_invoice", "sales_credit_note"] }).notNull(),
    sourceId: text("source_id").notNull(),
    documentType: text("document_type", { enum: ["invoice", "credit_note"] }).notNull(),
    uuid: text("uuid").notNull(),
    specificationVersion: text("specification_version").notNull(),
    status: text("status", {
      enum: ["NotApplicable", "NeedsData", "Ready", "Queued", "Submitting", "Submitted", "Accepted", "Rejected", "Failed", "Held"],
    }).notNull().default("NotApplicable"),
    notApplicableReason: text("not_applicable_reason"),
    /** Why there is no e-invoice (domain/status.ts); `unsupported` documents still need one (v88). */
    notApplicableCode: text("not_applicable_code", { enum: ["consumer", "individual", "before_start", "voided", "off", "excluded", "unsupported"] }),
    environment: text("environment", { enum: ["disabled", "mock", "sandbox", "production"] }).notNull().default("disabled"),
    canonicalJson: text("canonical_json"),
    xmlPayload: text("xml_payload"),
    payloadHash: text("payload_hash"),
    validationJson: text("validation_json"),
    providerKey: text("provider_key"),
    providerEnvironment: text("provider_environment"),
    providerDocumentId: text("provider_document_id"),
    exchangeStatus: text("exchange_status"),
    reportingStatus: text("reporting_status"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: text("next_attempt_at"),
    leaseUntil: text("lease_until"),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    validatedAt: text("validated_at"),
    submittedAt: text("submitted_at"),
    acceptedAt: text("accepted_at"),
    rejectedAt: text("rejected_at"),
    /** Reporting deadline (domain/deadline.ts): 14 calendar days for a VAT registrant's 380/381, else 14 business days (v79). */
    reportDueDate: text("report_due_date"),
    /** Where a rejection happened; only `provider` (before transmission) leaves the source editable. */
    rejectionStage: text("rejection_stage", { enum: ["provider", "exchange", "reporting"] }),
  },
  (table) => [
    uniqueIndex("einvoice_document_source_idx").on(table.sourceType, table.sourceId),
    uniqueIndex("einvoice_document_uuid_idx").on(table.uuid),
    index("einvoice_document_status_idx").on(table.status, table.updatedAt),
    index("einvoice_document_due_idx").on(table.status, table.nextAttemptAt).where(sql`${table.status} IN ('Queued', 'Failed')`),
    index("einvoice_document_report_due_idx").on(table.reportDueDate).where(sql`${table.status} NOT IN ('NotApplicable', 'Accepted')`),
  ],
);

/** Documents received by the mock provider (Phase 1), so a resend gets the original outcome. */
export const eInvoiceMockTransmissions = sqliteTable(
  "einvoice_mock_transmissions",
  {
    id: text("id").primaryKey(),
    idempotencyKey: text("idempotency_key").notNull(),
    documentUuid: text("document_uuid").notNull(),
    documentNumber: text("document_number").notNull(),
    payloadHash: text("payload_hash").notNull(),
    scenario: text("scenario").notNull(),
    providerDocumentId: text("provider_document_id").notNull(),
    statusChecks: integer("status_checks").notNull().default(0),
    receivedAt: text("received_at").notNull(),
  },
  (table) => [
    uniqueIndex("einvoice_mock_transmission_key_idx").on(table.idempotencyKey),
    index("einvoice_mock_transmission_document_idx").on(table.providerDocumentId),
  ],
);

/** Durable per-business job queue processed by the background runner. */
export const backgroundJobs = sqliteTable(
  "background_jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    payloadJson: text("payload_json").notNull().default("{}"),
    dedupeKey: text("dedupe_key"),
    status: text("status", { enum: ["pending", "running", "done", "failed", "dead"] }).notNull().default("pending"),
    runAt: text("run_at").notNull(),
    leaseOwner: text("lease_owner"),
    leaseUntil: text("lease_until"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(8),
    lastError: text("last_error"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (table) => [
    uniqueIndex("background_job_dedupe_idx").on(table.kind, table.dedupeKey).where(sql`${table.dedupeKey} IS NOT NULL AND ${table.status} IN ('pending', 'running', 'failed')`),
    index("background_job_due_idx").on(table.status, table.runAt),
  ],
);

export const eInvoiceSubmissions = sqliteTable(
  "einvoice_submissions",
  {
    id: text("id").primaryKey(),
    documentId: text("document_id").notNull().references(() => eInvoiceDocuments.id, { onDelete: "cascade" }),
    providerKey: text("provider_key").notNull(),
    providerEnvironment: text("provider_environment").notNull(),
    attemptNumber: integer("attempt_number").notNull(),
    status: text("status", { enum: ["Submitted", "Accepted", "Rejected", "Failed"] }).notNull(),
    providerRequestId: text("provider_request_id"),
    exchangeStatus: text("exchange_status"),
    reportingStatus: text("reporting_status"),
    responseCode: text("response_code"),
    responsePayload: text("response_payload"),
    errorMessage: text("error_message"),
    submittedAt: text("submitted_at").notNull(),
    respondedAt: text("responded_at"),
    createdAt: text("created_at").notNull(),
    idempotencyKey: text("idempotency_key"),
    payloadHash: text("payload_hash"),
  },
  (table) => [
    uniqueIndex("einvoice_submission_attempt_idx").on(table.documentId, table.attemptNumber),
    index("einvoice_submission_document_idx").on(table.documentId, table.createdAt),
  ],
);

export const inboundEInvoiceDocuments = sqliteTable(
  "inbound_einvoice_documents",
  {
    id: text("id").primaryKey(),
    providerKey: text("provider_key").notNull(),
    environment: text("environment").notNull(),
    providerDocumentId: text("provider_document_id"),
    documentType: text("document_type", { enum: ["invoice", "credit_note"] }).notNull(),
    specificationVersion: text("specification_version").notNull(),
    documentUuid: text("document_uuid").notNull(),
    sellerEndpointId: text("seller_endpoint_id"),
    sellerEndpointScheme: text("seller_endpoint_scheme"),
    sellerTrn: text("seller_trn"),
    sellerLegalRegistrationIdentifier: text("seller_legal_registration_identifier"),
    sellerLegalName: text("seller_legal_name").notNull(),
    buyerEndpointId: text("buyer_endpoint_id"),
    buyerEndpointScheme: text("buyer_endpoint_scheme"),
    buyerTrn: text("buyer_trn"),
    buyerLegalRegistrationIdentifier: text("buyer_legal_registration_identifier"),
    buyerLegalName: text("buyer_legal_name"),
    documentNumber: text("document_number").notNull(),
    issueDate: text("issue_date").notNull(),
    taxDate: text("tax_date"),
    dueDate: text("due_date"),
    currencyCode: text("currency_code").notNull(),
    sourceInvoiceReference: text("source_invoice_reference"),
    status: text("status", {
      enum: [
        "Received", "ValidationFailed", "Validated", "NeedsSupplier", "NeedsReview",
        "ReadyForDraft", "DraftCreated", "Processed", "Rejected", "Archived",
      ],
    }).notNull().default("Received"),
    networkStatus: text("network_status"),
    rawXml: text("raw_xml").notNull(),
    rawHash: text("raw_hash").notNull(),
    canonicalJson: text("canonical_json").notNull(),
    validationResultJson: text("validation_result_json"),
    subtotalMinor: integer("subtotal_minor").notNull(),
    allowanceTotalMinor: integer("allowance_total_minor").notNull().default(0),
    chargeTotalMinor: integer("charge_total_minor").notNull().default(0),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    amountDueMinor: integer("amount_due_minor").notNull(),
    buyerIdentityVerified: integer("buyer_identity_verified", { mode: "boolean" }).notNull().default(false),
    supplierId: text("supplier_id").references(() => suppliers.id),
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    goodsReceiptId: text("goods_receipt_id").references(() => goodsReceipts.id),
    purchaseInvoiceId: text("purchase_invoice_id").references(() => purchaseInvoices.id, { onDelete: "set null" }),
    duplicateOfId: text("duplicate_of_id"),
    duplicateKind: text("duplicate_kind", { enum: ["hard", "likely"] }),
    lastError: text("last_error"),
    rejectionReason: text("rejection_reason"),
    receivedAt: text("received_at").notNull(),
    validatedAt: text("validated_at"),
    reviewedBy: text("reviewed_by"),
    reviewedAt: text("reviewed_at"),
    archivedAt: text("archived_at"),
  },
  (table) => [
    uniqueIndex("inbound_einvoice_provider_document_idx").on(table.providerKey, table.environment, table.providerDocumentId).where(sql`${table.providerDocumentId} IS NOT NULL`),
    uniqueIndex("inbound_einvoice_uuid_seller_idx").on(
      table.documentUuid,
      sql`COALESCE(${table.sellerEndpointScheme}, '')`,
      sql`COALESCE(${table.sellerEndpointId}, '')`,
      sql`COALESCE(${table.sellerTrn}, '')`,
      sql`COALESCE(${table.sellerLegalRegistrationIdentifier}, '')`,
    ),
    uniqueIndex("inbound_einvoice_raw_hash_idx").on(table.rawHash),
    index("inbound_einvoice_status_received_idx").on(table.status, table.receivedAt),
    index("inbound_einvoice_supplier_number_idx").on(table.supplierId, table.documentNumber),
    index("inbound_einvoice_purchase_order_idx").on(table.purchaseOrderId),
    index("inbound_einvoice_goods_receipt_idx").on(table.goodsReceiptId),
    index("inbound_einvoice_purchase_invoice_idx").on(table.purchaseInvoiceId),
  ],
);

export const inboundEInvoiceLines = sqliteTable(
  "inbound_einvoice_lines",
  {
    id: text("id").primaryKey(),
    inboundDocumentId: text("inbound_document_id").notNull().references(() => inboundEInvoiceDocuments.id, { onDelete: "cascade" }),
    sourceLineId: text("source_line_id").notNull(),
    orderLineReference: text("order_line_reference"),
    supplierItemIdentifier: text("supplier_item_identifier"),
    erpItemIdentifier: text("erp_item_identifier"),
    description: text("description").notNull(),
    itemName: text("item_name"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitCode: text("unit_code").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    netAmountMinor: integer("net_amount_minor").notNull(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    taxCategory: text("tax_category").notNull(),
    taxRateBasisPoints: integer("tax_rate_basis_points").notNull(),
    matchStatus: text("match_status", { enum: ["Matched", "Possible Match", "Unmatched"] }).notNull().default("Unmatched"),
    purchaseOrderLineId: text("purchase_order_line_id").references(() => purchaseOrderLines.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    expenseAccountId: text("expense_account_id").references(() => accounts.id),
    taxCodeId: text("tax_code_id").references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    position: integer("position").notNull(),
  },
  (table) => [
    uniqueIndex("inbound_einvoice_line_position_idx").on(table.inboundDocumentId, table.position),
    index("inbound_einvoice_line_order_idx").on(table.purchaseOrderLineId),
    index("inbound_einvoice_line_item_idx").on(table.itemId),
  ],
);

export const supplierEInvoiceIdentities = sqliteTable(
  "supplier_einvoice_identities",
  {
    id: text("id").primaryKey(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id, { onDelete: "cascade" }),
    identityType: text("identity_type", { enum: ["endpoint", "trn", "legal_registration"] }).notNull(),
    identifier: text("identifier").notNull(),
    scheme: text("scheme").notNull().default(""),
    confirmedBy: text("confirmed_by").notNull(),
    confirmedAt: text("confirmed_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("supplier_einvoice_identity_value_idx").on(table.identityType, table.scheme, table.identifier),
    index("supplier_einvoice_identity_supplier_idx").on(table.supplierId),
  ],
);

export const supplierItemMappings = sqliteTable(
  "supplier_item_mappings",
  {
    id: text("id").primaryKey(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id, { onDelete: "cascade" }),
    supplierItemIdentifier: text("supplier_item_identifier").notNull(),
    itemId: text("item_id").notNull().references(() => inventoryItems.id),
    unitCode: text("unit_code"),
    confirmedBy: text("confirmed_by").notNull(),
    confirmedAt: text("confirmed_at").notNull(),
  },
  (table) => [
    uniqueIndex("supplier_item_mapping_value_idx").on(table.supplierId, table.supplierItemIdentifier),
    index("supplier_item_mapping_item_idx").on(table.itemId),
  ],
);

export const inboundEInvoiceEvents = sqliteTable(
  "inbound_einvoice_events",
  {
    id: text("id").primaryKey(),
    inboundDocumentId: text("inbound_document_id").notNull().references(() => inboundEInvoiceDocuments.id, { onDelete: "cascade" }),
    providerKey: text("provider_key").notNull(),
    eventType: text("event_type").notNull(),
    status: text("status").notNull(),
    providerEventId: text("provider_event_id"),
    rawResponse: text("raw_response"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("inbound_einvoice_provider_event_idx").on(table.providerKey, table.providerEventId).where(sql`${table.providerEventId} IS NOT NULL`),
    index("inbound_einvoice_event_document_idx").on(table.inboundDocumentId, table.createdAt),
  ],
);

export const documentTemplates = sqliteTable(
  "document_templates",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** The locked built-in "Standard" template (id "standard"); cloned, never edited. */
    isBuiltin: integer("is_builtin", { mode: "boolean" }).notNull().default(false),
    /** JSON array of document types the template is offered for; [] = all documents. */
    documentTypes: text("document_types").notNull().default("[]"),
    /** Who created it: they and administrators may change it (null: administrators only). */
    createdBy: text("created_by"),
    settingsJson: text("settings_json"),
    customHtml: text("custom_html"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("document_template_name_idx").on(table.name),
    check("document_templates_is_builtin_check", sql`${table.isBuiltin} IN (0, 1)`),
  ],
);

/** Default template per document type; "*" is the default for all documents (v67). */
export const documentTemplateDefaults = sqliteTable(
  "document_template_defaults",
  {
    documentType: text("document_type").primaryKey(),
    templateId: text("template_id").notNull().references(() => documentTemplates.id, { onDelete: "cascade" }),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("document_template_default_template_idx").on(table.templateId)],
);

/** The template a document prints with, recorded when it is created (v67). */
export const documentTemplateChoices = sqliteTable(
  "document_template_choices",
  {
    documentType: text("document_type").notNull(),
    documentId: text("document_id").notNull(),
    templateId: text("template_id").notNull().references(() => documentTemplates.id, { onDelete: "cascade" }),
    updatedAt: text("updated_at").notNull(),
    /** v78: the document's own PDF field choices (field-overrides.ts); null = as the template. */
    overridesJson: text("overrides_json"),
  },
  (table) => [
    primaryKey({ columns: [table.documentType, table.documentId] }),
    index("document_template_choice_template_idx").on(table.templateId),
  ],
);

export const customFieldEntityTypes = [
  "customer",
  "supplier",
  "sales_invoice",
  "sales_quote",
  "sales_order",
  "purchase_quote",
  "purchase_order",
  "purchase_invoice",
  "sales_credit_note",
  "debit_note",
  "sales_invoice_line",
  "sales_quote_line",
  "sales_order_line",
  "purchase_quote_line",
  "purchase_order_line",
  "purchase_invoice_line",
  "sales_credit_note_line",
  "debit_note_line",
  "sales_proforma",
  "purchase_proforma",
  "sales_proforma_line",
  "purchase_proforma_line",
] as const;
export const customFieldFieldTypes = ["text", "number", "date", "select", "checkbox"] as const;
export const customFieldDefinitions = sqliteTable(
  "custom_field_definitions",
  {
    id: text("id").primaryKey(),
    entityType: text("entity_type", { enum: customFieldEntityTypes }).notNull(),
    name: text("name").notNull(),
    fieldType: text("field_type", { enum: customFieldFieldTypes }).notNull(),
    selectOptions: text("select_options").notNull().default("[]"),
    position: integer("position").notNull().default(0),
    isRequired: integer("is_required", { mode: "boolean" }).notNull().default(false),
    showInList: integer("show_in_list", { mode: "boolean" }).notNull().default(false),
    showOnPdf: integer("show_on_pdf", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("custom_field_definitions_entity").on(table.entityType, table.position),
  ],
);

export const customFieldValues = sqliteTable(
  "custom_field_values",
  {
    id: text("id").primaryKey(),
    definitionId: text("definition_id")
      .notNull()
      .references(() => customFieldDefinitions.id, { onDelete: "cascade" }),
    entityId: text("entity_id").notNull(),
    value: text("value").notNull().default(""),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("custom_field_values_definition_entity").on(table.definitionId, table.entityId),
  ],
);

export const sentEmailStatuses = ["queued", "sent", "delivered", "failed"] as const;
export type SentEmailStatus = (typeof sentEmailStatuses)[number];
export const sentEmailRelatedEntityTypes = [
  "sales_invoice",
  "sales_receipt",
  "sales_credit_note",
  "purchase_order",
  "purchase_invoice",
  "statement",
  "sales_quote",
  "sales_order",
  "purchase_quote",
  "sales_proforma",
  "purchase_proforma",
  "customer_statement",
  "supplier_statement",
] as const;
export type SentEmailRelatedEntityType = (typeof sentEmailRelatedEntityTypes)[number];

/**
 * Audit log of outgoing business emails. Each row records a "send" attempt:
 * the rendered body, attachment metadata (PDF filename + byte size), the
 * delivery status, and the optional related entity (e.g. which invoice the
 * email was about). The body is stored verbatim so the user can preview the
 * exact message the recipient received without having to reconstruct it.
 *
 * The `status` field is `queued` while the driver is mid-send, `sent` on
 * successful hand-off, `delivered` on confirmation (e.g. SMTP accept), or
 * `failed` with an `error_message` if the driver threw. The `logDriver`
 * records `sent` immediately because there is no transport in the demo
 * environment — production deployments wire a real SMTP driver in here.
 */
export const sentEmails = sqliteTable(
  "sent_emails",
  {
    id: text("id").primaryKey(),
    messageId: text("message_id").notNull(),
    fromAddress: text("from_address").notNull(),
    toAddresses: text("to_addresses").notNull(),
    ccAddresses: text("cc_addresses").notNull().default(""),
    subject: text("subject").notNull(),
    bodyHtml: text("body_html").notNull(),
    bodyText: text("body_text").notNull().default(""),
    status: text("status", { enum: sentEmailStatuses }).notNull().default("queued"),
    relatedEntityType: text("related_entity_type", { enum: sentEmailRelatedEntityTypes }),
    relatedEntityId: text("related_entity_id"),
    relatedDocumentNumber: text("related_document_number"),
    attachmentFilename: text("attachment_filename"),
    attachmentSizeBytes: integer("attachment_size_bytes"),
    sentAt: text("sent_at"),
    errorMessage: text("error_message"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    bccAddresses: text("bcc_addresses").notNull().default(""),
  },
  (table) => [
    index("sent_emails_created_idx").on(table.createdAt),
    index("sent_emails_related_idx").on(table.relatedEntityType, table.relatedEntityId),
  ],
);

export const emailSettings = sqliteTable("email_settings", {
  id: text("id").primaryKey(),
  senderName: text("sender_name"),
  senderEmail: text("sender_email"),
  replyToEmail: text("reply_to_email"),
  smtpHost: text("smtp_host"),
  smtpPort: integer("smtp_port"),
  smtpSecure: integer("smtp_secure", { mode: "boolean" }).notNull().default(false),
  smtpUser: text("smtp_user"),
  smtpPass: text("smtp_pass"),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(false),
  lastTestedAt: text("last_tested_at"),
  lastTestStatus: text("last_test_status"),
  lastTestError: text("last_test_error"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  signatureHtml: text("signature_html"),
  emailStyle: text("email_style", { enum: ["plain", "branded"] }).notNull().default("plain"),
});

/** A member's personal email signature in this business; used instead of the business signature when set. */
export const userEmailSignatures = sqliteTable("user_email_signatures", {
  userId: text("user_id").primaryKey(),
  signatureHtml: text("signature_html").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export type EmailSettingsRow = typeof emailSettings.$inferSelect;
export type InsertEmailSettings = typeof emailSettings.$inferInsert;

export const salesQuotes = sqliteTable(
  "sales_quotes",
  {
    id: text("id").primaryKey(),
    quoteNumber: text("quote_number").notNull(),
    baseQuoteNumber: text("base_quote_number"),
    rootQuoteId: text("root_quote_id"),
    revisionNumber: integer("revision_number").notNull().default(0),
    isLatestRevision: integer("is_latest_revision", { mode: "boolean" }).notNull().default(true),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    projectId: text("project_id").references(() => projects.id),
    quoteDate: text("quote_date").notNull(),
    expiryDate: text("expiry_date").notNull(),
    reference: text("reference"),
    /** One-line subject printed under the customer details. */
    subject: text("subject"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "sent", "accepted", "rejected", "superseded", "cancelled"] })
      .notNull()
      .default("draft"),
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentDiscountHeaderColumns(),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** Draft reference while the document is a draft; kept after it is issued. */
    draftNumber: text("draft_number"),
    /** Status the revision had when a newer revision superseded it (restored by "Make current"). */
    supersededFromStatus: text("superseded_from_status"),
    /** Revision that was current when this revision was created (restored when this draft is deleted). */
    previousRevisionId: text("previous_revision_id"),
    ...documentSectionColumns(),
  },
  (table) => [
    uniqueIndex("sales_quotes_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    uniqueIndex("sales_quote_number_idx").on(table.quoteNumber),
    index("sales_quote_customer_idx").on(table.customerId),
    index("sales_quote_project_idx").on(table.projectId),
    index("sales_quotes_root_idx").on(table.rootQuoteId),
    index("sales_quotes_base_number_idx").on(table.baseQuoteNumber),
    index("sales_quote_status_date_idx").on(table.documentStatus, table.quoteDate),
  ],
);

export const salesQuoteLines = sqliteTable(
  "sales_quote_lines",
  {
    id: text("id").primaryKey(),
    quoteId: text("quote_id")
      .notNull()
      .references(() => salesQuotes.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    /** The description with its lists and bold text, as JSON (document-sections/rich-text.ts); null when it has none. */
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    taxCodeId: text("tax_code_id")
      .notNull()
      .references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("sales_quote_lines_quote_idx").on(table.quoteId),
  ],
);

export const salesOrders = sqliteTable(
  "sales_orders",
  {
    id: text("id").primaryKey(),
    orderNumber: text("order_number").notNull(),
    baseOrderNumber: text("base_order_number"),
    rootOrderId: text("root_order_id"),
    revisionNumber: integer("revision_number").notNull().default(0),
    isLatestRevision: integer("is_latest_revision", { mode: "boolean" }).notNull().default(true),
    customerId: text("customer_id")
      .notNull()
      .references(() => customers.id),
    salesQuoteId: text("sales_quote_id").references(() => salesQuotes.id),
    projectId: text("project_id").references(() => projects.id),
    orderDate: text("order_date").notNull(),
    deliveryDate: text("delivery_date").notNull(),
    reference: text("reference"),
    /** One-line subject printed under the customer details. */
    subject: text("subject"),
    documentStatus: text("document_status", { enum: ["draft", "active", "completed", "cancelled", "superseded"] })
      .notNull()
      .default("draft"),
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** Draft reference while the document is a draft; kept after it is issued. */
    draftNumber: text("draft_number"),
    /** Status the revision had when a newer revision superseded it (restored by "Make current"). */
    supersededFromStatus: text("superseded_from_status"),
    /** Revision that was current when this revision was created (restored when this draft is deleted). */
    previousRevisionId: text("previous_revision_id"),
    /** Completed because its invoices cover it in full (reopens if they no longer do); 0 when closed by hand. */
    completedByInvoicing: integer("completed_by_invoicing", { mode: "boolean" }).notNull().default(false),
    /** Ids of the invoices, pro formas and deliveries it took over from its quote; they go back there when it is cancelled. */
    takenFromQuoteJson: text("taken_from_quote_json"),
  },
  (table) => [
    uniqueIndex("sales_orders_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    uniqueIndex("sales_order_number_idx").on(table.orderNumber),
    index("sales_order_customer_idx").on(table.customerId),
    index("sales_order_project_idx").on(table.projectId),
    index("sales_order_status_date_idx").on(table.documentStatus, table.orderDate),
  ],
);

export const salesOrderLines = sqliteTable(
  "sales_order_lines",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id")
      .notNull()
      .references(() => salesOrders.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    taxCodeId: text("tax_code_id")
      .notNull()
      .references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("sales_order_lines_order_idx").on(table.orderId),
  ],
);

export const debitNotes = sqliteTable(
  "debit_notes",
  {
    id: text("id").primaryKey(),
    debitNoteNumber: text("debit_note_number").notNull(),
    supplierId: text("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    purchaseInvoiceId: text("purchase_invoice_id").references(() => purchaseInvoices.id),
    projectId: text("project_id").references(() => projects.id),
    debitNoteDate: text("debit_note_date").notNull(),
    taxDate: text("tax_date").notNull(),
    reference: text("reference"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] })
      .notNull()
      .default("draft"),
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
    /** VAT rounding method the document was calculated with (1 per line, 2 per category). */
    calculationVersion: integer("calculation_version").notNull().default(2),
  
    /** Draft reference held before posting (D1). */
    draftNumber: text("draft_number"),
  },
  (table) => [
    uniqueIndex("debit_notes_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    uniqueIndex("debit_note_number_idx").on(table.debitNoteNumber),
    index("debit_note_supplier_idx").on(table.supplierId),
    index("debit_note_invoice_idx").on(table.purchaseInvoiceId),
    index("debit_note_project_idx").on(table.projectId),
    index("debit_note_status_date_idx").on(table.documentStatus, table.debitNoteDate),
  ],
);

export const debitNoteAllocations = sqliteTable(
  "debit_note_allocations",
  {
    id: text("id").primaryKey(),
    debitNoteId: text("debit_note_id").notNull().references(() => debitNotes.id, { onDelete: "cascade" }),
    purchaseInvoiceId: text("purchase_invoice_id").notNull().references(() => purchaseInvoices.id),
    amountMinor: integer("amount_minor").notNull(),
    baseCarryingAmountReleased: integer("base_carrying_amount_released").notNull(),
    settlementBaseAmount: integer("settlement_base_amount").notNull(),
    realizedFxAmount: integer("realized_fx_amount").notNull().default(0),
  },
  (table) => [
    uniqueIndex("debit_note_invoice_allocation_idx").on(table.debitNoteId, table.purchaseInvoiceId),
    index("debit_note_allocation_invoice_idx").on(table.purchaseInvoiceId),
    check("debit_note_allocation_positive", sql`${table.amountMinor} > 0`),
  ],
);

function refundColumns() {
  return {
    id: text("id").primaryKey(),
    refundNumber: text("refund_number").notNull(),
    date: text("date").notNull(),
    bankAccountId: text("bank_account_id").notNull().references(() => accounts.id),
    amountMinor: integer("amount_minor").notNull(),
    currencyCode: text("currency_code").notNull().references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseAmountMinor: integer("base_amount_minor").notNull(),
    releasedCarryingAmountMinor: integer("released_carrying_amount_minor").notNull(),
    realizedFxAmountMinor: integer("realized_fx_amount_minor").notNull().default(0),
    reference: text("reference"),
    description: text("description"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "posted", "void"] }).notNull().default("posted"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  };
}

function refundLineColumns() {
  return {
    id: text("id").primaryKey(),
    amountMinor: integer("amount_minor").notNull(),
    releasedCarryingAmountMinor: integer("released_carrying_amount_minor").notNull(),
    realizedFxAmountMinor: integer("realized_fx_amount_minor").notNull().default(0),
    position: integer("position").notNull(),
  };
}

/**
 * Customer credit paid back out of a bank account. The credit comes from
 * credit notes and from the unallocated part of receipts: one line for each.
 */
export const customerRefunds = sqliteTable(
  "customer_refunds",
  {
    ...refundColumns(),
    customerId: text("customer_id").notNull().references(() => customers.id),
  },
  (table) => [
    uniqueIndex("customer_refund_number_idx").on(table.refundNumber),
    index("customer_refund_customer_idx").on(table.customerId),
    index("customer_refund_status_date_idx").on(table.documentStatus, table.date),
  ],
);

export const customerRefundLines = sqliteTable(
  "customer_refund_lines",
  {
    ...refundLineColumns(),
    refundId: text("refund_id").notNull().references(() => customerRefunds.id, { onDelete: "cascade" }),
    creditNoteId: text("credit_note_id").references(() => salesCreditNotes.id),
    receiptId: text("receipt_id").references(() => receipts.id),
  },
  (table) => [
    uniqueIndex("customer_refund_line_note_idx").on(table.refundId, table.creditNoteId).where(sql`${table.creditNoteId} IS NOT NULL`),
    uniqueIndex("customer_refund_line_payment_idx").on(table.refundId, table.receiptId).where(sql`${table.receiptId} IS NOT NULL`),
    index("customer_refund_line_note_source_idx").on(table.creditNoteId).where(sql`${table.creditNoteId} IS NOT NULL`),
    index("customer_refund_line_payment_source_idx").on(table.receiptId).where(sql`${table.receiptId} IS NOT NULL`),
    check("customer_refund_line_one_source", sql`(${table.creditNoteId} IS NULL) <> (${table.receiptId} IS NULL)`),
  ],
);

/**
 * Supplier credit received back into a bank account. The credit comes from
 * debit notes and from the unallocated part of supplier payments.
 */
export const supplierRefunds = sqliteTable(
  "supplier_refunds",
  {
    ...refundColumns(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id),
  },
  (table) => [
    uniqueIndex("supplier_refund_number_idx").on(table.refundNumber),
    index("supplier_refund_supplier_idx").on(table.supplierId),
    index("supplier_refund_status_date_idx").on(table.documentStatus, table.date),
  ],
);

export const supplierRefundLines = sqliteTable(
  "supplier_refund_lines",
  {
    ...refundLineColumns(),
    refundId: text("refund_id").notNull().references(() => supplierRefunds.id, { onDelete: "cascade" }),
    debitNoteId: text("debit_note_id").references(() => debitNotes.id),
    supplierPaymentId: text("supplier_payment_id").references(() => supplierPayments.id),
  },
  (table) => [
    uniqueIndex("supplier_refund_line_note_idx").on(table.refundId, table.debitNoteId).where(sql`${table.debitNoteId} IS NOT NULL`),
    uniqueIndex("supplier_refund_line_payment_idx").on(table.refundId, table.supplierPaymentId).where(sql`${table.supplierPaymentId} IS NOT NULL`),
    index("supplier_refund_line_note_source_idx").on(table.debitNoteId).where(sql`${table.debitNoteId} IS NOT NULL`),
    index("supplier_refund_line_payment_source_idx").on(table.supplierPaymentId).where(sql`${table.supplierPaymentId} IS NOT NULL`),
    check("supplier_refund_line_one_source", sql`(${table.debitNoteId} IS NULL) <> (${table.supplierPaymentId} IS NULL)`),
  ],
);

/**
 * An allocation of party credit (a receipt, supplier payment, credit note or
 * debit note) that was removed from a document. The allocation row is deleted;
 * this keeps what it was. Any realized FX it had is undone by a journal dated
 * on the allocation date (source type `<kind>_allocation_removal`, this id).
 */
export const creditAllocationRemovals = sqliteTable(
  "credit_allocation_removals",
  {
    id: text("id").primaryKey(),
    side: text("side", { enum: ["customer", "supplier"] }).notNull(),
    sourceKind: text("source_kind", { enum: ["payment", "note"] }).notNull(),
    sourceId: text("source_id").notNull(),
    allocationId: text("allocation_id").notNull(),
    documentId: text("document_id").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    baseCarryingAmountReleased: integer("base_carrying_amount_released").notNull(),
    settlementBaseAmount: integer("settlement_base_amount").notNull(),
    realizedFxAmount: integer("realized_fx_amount").notNull().default(0),
    allocationDate: text("allocation_date").notNull(),
    removedBy: text("removed_by").notNull(),
    removedAt: text("removed_at").notNull(),
  },
  (table) => [
    index("credit_allocation_removal_source_idx").on(table.sourceKind, table.sourceId),
    index("credit_allocation_removal_document_idx").on(table.documentId),
  ],
);

export const debitNoteLines = sqliteTable(
  "debit_note_lines",
  {
    id: text("id").primaryKey(),
    debitNoteId: text("debit_note_id")
      .notNull()
      .references(() => debitNotes.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    expenseAccountId: text("expense_account_id")
      .notNull()
      .references(() => accounts.id),
    taxCodeId: text("tax_code_id")
      .notNull()
      .references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("debit_note_lines_note_idx").on(table.debitNoteId),
  ],
);


export const formDefaults = sqliteTable("form_defaults", {
  id: text("id").primaryKey(),
  formType: text("form_type").notNull(), // 'sales-invoice', 'purchase-order', etc.
  payloadJson: text("payload_json").notNull(), // JSON representation of the form default values
  updatedAt: text("updated_at").notNull(),
}, (table) => [uniqueIndex("form_defaults_form_type_idx").on(table.formType)]);

export const purchaseQuotes = sqliteTable(
  "purchase_quotes",
  {
    id: text("id").primaryKey(),
    quoteNumber: text("quote_number").notNull(),
    baseQuoteNumber: text("base_quote_number"),
    rootQuoteId: text("root_quote_id"),
    revisionNumber: integer("revision_number").notNull().default(0),
    isLatestRevision: integer("is_latest_revision", { mode: "boolean" }).notNull().default(true),
    supplierId: text("supplier_id")
      .notNull()
      .references(() => suppliers.id),
    projectId: text("project_id").references(() => projects.id),
    quoteDate: text("quote_date").notNull(),
    expiryDate: text("expiry_date").notNull(),
    reference: text("reference"),
    /** One-line subject printed under the supplier details. */
    subject: text("subject"),
    documentStatus: text("document_status", { enum: ["draft", "pending_approval", "sent", "accepted", "rejected", "superseded", "cancelled"] })
      .notNull()
      .default("draft"),
    amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
    ...documentSectionColumns(),
    ...documentDiscountHeaderColumns(),
    subtotalMinor: integer("subtotal_minor").notNull(),
    taxMinor: integer("tax_minor").notNull(),
    totalMinor: integer("total_minor").notNull(),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
    exchangeRateDate: text("exchange_rate_date").notNull(),
    exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
    baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
    baseTaxMinor: integer("base_tax_minor").notNull(),
    baseTotalMinor: integer("base_total_minor").notNull(),
    notes: text("notes"),
    terms: text("terms"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** Draft reference while the document is a draft; kept after it is issued. */
    draftNumber: text("draft_number"),
    /** Status the revision had when a newer revision superseded it (restored by "Make current"). */
    supersededFromStatus: text("superseded_from_status"),
    /** Revision that was current when this revision was created (restored when this draft is deleted). */
    previousRevisionId: text("previous_revision_id"),
  },
  (table) => [
    uniqueIndex("purchase_quotes_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    unique("purchase_quote_number_idx").on(table.quoteNumber),
    index("purchase_quote_supplier_idx").on(table.supplierId),
    index("purchase_quote_project_idx").on(table.projectId),
    index("purchase_quote_root_idx").on(table.rootQuoteId),
    index("purchase_quote_base_number_idx").on(table.baseQuoteNumber),
    index("purchase_quote_status_date_idx").on(table.documentStatus, table.quoteDate),
  ],
);

export const purchaseQuoteLines = sqliteTable(
  "purchase_quote_lines",
  {
    id: text("id").primaryKey(),
    quoteId: text("quote_id")
      .notNull()
      .references(() => purchaseQuotes.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    descriptionRich: text("description_rich"),
    quantityMicros: integer("quantity_micros").notNull(),
    unitPriceMinor: integer("unit_price_minor").notNull(),
    discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
    discountValue: text("discount_value").notNull().default("0"),
    taxCodeId: text("tax_code_id")
      .notNull()
      .references(() => taxCodes.id),
    projectId: text("project_id").references(() => projects.id),
    itemId: text("item_id").references(() => inventoryItems.id),
    netAmountMinor: integer("net_amount_minor").notNull(),
    ...documentDiscountLineColumns(),
    taxAmountMinor: integer("tax_amount_minor").notNull(),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    position: integer("position").notNull(),
  
    /** Unit of measure: the item's unit, else the default unit. */
    unitId: text("unit_id").references(() => unitsOfMeasure.id),
  },
  (table) => [
    index("purchase_quote_lines_quote_idx").on(table.quoteId),
  ],
);

export const bankRules = sqliteTable(
  "bank_rules",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    ruleOrder: integer("rule_order").notNull().default(0),
    direction: text("direction", { enum: ["money_in", "money_out", "both"] }).notNull().default("both"),
    matchField: text("match_field", { enum: ["description", "reference", "any"] }).notNull().default("any"),
    matchType: text("match_type", { enum: ["contains", "exact", "starts_with"] }).notNull().default("contains"),
    matchText: text("match_text").notNull(),
    bankAccountId: text("bank_account_id").references(() => bankAccounts.id, { onDelete: "cascade" }),
    targetAccountId: text("target_account_id").notNull().references(() => accounts.id),
    targetTaxCodeId: text("target_tax_code_id").references(() => taxCodes.id),
    autoDescription: text("auto_description"),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("bank_rules_order_idx").on(table.isActive, table.ruleOrder),
    index("bank_rules_account_idx").on(table.bankAccountId),
  ],
);

export const activityLogs = sqliteTable(
  "activity_logs",
  {
    id: text("id").primaryKey(),
    businessId: text("business_id").notNull(),
    userId: text("user_id").notNull(),
    userName: text("user_name").notNull(),
    userEmail: text("user_email").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    entityNumber: text("entity_number"),
    summary: text("summary").notNull(),
    detailsJson: text("details_json"),
    ipAddress: text("ip_address"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("activity_logs_user_idx").on(table.userId),
    index("activity_logs_entity_idx").on(table.entityType, table.entityId),
    index("activity_logs_action_idx").on(table.action),
    index("activity_logs_created_at_idx").on(table.createdAt),
  ],
);

/** Posted documents before each change (history-service.ts). Triggers refuse every change and deletion. */
export const documentHistory = sqliteTable(
  "document_history",
  {
    id: text("id").primaryKey(),
    documentType: text("document_type").notNull(),
    documentId: text("document_id").notNull(),
    documentNumber: text("document_number"),
    revision: integer("revision").notNull(),
    action: text("action", { enum: ["edited", "voided", "deleted"] }).notNull(),
    reason: text("reason"),
    userId: text("user_id").notNull(),
    userName: text("user_name").notNull(),
    createdAt: text("created_at").notNull(),
    /** Equal for versions with the same content. */
    contentHash: text("content_hash").notNull(),
    snapshotJson: text("snapshot_json").notNull(),
  },
  (table) => [
    uniqueIndex("document_history_version_idx").on(table.documentType, table.documentId, table.revision),
    index("document_history_created_idx").on(table.createdAt),
  ],
);

/** Times a closed period was opened: why, for whom and until when (financial-lock-service.ts). */
export const booksOpenings = sqliteTable(
  "books_openings",
  {
    id: text("id").primaryKey(),
    openFrom: text("open_from").notNull(),
    lockDate: text("lock_date").notNull(),
    reason: text("reason").notNull(),
    forUserId: text("for_user_id"),
    openedBy: text("opened_by").notNull(),
    openedByName: text("opened_by_name").notNull(),
    openedAt: text("opened_at").notNull(),
    closesAt: text("closes_at").notNull(),
    closedAt: text("closed_at"),
    closedByName: text("closed_by_name"),
  },
  (table) => [index("books_openings_closes_idx").on(table.closesAt)],
);

export const activityLogSettings = sqliteTable("activity_log_settings", {
  id: text("id").primaryKey(),
  businessId: text("business_id").notNull(),
  retentionEnabled: integer("retention_enabled", { mode: "boolean" }).notNull().default(false),
  retentionDays: integer("retention_days").notNull().default(90),
  lastCleanupAt: text("last_cleanup_at"),
  lastCleanupCount: integer("last_cleanup_count").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const departments = sqliteTable("departments", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const employees = sqliteTable(
  "employees",
  {
    id: text("id").primaryKey(),
    /** The Employee ID people see; unique, checked when saved. */
    code: text("code"),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    address: text("address"),
    designation: text("designation"),
    departmentId: text("department_id").references(() => departments.id),
    nationality: text("nationality"),
    joiningDate: text("joining_date"),
    leavingDate: text("leaving_date"),
    /** How the salary reaches the employee; "wps" ones go in the WPS file. */
    payMethod: text("pay_method", { enum: ["wps", "bank", "cash"] }).notNull().default("wps"),
    molPersonId: text("mol_person_id"),
    bankRoutingCode: text("bank_routing_code"),
    iban: text("iban"),
    /** Off for UAE and GCC nationals (pension law instead) and staff in a savings scheme. */
    gratuityEligible: integer("gratuity_eligible", { mode: "boolean" }).notNull().default(true),
    /** Days of annual leave a year. */
    annualLeaveDays: integer("annual_leave_days").notNull().default(30),
    dateOfBirth: text("date_of_birth"),
    notes: text("notes"),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("employee_name_idx").on(table.name),
    index("employee_department_idx").on(table.departmentId),
    index("employee_code_idx").on(table.code),
    check("employee_pay_method", sql`${table.payMethod} IN ('wps', 'bank', 'cash')`),
  ],
);

export const payslips = sqliteTable(
  "payslips",
  {
    id: text("id").primaryKey(),
    payslipNumber: text("payslip_number").notNull(),
    employeeId: text("employee_id")
      .notNull()
      .references(() => employees.id),
    date: text("date").notNull(),
    /** The month the salary is for: "2026-12". */
    period: text("period").notNull().default(""),
    grossAmountMinor: integer("gross_amount_minor").notNull(),
    deductionsMinor: integer("deductions_minor").notNull().default(0),
    netAmountMinor: integer("net_amount_minor").notNull(),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] })
      .notNull()
      .default("posted"),
    notes: text("notes"),
    /** What entries from before salary payments existed here had paid of it; 0 for every newer payslip. */
    settledMinor: integer("settled_minor").notNull().default(0),
    /** The monthly salary it was made for; empty when it holds no salary. */
    salaryMinor: integer("salary_minor"),
    /** What else its salary was made from: days of the month employed, and unpaid leave recorded, in millionths of a day. */
    paidDays: integer("paid_days"),
    leaveMicros: integer("leave_micros"),
    /** Final payslip: the last working day. */
    lastDay: text("last_day"),
    /** The employee's when it was posted, and again when it was edited. */
    joiningDate: text("joining_date"),
    journalEntryId: text("journal_entry_id").references(() => journalEntries.id),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    postedAt: text("posted_at"),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    unique("payslip_number_idx").on(table.payslipNumber),
    index("payslip_employee_idx").on(table.employeeId),
    index("payslip_date_idx").on(table.date),
    index("payslip_period_idx").on(table.period, table.documentStatus),
    index("payslip_journal_entry_idx").on(table.journalEntryId),
  ],
);

export const payslipItems = sqliteTable(
  "payslip_items",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    type: text("type", { enum: ["earnings", "deduction"] }).notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    description: text("description"),
    /** What the app itself uses the item for (PAYSLIP_ITEM_KINDS); null: an ordinary item. */
    kind: text("kind"),
    /** Changes from month to month: a column of its own in the pay run, variable pay in the WPS file. */
    isVariable: integer("is_variable", { mode: "boolean" }).notNull().default(false),
    isActive: integer("is_active", { mode: "boolean" }).notNull().default(true),
    position: integer("position").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** Overtime: an hour of it against the hour of the basic salary, 12500 for 1.25. */
    rateBasisPoints: integer("rate_basis_points"),
  },
  (table) => [
    index("payslip_items_type_idx").on(table.type, table.isActive),
  ],
);

/** What an employee is paid every month from a month on; the latest one that has started is valid. */
export const employeeSalaries = sqliteTable(
  "employee_salaries",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
    /** "2026-12" */
    fromPeriod: text("from_period").notNull(),
    reason: text("reason"),
    /** What payslips already posted fall short of it is paid with the next one. */
    payDifference: integer("pay_difference", { mode: "boolean" }).notNull().default(false),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** What payslips already posted paid above it comes off the next ones. */
    takeBack: integer("take_back", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [uniqueIndex("employee_salary_period_idx").on(table.employeeId, table.fromPeriod), check("employee_salary_pay_difference", sql`${table.payDifference} IN (0, 1)`), check("employee_salary_take_back", sql`${table.takeBack} IN (0, 1)`)],
);

export const employeeSalaryItems = sqliteTable(
  "employee_salary_items",
  {
    id: text("id").primaryKey(),
    salaryId: text("salary_id").notNull().references(() => employeeSalaries.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull().references(() => payslipItems.id),
    amountMinor: integer("amount_minor").notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    uniqueIndex("employee_salary_item_unique_idx").on(table.salaryId, table.itemId),
    index("employee_salary_item_item_idx").on(table.itemId),
    check("employee_salary_item_amount", sql`${table.amountMinor} >= 0`),
  ],
);

/** Typed for one month only: an amount of a payslip item, days of unpaid leave, or another deduction of an advance. */
export const payrollEntries = sqliteTable(
  "payroll_entries",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
    period: text("period").notNull(),
    itemId: text("item_id").references(() => payslipItems.id),
    advanceId: text("advance_id").references(() => employeeAdvances.id, { onDelete: "cascade" }),
    amountMinor: integer("amount_minor").notNull().default(0),
    quantityMicros: integer("quantity_micros"),
    note: text("note"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("payroll_entry_item_idx").on(table.period, table.employeeId, table.itemId).where(sql`${table.itemId} IS NOT NULL`),
    uniqueIndex("payroll_entry_advance_idx").on(table.period, table.employeeId, table.advanceId).where(sql`${table.advanceId} IS NOT NULL`),
    index("payroll_entry_employee_idx").on(table.employeeId),
    check("payroll_entry_amount", sql`${table.amountMinor} >= 0`),
    check("payroll_entry_target", sql`(${table.itemId} IS NULL) <> (${table.advanceId} IS NULL)`),
  ],
);

/** Days away. A row of type "balance" says how many days of annual leave were left on its date. */
export const employeeLeave = sqliteTable(
  "employee_leave",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    fromDate: text("from_date").notNull(),
    toDate: text("to_date").notNull(),
    daysMicros: integer("days_micros").notNull(),
    notes: text("notes"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("employee_leave_employee_idx").on(table.employeeId, table.fromDate),
    index("employee_leave_type_date_idx").on(table.type, table.toDate),
    check("employee_leave_type", sql`${table.type} IN ('annual', 'sick', 'unpaid', 'maternity', 'parental', 'bereavement', 'study', 'other', 'balance')`),
  ],
);

/** Emirates ID, passport, visa, labour card…: the number and when it expires. */
export const employeeDocuments = sqliteTable(
  "employee_documents",
  {
    id: text("id").primaryKey(),
    employeeId: text("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
    /** EMPLOYEE_DOCUMENT_TYPES in payroll-input.ts. */
    type: text("type").notNull(),
    number: text("number"),
    expiryDate: text("expiry_date"),
    position: integer("position").notNull().default(0),
  },
  (table) => [index("employee_document_employee_idx").on(table.employeeId, table.expiryDate)],
);

export const payslipLines = sqliteTable(
  "payslip_lines",
  {
    id: text("id").primaryKey(),
    payslipId: text("payslip_id")
      .notNull()
      .references(() => payslips.id, { onDelete: "cascade" }),
    itemId: text("item_id").references(() => payslipItems.id),
    type: text("type", { enum: ["earnings", "deduction"] }).notNull(),
    description: text("description").notNull(),
    accountId: text("account_id")
      .notNull()
      .references(() => accounts.id),
    amountMinor: integer("amount_minor").notNull(),
    position: integer("position").notNull().default(0),
    /** Days of an unpaid leave line, in millionths. */
    quantityMicros: integer("quantity_micros"),
    /** The advance this deduction takes back. */
    advanceId: text("advance_id").references((): AnySQLiteColumn => employeeAdvances.id),
    /** The posted month this line corrects ("2026-12"); null for the payslip's own month. */
    correctsPeriod: text("corrects_period"),
  },
  (table) => [
    index("payslip_lines_corrects_idx").on(table.correctsPeriod).where(sql`corrects_period IS NOT NULL`),
    index("payslip_lines_payslip_idx").on(table.payslipId),
    index("payslip_lines_account_idx").on(table.accountId),
    index("payslip_lines_advance_idx").on(table.advanceId).where(sql`advance_id IS NOT NULL`),
  ],
);

/** Money given to an employee ahead of the salary, taken back from payslips (payslip_lines.advance_id) or repaid. */
export const employeeAdvances = sqliteTable(
  "employee_advances",
  {
    id: text("id").primaryKey(),
    advanceNumber: text("advance_number").notNull().unique(),
    employeeId: text("employee_id").notNull().references(() => employees.id),
    date: text("date").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    /** Taken from each month's salary; null: all of it from the next one. */
    monthlyDeductionMinor: integer("monthly_deduction_minor"),
    /** The first month it is deducted from: "2027-01". */
    deductFrom: text("deduct_from").notNull(),
    /** Paid from; null: given before the books started (an opening balance). */
    bankAccountId: text("bank_account_id").references(() => bankAccounts.id),
    /** The asset account it is owed on, kept so its deductions always clear the same one. */
    accountId: text("account_id").notNull().references(() => accounts.id),
    reference: text("reference"),
    notes: text("notes"),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    index("employee_advance_employee_idx").on(table.employeeId, table.documentStatus),
    index("employee_advance_status_date_idx").on(table.documentStatus, table.date),
    index("employee_advance_bank_idx").on(table.bankAccountId),
    check("employee_advance_amount", sql`${table.amountMinor} > 0`),
    check("employee_advance_monthly_deduction", sql`${table.monthlyDeductionMinor} IS NULL OR ${table.monthlyDeductionMinor} > 0`),
    check("employee_advance_status", sql`${table.documentStatus} IN ('draft', 'posted', 'void')`),
  ],
);

/** An advance (or part of it) the employee paid back in money instead of through a payslip. */
export const employeeAdvanceRepayments = sqliteTable(
  "employee_advance_repayments",
  {
    id: text("id").primaryKey(),
    advanceId: text("advance_id").notNull().references(() => employeeAdvances.id),
    date: text("date").notNull(),
    amountMinor: integer("amount_minor").notNull(),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    reference: text("reference"),
    documentStatus: text("document_status", { enum: ["posted", "void"] }).notNull().default("posted"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    voidedAt: text("voided_at"),
  },
  (table) => [
    index("employee_advance_repayment_advance_idx").on(table.advanceId),
    index("employee_advance_repayment_bank_idx").on(table.bankAccountId),
    check("employee_advance_repayment_amount", sql`${table.amountMinor} > 0`),
    check("employee_advance_repayment_status", sql`${table.documentStatus} IN ('posted', 'void')`),
  ],
);

/** One payment out of a bank or cash account for one or many payslips. */
export const salaryPayments = sqliteTable(
  "salary_payments",
  {
    id: text("id").primaryKey(),
    paymentNumber: text("payment_number").notNull().unique(),
    date: text("date").notNull(),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    totalMinor: integer("total_minor").notNull(),
    reference: text("reference"),
    notes: text("notes"),
    documentStatus: text("document_status", { enum: ["draft", "posted", "void"] }).notNull().default("draft"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    postedAt: text("posted_at"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    index("salary_payment_status_date_idx").on(table.documentStatus, table.date),
    index("salary_payment_bank_idx").on(table.bankAccountId),
    check("salary_payment_total", sql`${table.totalMinor} > 0`),
    check("salary_payment_status", sql`${table.documentStatus} IN ('draft', 'posted', 'void')`),
  ],
);

export const salaryPaymentLines = sqliteTable(
  "salary_payment_lines",
  {
    id: text("id").primaryKey(),
    paymentId: text("payment_id").notNull().references(() => salaryPayments.id, { onDelete: "cascade" }),
    payslipId: text("payslip_id").notNull().references(() => payslips.id),
    amountMinor: integer("amount_minor").notNull(),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    uniqueIndex("salary_payment_line_unique_idx").on(table.paymentId, table.payslipId),
    index("salary_payment_line_payslip_idx").on(table.payslipId),
    check("salary_payment_line_amount", sql`${table.amountMinor} > 0`),
  ],
);

export const gratuityAccruals = sqliteTable(
  "gratuity_accruals",
  {
    id: text("id").primaryKey(),
    period: text("period").notNull(),
    accrualDate: text("accrual_date").notNull(),
    status: text("status", { enum: ["posted", "reversed"] }).notNull(),
    totalAmountMinor: integer("total_amount_minor").notNull(),
    journalEntryId: text("journal_entry_id").references(() => journalEntries.id),
    reversalJournalEntryId: text("reversal_journal_entry_id").references(() => journalEntries.id),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    reversedBy: text("reversed_by"),
    reversedAt: text("reversed_at"),
  },
  (table) => [
    uniqueIndex("gratuity_accrual_posted_period_idx").on(table.period).where(sql`status = 'posted'`),
    index("gratuity_accrual_period_idx").on(table.period),
    check("gratuity_accrual_status", sql`${table.status} IN ('posted', 'reversed')`),
  ],
);

export const gratuityAccrualLines = sqliteTable(
  "gratuity_accrual_lines",
  {
    id: text("id").primaryKey(),
    accrualId: text("accrual_id")
      .notNull()
      .references(() => gratuityAccruals.id, { onDelete: "cascade" }),
    employeeId: text("employee_id")
      .notNull()
      .references(() => employees.id),
    liabilityMinor: integer("liability_minor").notNull(),
    openingProvisionMinor: integer("opening_provision_minor").notNull(),
    amountMinor: integer("amount_minor").notNull(),
  },
  (table) => [
    index("gratuity_accrual_lines_accrual_idx").on(table.accrualId),
    index("gratuity_accrual_lines_employee_idx").on(table.employeeId),
  ],
);

export const savedReports = sqliteTable(
  "saved_reports",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    reportType: text("report_type", {
      enum: ["profit_loss", "balance_sheet", "trial_balance", "general_ledger", "vat_transactions", "project_profitability", "cash_flow_statement", "sales_by_customer", "sales_by_item", "purchases_by_supplier"],
    }).notNull(),
    description: text("description"),
    configJson: text("config_json").notNull(),
    createdBy: text("created_by").notNull(),
    isShared: integer("is_shared", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    index("saved_reports_type_idx").on(table.reportType),
  ],
);

export const postDatedCheques = sqliteTable(
  "post_dated_cheques",
  {
    id: text("id").primaryKey(),
    pdcNumber: text("pdc_number").notNull(),
    chequeType: text("cheque_type", { enum: ["post_dated", "current"] }).notNull().default("post_dated"),
    direction: text("direction", { enum: ["receivable", "payable"] }).notNull(),
    chequeNumber: text("cheque_number").notNull(),
    chequeBankName: text("cheque_bank_name"),
    issueDate: text("issue_date").notNull(),
    maturityDate: text("maturity_date").notNull(),
    customerId: text("customer_id").references(() => customers.id),
    supplierId: text("supplier_id").references(() => suppliers.id),
    salesInvoiceId: text("sales_invoice_id").references(() => salesInvoices.id),
    purchaseInvoiceId: text("purchase_invoice_id").references(() => purchaseInvoices.id),
    bankAccountId: text("bank_account_id").notNull().references(() => bankAccounts.id),
    currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
    amountMinor: integer("amount_minor").notNull(),
    status: text("status", { enum: ["held", "deposited", "cleared", "bounced", "cancelled"] })
      .notNull()
      .default("held"),
    reference: text("reference"),
    notes: text("notes"),
    depositedAt: text("deposited_at"),
    clearedAt: text("cleared_at"),
    bouncedAt: text("bounced_at"),
    bounceReason: text("bounce_reason"),
    cancelledAt: text("cancelled_at"),
    /** The receipt (receivable) or supplier payment (payable) created when the cheque cleared. */
    receiptId: text("receipt_id").references(() => receipts.id),
    supplierPaymentId: text("supplier_payment_id").references(() => supplierPayments.id),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("pdc_number_idx").on(table.pdcNumber),
    unique().on(table.pdcNumber), // inline UNIQUE in CREATE TABLE (duplicates pdc_number_idx)
    index("pdc_status_maturity_idx").on(table.status, table.maturityDate),
    index("pdc_direction_idx").on(table.direction, table.status),
    index("pdc_customer_idx").on(table.customerId),
    index("pdc_supplier_idx").on(table.supplierId),
    index("pdc_receipt_idx").on(table.receiptId),
    index("pdc_supplier_payment_idx").on(table.supplierPaymentId),
  ],
);

export const approvalRules = sqliteTable(
  "approval_rules",
  {
    id: text("id").primaryKey(),
    entityType: text("entity_type").notNull(),
    module: text("module").notNull(),
    isEnabled: integer("is_enabled", { mode: "boolean" }).notNull().default(false),
    thresholdMinor: integer("threshold_minor").notNull().default(0),
    requireCheckerSeparation: integer("require_checker_separation", { mode: "boolean" }).notNull().default(true),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("approval_rules_entity_type_idx").on(table.entityType),
    unique().on(table.entityType), // inline UNIQUE in CREATE TABLE (duplicates approval_rules_entity_type_idx)
  ],
);

export const approvalRequests = sqliteTable(
  "approval_requests",
  {
    id: text("id").primaryKey(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    entityNumber: text("entity_number").notNull(),
    module: text("module").notNull(),
    amountMinor: integer("amount_minor").notNull().default(0),
    baseAmountMinor: integer("base_amount_minor").notNull().default(0),
    currencyCode: text("currency_code").notNull().default("AED"),
    status: text("status", { enum: ["pending", "approved", "rejected", "withdrawn"] })
      .notNull()
      .default("pending"),
    requestedBy: text("requested_by").notNull(),
    requestedByName: text("requested_by_name").notNull(),
    requestedAt: text("requested_at").notNull(),
    decidedBy: text("decided_by"),
    decidedByName: text("decided_by_name"),
    decidedAt: text("decided_at"),
    decisionNote: text("decision_note"),
    targetIntent: text("target_intent").notNull().default("post"),
  },
  (table) => [
    index("approval_requests_status_idx").on(table.status, table.requestedAt),
    index("approval_requests_entity_idx").on(table.entityType, table.entityId),
    index("approval_requests_requester_idx").on(table.requestedBy),
  ],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    recipientUserId: text("recipient_user_id").notNull(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    message: text("message").notNull(),
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    entityNumber: text("entity_number"),
    actionUrl: text("action_url"),
    actorUserId: text("actor_user_id"),
    actorName: text("actor_name"),
    isRead: integer("is_read", { mode: "boolean" }).notNull().default(false),
    readAt: text("read_at"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("notifications_recipient_idx").on(table.recipientUserId, table.isRead, table.createdAt),
  ],
);




export const fxRevaluations = sqliteTable(
  "fx_revaluations",
  {
    id: text("id").primaryKey(),
    revaluationNumber: text("revaluation_number").notNull(),
    date: text("date").notNull(),
    reversalDate: text("reversal_date").notNull(),
    ratesJson: text("rates_json").notNull(),
    netAdjustmentMinor: integer("net_adjustment_minor").notNull(),
    status: text("status", { enum: ["posted", "void"] }).notNull().default("posted"),
    notes: text("notes"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    voidedBy: text("voided_by"),
    voidedAt: text("voided_at"),
  },
  (table) => [
    uniqueIndex("fx_revaluation_number_idx").on(table.revaluationNumber),
    index("fx_revaluation_date_idx").on(table.date, table.status),
    uniqueIndex("fx_revaluation_active_date_idx").on(table.date).where(sql`${table.status} = 'posted'`),
    check("fx_revaluation_status", sql`${table.status} IN ('posted', 'void')`),
  ],
);

export const fxRevaluationLines = sqliteTable(
  "fx_revaluation_lines",
  {
    id: text("id").primaryKey(),
    revaluationId: text("revaluation_id").notNull().references(() => fxRevaluations.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["receivable", "customer_credit", "payable", "supplier_credit", "bank"] }).notNull(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    sourceNumber: text("source_number").notNull(),
    partyId: text("party_id"),
    partyName: text("party_name"),
    accountId: text("account_id").notNull().references(() => accounts.id),
    currencyCode: text("currency_code").notNull(),
    foreignOpenMinor: integer("foreign_open_minor").notNull(),
    carryingBaseMinor: integer("carrying_base_minor").notNull(),
    rateToBase: text("rate_to_base").notNull(),
    revaluedBaseMinor: integer("revalued_base_minor").notNull(),
    adjustmentMinor: integer("adjustment_minor").notNull(),
    position: integer("position").notNull(),
  },
  (table) => [
    index("fx_revaluation_line_run_idx").on(table.revaluationId),
    index("fx_revaluation_line_source_idx").on(table.sourceType, table.sourceId),
    check("fx_revaluation_line_kind", sql`${table.kind} IN ('receivable', 'customer_credit', 'payable', 'supplier_credit', 'bank')`),
  ],
);

/**
 * Pro forma invoices (v77): a document asking for money before the tax
 * invoice, e.g. a 40% advance on an order. Not a tax invoice and never posted:
 * it changes nothing in the accounts, and its links to an order, a quote and
 * the invoice it was copied to are for reference. Money paid against it is an
 * ordinary advance receipt (supplier payment) that names it.
 */
const proformaHeaderColumns = () => ({
  id: text("id").primaryKey(),
  proformaNumber: text("proforma_number").notNull(),
  /** Draft reference while the document is a draft; kept after it is issued. */
  draftNumber: text("draft_number"),
  projectId: text("project_id").references(() => projects.id),
  proformaDate: text("proforma_date").notNull(),
  /** Valid until (optional). */
  expiryDate: text("expiry_date"),
  reference: text("reference"),
  subject: text("subject"),
  documentStatus: text("document_status", { enum: ["draft", "sent", "invoiced", "cancelled"] }).notNull().default("draft"),
  /** What is asked for: the full value, a percentage of it, or an amount (with or without VAT). */
  requestMode: text("request_mode", { enum: ["full", "percentage", "amount"] }).notNull().default("full"),
  requestValue: text("request_value").notNull().default(""),
  requestIncludesVat: integer("request_includes_vat", { mode: "boolean" }).notNull().default(false),
  /** Print the full value above the amount asked for (else the amount asked for alone). */
  showFullValue: integer("show_full_value", { mode: "boolean" }).notNull().default(true),
  requestSubtotalMinor: integer("request_subtotal_minor").notNull().default(0),
  requestTaxMinor: integer("request_tax_minor").notNull().default(0),
  requestTotalMinor: integer("request_total_minor").notNull().default(0),
  amountsIncludeTax: integer("amounts_include_tax", { mode: "boolean" }).notNull().default(false),
  ...documentDiscountHeaderColumns(),
  subtotalMinor: integer("subtotal_minor").notNull(),
  taxMinor: integer("tax_minor").notNull(),
  totalMinor: integer("total_minor").notNull(),
  currencyCode: text("currency_code").notNull().default("AED").references(() => currencies.code),
  exchangeRateToBase: text("exchange_rate_to_base").notNull().default("1"),
  exchangeRateDate: text("exchange_rate_date").notNull(),
  exchangeRateSource: text("exchange_rate_source").notNull().default("Base"),
  baseSubtotalMinor: integer("base_subtotal_minor").notNull(),
  baseTaxMinor: integer("base_tax_minor").notNull(),
  baseTotalMinor: integer("base_total_minor").notNull(),
  notes: text("notes"),
  terms: text("terms"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  ...documentSectionColumns(),
});

const proformaLineColumns = () => ({
  id: text("id").primaryKey(),
  description: text("description").notNull(),
  descriptionRich: text("description_rich"),
  quantityMicros: integer("quantity_micros").notNull(),
  unitPriceMinor: integer("unit_price_minor").notNull(),
  discountType: text("discount_type", { enum: ["none", "percentage", "fixed"] }).notNull().default("none"),
  discountValue: text("discount_value").notNull().default("0"),
  taxCodeId: text("tax_code_id").notNull().references(() => taxCodes.id),
  projectId: text("project_id").references(() => projects.id),
  itemId: text("item_id").references(() => inventoryItems.id),
  netAmountMinor: integer("net_amount_minor").notNull(),
  ...documentDiscountLineColumns(),
  taxAmountMinor: integer("tax_amount_minor").notNull(),
  grossAmountMinor: integer("gross_amount_minor").notNull(),
  position: integer("position").notNull(),
  unitId: text("unit_id").references(() => unitsOfMeasure.id),
});

export const salesProformas = sqliteTable(
  "sales_proformas",
  {
    ...proformaHeaderColumns(),
    customerId: text("customer_id").notNull().references(() => customers.id),
    salesOrderId: text("sales_order_id").references(() => salesOrders.id),
    salesQuoteId: text("sales_quote_id").references(() => salesQuotes.id),
    /** The invoice it was copied to. */
    salesInvoiceId: text("sales_invoice_id").references(() => salesInvoices.id),
  },
  (table) => [
    uniqueIndex("sales_proformas_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    uniqueIndex("sales_proforma_number_idx").on(table.proformaNumber),
    index("sales_proforma_customer_idx").on(table.customerId),
    index("sales_proforma_order_idx").on(table.salesOrderId),
    index("sales_proforma_quote_idx").on(table.salesQuoteId),
    index("sales_proforma_invoice_idx").on(table.salesInvoiceId),
    index("sales_proforma_status_date_idx").on(table.documentStatus, table.proformaDate),
  ],
);

export const salesProformaLines = sqliteTable(
  "sales_proforma_lines",
  {
    ...proformaLineColumns(),
    proformaId: text("proforma_id").notNull().references(() => salesProformas.id, { onDelete: "cascade" }),
  },
  (table) => [index("sales_proforma_lines_proforma_idx").on(table.proformaId)],
);

export const purchaseProformas = sqliteTable(
  "purchase_proformas",
  {
    ...proformaHeaderColumns(),
    supplierId: text("supplier_id").notNull().references(() => suppliers.id),
    purchaseOrderId: text("purchase_order_id").references(() => purchaseOrders.id),
    purchaseQuoteId: text("purchase_quote_id").references(() => purchaseQuotes.id),
    /** The supplier's invoice it was copied to. */
    purchaseInvoiceId: text("purchase_invoice_id").references(() => purchaseInvoices.id),
  },
  (table) => [
    uniqueIndex("purchase_proformas_draft_number_idx").on(table.draftNumber).where(sql`${table.draftNumber} IS NOT NULL`),
    uniqueIndex("purchase_proforma_number_idx").on(table.proformaNumber),
    index("purchase_proforma_supplier_idx").on(table.supplierId),
    index("purchase_proforma_order_idx").on(table.purchaseOrderId),
    index("purchase_proforma_quote_idx").on(table.purchaseQuoteId),
    index("purchase_proforma_invoice_idx").on(table.purchaseInvoiceId),
    index("purchase_proforma_status_date_idx").on(table.documentStatus, table.proformaDate),
  ],
);

export const purchaseProformaLines = sqliteTable(
  "purchase_proforma_lines",
  {
    ...proformaLineColumns(),
    proformaId: text("proforma_id").notNull().references(() => purchaseProformas.id, { onDelete: "cascade" }),
  },
  (table) => [index("purchase_proforma_lines_proforma_idx").on(table.proformaId)],
);
