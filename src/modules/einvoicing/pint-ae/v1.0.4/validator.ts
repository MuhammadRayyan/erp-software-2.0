import { existsSync } from "node:fs";
import { join } from "node:path";
import SaxonJS from "saxon-js";

export type ValidationIssue = {
  layer: "pint-ubl" | "pint-ae";
  ruleId: string;
  flag: "fatal" | "warning" | string;
  message: string;
  location?: string;
};

export type ValidationResult = {
  specificationVersion: "1.0.4";
  valid: boolean;
  issues: ValidationIssue[];
};

const ARTEFACTS = join(process.cwd(), "src", "modules", "einvoicing", "pint-ae", "v1.0.4", "artefacts");

/** True when the official artefacts were fetched (scripts/einvoicing/fetch-pint-artefacts.mjs). */
export function pintAe104ArtefactsAvailable() {
  return existsSync(join(ARTEFACTS, "pint-ubl.sef.json")) && existsSync(join(ARTEFACTS, "pint-ae.sef.json"));
}

function decodeXml(value: string) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function attribute(block: string, name: string) {
  const match = block.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? decodeXml(match[1]) : "";
}

/** Failed assertions from an SVRL report. Only `fatal` ones make the document invalid. */
function failedAssertions(svrl: string, layer: ValidationIssue["layer"]): ValidationIssue[] {
  return [...svrl.matchAll(/<svrl:failed-assert\b[\s\S]*?<\/svrl:failed-assert>/g)].map(([block]) => ({
    layer,
    ruleId: attribute(block, "id") || "SCHEMATRON",
    flag: attribute(block, "flag") || "fatal",
    message: decodeXml((block.match(/<svrl:text>([\s\S]*?)<\/svrl:text>/)?.[1] ?? "Validation failed.").replace(/<[^>]+>/g, "").trim()),
    location: attribute(block, "location") || undefined,
  }));
}

function runStylesheet(name: "pint-ubl" | "pint-ae", xml: string) {
  const result = SaxonJS.transform({
    stylesheetFileName: join(ARTEFACTS, `${name}.sef.json`),
    sourceText: xml,
    destination: "serialized",
  }, "sync") as { principalResult?: string };
  if (!result.principalResult) throw new Error(`The ${name} validator returned no report.`);
  return result.principalResult;
}

/** Runs the official PINT shared rules and the UAE rules (1.0.4) on a UBL Invoice or CreditNote. */
export function validatePintAe104(xml: string): ValidationResult {
  if (!pintAe104ArtefactsAvailable()) {
    throw new Error("PINT AE 1.0.4 validation artefacts are missing. Run: node scripts/einvoicing/fetch-pint-artefacts.mjs");
  }
  const issues = [
    ...failedAssertions(runStylesheet("pint-ubl", xml), "pint-ubl"),
    ...failedAssertions(runStylesheet("pint-ae", xml), "pint-ae"),
  ];
  return { specificationVersion: "1.0.4", valid: !issues.some((issue) => issue.flag === "fatal"), issues };
}
