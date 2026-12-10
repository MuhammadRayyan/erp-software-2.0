import type { CanonicalDocument } from "@/modules/einvoicing/domain/canonical";
import { generatePintAe104Xml } from "./v1.0.4/xml-generator";
import { generatePintAe105Xml } from "./v1.0.5/xml-generator";
import { CURRENT_PINT_AE_VERSION } from "./versions";

export { CURRENT_PINT_AE_VERSION };

/**
 * PINT AE versions this build can generate (plan principle 7). Every document
 * records the version it was built with; a new release is a new folder plus an
 * entry here (and a pinned entry in scripts/einvoicing/fetch-pint-artefacts.mjs).
 * Validation runs in the e-invoice worker (see outbox/validation.ts).
 *
 * 1.0.4 stays registered but retired: it is never used for a new document, only
 * to reproduce a stored 1.0.4 snapshot (audit, golden test). Documents built
 * under 1.0.4 that were never sent are regenerated as 1.0.5 (upgradeStaleSpecification in outbox/document-service.ts);
 * sent ones keep their stored XML (database triggers make it immutable).
 */
const SPEC_VERSIONS = {
  "1.0.4": { generate: generatePintAe104Xml, retired: true },
  "1.0.5": { generate: generatePintAe105Xml, retired: false },
} as const satisfies Record<string, { generate: (doc: CanonicalDocument) => string; retired: boolean }>;

type SpecVersion = keyof typeof SPEC_VERSIONS;

export function isSupportedSpecVersion(version: string): version is SpecVersion {
  return Object.prototype.hasOwnProperty.call(SPEC_VERSIONS, version);
}

/**
 * XML of a snapshot under the version it records. New and rebuilt documents
 * always carry CURRENT_PINT_AE_VERSION; `allowRetired` is for reproducing an
 * old snapshot only, so a stale version can never slip into a new payload.
 */
export function generateXml(doc: CanonicalDocument, options: { allowRetired?: boolean } = {}): string {
  if (!isSupportedSpecVersion(doc.specificationVersion)) {
    throw new Error(`PINT AE ${doc.specificationVersion} is not supported by this version of the app.`);
  }
  const spec = SPEC_VERSIONS[doc.specificationVersion];
  if (spec.retired && !options.allowRetired) {
    throw new Error(`PINT AE ${doc.specificationVersion} is retired; e-invoices are generated as PINT AE ${CURRENT_PINT_AE_VERSION}.`);
  }
  return spec.generate(doc);
}
