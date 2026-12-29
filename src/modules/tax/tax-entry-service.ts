import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  directionAllows,
  SELF_ASSESSED_ON_SALES_ERROR,
  isSelfAssessedVatCategory,
  emirates,
  type Emirate,
  type TaxDirection,
  type VatCategory,
} from "./uae-vat-config";
import { convertToBase } from "@/modules/currency/conversion";
import { getBaseCurrency } from "@/modules/currency/currency";
import { isVatDateLocked } from "./tax-lock-service";
import type { RateSnapshot } from "@/modules/currency/validation";

export type TaxPostingLine = {
  id: string;
  taxCodeId: string;
  projectId?: string | null;
  netAmountMinor: number;
  taxAmountMinor: number;
  /** It was on the posted document already, so its tax code may be inactive since. */
  kept?: boolean;
};

type TaxDocument = {
  sourceType: "sales_invoice" | "sales_credit_note" | "purchase_invoice" | "debit_note" | "bank_transaction";
  sourceId: string;
  sourceNumber: string;
  partyName?: string | null;
  taxDate: string;
  direction: "sales" | "purchases";
  supplyEmirate?: string | null;
  sign?: 1 | -1;
  rate?: RateSnapshot;
};

type TaxCodeRow = {
  id: string;
  name: string;
  rate_basis_points: number;
  direction: TaxDirection;
  vat_category: VatCategory | null;
  is_recoverable: number;
  is_active: number;
};

function taxSettings(sqlite: Database.Database) {
  return sqlite.prepare(`
    SELECT vat_registered, default_supply_emirate
    FROM business_tax_settings WHERE id = 'default'
  `).get() as { vat_registered: number; default_supply_emirate: Emirate | null } | undefined;
}

/** The emirate a new sale is reported in when none is chosen. */
export const defaultSupplyEmirate = (sqlite: Database.Database) => taxSettings(sqlite)?.default_supply_emirate ?? null;

function insertReview(
  sqlite: Database.Database,
  input: { sourceType: string; sourceId: string; sourceLineId: string; taxDate: string; issueType: string; details: string },
) {
  sqlite.prepare(`
    INSERT OR IGNORE INTO vat_data_review (
      id, source_type, source_id, source_line_id, tax_date, issue_type, details, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
  `).run(randomUUID(), input.sourceType, input.sourceId, input.sourceLineId, input.taxDate,
    input.issueType, input.details, new Date().toISOString());
}

/**
 * The emirate a posted document's VAT is reported in: that of its rows, also
 * while they are being replaced (`supersedeTaxEntries` moved the old ones
 * aside). It stays when the business moves to another emirate.
 */
export function postedSupplyEmirate(sqlite: Database.Database, sourceType: string, sourceId: string): Emirate | null {
  return (sqlite.prepare(`SELECT supply_emirate FROM tax_entries WHERE supply_emirate IS NOT NULL
      AND ((source_type = @type AND source_id = @id) OR (source_type = @type || '_superseded' AND source_id >= @id || ':' AND source_id < @id || ';'))
      ORDER BY source_type = @type DESC, created_at DESC, rowid DESC LIMIT 1`).pluck().get({ type: sourceType, id: sourceId }) as Emirate | undefined) ?? null;
}

/**
 * The emirate of a sales document with 5% VAT when it isn't the one in
 * Settings, else null: only then does its form show it, to be put right.
 */
export function differingSupplyEmirate(
  sqlite: Database.Database, sourceType: "sales_invoice" | "sales_credit_note",
  document: { id: string; supplyEmirate: string | null }, lineTaxCodes: readonly ({ vatCategory?: string | null } | undefined)[],
): Emirate | null {
  if (!lineTaxCodes.some((code) => code?.vatCategory === "standard")) return null;
  const emirate = (document.supplyEmirate as Emirate | null) ?? postedSupplyEmirate(sqlite, sourceType, document.id);
  return emirate && emirate !== taxSettings(sqlite)?.default_supply_emirate ? emirate : null;
}

const EMIRATE_TABLES = { sales_invoice: "sales_invoices", sales_credit_note: "sales_credit_notes", bank_transaction: "bank_transactions" } as const;

/** Writes that emirate on the document once it is posted, so it no longer depends on today's setting. */
export function keepSupplyEmirate(sqlite: Database.Database, sourceType: keyof typeof EMIRATE_TABLES, sourceId: string) {
  const emirate = postedSupplyEmirate(sqlite, sourceType, sourceId);
  if (emirate) sqlite.prepare(`UPDATE ${EMIRATE_TABLES[sourceType]} SET supply_emirate = ? WHERE id = ? AND supply_emirate IS NULL`).run(emirate, sourceId);
}

