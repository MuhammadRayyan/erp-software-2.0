import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Where the compiled PINT AE 1.0.4 validation artefacts live:
 * ERP_PINT_ARTEFACTS_DIR/v1.0.4 when set (the Docker image fetches them there
 * at build time), else the gitignored source folder filled by
 * scripts/einvoicing/fetch-pint-artefacts.mjs. Kept apart from validator.ts so
 * checking for them never loads Saxon-JS on the main thread.
 */
export function pintAe104ArtefactsDir() {
  const root = process.env.ERP_PINT_ARTEFACTS_DIR;
  return root
    ? join(/*turbopackIgnore: true*/ root, "v1.0.4")
    : join(/*turbopackIgnore: true*/ process.cwd(), "src", "modules", "einvoicing", "pint-ae", "v1.0.4", "artefacts");
}

/** True when the official artefacts were fetched (scripts/einvoicing/fetch-pint-artefacts.mjs). */
export function pintAe104ArtefactsAvailable() {
  const dir = pintAe104ArtefactsDir();
  return existsSync(join(dir, "pint-ubl.sef.json")) && existsSync(join(dir, "pint-ae.sef.json"));
}
