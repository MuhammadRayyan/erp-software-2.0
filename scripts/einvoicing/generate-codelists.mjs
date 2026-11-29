#!/usr/bin/env node
// Generates the PINT AE code lists used by the app from the genericode (.gc)
// files shipped in the official OpenPeppol `resources.zip`.
//
//   node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>
//
// The zip is unpacked to a temporary directory; nothing from it is executed.
// Output: src/modules/einvoicing/domain/codelists/generated/*.ts, each file
// stamped with the spec version and the sha256 of the zip so a reviewer can
// check which artefacts produced it. Re-run on every new PINT AE release.

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [zipPath, specVersion] = process.argv.slice(2);
if (!zipPath || !specVersion) {
  console.error("Usage: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>");
  process.exit(1);
}

const zipHash = createHash("sha256").update(readFileSync(zipPath)).digest("hex");
const work = mkdtempSync(path.join(tmpdir(), "pint-ae-"));
execFileSync("unzip", ["-qo", path.resolve(zipPath), "-d", work]);

const outDir = path.resolve("src/modules/einvoicing/domain/codelists/generated");
mkdirSync(outDir, { recursive: true });

const decode = (value) => value
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ")
  .trim();

// Display-name typos in the official code lists. Only the label shown to users
// changes; the codes (what goes into the e-invoice) are kept exactly as issued.
const NAME_FIXES = { "Cetrain financial services": "Certain financial services" };

/** Reads `id` and `name` columns from a genericode file. */
function readGenericode(relativePath) {
  const xml = readFileSync(path.join(work, relativePath), "utf8");
  const rows = [];
  for (const row of xml.matchAll(/<gc:Row>([\s\S]*?)<\/gc:Row>/g)) {
    const values = {};
    for (const value of row[1].matchAll(/<gc:Value ColumnRef="([^"]+)">\s*<gc:SimpleValue>([\s\S]*?)<\/gc:SimpleValue>/g)) {
      values[value[1]] = decode(value[2]);
    }
    if (values.id) rows.push({ code: values.id, name: values.name ?? values.id });
  }
  if (!rows.length) throw new Error(`No rows read from ${relativePath}`);
  return rows;
}

function header(source) {
  return [
    "// GENERATED FILE — do not edit by hand.",
    "// Regenerate with: node scripts/einvoicing/generate-codelists.mjs <resources.zip> <spec-version>",
    `// Source: OpenPeppol PINT AE ${specVersion} resources.zip (sha256 ${zipHash})`,
    `// File: ${source}`,
    "",
  ].join("\n");
}

function emit(fileName, exportName, source, rows, { normalise } = {}) {
  const cleaned = rows.map((row) => ({ code: normalise ? normalise(row.code) : row.code, name: NAME_FIXES[row.name] ?? row.name }));
  const body = `${header(source)}export const ${exportName} = ${JSON.stringify(cleaned, null, 0).replace(/\},\{/g, "},\n  {").replace(/^\[\{/, "[\n  {").replace(/\}\]$/, "},\n]")} as const satisfies readonly { code: string; name: string }[];\n`;
  writeFileSync(path.join(outDir, fileName), body);
  console.log(`${fileName}: ${cleaned.length} codes`);
}

const inv = "trn-invoice/codelist";
const cn = "trn-creditnote/codelist";

// The published tax category list spells the margin-scheme code with a Greek
// capital Nu (U+039D) instead of the Latin "N" the schematron tests for.
const latinN = (code) => code.replace(/Ν/g, "N");

emit("countries.ts", "ISO_COUNTRIES", `${inv}/ISO3166.gc`, readGenericode(`${inv}/ISO3166.gc`));
emit("units.ts", "UNECE_UNITS", `${inv}/UNECERec20.gc`, readGenericode(`${inv}/UNECERec20.gc`));
emit("tax-categories.ts", "TAX_CATEGORY_CODES", `${inv}/Aligned-TaxCategoryCodes.gc`, readGenericode(`${inv}/Aligned-TaxCategoryCodes.gc`), { normalise: latinN });
emit("exemption-reasons.ts", "EXEMPTION_REASON_CODES", `${inv}/Aligned-TaxExemptionCodes.gc`, readGenericode(`${inv}/Aligned-TaxExemptionCodes.gc`));
emit("credit-note-reasons.ts", "CREDIT_NOTE_REASON_CODES", `${cn}/CreditReason.gc`, readGenericode(`${cn}/CreditReason.gc`));
emit("payment-means.ts", "PAYMENT_MEANS_CODES", `${inv}/UNCL4461.gc`, readGenericode(`${inv}/UNCL4461.gc`));
emit("item-types.ts", "ITEM_TYPE_CODES", `${inv}/ItemType.gc`, readGenericode(`${inv}/ItemType.gc`));
emit("transaction-types.ts", "TRANSACTION_TYPE_FLAGS", `${inv}/transactiontype.gc`, readGenericode(`${inv}/transactiontype.gc`));
emit("electronic-address-schemes.ts", "ELECTRONIC_ADDRESS_SCHEMES", `${inv}/eas.gc`, readGenericode(`${inv}/eas.gc`));
emit("invoice-type-codes.ts", "INVOICE_TYPE_CODES", `${inv}/UNCL1001-inv.gc`, readGenericode(`${inv}/UNCL1001-inv.gc`));
emit("credit-note-type-codes.ts", "CREDIT_NOTE_TYPE_CODES", `${cn}/UNCL1001-cn.gc`, readGenericode(`${cn}/UNCL1001-cn.gc`));

writeFileSync(path.join(outDir, "source.ts"), `${header("(all)")}export const CODELIST_SOURCE = { specVersion: ${JSON.stringify(specVersion)}, resourcesZipSha256: ${JSON.stringify(zipHash)} } as const;\n`);
rmSync(work, { recursive: true, force: true });
