import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { addMinor } from "@/modules/accounting/calculations/money";
import { emirateLabels, emirates, type Emirate, type VatReportBucket } from "./uae-vat-config";

export type VatDetailRow = {
  id: string;
  tax_date: string;
  source_type: string;
  source_id: string;
  source_number: string;
  /** On a purchase: the number the supplier gave the invoice or credit note, where it was typed. */
  supplier_number: string | null;
  party_name: string | null;
  tax_code_name: string;
  vat_category: string;
  direction: "sales" | "purchases";
  supply_emirate: Emirate | null;
  net_amount_minor: number;
  vat_amount_minor: number;
  output_vat_minor: number;
  recoverable_vat_minor: number;
};

function matchesBucket(row: VatDetailRow, bucket: string) {
  if (bucket === "standard_sales") return row.direction === "sales" && row.vat_category === "standard";
  if (bucket === "zero_rated_sales") return row.direction === "sales" && row.vat_category === "zero_rated";
  if (bucket === "exempt_sales") return row.direction === "sales" && row.vat_category === "exempt";
  if (bucket === "reverse_charge_output") return row.vat_category === "reverse_charge" && row.output_vat_minor !== 0;
  if (bucket === "import_output") return row.vat_category === "import" && row.output_vat_minor !== 0;
  if (bucket === "standard_purchases") return row.direction === "purchases" && row.vat_category === "standard";
  if (bucket === "import_purchases") return row.direction === "purchases" && row.vat_category === "import";
  if (bucket === "reverse_charge_purchases") return row.direction === "purchases" && row.vat_category === "reverse_charge";
  return false;
}

type Vat201Box = { box: string; label: string; amountMinor: number; vatMinor: number; adjustmentMinor?: number };

/**
 * FTA VAT201 return boxes derived from tax entries. Self-assessed purchases
 * appear twice: their output VAT in Box 3 (reverse charge) or Box 6 (imported
 * goods), and the recoverable part again as input in Box 10. Manual working-paper
 * adjustments are carried into the Box 8 / Box 11 totals.
 */
function buildVat201Boxes(
  details: VatDetailRow[],
  emirateBreakdown: { emirate: Emirate; netMinor: number; vatMinor: number }[],
  outputAdjustmentMinor: number,
  inputAdjustmentMinor: number,
) {
  const sum = (rows: VatDetailRow[], pick: (row: VatDetailRow) => number) => addMinor(rows.map(pick));
  const purchases = (category: string) => details.filter((row) => row.direction === "purchases" && row.vat_category === category);
  const sales = (category: string) => details.filter((row) => row.direction === "sales" && row.vat_category === category);
  const box1Prefix = ["1a", "1b", "1c", "1d", "1e", "1f", "1g"];
  const box1: Vat201Box[] = emirateBreakdown.map((row, index) => ({
    box: box1Prefix[index] ?? "1",
    label: `Standard rated supplies in ${emirateLabels[row.emirate]}`,
    amountMinor: row.netMinor,
    vatMinor: row.vatMinor,
  }));
  const standardSales = sales("standard");
  const unassigned = standardSales.filter((row) => !row.supply_emirate);
  if (unassigned.length) {
    box1.push({ box: "1", label: "Standard rated supplies with no Emirate (review)", amountMinor: sum(unassigned, (row) => row.net_amount_minor), vatMinor: sum(unassigned, (row) => row.output_vat_minor) });
  }
  const reverseCharge = purchases("reverse_charge");
  const imports = purchases("import");
  const box3: Vat201Box = { box: "3", label: "Supplies subject to the reverse charge provisions", amountMinor: sum(reverseCharge, (row) => row.net_amount_minor), vatMinor: sum(reverseCharge, (row) => row.output_vat_minor) };
  const box4: Vat201Box = { box: "4", label: "Zero rated supplies", amountMinor: sum(sales("zero_rated"), (row) => row.net_amount_minor), vatMinor: 0 };
  const box5: Vat201Box = { box: "5", label: "Supplies of goods and services which are exempt", amountMinor: sum(sales("exempt"), (row) => row.net_amount_minor), vatMinor: 0 };
  const box6: Vat201Box = { box: "6", label: "Goods imported into the UAE", amountMinor: sum(imports, (row) => row.net_amount_minor), vatMinor: sum(imports, (row) => row.output_vat_minor) };
  const box7: Vat201Box = { box: "7", label: "Adjustments to goods imported into the UAE", amountMinor: 0, vatMinor: 0 };
  const outputBoxes = [...box1, box3, box4, box5, box6, box7];
  const box8: Vat201Box = {
    box: "8", label: "Totals (output)",
    amountMinor: addMinor(outputBoxes.map((box) => box.amountMinor)),
    vatMinor: addMinor([...outputBoxes.map((box) => box.vatMinor), outputAdjustmentMinor]),
    adjustmentMinor: outputAdjustmentMinor,
  };
  const recoverableStandard = purchases("standard").filter((row) => row.recoverable_vat_minor !== 0);
  const recoverableSelfAssessed = [...reverseCharge, ...imports].filter((row) => row.recoverable_vat_minor !== 0);
  const box9: Vat201Box = { box: "9", label: "Standard rated expenses", amountMinor: sum(recoverableStandard, (row) => row.net_amount_minor), vatMinor: sum(recoverableStandard, (row) => row.recoverable_vat_minor) };
  const box10: Vat201Box = { box: "10", label: "Supplies subject to the reverse charge provisions (incl. imports)", amountMinor: sum(recoverableSelfAssessed, (row) => row.net_amount_minor), vatMinor: sum(recoverableSelfAssessed, (row) => row.recoverable_vat_minor) };
  const box11: Vat201Box = {
    box: "11", label: "Totals (input)",
    amountMinor: addMinor([box9.amountMinor, box10.amountMinor]),
    vatMinor: addMinor([box9.vatMinor, box10.vatMinor, inputAdjustmentMinor]),
    adjustmentMinor: inputAdjustmentMinor,
  };
  return {
    outputs: [...outputBoxes, box8],
    inputs: [box9, box10, box11],
    box12TotalDueMinor: box8.vatMinor,
    box13RecoverableMinor: box11.vatMinor,
    box14PayableMinor: box8.vatMinor - box11.vatMinor,
  };
}

