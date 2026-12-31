import { getBusinessDb } from "@/core/db/business";
import { formatMoney } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";

/**
 * Purchases whose input VAT may not be recoverable because they were paid in
 * cash: more than AED 100,000 for one supply, or more than AED 1,000,000 for
 * all supplies in 12 consecutive months. For supplies dated from 1 January
 * 2027 (Ministerial Decision 256 of 2026, on Article 54(3) of the VAT
 * Executive Regulation; read 2026-12-23 at mof.gov.ae). The app only warns:
 * the decision does not say how to treat a supply paid partly in cash, or
 * whether the limits include VAT, so they are compared with the full amounts
 * paid from cash accounts and the VAT return is left as it is.
 */
const APPLIES_FROM = "2027-01-01";
const PER_SUPPLY_MINOR = 100_000_00;
const TWELVE_MONTHS_MINOR = 1_000_000_00;

export type CashPurchaseWarning = { sourceType: "purchase_invoice" | "bank_transaction"; sourceId: string; number: string; taxDate: string; message: string };

type CashPayment = { sourceType: CashPurchaseWarning["sourceType"]; sourceId: string; number: string; taxDate: string; date: string; paidMinor: number };

function yearBefore(iso: string) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() - 1);
  return date.toISOString().slice(0, 10);
}

export function listCashPurchaseWarnings(businessId: string, userId: string): CashPurchaseWarning[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  if (getBaseCurrency(sqlite).code !== "AED") return [];
  const payments = sqlite.prepare(`
    WITH claimed AS (
      SELECT source_type, source_id, MAX(tax_date) AS tax_date FROM tax_entries
      WHERE source_type IN ('purchase_invoice', 'bank_transaction') AND direction = 'purchases'
      GROUP BY source_type, source_id
      HAVING MAX(tax_date) >= @from AND SUM(recoverable_vat_minor) > 0
    )
    SELECT 'purchase_invoice' AS sourceType, pi.id AS sourceId, pi.internal_number AS number, c.tax_date AS taxDate, sp.date AS date, spa.settlement_base_amount AS paidMinor
    FROM claimed c
    INNER JOIN purchase_invoices pi ON c.source_type = 'purchase_invoice' AND pi.id = c.source_id AND pi.document_status = 'posted'
    INNER JOIN supplier_payment_allocations spa ON spa.purchase_invoice_id = pi.id
    INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted'
    INNER JOIN accounts a ON a.id = sp.bank_account_id AND a.subtype = 'cash'
    UNION ALL
    SELECT 'bank_transaction', bt.id, bt.transaction_number, c.tax_date, bt.date, bt.base_total_minor
    FROM claimed c
    INNER JOIN bank_transactions bt ON c.source_type = 'bank_transaction' AND bt.id = c.source_id AND bt.document_status = 'posted' AND bt.type = 'money_out'
    INNER JOIN bank_accounts ba ON ba.id = bt.bank_account_id AND ba.is_cash_account = 1 AND ba.is_owner = 0
    ORDER BY date, number
  `).all({ from: APPLIES_FROM }) as CashPayment[];

  const warnings = new Map<string, CashPurchaseWarning>();
  const warn = ({ sourceType, sourceId, number, taxDate }: CashPayment, message: string) => {
    const key = `${sourceType}:${sourceId}`;
    if (!warnings.has(key)) warnings.set(key, { sourceType, sourceId, number, taxDate, message });
  };
  const paidPerSupply = new Map<string, number>();
  for (const payment of payments) {
    const key = `${payment.sourceType}:${payment.sourceId}`;
    paidPerSupply.set(key, (paidPerSupply.get(key) ?? 0) + payment.paidMinor);
  }
  let first = 0;
  let running = 0;
  for (const payment of payments) {
    const paid = paidPerSupply.get(`${payment.sourceType}:${payment.sourceId}`)!;
    if (paid > PER_SUPPLY_MINOR) warn(payment, `${formatMoney(paid)} was paid in cash. VAT may not be recoverable on a purchase with more than AED 100,000 paid in cash.`);
    running += payment.paidMinor;
    // The 12 months that end on this payment's date.
    while (payments[first]!.date <= yearBefore(payment.date)) running -= payments[first++]!.paidMinor;
    if (running > TWELVE_MONTHS_MINOR) warn(payment, `Cash purchases reached ${formatMoney(running)} in 12 months. VAT may not be recoverable beyond AED 1,000,000.`);
  }
  return [...warnings.values()];
}
