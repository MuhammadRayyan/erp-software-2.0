import type { CanonicalDocument } from "@/modules/einvoicing/domain/canonical";
import { generatePintAe104Xml } from "./v1.0.4/xml-generator";

/**
 * PINT AE versions this build can generate (plan principle 7). Every document
 * records the version it was built with; a new release is a new folder plus an
 * entry here. Validation runs in the e-invoice worker (see validation.ts).
 */
export const SPEC_VERSIONS = {
  "1.0.4": { generate: generatePintAe104Xml },
} as const satisfies Record<string, { generate: (doc: CanonicalDocument) => string }>;

export type SpecVersion = keyof typeof SPEC_VERSIONS;
export const DEFAULT_SPEC_VERSION: SpecVersion = "1.0.4";

export function isSupportedSpecVersion(version: string): version is SpecVersion {
  return Object.prototype.hasOwnProperty.call(SPEC_VERSIONS, version);
}

export function generateXml(doc: CanonicalDocument): string {
  if (!isSupportedSpecVersion(doc.specificationVersion)) {
    throw new Error(`PINT AE ${doc.specificationVersion} is not supported by this version of the app.`);
  }
  return SPEC_VERSIONS[doc.specificationVersion].generate(doc);
}