/**
 * The purchase invoice or debit note a VAT row (`te`) is of, as `pi` and `dn`:
 * also for a void and for the versions an edit left behind, whose source id
 * ends in ":<revision>".
 */
const SUPPLIER_DOCUMENT_JOINS = `
    LEFT JOIN purchase_invoices pi ON te.source_type IN ('purchase_invoice', 'purchase_invoice_void', 'purchase_invoice_superseded', 'purchase_invoice_amendment')
      AND pi.id = CASE WHEN instr(te.source_id, ':') > 0 THEN substr(te.source_id, 1, instr(te.source_id, ':') - 1) ELSE te.source_id END
    LEFT JOIN debit_notes dn ON te.source_type IN ('debit_note', 'debit_note_void', 'debit_note_superseded', 'debit_note_amendment')
      AND dn.id = CASE WHEN instr(te.source_id, ':') > 0 THEN substr(te.source_id, 1, instr(te.source_id, ':') - 1) ELSE te.source_id END`;

/** The sums under a list of VAT rows, over all of it. What was sold and what was bought never go into one sum: the boxes of the return don't either. */
export function vatDetailTotals(rows: readonly Pick<VatDetailRow, "direction" | "net_amount_minor" | "vat_amount_minor" | "output_vat_minor" | "recoverable_vat_minor">[]) {
  const sides = (["sales", "purchases"] as const).filter((side) => rows.some((row) => row.direction === side));
  return sides.map((side) => {
    const own = rows.filter((row) => row.direction === side);
    return {
      label: sides.length === 1 ? "Total" : `Total ${side}`,
      netMinor: addMinor(own.map((row) => row.net_amount_minor)),
      vatMinor: addMinor(own.map((row) => row.vat_amount_minor)),
      outputMinor: addMinor(own.map((row) => row.output_vat_minor)),
      recoverableMinor: addMinor(own.map((row) => row.recoverable_vat_minor)),
    };
  });
}

function periodRow(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], periodId: string) {
  return sqlite.prepare("SELECT * FROM vat_periods WHERE id = ?").get(periodId) as {
    id: string; period_reference: string; start_date: string; end_date: string;
    filing_due_date: string; status: string; filed_at: string | null; notes: string | null;
  } | undefined;
}

