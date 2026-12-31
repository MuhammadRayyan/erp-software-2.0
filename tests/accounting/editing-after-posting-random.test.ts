import assert from "node:assert/strict";
import test from "node:test";

// Any order of edits, lowerings, another party, cancellations on a chosen day,
// payments the bank took back, late purchase invoices, other tax dates, a lock
// date that moves and VAT returns far apart that are finished and reopened: after every step the ledger balances, the ageing equals it on every
// day, the statement equals the ageing, and the VAT lists equal the VAT
// accounts, no finished return changes and no VAT is taken back before it
// counted. More seeds: EDIT_SEEDS=1,2,3 EDIT_STEPS=300.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const notes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { minorToDecimalString } = await import("../../src/core/format");

const { getCustomerStatement, getCustomerAging } = await import("../../src/modules/reports/customer-statement-service");
const { getSupplierStatement } = await import("../../src/modules/reports/supplier-statement-service");
const { deletePostedDocument } = await import("../../src/modules/history/delete-posted-service");
const { refundOrCancelInvoice, getRefundOrCancelPlan } = await import("../../src/modules/documents/engine/refund-or-cancel");
const { isVatDateLocked } = await import("../../src/modules/tax/tax-lock-service");
const vatPeriods = await import("../../src/modules/tax/vat-period-service");
const { setFinancialLockDate, isDateLocked } = await import("../../src/modules/accounting/services/financial-lock-service");
const { editQuestionOf } = await import("../../src/modules/documents/edit-question");
const { listOpenCredits } = await import("../../src/modules/settlement/credit-sources");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const all = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[];
const account = (column: string) => pluck<string>(`SELECT ${column} FROM business_accounting_settings`);
const [bank, income, expense] = ["default_bank_account_id", "default_sales_account_id", "default_purchase_expense_account_id"].map(account);
const VAT_OUT = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 LIMIT 1");
const VAT_IN = "tax-uae-vat-5-purchases";
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const amountOf = (minor: number) => minorToDecimalString(minor, "AED", 2);
const vatAccounts = (side: "output" | "input") => pluck<number>(`SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl WHERE jl.account_id = (SELECT ${side === "output" ? "vat_output_account_id" : "input_vat_account_id"} FROM business_accounting_settings)`);
const vatRows = (side: "output" | "input") => pluck<number>(`SELECT COALESCE(SUM(${side === "output" ? "output_vat_minor" : "-recoverable_vat_minor"}), 0) FROM tax_entries`);
const [vatStart, ledgerStart] = [vatRows, vatAccounts].map((figure) => ({ output: figure("output"), input: figure("input") }));
const DATES = ["2026-09-15", "2026-09-30", "2026-10-15", "2026-10-31", "2026-11-14", "2026-12-31"];

