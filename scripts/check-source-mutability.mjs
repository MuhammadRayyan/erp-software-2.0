// CI check (E-invoicing plan, Phase 0.4): every function that writes sales
// invoices or sales credit notes must call assertSourceMutable() — the single
// guard that keeps submitted e-invoices immutable — or be listed below with the
// reason it cannot touch an issued document.
import fs from "node:fs";
import ts from "typescript";

const WRITE_SQL = /\b(UPDATE|DELETE\s+FROM|INSERT\s+(?:OR\s+\w+\s+)?INTO)\s+"?(sales_invoices|sales_invoice_lines|sales_credit_notes|sales_credit_note_lines)\b/i;
const WRITE_DRIZZLE = /\.(update|delete|insert)\(\s*(salesInvoices|salesInvoiceLines|salesCreditNotes|salesCreditNoteLines)\s*\)/;
const GUARD = /\bassertSourceMutable\(/;

/** "file#function" → why it may write without the guard. */
const ALLOWED = new Map([
  ["src/modules/sales-invoices/invoice-service.ts#createInvoice", "inserts a new document"],
  ["src/modules/sales-invoices/invoice-service.ts#insertLines", "helper; callers are guarded"],
  ["src/modules/sales-invoices/invoice-service.ts#savePaymentInstructions", "helper; callers are guarded"],
  ["src/modules/sales-credit-notes/credit-note-service.ts#insertLines", "helper; callers are guarded"],
  ["src/modules/migration/manager-importer.ts#importManagerBackupToNewBusiness", "builds a brand-new business database"],
]);

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => entry.isDirectory() ? walk(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
}

/** Top-level function declarations and `const x = (…) => …` / function expressions. */
function topLevelFunctions(ast) {
  const found = [];
  for (const node of ast.statements) {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) found.push({ name: node.name.text, node });
    if (ts.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        const init = declaration.initializer;
        if (ts.isIdentifier(declaration.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init) || ts.isCallExpression(init))) {
          found.push({ name: declaration.name.text, node: declaration });
        }
      }
    }
  }
  return found;
}

const failures = [];
const seenAllowed = new Set();
for (const file of walk("src/modules").filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"))) {
  const source = fs.readFileSync(file, "utf8");
  if (!WRITE_SQL.test(source) && !WRITE_DRIZZLE.test(source)) continue;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  for (const { name, node } of topLevelFunctions(ast)) {
    const text = node.getText(ast);
    if (!WRITE_SQL.test(text) && !WRITE_DRIZZLE.test(text)) continue;
    const key = `${file}#${name}`;
    if (ALLOWED.has(key)) { seenAllowed.add(key); continue; }
    if (!GUARD.test(text)) failures.push(key);
  }
}

const stale = [...ALLOWED.keys()].filter((key) => !seenAllowed.has(key));
if (failures.length || stale.length) {
  for (const key of failures) console.error(`✖ ${key} writes a sales invoice/credit note without assertSourceMutable().`);
  for (const key of stale) console.error(`✖ ${key} is allow-listed in scripts/check-source-mutability.mjs but no longer writes those tables; remove it.`);
  process.exit(1);
}
console.log(`✔ Every writer of sales invoices and credit notes calls assertSourceMutable() (${seenAllowed.size} documented exceptions).`);