export function getVatTransactionDetail(
  businessId: string,
  userId: string,
  filters: {
    periodId?: string;
    dateFrom?: string;
    dateTo?: string;
    bucket?: string;
    category?: string;
    direction?: string;
    emirate?: string;
    taxCodeId?: string;
    sourceType?: string;
    party?: string;
  } = {},
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  let dateFrom = validIsoDate(filters.dateFrom) ?? "0000-01-01";
  let dateTo = validIsoDate(filters.dateTo) ?? "9999-12-31";
  if (filters.periodId) {
    const period = periodRow(sqlite, filters.periodId);
    if (!period) throw new Error("VAT period not found.");
    dateFrom = period.start_date;
    dateTo = period.end_date;
  }
  const rows = sqlite.prepare(`
    SELECT te.*, NULLIF(TRIM(COALESCE(pi.supplier_invoice_number, dn.reference, '')), '') AS supplier_number
    FROM tax_entries te
    ${SUPPLIER_DOCUMENT_JOINS}
    WHERE te.tax_date BETWEEN ? AND ?
      AND (? = '' OR te.vat_category = ?)
      AND (? = '' OR te.direction = ?)
      AND (? = '' OR te.supply_emirate = ? OR (? = '${NO_EMIRATE}' AND te.supply_emirate IS NULL AND te.direction = 'sales' AND te.vat_category = 'standard'))
      AND (? = '' OR te.tax_code_id = ?)
      AND (? = '' OR te.source_type = ? OR te.source_type IN (? || '_void', ? || '_superseded', ? || '_amendment'))
      AND (? = '' OR lower(COALESCE(te.party_name, '')) LIKE '%' || lower(?) || '%')
    ORDER BY te.tax_date, te.source_number, te.source_line_id
  `).all(dateFrom, dateTo, filters.category ?? "", filters.category ?? "",
    filters.direction ?? "", filters.direction ?? "", filters.emirate ?? "", filters.emirate ?? "", filters.emirate ?? "",
    filters.taxCodeId ?? "", filters.taxCodeId ?? "", filters.sourceType ?? "", filters.sourceType ?? "", filters.sourceType ?? "",
    filters.sourceType ?? "", filters.sourceType ?? "",
    filters.party ?? "", filters.party ?? "") as VatDetailRow[];
  return filters.bucket ? rows.filter((row) => matchesBucket(row, filters.bucket!)) : rows;
}

/** The document a VAT row is of: its void and the versions an edit left behind belong to it too. */
const documentKey = (row: Pick<VatDetailRow, "source_type" | "source_id">) => `${row.source_type.replace(/_(void|superseded|amendment)$/, "")}:${row.source_id.split(":")[0]}`;

/** How many documents make up these rows. One whose rows cancel each other (void, in the same return) is no part of the figure. */
export function countVatDocuments(rows: readonly VatDetailRow[]) {
  return [...Map.groupBy(rows, documentKey).values()].filter((own) => addMinor(own.map((row) => row.net_amount_minor)) !== 0 || addMinor(own.map((row) => row.vat_amount_minor)) !== 0).length;
}

/** The filter for standard-rated sales whose emirate nobody gave. */
export const NO_EMIRATE = "none";

export function getVatDetailFilterOptions(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return {
    periods: sqlite.prepare(`
      SELECT id, period_reference, start_date, end_date
      FROM vat_periods ORDER BY start_date DESC
    `).all() as { id: string; period_reference: string; start_date: string; end_date: string }[],
    taxCodes: sqlite.prepare(`
      SELECT id, name FROM tax_codes WHERE is_active = 1 AND vat_category IS NOT NULL
      ORDER BY name
    `).all() as { id: string; name: string }[],
  };
}