/** The document a VAT row belongs to: a void and the versions an edit left behind carry the same id. */
const VAT_DOCUMENT_ID = "CASE WHEN instr(source_id, ':') > 0 THEN substr(source_id, 1, instr(source_id, ':') - 1) ELSE source_id END";
const VAT_DOCUMENT_TYPE = "replace(replace(replace(source_type, '_void', ''), '_superseded', ''), '_amendment', '')";

/**
 * Sales with 5% VAT that were posted before the business had a VAT emirate get
 * the one of the VAT details. One that has an emirate keeps it, and so does
 * everything of a document with VAT in a finalized return: that was reported as
 * it is. Returns the numbers of the documents that got it.
 */
export function fillMissingSupplyEmirates(sqlite: Database.Database): string[] {
  const emirate = defaultSupplyEmirate(sqlite);
  if (!emirate) return [];
  const missing = sqlite.prepare(`
    SELECT DISTINCT ${VAT_DOCUMENT_TYPE} AS type, ${VAT_DOCUMENT_ID} AS id, source_number AS number FROM tax_entries
    WHERE direction = 'sales' AND vat_category = 'standard' AND supply_emirate IS NULL ORDER BY tax_date, source_number
  `).all() as { type: string; id: string; number: string }[];
  const rowsOf = sqlite.prepare(`SELECT id, tax_date AS taxDate, supply_emirate AS emirate, vat_category AS category, direction FROM tax_entries WHERE ${VAT_DOCUMENT_TYPE} = ? AND ${VAT_DOCUMENT_ID} = ?`);
  const fill = sqlite.prepare("UPDATE tax_entries SET supply_emirate = ? WHERE id = ?");
  const filled: string[] = [];
  for (const document of missing) {
    const rows = rowsOf.all(document.type, document.id) as { id: string; taxDate: string; emirate: string | null; category: string; direction: string }[];
    if (rows.some((row) => isVatDateLocked(sqlite, row.taxDate))) continue;
    // Edited since it got one: its earlier version follows, so that both stand in the same place.
    const own = rows.find((row) => row.emirate)?.emirate ?? emirate;
    for (const row of rows) if (!row.emirate && row.direction === "sales" && row.category === "standard") fill.run(own, row.id);
    if (document.type in EMIRATE_TABLES) {
      const type = document.type as keyof typeof EMIRATE_TABLES;
      // One sent as an e-invoice is closed for every change; its VAT rows say it.
      const sent = sqlite.prepare("SELECT 1 FROM einvoice_documents WHERE source_type = ? AND source_id = ? AND status IN ('Submitting', 'Submitted', 'Accepted')").get(type, document.id);
      if (!sent) keepSupplyEmirate(sqlite, type, document.id);
    }
    sqlite.prepare("DELETE FROM vat_data_review WHERE source_type = ? AND source_id = ? AND issue_type = 'missing_emirate'").run(document.type, document.id);
    filled.push(document.number);
  }
  return filled;
}

