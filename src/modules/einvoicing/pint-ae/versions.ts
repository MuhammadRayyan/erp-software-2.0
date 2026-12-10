/**
 * PINT AE releases known to this build (no imports, so any module can read
 * them without loading a generator or Saxon-JS).
 *
 * - CURRENT: what every new or rebuilt e-invoice is generated with. PINT AE
 *   1.0.5 was released on 2026-11-17 and supersedes 1.0.4.
 * - VALIDATABLE: releases whose official Schematron can still be run, so a
 *   payload already built (or sent) under an older release is checked against
 *   the rules it was built for. A document that was never sent is regenerated
 *   under CURRENT instead (upgradeStaleSpecification in outbox/document-service.ts).
 */
export const CURRENT_PINT_AE_VERSION = "1.0.5";

export const VALIDATABLE_SPEC_VERSIONS = ["1.0.5", "1.0.4"] as const;