export function getVatWorkingPaper(businessId: string, userId: string, periodId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const period = periodRow(sqlite, periodId);
  if (!period) throw new Error("VAT period not found.");
  const details = getVatTransactionDetail(businessId, userId, { periodId });
  const bucketIds: VatReportBucket[] = ["standard_sales", "zero_rated_sales", "exempt_sales", "reverse_charge_output", "import_output", "standard_purchases", "import_purchases", "reverse_charge_purchases"];
  const buckets = Object.fromEntries(bucketIds.map((id) => {
    const rows = details.filter((row) => matchesBucket(row, id));
    return [id, {
      netMinor: addMinor(rows.map((row) => row.net_amount_minor)),
      vatMinor: addMinor(rows.map((row) => row.vat_amount_minor)),
      outputVatMinor: addMinor(rows.map((row) => row.output_vat_minor)),
      recoverableVatMinor: addMinor(rows.map((row) => row.recoverable_vat_minor)),
      count: countVatDocuments(rows),
    }];
  })) as Record<VatReportBucket, { netMinor: number; vatMinor: number; outputVatMinor: number; recoverableVatMinor: number; count: number }>;
  const standardSales = (emirate: Emirate | null) => {
    const rows = details.filter((row) => row.direction === "sales" && row.vat_category === "standard" && (row.supply_emirate ?? null) === emirate);
    return { netMinor: addMinor(rows.map((row) => row.net_amount_minor)), vatMinor: addMinor(rows.map((row) => row.output_vat_minor)), count: countVatDocuments(rows) };
  };
  const emirateBreakdown = emirates.map((emirate) => ({ emirate, ...standardSales(emirate) }));
  /** What the emirates leave out, so that they and this add up to the standard-rated sales. */
  const noEmirate = standardSales(null);
  const calculatedOutputVatMinor = addMinor(details.map((row) => row.output_vat_minor));
  const calculatedRecoverableVatMinor = addMinor(details.map((row) => row.recoverable_vat_minor));
  const adjustments = sqlite.prepare(`
    SELECT * FROM vat_adjustments WHERE period_id = ? ORDER BY created_at
  `).all(periodId) as { id: string; report_bucket: string; amount_minor: number; vat_amount_minor: number; reason: string; reference: string | null; created_by: string; created_at: string }[];
  const outputAdjustmentMinor = addMinor(adjustments.filter((row) => row.report_bucket === "output_vat_adjustment").map((row) => row.vat_amount_minor));
  const inputAdjustmentMinor = addMinor(adjustments.filter((row) => row.report_bucket === "input_vat_adjustment").map((row) => row.vat_amount_minor));
  const totalOutputVatMinor = addMinor([calculatedOutputVatMinor, outputAdjustmentMinor]);
  const totalRecoverableVatMinor = addMinor([calculatedRecoverableVatMinor, inputAdjustmentMinor]);
  const reviewCount = (sqlite.prepare(`
    SELECT COUNT(*) AS count FROM vat_data_review
    WHERE status = 'open' AND tax_date BETWEEN ? AND ?
  `).get(period.start_date, period.end_date) as { count: number }).count;
  const settings = sqlite.prepare(`
    SELECT vat_output_account_id, input_vat_account_id FROM business_accounting_settings WHERE id = 'default'
  `).get() as { vat_output_account_id: string; input_vat_account_id: string };
  // A line of other money put straight on the VAT account pays the VAT or takes it back: it is not the VAT of the
  // fee beside it. What a line's tax code books says so in its words (bank-transaction-posting.ts).
  const movement = (accountId: string, normal: "credit" | "debit") => {
    const row = sqlite.prepare(`
      SELECT COALESCE(SUM(CASE WHEN ? = 'credit' THEN jl.credit_minor - jl.debit_minor ELSE jl.debit_minor - jl.credit_minor END), 0) AS amount
      FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE jl.account_id = ?
        AND (je.source_type NOT GLOB 'bank_transaction*' OR jl.description GLOB '* · Output VAT' OR jl.description GLOB '* · Input VAT')
        AND EXISTS (
        SELECT 1 FROM tax_entries te
        WHERE te.source_type = je.source_type AND te.source_id = je.source_id
          AND te.tax_date BETWEEN ? AND ?
      )
    `).get(normal, accountId, period.start_date, period.end_date) as { amount: number };
    return row.amount;
  };
  const vat201 = buildVat201Boxes(details, emirateBreakdown, outputAdjustmentMinor, inputAdjustmentMinor);
  const outputGlMinor = movement(settings.vat_output_account_id, "credit");
  const inputGlMinor = movement(settings.input_vat_account_id, "debit");
  return {
    period,
    details,
    buckets,
    emirateBreakdown,
    noEmirate: noEmirate.count ? noEmirate : null,
    vat201,
    adjustments,
    reviewCount,
    calculatedOutputVatMinor,
    calculatedRecoverableVatMinor,
    outputAdjustmentMinor,
    inputAdjustmentMinor,
    totalOutputVatMinor,
    totalRecoverableVatMinor,
    netVatMinor: totalOutputVatMinor - totalRecoverableVatMinor,
    reconciliation: {
      outputGlMinor,
      inputGlMinor,
      outputDifferenceMinor: calculatedOutputVatMinor - outputGlMinor,
      inputDifferenceMinor: calculatedRecoverableVatMinor - inputGlMinor,
    },
  };
}

