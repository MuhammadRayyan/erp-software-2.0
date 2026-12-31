import assert from "node:assert/strict";
import test from "node:test";

// Short payments, closed rests, notes, cancelling, edits, deletions, month-end
// values and late entries on foreign accounts, in any order. After every step
// entries balance, the ageing is what the ledger says, no closed rest stands
// beside credit of a note, and a foreign account at zero has zero dirhams.
// MONEY_SEEDS=1,2,3 and MONEY_STEPS=250 for a longer run.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const transfers = await import("../../src/modules/banking/bank-transfer-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const notes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { cancelOrCorrectInvoice, getCancelPlan } = await import("../../src/modules/documents/engine/cancel-or-correct");
const { getCreditState } = await import("../../src/modules/settlement/credit-sources");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const fx = await import("../../src/modules/accounting/services/fx-revaluation-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { minorToDecimalString } = await import("../../src/core/format");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const all = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[];
const account = (column: string) => pluck<string>(`SELECT ${column} FROM business_accounting_settings`);
const [bank, income, expense] = ["default_bank_account_id", "default_sales_account_id", "default_purchase_expense_account_id"].map(account);
const main = pluck<string>("SELECT id FROM bank_accounts WHERE ledger_account_id = ?", bank);
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const amountOf = (minor: number) => minorToDecimalString(minor, "AED", 2);

for (const seed of (process.env.MONEY_SEEDS ?? "11,47").split(",").map(Number)) test(`any order of short payments, cancelling and late entries: seed ${seed}`, () => {
  let state = seed;
  const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
  const whole = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const pick = <T>(values: readonly T[]) => values[whole(0, values.length - 1)];
  const day = () => `2026-${String(whole(9, 11)).padStart(2, "0")}-${String(whole(1, 28)).padStart(2, "0")}`;
  const euro = saveBankAccount(b, u, { name: `Euro ${seed}`, bankName: "Test", accountNumberMasked: "", currencyCode: "EUR", ledgerAccountId: "", isCashAccount: false, isActive: true } as never);
  const euroLedger = pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", euro);
  for (let month = 8; month <= 12; month += 1) saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: `2026-${String(month).padStart(2, "0")}-01`, rateToBase: `${whole(3, 4)}.${whole(100000, 999999)}`, source: "Manual", sourceReference: "test" });
  const parties = { customer: idOf(createCustomer(b, u, { name: `Client ${seed}`, isActive: true } as never)), supplier: idOf(createSupplier(b, u, { name: `Vendor ${seed}`, isActive: true } as never)) };
  const line = (minor: number) => ({ description: "Work", quantity: "1", unitPrice: amountOf(minor), discountType: "none", discountValue: "0", taxCodeId: "tax-out-of-scope" });
  const posted = (side: "customer" | "supplier") => all<{ id: string; total: number; currency: string; date: string; reference: string | null }>(side === "customer"
    ? "SELECT id, total_minor AS total, currency_code AS currency, invoice_date AS date, NULL AS reference FROM sales_invoices WHERE customer_id = ? AND document_status = 'posted' ORDER BY rowid"
    : "SELECT id, total_minor AS total, currency_code AS currency, invoice_date AS date, supplier_invoice_number AS reference FROM purchase_invoices WHERE supplier_id = ? AND document_status = 'posted' ORDER BY rowid", parties[side]);
  const dueOf = (side: "customer" | "supplier", id: string) => (side === "customer" ? invoices.getInvoice(b, u, id)!.balanceMinor : pluck<number>("SELECT total_minor FROM purchase_invoices WHERE id = ?", id) - bills.paidForPurchaseInvoice(sqlite, id));
  const saveDocument = (side: "customer" | "supplier", minor: number, currencyCode: string, date: string, existing?: { id: string; reference: string | null }) => {
    const common = { invoiceDate: date, dueDate: date, currencyCode };
    if (side === "supplier") bills.savePurchaseInvoice(b, u, { ...common, supplierId: parties.supplier, supplierInvoiceNumber: existing?.reference ?? `S${seed}-${state}`, lines: [{ ...line(minor), expenseAccountId: expense }] } as never, "post", existing?.id);
    else if (existing) invoices.updateInvoice(b, u, existing.id, { ...common, customerId: parties.customer, lines: [{ ...line(minor), salesAccountId: income }] } as never, "post");
    else invoices.createInvoice(b, u, { ...common, customerId: parties.customer, lines: [{ ...line(minor), salesAccountId: income }] } as never, "post");
  };
  const counts = new Map<string, number>();
  const refused = new Map<string, number>();
  const steps: Record<string, () => boolean> = {
    document: () => { saveDocument(pick(["customer", "supplier"]), whole(100, 200_000), pick(["AED", "EUR"]), day()); return true; },
    settle: () => {
      const side = pick(["customer", "supplier"] as const);
      const open = posted(side).map((row) => ({ ...row, due: dueOf(side, row.id) })).filter((row) => row.due > 50);
      if (!open.length) return false;
      const target = pick(open);
      const others = open.filter((row) => row.id !== target.id && row.currency === target.currency).slice(0, whole(0, 1));
      const paid = random() < 0.3 ? target.due : Math.max(1, target.due - whole(1, Math.min(target.due - 1, 5_000)));
      const amount = paid + others.reduce((sum, row) => sum + row.due, 0);
      const shares = [...others.map((row) => ({ invoiceId: row.id, amount: amountOf(row.due) })), { invoiceId: target.id, amount: amountOf(paid) }];
      const input = { date: day(), currencyCode: target.currency, bankAccountId: target.currency === "EUR" && random() < 0.6 ? euroLedger : bank, amount: amountOf(amount), allocations: shares, closeAs: pick(side === "customer" ? ["", "bank_charge", "write_off", "write_off"] : ["", "write_off"]) };
      if (side === "customer") receipts.createReceipt(b, u, { ...input, customerId: parties.customer } as never);
      else payments.createSupplierPayment(b, u, { ...input, supplierId: parties.supplier } as never);
      return true;
    },
    retype: () => {
      const rows = all<{ id: string; date: string; ledger: string; currency: string; amount: number; closed: number; invoiceId: string }>(`SELECT r.id, r.date, r.bank_account_id AS ledger, r.currency_code AS currency, r.amount_minor AS amount, r.closed_minor AS closed, MIN(a.sales_invoice_id) AS invoiceId
        FROM receipts r INNER JOIN receipt_allocations a ON a.receipt_id = r.id WHERE r.customer_id = ? AND r.document_status = 'posted' GROUP BY r.id HAVING COUNT(*) = 1 AND SUM(a.foreign_amount_allocated) = r.amount_minor + r.closed_minor ORDER BY r.rowid`, parties.customer);
      if (!rows.length) return false;
      const row = pick(rows);
      const amount = amountOf(Math.max(1, row.amount - whole(-row.closed, 900)));
      receipts.updateReceipt(b, u, row.id, { customerId: parties.customer, date: random() < 0.5 ? row.date : day(), bankAccountId: row.ledger, currencyCode: row.currency, amount, closeAs: pick(["", "bank_charge", "write_off", "write_off"]), allocations: [{ invoiceId: row.invoiceId, amount }] } as never);
      return true;
    },
    advance: () => { receipts.createReceipt(b, u, { customerId: parties.customer, date: day(), currencyCode: "EUR", bankAccountId: euroLedger, amount: amountOf(whole(100, 50_000)) } as never); return true; },
    change: () => {
      const side = pick(["customer", "supplier"] as const);
      const rows = posted(side);
      if (!rows.length) return false;
      const row = pick(rows);
      saveDocument(side, Math.max(1, whole(row.total - 3_000, row.total + 1_000)), row.currency, row.date, row);
      return true;
    },
    credit: () => {
      const rows = posted("customer");
      if (!rows.length) return false;
      const row = pick(rows);
      notes.saveCreditNote(b, u, { customerId: parties.customer, sourceInvoiceId: row.id, date: row.date, taxDate: row.date, currencyCode: row.currency, reason: "Returned", einvoiceReasonCode: "DL8.61.1.A", lines: [{ ...line(whole(1, row.total)), salesAccountId: income }] } as never, "post");
      return true;
    },
    cancel: () => {
      const side = pick(["customer", "supplier"] as const);
      const rows = posted(side);
      if (!rows.length) return false;
      const row = pick(rows);
      const of = side === "customer" ? "sales" as const : "purchases" as const;
      const outcome = pick(getCancelPlan(b, u, of, row.id).outcomes);
      if (outcome.blocked) return false;
      cancelOrCorrectInvoice(b, u, of, row.id, { choice: outcome.choice, way: outcome.way, reason: "Cancelled" });
      return true;
    },
    unmake: () => {
      const kind = pick(["receipt", "payment", "note", "transfer"] as const);
      const [table, where, undo] = ({
        receipt: ["receipts", "customer_id", receipts.voidReceipt], payment: ["supplier_payments", "supplier_id", payments.voidSupplierPayment],
        note: ["sales_credit_notes", "customer_id", notes.voidCreditNote], transfer: ["bank_transfers", "from_bank_account_id", transfers.voidBankTransfer],
      } as const)[kind];
      const rows = all<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} = ? AND document_status = 'posted' ORDER BY rowid`, kind === "transfer" ? euro : kind === "payment" ? parties.supplier : parties.customer);
      if (!rows.length) return false;
      undo(b, u, pick(rows).id);
      return true;
    },
    // All of it leaves on a day of its own, often before a month-end value that is there already.
    empty: () => {
      const date = day();
      const own = pluck<number>("SELECT COALESCE(SUM(jl.currency_amount_minor), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.account_id = ? AND je.date <= ?", euroLedger, random() < 0.5 ? date : "9999-12-31");
      if (own <= 0) return false;
      transfers.createBankTransfer(b, u, { fromBankAccountId: euro, toBankAccountId: main, date, amount: amountOf(own), toAmount: amountOf(Math.max(1, Math.round(own * (3.5 + random())))) } as never);
      return true;
    },
    value: () => {
      if (random() < 0.4) {
        const runs = all<{ id: string }>("SELECT id FROM fx_revaluations WHERE status = 'posted' ORDER BY rowid");
        if (!runs.length) return false;
        if (random() < 0.5) fx.voidFxRevaluation(b, u, pick(runs).id); else fx.redoFxRevaluation(b, u, pick(runs).id);
      } else fx.postFxRevaluation(b, u, { date: pick(["2026-09-30", "2026-10-31", "2026-11-30"]), rates: { EUR: `4.${whole(100000, 900000)}` } });
      return true;
    },
  };
  // What the app itself says no to; anything else is a fault.
  const EXPECTED = /already|Nothing to revalue|can't|Only |also closed|first|more than|at a time|still unused|There is no rate|greater than zero/;
  const names = Object.keys(steps);
  for (let step = 0; step < Number(process.env.MONEY_STEPS ?? 100); step += 1) {
    const name = pick([...names, "document", "settle", "settle", "settle", "cancel"]);
    const at = `seed ${seed}, step ${step}, ${name}`;
    const entriesBefore = pluck<number>("SELECT TOTAL(debit_minor * 3 + credit_minor) FROM journal_lines");
    try {
      if (steps[name]()) counts.set(name, (counts.get(name) ?? 0) + 1);
    } catch (error) {
      const message = (error as Error).message;
      assert.ok(!(error instanceof TypeError) && !/constraint|SQLITE|Cannot read/.test(message), `${at}: ${(error as Error).stack}`);
      assert.match(message, EXPECTED, `${at}: ${(error as Error).stack}`);
      assert.equal(pluck("SELECT TOTAL(debit_minor * 3 + credit_minor) FROM journal_lines"), entriesBefore, `${at}: refused, but something was booked`);
      refused.set(message.replace(/[A-Z]+-[\d-]+|[\d.,]+/g, "#").slice(0, 90), (refused.get(message.replace(/[A-Z]+-[\d-]+|[\d.,]+/g, "#").slice(0, 90)) ?? 0) + 1);
    }
    assert.deepEqual(all("SELECT journal_entry_id FROM journal_lines GROUP BY 1 HAVING SUM(debit_minor) <> SUM(credit_minor)"), [], `${at}: an entry doesn't balance`);
    for (const date of ["2026-10-15", "2026-12-31"]) {
      assert.equal(getReceivablesAging(b, u, date).tieOut.differenceMinor, 0, `${at}: receivables on ${date}`);
      assert.equal(getPayablesAging(b, u, date).tieOut.differenceMinor, 0, `${at}: payables on ${date}`);
    }
    assert.deepEqual(all(`SELECT * FROM (
      SELECT date, SUM(own) OVER (ORDER BY date) AS own, SUM(base) OVER (ORDER BY date) AS base FROM (
        SELECT je.date, SUM(jl.currency_amount_minor) AS own, SUM(jl.debit_minor - jl.credit_minor) AS base FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.account_id = ? GROUP BY je.date)
      ) WHERE own = 0 AND base <> 0`, euroLedger), [], `${at}: at zero, but not in dirhams`);
    // Nobody has a credit for what was closed without money.
    for (const [side, table, column, documents] of [["customer", "receipts", "source_invoice_id", "sales_credit_notes"], ["supplier", "supplier_payments", "purchase_invoice_id", "debit_notes"]] as const) {
      for (const { id } of all<{ id: string }>(`SELECT n.id FROM ${documents} n INNER JOIN ${table} p ON p.closed_document_id = n.${column} AND p.closed_as = 'write_off' AND p.closed_minor > 0 AND p.document_status = 'posted' WHERE n.document_status = 'posted'`)) {
        assert.ok(getCreditState(sqlite, side, "note", id)!.unallocatedMinor <= 0, `${at}: credit beside a closed rest`);
      }
    }
  }
  if (process.env.MONEY_SEEDS) console.log(`seed ${seed}`, JSON.stringify([...counts]), JSON.stringify([...refused]).slice(0, 900));
});