export function replaceTaxEntries(
  sqlite: Database.Database,
  document: TaxDocument,
  lines: TaxPostingLine[],
) {
  if (!sqlite.inTransaction) throw new Error("Tax-detail posting must run inside a database transaction.");
  const ids = [...new Set(lines.map((line) => line.taxCodeId))];
  const codes = ids.length ? sqlite.prepare(`
    SELECT id, name, rate_basis_points, direction, vat_category, is_recoverable, is_active
    FROM tax_codes WHERE id IN (${ids.map(() => "?").join(", ")})
  `).all(...ids) as TaxCodeRow[] : [];
  const codeById = new Map(codes.map((code) => [code.id, code]));
  if (codes.length !== ids.length) throw new Error("A selected tax code could not be found.");

  const settings = taxSettings(sqlite);
  const explicitEmirate = document.supplyEmirate && emirates.includes(document.supplyEmirate as Emirate)
    ? document.supplyEmirate as Emirate
    : null;
  // Other money says its own (`repostBankTransaction`): emptied on its form, the business's counts, not the one it had.
  const postedEmirate = document.sourceType === "bank_transaction" ? null : postedSupplyEmirate(sqlite, document.sourceType, document.sourceId);
  const supplyEmirate = explicitEmirate ?? postedEmirate ?? settings?.default_supply_emirate ?? null;
  const sign = document.sign ?? 1;
  const now = new Date().toISOString();
  const baseCurrency = getBaseCurrency(sqlite);
  const rate: RateSnapshot = document.rate ?? {
    currencyCode: baseCurrency.code,
    exchangeRateToBase: "1",
    exchangeRateDate: document.taxDate,
    exchangeRateSource: "Base",
    currencyMinorUnit: baseCurrency.minor_unit,
    baseCurrencyCode: baseCurrency.code,
    baseMinorUnit: baseCurrency.minor_unit,
  };

  sqlite.prepare("DELETE FROM tax_entries WHERE source_type = ? AND source_id = ?")
    .run(document.sourceType, document.sourceId);
  sqlite.prepare("DELETE FROM vat_data_review WHERE source_type = ? AND source_id = ?")
    .run(document.sourceType, document.sourceId);

  const insert = sqlite.prepare(`
    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, document_currency, foreign_net_minor,
      foreign_vat_minor, exchange_rate_to_base, base_net_minor, base_vat_minor,
      rate_date, rate_source, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const line of lines) {
    const code = codeById.get(line.taxCodeId)!;
    if (!code.is_active && !line.kept) throw new Error(`Tax code ${code.name} is inactive.`);
    if (!code.vat_category) {
      insertReview(sqlite, {
        sourceType: document.sourceType,
        sourceId: document.sourceId,
        sourceLineId: line.id,
        taxDate: document.taxDate,
        issueType: "missing_classification",
        details: `Tax code ${code.name} has no VAT classification.`,
      });
      throw new Error(`Tax code ${code.name} needs a VAT category before posting.`);
    }
    if (!directionAllows(code.direction, document.direction)) {
      throw new Error(`Tax code ${code.name} cannot be used for ${document.direction}.`);
    }
    if (document.direction === "sales" && isSelfAssessedVatCategory(code.vat_category)) {
      throw new Error(SELF_ASSESSED_ON_SALES_ERROR);
    }
    if (document.direction === "sales" && code.vat_category === "standard" && !supplyEmirate) {
      if (settings?.vat_registered) {
        throw new Error("Choose the supply Emirate for standard-rated Sales reporting.");
      }
      insertReview(sqlite, {
        sourceType: document.sourceType,
        sourceId: document.sourceId,
        sourceLineId: line.id,
        taxDate: document.taxDate,
        issueType: "missing_emirate",
        details: "Standard-rated Sale has no reviewed supply Emirate.",
      });
    }

    const foreignNetMinor = sign * line.netAmountMinor;
    const foreignVatMinor = sign * line.taxAmountMinor;
    const baseNetMinor = sign * convertToBase(
      line.netAmountMinor, rate.currencyMinorUnit, rate.baseMinorUnit, rate.exchangeRateToBase,
    );
    const baseVatMinor = sign * convertToBase(
      line.taxAmountMinor, rate.currencyMinorUnit, rate.baseMinorUnit, rate.exchangeRateToBase,
    );
    const vatAmountMinor = baseVatMinor;
    // Reverse charge (Box 3) and imported goods (Box 6) are self-assessed:
    // the buyer reports the output VAT as well as recovering the input.
    const isSelfAssessed = isSelfAssessedVatCategory(code.vat_category) && document.direction === "purchases";
    const outputVatMinor = document.direction === "sales" || isSelfAssessed ? vatAmountMinor : 0;
    const recoverableVatMinor = document.direction === "purchases" && code.is_recoverable
      ? vatAmountMinor
      : 0;
    insert.run(
      randomUUID(), document.taxDate, document.sourceType, document.sourceId, line.id,
      document.sourceNumber, document.partyName ?? null, code.id, code.name,
      code.rate_basis_points, code.vat_category, document.direction,
      baseNetMinor, vatAmountMinor, rate.currencyCode, foreignNetMinor, foreignVatMinor,
      rate.exchangeRateToBase, baseNetMinor, baseVatMinor, rate.exchangeRateDate,
      rate.exchangeRateSource, outputVatMinor, recoverableVatMinor,
      document.direction === "sales" && code.vat_category === "standard" ? supplyEmirate : null,
      line.projectId ?? null, now,
    );
  }
}

/** The VAT rows of a document whose lines moved to other projects follow them; nothing else in them changes, so the return stays as it is. */
export function moveTaxEntriesToProjects(sqlite: Database.Database, sourceType: TaxDocument["sourceType"], sourceId: string, lines: readonly { id: string; projectId?: string | null }[]) {
  const update = sqlite.prepare("UPDATE tax_entries SET project_id = @project WHERE source_type = @type AND source_id = @id AND source_line_id = @line AND project_id IS NOT @project");
  for (const line of lines) update.run({ project: line.projectId || null, type: sourceType, id: sourceId, line: line.id });
}

/** The party's present name on the VAT rows of a document that is saved again. */
export function renameTaxEntryParty(sqlite: Database.Database, sourceType: TaxDocument["sourceType"], sourceId: string, partyName: string) {
  sqlite.prepare("UPDATE tax_entries SET party_name = @name WHERE source_type = @type AND source_id = @id AND party_name IS NOT @name").run({ name: partyName, type: sourceType, id: sourceId });
}

/**
 * Amending a posted document keeps its VAT history: the current tax rows are
 * re-labelled `<type>_superseded` and an equal-and-opposite set is added as
 * `<type>_amendment` on the original tax date, so the VAT report nets the old
 * version to zero before the new version is posted under the live source type.
 * Both carry `revisionSourceId` (`<documentId>:<revision>`), matching the
 * journal entries of the same revision so VAT still reconciles to the GL.
 */
export function supersedeTaxEntries(
  sqlite: Database.Database,
  input: { sourceType: string; sourceId: string; revisionSourceId: string; taxDate: string },
) {
  if (!sqlite.inTransaction) throw new Error("Tax-detail amendment must run inside a database transaction.");
  const supersededType = `${input.sourceType}_superseded`;
  const amendmentType = `${input.sourceType}_amendment`;
  const ids = (sqlite.prepare("SELECT id FROM tax_entries WHERE source_type = ? AND source_id = ?")
    .all(input.sourceType, input.sourceId) as { id: string }[]).map((row) => row.id);
  if (ids.length === 0) return 0;
  sqlite.prepare("UPDATE tax_entries SET source_type = ?, source_id = ? WHERE source_type = ? AND source_id = ?")
    .run(supersededType, input.revisionSourceId, input.sourceType, input.sourceId);
  const now = new Date().toISOString();
  sqlite.prepare(`
    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, document_currency, foreign_net_minor,
      foreign_vat_minor, exchange_rate_to_base, base_net_minor, base_vat_minor,
      rate_date, rate_source, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    )
    SELECT lower(hex(randomblob(16))), ?, ?, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      -net_amount_minor, -vat_amount_minor, document_currency, -foreign_net_minor,
      -foreign_vat_minor, exchange_rate_to_base, -base_net_minor, -base_vat_minor,
      rate_date, rate_source, -output_vat_minor, -recoverable_vat_minor,
      supply_emirate, project_id, ?
    FROM tax_entries WHERE id IN (${ids.map(() => "?").join(", ")})
  `).run(input.taxDate, amendmentType, now, ...ids);
  sqlite.prepare("DELETE FROM vat_data_review WHERE source_type = ? AND source_id = ?")
    .run(input.sourceType, input.sourceId);
  return ids.length;
}

export function reverseTaxEntries(
  sqlite: Database.Database,
  input: { originalSourceType: string; sourceId: string; reversalSourceType: string; taxDate: string },
) {
  if (!sqlite.inTransaction) throw new Error("Tax-detail reversal must run inside a database transaction.");
  const rows = sqlite.prepare(`
    SELECT * FROM tax_entries WHERE source_type = ? AND source_id = ? ORDER BY source_line_id
  `).all(input.originalSourceType, input.sourceId) as Record<string, unknown>[];
  const insert = sqlite.prepare(`
    INSERT INTO tax_entries (
      id, tax_date, source_type, source_id, source_line_id, source_number, party_name,
      tax_code_id, tax_code_name, rate_basis_points, vat_category, direction,
      net_amount_minor, vat_amount_minor, document_currency, foreign_net_minor,
      foreign_vat_minor, exchange_rate_to_base, base_net_minor, base_vat_minor,
      rate_date, rate_source, output_vat_minor, recoverable_vat_minor,
      supply_emirate, project_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const now = new Date().toISOString();
  for (const row of rows) {
    // Never before the original tax date (see reverseTransaction).
    insert.run(randomUUID(), input.taxDate < String(row.tax_date) ? String(row.tax_date) : input.taxDate, input.reversalSourceType, input.sourceId,
      String(row.source_line_id), String(row.source_number), row.party_name ?? null,
      String(row.tax_code_id), String(row.tax_code_name), Number(row.rate_basis_points),
      String(row.vat_category), String(row.direction), -Number(row.net_amount_minor),
      -Number(row.vat_amount_minor), String(row.document_currency),
      -Number(row.foreign_net_minor), -Number(row.foreign_vat_minor),
      String(row.exchange_rate_to_base), -Number(row.base_net_minor),
      -Number(row.base_vat_minor), String(row.rate_date), String(row.rate_source),
      -Number(row.output_vat_minor),
      -Number(row.recoverable_vat_minor), row.supply_emirate ?? null, row.project_id ?? null, now);
  }
  sqlite.prepare("DELETE FROM vat_data_review WHERE source_type = ? AND source_id = ?")
    .run(input.originalSourceType, input.sourceId);
}
