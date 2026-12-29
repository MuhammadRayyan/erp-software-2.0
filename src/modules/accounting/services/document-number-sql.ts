/**
 * The number of the document behind a ledger line (`je`, `jl`). Most entries
 * carry it as their reference. On these, older ones have what somebody typed
 * there, which can be a name, or nothing: their number is read from the
 * document. An edited document's earlier entries have `<id>:<revision>` as source.
 */
const NUMBERS: [types: string[], number: string][] = [
  [["manual_journal"], "SELECT d.journal_number FROM manual_journals d WHERE d.id"],
  [["payslip"], "SELECT d.payslip_number FROM payslips d WHERE d.id"],
  [["salary_payment"], "SELECT d.payment_number FROM salary_payments d WHERE d.id"],
  [["employee_advance"], "SELECT d.advance_number FROM employee_advances d WHERE d.id"],
  [["employee_advance_repayment"], "SELECT d.advance_number FROM employee_advance_repayments r INNER JOIN employee_advances d ON d.id = r.advance_id WHERE r.id"],
  [["pdc_receive", "pdc_clear", "pdc_bounce", "pdc_cancel"], "SELECT d.pdc_number FROM post_dated_cheques d WHERE d.id"],
];

export const DOCUMENT_NUMBER_SQL = `CASE ${NUMBERS.map(([types, number]) =>
  `WHEN je.source_type IN (${types.flatMap((type) => [type, `${type}_void`, `${type}_superseded`, `${type}_amendment`]).map((type) => `'${type}'`).join(", ")})
    THEN (${number} = substr(je.source_id, 1, instr(je.source_id || ':', ':') - 1))`).join("\n  ")}
  ELSE jl.reference END`;
