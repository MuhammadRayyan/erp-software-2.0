import { pintArtefactsAvailable } from "@/modules/einvoicing/pint-ae/artefacts-path";
import type { ValidationIssue, ValidationResult } from "@/modules/einvoicing/pint-ae/validator";
import { VALIDATABLE_SPEC_VERSIONS } from "@/modules/einvoicing/pint-ae/versions";

/**
 * Official Schematron validation of a generated payload (plan 6.2 step 5).
 * Runs in the e-invoice worker thread; ERP_EINVOICE_VALIDATION=inline runs it
 * on the calling thread (tests and scripts only).
 */
type SchematronStatus = "pending" | "passed" | "failed" | "unavailable" | "error";

export type SchematronRecord = {
  status: SchematronStatus;
  specificationVersion: string;
  /** The payload this result belongs to; a rebuilt payload needs a new validation. */
  payloadHash: string | null;
  issues: ValidationIssue[];
  checkedAt: string | null;
  message?: string;
};

export function pendingSchematron(specificationVersion: string, payloadHash: string): SchematronRecord {
  return { status: "pending", specificationVersion, payloadHash, issues: [], checkedAt: null };
}

export function validatorAvailable(specificationVersion: string) {
  return (VALIDATABLE_SPEC_VERSIONS as readonly string[]).includes(specificationVersion) && pintArtefactsAvailable(specificationVersion);
}

export async function runSchematron(specificationVersion: string, xml: string, payloadHash: string, now = new Date()): Promise<SchematronRecord> {
  const base = { specificationVersion, payloadHash, checkedAt: now.toISOString() };
  if (!validatorAvailable(specificationVersion)) {
    return { ...base, status: "unavailable", issues: [], message: `The official PINT AE ${specificationVersion} validator is not installed on this server (run scripts/einvoicing/fetch-pint-artefacts.mjs).` };
  }
  try {
    let result: ValidationResult;
    if (process.env.ERP_EINVOICE_VALIDATION === "inline") {
      const { validatePintAe } = await import("@/modules/einvoicing/pint-ae/validator");
      result = validatePintAe(specificationVersion, xml);
    } else {
      const { runInWorker } = await import("@/core/workers/run-in-worker");
      result = await runInWorker<ValidationResult>("einvoice.worker", "einvoice.validate", { specificationVersion, xml }, { timeoutMs: 2 * 60_000 });
    }
    return { ...base, status: result.valid ? "passed" : "failed", issues: result.issues };
  } catch (error) {
    return { ...base, status: "error", issues: [], message: error instanceof Error ? error.message : String(error) };
  }
}

/** Fatal Schematron issues as short messages, for the register and the document panel. */
export function fatalIssues(record: SchematronRecord | null | undefined) {
  return (record?.issues ?? []).filter((issue) => issue.flag === "fatal");
}