export function buildVatSnapshot(businessId: string, userId: string, periodId: string) {
  const report = getVatWorkingPaper(businessId, userId, periodId);
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    period: report.period,
    buckets: report.buckets,
    emirateBreakdown: report.emirateBreakdown,
    vat201: report.vat201,
    adjustments: report.adjustments,
    totals: {
      calculatedOutputVatMinor: report.calculatedOutputVatMinor,
      calculatedRecoverableVatMinor: report.calculatedRecoverableVatMinor,
      outputAdjustmentMinor: report.outputAdjustmentMinor,
      inputAdjustmentMinor: report.inputAdjustmentMinor,
      totalOutputVatMinor: report.totalOutputVatMinor,
      totalRecoverableVatMinor: report.totalRecoverableVatMinor,
      netVatMinor: report.netVatMinor,
    },
    reconciliation: report.reconciliation,
    reviewCount: report.reviewCount,
  };
}

/**
 * Purchases with ordinary 5% VAT claimed from a supplier abroad without a UAE
 * TRN: nobody charged it, so box 9 is wrong and the reverse charge (boxes 3 and
 * 10) is missing. The return and the ledger agree, so no other check finds it.
 */
export function listVatFromAbroad(businessId: string, userId: string) {
  return (getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT te.source_id, te.source_type, te.source_number, te.tax_date, s.name AS supplier, SUM(te.recoverable_vat_minor) AS vat
    FROM suppliers s
    INNER JOIN purchase_invoices pi ON pi.supplier_id = s.id AND pi.document_status = 'posted'
    INNER JOIN tax_entries te ON te.source_type = 'purchase_invoice' AND te.source_id = pi.id AND te.vat_category = 'standard'
    WHERE s.country_code IS NOT NULL AND s.country_code NOT IN ('', 'AE') AND COALESCE(s.trn, '') = ''
    GROUP BY te.source_id HAVING vat > 0
    ORDER BY te.tax_date DESC LIMIT 200
  `).all() as { source_id: string; source_type: string; source_number: string; tax_date: string; supplier: string; vat: number }[]).map((row) => ({
    id: `abroad:${row.source_id}`, tax_date: row.tax_date, source_number: row.source_number, source_type: row.source_type, source_id: row.source_id, issue_type: "supplier_abroad",
    details: `UAE VAT 5% is claimed, but ${row.supplier} is abroad and has no TRN. Use Reverse Charge.`,
  }));
}

export function listVatReviewItems(businessId: string, userId: string) {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT vdr.*, COALESCE(te.source_number,
      CASE vdr.source_type
        WHEN 'sales_invoice' THEN (SELECT invoice_number FROM sales_invoices WHERE id = vdr.source_id)
        WHEN 'sales_credit_note' THEN (SELECT credit_note_number FROM sales_credit_notes WHERE id = vdr.source_id)
        WHEN 'purchase_invoice' THEN (SELECT internal_number FROM purchase_invoices WHERE id = vdr.source_id)
        WHEN 'bank_transaction' THEN (SELECT transaction_number FROM bank_transactions WHERE id = vdr.source_id)
      END
    ) AS source_number
    FROM vat_data_review vdr
    LEFT JOIN tax_entries te ON te.source_type = vdr.source_type
      AND te.source_id = vdr.source_id AND te.source_line_id = vdr.source_line_id
    WHERE vdr.status = 'open'
    ORDER BY vdr.tax_date, vdr.source_type, vdr.source_id
  `).all() as { id: string; source_type: string; source_id: string; source_line_id: string; source_number: string | null; tax_date: string; issue_type: string; details: string }[];
}
