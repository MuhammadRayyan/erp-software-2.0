import fs from "node:fs";
import ts from "typescript";

function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);
}
const mutationName = /^(create|update|save|delete|void|cancel|close|post|issue|duplicate|batch|generateBatch|ensureDefaultDemo|apply|confirm|ignore|reset|start(?!s)|complete|import|mark|finalize|reopen|set|toggle|recode|change|move|reorder|add|remove|upload|send|verifyAndSend|rename)/;
const domainGuards = /\b(assertMutationPermission|assertSavePermission|assertPostDraftPermission|assertDeleteDraftPermission|assertMayPrepareVat|assertBusinessAdministrator|assertCustomFieldWritePermission)\(/;
// Guards that imply a write (or refuse read-only accounts themselves), and the read-only actions.
const writeGuardNames = new Set(["assertSavePermission", "assertPostDraftPermission", "assertDeleteDraftPermission", "assertMayPrepareVat", "assertBusinessAdministrator", "assertCustomFieldWritePermission", "assertAccountWritable"]);
const readActions = new Set(["view", "export"]);
// Personal preferences and actor-scoped notifications are scoped to the current actor, not business administration capabilities.
const personal = new Set(["upsertPreferences", "clearPreferences", "markNotificationRead", "markAllNotificationsRead", "savePersonalSignature"]);

/**
 * Commands behind an account feature (src/core/permissions/account-features.ts):
 * the platform admin can switch the feature off for an account, so each must
 * call assertAccountFeature(businessId, userId, "<feature>") itself, or call an
 * imported function that does (one hop, like the guards above). Add a command
 * here when a feature gates it.
 */
const featureGatedCommands = [
  { file: "src/modules/document-templates/template-service.ts", name: "setDocumentFieldOverrides", feature: "pdf.print_fields" },
  { file: "src/modules/document-templates/template-service.ts", name: "createDocumentTemplate", feature: "pdf.advanced_editor" },
  { file: "src/modules/document-templates/template-service.ts", name: "saveDocumentTemplateSettings", feature: "pdf.advanced_editor" },
  { file: "src/modules/email/email-service.ts", name: "sendEmail", feature: "email.send_documents" },
  { file: "src/modules/email/document-email-send.ts", name: "sendDocumentEmail", feature: "email.send_documents" },
  { file: "src/modules/email/email-settings-service.ts", name: "verifyAndSendTestEmail", feature: "email.send_documents" },
  { file: "src/modules/bill-scans/bill-scan-service.ts", name: "uploadAndReadBill", feature: "purchases.bill_scanning" },
  { file: "src/modules/bill-scans/bill-scan-service.ts", name: "setBillReadingEnabled", feature: "purchases.bill_scanning" },
  // One command for every document type: it checks the type's own feature (assertAttachmentsFeature names them all).
  ...["sales.attachments", "purchases.attachments", "inventory.attachments", "accounting.attachments", "payroll.attachments"].flatMap(feature => [
    { file: "src/modules/attachments/document-attachment-service.ts", name: "uploadDocumentAttachment", feature },
    { file: "src/modules/attachments/document-attachment-service.ts", name: "removeDocumentAttachment", feature },
    { file: "src/modules/attachments/document-attachment-service.ts", name: "renameDocumentAttachment", feature },
  ]),
];

/** "@/modules/x/y" or "./y" → the scanned "src/modules/x/y.ts" path, if any. */
function resolveImport(fromFile, specifier) {
  let base;
  if (specifier.startsWith("@/")) base = `src/${specifier.slice(2)}`;
  else if (specifier.startsWith(".")) base = new URL(specifier, `file:///${fromFile}`).pathname.slice(1);
  else return null;
  for (const candidate of [`${base}.ts`, `${base}/index.ts`]) if (fs.existsSync(candidate)) return candidate;
  return null;
}

const files = walk("src/modules").filter(file => file.endsWith(".ts") && !file.endsWith("actions.ts"));
const commands = [];
// Exported functions whose own body asserts a domain guard, keyed "file#name",
// with whether those guards only ask for view/export ("read") or not ("write").
const directlyGuarded = new Map();
// Every exported function, keyed "file#name": its body and the file's imports (for the feature rule).
const exportedFunctions = new Map();
for (const file of files) {
  const source = fs.readFileSync(file, "utf8"), ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  // Local name → "file#exportedName" for named imports of scanned modules.
  const imports = new Map();
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    if (node.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    const target = resolveImport(file, node.moduleSpecifier.text);
    if (!target) continue;
    for (const element of bindings.elements) {
      if (!element.isTypeOnly) imports.set(element.name.text, `${target}#${(element.propertyName ?? element.name).text}`);
    }
  }
  for (const node of ast.statements) {
    if (!ts.isFunctionDeclaration(node) || !node.body || !node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const name = node.name?.text ?? "", params = node.parameters.map(p => p.name.getText(ast));
    const bodyText = node.body.getText(ast);
    exportedFunctions.set(`${file}#${name}`, { body: node.body, imports });
    const guardKind = classifyGuards(node.body);
    if (guardKind) directlyGuarded.set(`${file}#${name}`, guardKind);
    if (!mutationName.test(name) || !params.includes("businessId") || !params.includes("userId")) continue;
    if (personal.has(name) && bodyText.includes("assertMembership(")) continue;
    commands.push({ file, name, body: node.body, bodyText, imports });
  }
}

/**
 * A command is guarded when its body asserts a domain guard itself, or when it
 * delegates to an imported exported function that does (e.g. a document
 * service calling the shared document engine). Delegation is followed one
 * level only, so every guard stays one hop from the command it protects.
 */
function delegatesToGuardedCommand(command) {
  let found = null;
  const visit = node => {
    if (found) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const target = command.imports.get(node.expression.text);
      if (target && directlyGuarded.has(target)) { found = directlyGuarded.get(target); return; }
    }
    ts.forEachChild(node, visit);
  };
  visit(command.body);
  return found;
}

/**
 * Read-only accounts (trial ended, or switched by the platform admin) keep
 * view and export only; `assertMutationPermission` refuses everything else.
 * A command whose own guards ask only for view or export but still writes
 * (sending email, saving a report view, editing a PDF template) must refuse a
 * read-only account itself with `assertAccountWritable`.
 */

/** Every call to a guard in the function body (AST, so comments and strings never count). */
function guardCallsIn(body) {
  const calls = [];
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && (node.expression.text === "assertMutationPermission" || writeGuardNames.has(node.expression.text))) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return calls;
}