for (const seed of (process.env.EDIT_SEEDS ?? "5,23").split(",").map(Number)) test(`any order of edits, cancellations and bounced payments: seed ${seed}`, () => {
  setFinancialLockDate(b, u, null, "test");
  sqlite.exec("DELETE FROM vat_period_audit; DELETE FROM vat_period_snapshots; DELETE FROM vat_periods; UPDATE business_tax_settings SET tax_lock_date = NULL");
  const returns = [["2025-03-01", "2025-05-31"], ["2026-09-01", "2026-09-30"], ["2026-10-01", "2026-11-30"]].map(([from, to]) => ({
    id: vatPeriods.createVatPeriod(b, u, { periodReference: `R${seed} ${from}`, startDate: from, endDate: to, filingDueDate: "2027-12-28" } as never), from, to, filed: null as number[] | null,
  }));
  const inReturn = ({ from, to }: { from: string; to: string }) => sqlite.prepare("SELECT TOTAL(base_net_minor), TOTAL(base_vat_minor), COUNT(*) FROM tax_entries WHERE vat_category <> 'out_of_scope' AND tax_date BETWEEN ? AND ?").raw().get(from, to) as number[];
  let state = seed;
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  const whole = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const pick = <T>(values: readonly T[]) => values[whole(0, values.length - 1)];
  const day = (from = 9) => `2026-${String(whole(from, 11)).padStart(2, "0")}-${String(whole(1, 28)).padStart(2, "0")}`;
  saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: "2025-03-01", rateToBase: "3.9", source: "Manual", sourceReference: "test" });
  for (let month = 8; month <= 12; month += 1) saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: `2026-${String(month).padStart(2, "0")}-01`, rateToBase: `${whole(3, 4)}.${whole(100000, 999999)}`, source: "Manual", sourceReference: "test" });
  const customers = ["A", "B"].map((name) => idOf(createCustomer(b, u, { name: `Client ${name}${seed}`, isActive: true } as never)));
  const suppliers = ["A", "B"].map((name) => idOf(createSupplier(b, u, { name: `Vendor ${name}${seed}`, isActive: true } as never)));
  type Doc = { id: string; party: string; total: number; currency: string; date: string; reference: string | null; inclusive: number; /** As its form sends it. */ taxDate: string };
  const posted = (side: "sales" | "purchases") => all<Doc>(side === "sales"
    ? "SELECT id, customer_id AS party, total_minor AS total, currency_code AS currency, invoice_date AS date, NULL AS reference, amounts_include_tax AS inclusive, CASE WHEN tax_date <> invoice_date THEN tax_date ELSE '' END AS taxDate FROM sales_invoices WHERE document_status = 'posted' AND customer_id IN (?, ?) ORDER BY rowid"
    : "SELECT id, supplier_id AS party, total_minor AS total, currency_code AS currency, COALESCE(supplier_invoice_date, invoice_date) AS date, supplier_invoice_number AS reference, amounts_include_tax AS inclusive, CASE WHEN supplier_invoice_date IS NULL AND tax_date <> invoice_date THEN tax_date ELSE '' END AS taxDate FROM purchase_invoices WHERE document_status = 'posted' AND supplier_id IN (?, ?) ORDER BY rowid", ...(side === "sales" ? customers : suppliers));
  const dueOf = (side: "sales" | "purchases", id: string) => (side === "sales" ? invoices.getInvoice(b, u, id)!.balanceMinor : pluck<number>("SELECT total_minor FROM purchase_invoices WHERE id = ?", id) - bills.paidForPurchaseInvoice(sqlite, id));
  const save = (side: "sales" | "purchases", doc: { party: string; minor: number; currency: string; date: string; inclusive: number; reference?: string | null; taxDate?: string }, id?: string) => {
    const taxed = doc.currency === "AED";
    const line = { description: "Work", quantity: "1", unitPrice: amountOf(doc.minor), discountType: "none", discountValue: "0", taxCodeId: taxed ? (side === "sales" ? VAT_OUT : VAT_IN) : "tax-out-of-scope" };
    const common = { invoiceDate: doc.date, taxDate: doc.taxDate ?? "", dueDate: "2026-12-31", currencyCode: doc.currency, amountsIncludeTax: Boolean(doc.inclusive) };
    let answers: Record<string, unknown> = {};
    for (let round = 0; ; round += 1) {
      const ask = random() < 0.9 || round ? { ask: { answers } } : undefined;
      try {
        if (side === "purchases") bills.savePurchaseInvoice(b, u, { ...common, supplierId: doc.party, supplierInvoiceNumber: doc.reference ?? `S${seed}-${state}`, lines: [{ ...line, expenseAccountId: expense }] } as never, "post", id, ask as never);
        else if (id) invoices.updateInvoice(b, u, id, { ...common, customerId: doc.party, lines: [{ ...line, salesAccountId: income }] } as never, "post", undefined, ask as never);
        else invoices.createInvoice(b, u, { ...common, customerId: doc.party, lines: [{ ...line, salesAccountId: income }] } as never, "post");
        return true;
      } catch (error) {
        const question = editQuestionOf(error);
        if (!question || round > 1) throw error;
        if (question.book) assert.ok(!isDateLocked(sqlite, question.book.day) && !(taxed && isVatDateLocked(sqlite, question.book.day)), `seed ${seed}: ${question.book.day} is offered for ${doc.date} and closed`);
        answers = { move: question.move ? random() < 0.6 : undefined, bookOn: question.book?.day };
        questions += 1;
      }
    }
  };
  let questions = 0;
  const steps: Record<string, () => boolean> = {
    document: () => { const side = pick(["sales", "purchases"] as const); return save(side, { party: pick(side === "sales" ? customers : suppliers), minor: whole(100, 200_000), currency: pick(["AED", "AED", "EUR"]), date: side === "purchases" && random() < 0.15 ? `2025-0${whole(3, 9)}-15` : day(), taxDate: random() < 0.3 ? `2026-${pick(["09", "10", "11", "12"])}-${whole(10, 28)}` : "", inclusive: whole(0, 1) }); },
    settle: () => {
      const side = pick(["sales", "purchases"] as const);
      const open = posted(side).map((row) => ({ ...row, due: dueOf(side, row.id) })).filter((row) => row.due > 50);
      if (!open.length) return false;
      const target = pick(open);
      const paid = random() < 0.6 ? target.due : whole(1, target.due);
      const other = random() < 0.3 ? open.find((row) => row.id !== target.id && row.party === target.party && row.currency === target.currency) : undefined;
      const extra = random() < 0.2 ? whole(1, 5_000) : 0;
      const shares = [{ invoiceId: target.id, amount: amountOf(paid) }, ...(other ? [{ invoiceId: other.id, amount: amountOf(other.due) }] : [])];
      const input = { date: day(), currencyCode: target.currency, bankAccountId: bank, amount: amountOf(paid + (other?.due ?? 0) + extra), allocations: shares, closeAs: extra ? "" : pick(side === "sales" ? ["", "", "bank_charge", "write_off"] : ["", "write_off"]) };
      if (side === "sales") receipts.createReceipt(b, u, { ...input, customerId: target.party } as never);
      else payments.createSupplierPayment(b, u, { ...input, supplierId: target.party } as never);
      return true;
    },
    change: () => {
      const side = pick(["sales", "purchases"] as const);
      const rows = posted(side);
      if (!rows.length) return false;
      const row = pick(rows);
      const net = row.currency === "AED" && !row.inclusive ? Math.round(row.total / 1.05) : row.total;
      const kind = random();
      return save(side, { ...row, party: kind < 0.25 ? pick(side === "sales" ? customers : suppliers) : row.party, minor: kind < 0.35 ? net : Math.max(1, Math.round(net * (0.2 + random()))) }, row.id);
    },
    credit: () => {
      const rows = posted("sales");
      if (!rows.length) return false;
      const row = pick(rows);
      notes.saveCreditNote(b, u, { customerId: row.party, sourceInvoiceId: row.id, date: day(), taxDate: random() < 0.3 ? `2026-12-${whole(10, 28)}` : "", currencyCode: row.currency, amountsIncludeTax: true, reason: "Returned", einvoiceReasonCode: "DL8.61.1.D", lines: [{ description: "Back", quantity: "1", unitPrice: amountOf(whole(1, row.total)), discountType: "none", discountValue: "0", taxCodeId: row.currency === "AED" ? VAT_OUT : "tax-out-of-scope", salesAccountId: income }] } as never, "post");
      return true;
    },
    cancel: () => {
      const side = pick(["sales", "purchases"] as const);
      const rows = posted(side);
      if (!rows.length) return false;
      const row = pick(rows);
      const outcome = pick(getRefundOrCancelPlan(b, u, side, row.id).outcomes);
      if (outcome.blocked) return false;
      refundOrCancelInvoice(b, u, side, row.id, { answer: outcome.choice === "copy" ? "wrong" : "cancelled", way: outcome.way, quantities: [], amounts: [], startKey: "", reason: "Cancelled", reference: "", noteMinor: 0, freedMinor: 0, money: { to: "keep" }, day: outcome.day && random() < 0.5 ? pick([outcome.day.earliest, day(), "2026-12-02"]) : undefined });
      return true;
    },
    takeOut: () => {
      const side = pick(["sales", "purchases"] as const);
      const free = posted(side).filter((row) => dueOf(side, row.id) === row.total && row.date >= "2026");
      if (!free.length) return false;
      const other = free.filter((row) => row.taxDate);
      const row = pick(other.length ? other : free);
      const leave = side === "sales" ? invoices.voidInvoice : bills.voidPurchaseInvoice;
      leave(b, u, row.id, { day: random() < 0.8 ? day(Number(row.date.slice(5, 7))) : undefined });
      return true;
    },
    unmake: () => {
      const [table, type] = pick([["receipts", "receipt"], ["supplier_payments", "supplier_payment"]] as const);
      const rows = all<{ id: string; date: string }>(`SELECT id, date FROM ${table} WHERE document_status = 'posted' AND ${type === "receipt" ? "customer_id" : "supplier_id"} IN (?, ?) ORDER BY rowid`, ...(type === "receipt" ? customers : suppliers));
      if (!rows.length) return false;
      const row = pick(rows);
      deletePostedDocument(b, u, type, row.id, { cameBack: random() < 0.5, day: random() < 0.6 ? day(Number(row.date.slice(5, 7))) : undefined });
      return true;
    },
    unnote: () => {
      const rows = all<{ id: string }>("SELECT id FROM sales_credit_notes WHERE document_status = 'posted' AND customer_id IN (?, ?) ORDER BY rowid", ...customers);
      if (!rows.length) return false;
      notes.voidCreditNote(b, u, pick(rows).id, { day: random() < 0.5 ? day() : undefined });
      return true;
    },
    vat: () => {
      const period = pick(returns);
      if (period.filed) vatPeriods.reopenVatPeriod(b, u, period.id, { reason: "Something was missing" } as never);
      else vatPeriods.finalizeVatPeriod(b, u, period.id);
      period.filed = period.filed ? null : inReturn(period);
      return true;
    },
    lock: () => { setFinancialLockDate(b, u, pick([null, null, "2026-09-30", "2026-10-31"]), "test"); return true; },
  };
  const counts = new Map<string, number>();
  const refused = new Map<string, number>();
  const EXPECTED = /already|can't|Only |also closed|first|more than|still unused|There is no rate|greater than zero|closed up to|closed month|Choose|corrected copy|later day|has changed|credited in full|exceed| stays|finalized/;
  for (let step = 0; step < Number(process.env.EDIT_STEPS ?? 70); step += 1) {
    const name = pick([...Object.keys(steps), "document", "settle", "settle", "change", "change", "unmake"]);
    const at = `seed ${seed}, step ${step}, ${name}`;
    const before = pluck<number>("SELECT TOTAL(debit_minor * 3 + credit_minor) FROM journal_lines");
    try {
      if (steps[name]()) counts.set(name, (counts.get(name) ?? 0) + 1);
    } catch (error) {
      const message = (error as Error).message;
      assert.ok(!(error instanceof TypeError) && !/constraint|SQLITE|Cannot read/.test(message), `${at}: ${(error as Error).stack}`);
      assert.match(message, EXPECTED, `${at}: ${(error as Error).stack}`);
      assert.equal(pluck("SELECT TOTAL(debit_minor * 3 + credit_minor) FROM journal_lines"), before, `${at}: refused, but something was booked`);
      const words = message.replace(/[A-Z]+-[\d-]+|[\d.,]+/g, "#").slice(0, 80);
      refused.set(words, (refused.get(words) ?? 0) + 1);
    }
    assert.deepEqual(all("SELECT journal_entry_id FROM journal_lines GROUP BY 1 HAVING SUM(debit_minor) <> SUM(credit_minor)"), [], `${at}: an entry doesn't balance`);
    for (const period of returns) if (period.filed) assert.deepEqual(inReturn(period), period.filed, `${at}: the finished return from ${period.from}`);
    assert.deepEqual(all("SELECT v.source_number, v.tax_date FROM tax_entries v INNER JOIN tax_entries o ON v.source_type = o.source_type || '_void' AND v.source_id = o.source_id WHERE v.tax_date < o.tax_date"), [], `${at}: VAT taken back before it counted`);
    for (const side of ["output", "input"] as const) assert.equal(vatRows(side) - vatStart[side], vatAccounts(side) - ledgerStart[side], `${at}: ${side} VAT`);
    for (const date of DATES) {
      const receivables = getReceivablesAging(b, u, date);
      const payables = getPayablesAging(b, u, date);
      assert.equal(receivables.tieOut.differenceMinor, 0, `${at}: receivables on ${date}`);
      assert.equal(payables.tieOut.differenceMinor, 0, `${at}: payables on ${date}`);
      if (step % 10 !== 9) continue;
      for (const [parties, rows, statement] of [[customers, receivables.rows, getCustomerStatement], [suppliers, payables.rows, getSupplierStatement]] as const) for (const party of parties) for (const currencyCode of ["AED", "EUR"]) {
        const aged = rows.filter((row) => row.party_id === party && row.currency_code === currencyCode).reduce((sum, row) => sum + row.foreign_open_minor, 0);
        assert.equal(statement(b, u, party, { toDate: date, currencyCode }).at(-1)?.balanceMinor ?? 0, aged, `${at}: ${currencyCode} statement of ${party} on ${date}`);
        if (parties === customers) assert.equal(getCustomerAging(b, u, party, date, currencyCode).totalMinor, aged, `${at}: ${currencyCode} figures of ${party} on ${date}`);
      }
    }
    // What is unused of every receipt, payment and note, as the forms offer it, against the ageing.
    if (step % 10 === 9) for (const [parties, side, rows] of [[customers, "customer", getReceivablesAging(b, u, "2099-12-31").rows], [suppliers, "supplier", getPayablesAging(b, u, "2099-12-31").rows]] as const) for (const party of parties) for (const currencyCode of ["AED", "EUR"]) {
      const due = posted(side === "customer" ? "sales" : "purchases").filter((row) => row.party === party && row.currency === currencyCode).reduce((sum, row) => sum + dueOf(side === "customer" ? "sales" : "purchases", row.id), 0);
      const unused = listOpenCredits(sqlite, side, party).filter((credit) => credit.currencyCode === currencyCode).reduce((sum, credit) => sum + credit.unallocatedMinor, 0);
      assert.equal(due - unused, rows.filter((row) => row.party_id === party && row.currency_code === currencyCode).reduce((sum, row) => sum + row.foreign_open_minor, 0), `${at}: ${currencyCode} unused of ${party}`);
    }
  }
  setFinancialLockDate(b, u, null, "test");
  assert.deepEqual(Object.entries(reconcileBusinessDatabase(sqlite)).filter(([, value]) => value !== 0), []);
  const later = pluck("SELECT COUNT(*) FROM tax_entries t INNER JOIN journal_entries j ON j.source_type = t.source_type AND j.source_id = t.source_id WHERE t.source_type LIKE '%_void' AND t.tax_date > j.date");
  if (process.env.EDIT_SEEDS) console.log(`seed ${seed}, ${questions} questions, ${later} VAT rows taken back on a later tax date so far`, JSON.stringify([...counts]), JSON.stringify([...refused]).slice(0, 900));
});
