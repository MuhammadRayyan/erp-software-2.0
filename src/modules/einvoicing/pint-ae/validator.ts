import { join } from "node:path";
import SaxonJS from "saxon-js";
import { pintArtefactsAvailable, pintArtefactsDir } from "./artefacts-path";
import { VALIDATABLE_SPEC_VERSIONS } from "./versions";

export type ValidationIssue = {
  layer: "pint-ubl" | "pint-ae";
  ruleId: string;
  flag: "fatal" | "warning" | string;
  message: string;
  location?: string;
};

export type ValidationResult = {
  specificationVersion: string;
  valid: boolean;
  issues: ValidationIssue[];
};

export { pintArtefactsAvailable };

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

function runStylesheet(version: string, name: "pint-ubl" | "pint-ae", xml: string) {
  const result = SaxonJS.transform({
    stylesheetFileName: join(pintArtefactsDir(version), `${name}.sef.json`),
    sourceText: xml,
    destination: "serialized",
  }, "sync") as { principalResult?: string };
  if (!result.principalResult) throw new Error(`The ${name} validator returned no report.`);
  return result.principalResult;
}

/**
 * Runs the official PINT shared rules and the UAE rules of `version` on a UBL
 * Invoice or CreditNote. A payload is always checked with the artefacts of the
 * version it was generated for. Throws when the artefacts are missing.
 */
export function validatePintAe(version: string, xml: string): ValidationResult {
  if (!(VALIDATABLE_SPEC_VERSIONS as readonly string[]).includes(version)) throw new Error(`No validator for PINT AE ${version}.`);
  if (!pintArtefactsAvailable(version)) {
    throw new Error(`PINT AE ${version} validation artefacts are missing. Run: node scripts/einvoicing/fetch-pint-artefacts.mjs`);
  }
  const issues = [
    ...failedAssertions(runStylesheet(version, "pint-ubl", xml), "pint-ubl"),
    ...failedAssertions(runStylesheet(version, "pint-ae", xml), "pint-ae"),
  ];
  return { specificationVersion: version, valid: !issues.some((issue) => issue.flag === "fatal"), issues };
}