/** The literal action(s) of an assertMutationPermission call, or null when not a literal. */
function literalActions(call) {
  const action = call.arguments[3];
  if (!action) return null;
  if (ts.isStringLiteral(action)) return [action.text];
  if (ts.isArrayLiteralExpression(action) && action.elements.every(ts.isStringLiteral)) return action.elements.map(e => e.text);
  return null;
}

/**
 * "write" when the body's guards ask for a write action (or a write guard such
 * as assertAccountWritable is called), "read" when every guard asks only for
 * view/export, "unknown" when an action is not a literal (passed in a
 * variable), null when there is no guard at all.
 */
function classifyGuards(body) {
  const calls = guardCallsIn(body);
  if (!calls.length) return null;
  if (calls.some(call => writeGuardNames.has(call.expression.text))) return "write";
  let unknown = false;
  for (const call of calls) {
    const actions = literalActions(call);
    if (!actions) { unknown = true; continue; }
    if (actions.some(action => !readActions.has(action))) return "write";
  }
  return unknown ? "unknown" : "read";
}

let delegated = 0;
let readOnlyChecked = 0;
const failures = [];
for (const command of commands) {
  // A command that writes behind view/export guards only (or behind a guard
  // whose action is a variable) must also call assertAccountWritable, so
  // read-only accounts are refused; this applies to delegated commands too.
  const own = classifyGuards(command.body);
  const kind = own ?? delegatesToGuardedCommand(command);
  if (!kind) { failures.push(`${command.file}: ${command.name} has no domain authorization guard`); continue; }
  if (!own) delegated++;
  if (kind === "read" || kind === "unknown") {
    failures.push(`${command.file}: ${command.name} writes behind ${kind === "read" ? "a view/export guard only" : "a guard whose action is not a literal"}; call assertAccountWritable(businessId, userId) so read-only accounts are refused`);
  } else readOnlyChecked++;
}
/** The features a function body asserts: the literal third argument of each assertAccountFeature call. */
function assertedFeatures(body) {
  const found = new Set();
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "assertAccountFeature") {
      const feature = node.arguments[2];
      if (feature && ts.isStringLiteralLike(feature)) found.add(feature.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** Whether a function asserts `feature` itself or calls an imported function that does (one hop). */
function checksFeature({ body, imports }, feature) {
  if (assertedFeatures(body).has(feature)) return true;
  let found = false;
  const visit = node => {
    if (found) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const target = exportedFunctions.get(imports.get(node.expression.text));
      if (target && assertedFeatures(target.body).has(feature)) { found = true; return; }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

const featureKeys = new Set([...fs.readFileSync("src/core/permissions/account-features.ts", "utf8").matchAll(/\bkey: "([^"]+)"/g)].map(match => match[1]));
for (const gated of featureGatedCommands) {
  const fn = exportedFunctions.get(`${gated.file}#${gated.name}`);
  if (!featureKeys.has(gated.feature)) failures.push(`${gated.file}: ${gated.name} is listed under feature "${gated.feature}", which is not in account-features.ts`);
  else if (!fn) failures.push(`${gated.file}: ${gated.name} is listed as feature-gated but is not an exported function there (renamed or moved? update featureGatedCommands)`);
  else if (!checksFeature(fn, gated.feature)) failures.push(`${gated.file}: ${gated.name} must call assertAccountFeature(businessId, userId, "${gated.feature}") so the server refuses it while the account has that feature off`);
}

if (failures.length) { console.error(failures.join("\n")); process.exitCode = 1; }
else console.log(`Permission boundary coverage: ${commands.length} business command functions guarded (${delegated} by delegating to a guarded command); ${readOnlyChecked} refuse read-only accounts; ${featureGatedCommands.length} feature-gated commands check their account feature. Runtime denial tests remain required.`);
