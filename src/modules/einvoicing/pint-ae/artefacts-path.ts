import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Where the compiled PINT AE validation artefacts of `version` live:
 * ERP_PINT_ARTEFACTS_DIR/v<version> when set (the Docker image fetches them
 * there at build time), else the gitignored source folder
 * pint-ae/v<version>/artefacts filled by scripts/einvoicing/fetch-pint-artefacts.mjs.
 * Kept apart from validator.ts so checking for them never loads Saxon-JS on
 * the main thread.
 */
export function pintArtefactsDir(version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid PINT AE version "${version}".`);
  const root = process.env.ERP_PINT_ARTEFACTS_DIR;
  return root
    ? join(/*turbopackIgnore: true*/ root, `v${version}`)
    : join(/*turbopackIgnore: true*/ process.cwd(), "src", "modules", "einvoicing", "pint-ae", `v${version}`, "artefacts");
}

/** True when the official artefacts of `version` were fetched (scripts/einvoicing/fetch-pint-artefacts.mjs). */
export function pintArtefactsAvailable(version: string) {
  let dir: string;
  try {
    dir = pintArtefactsDir(version);
  } catch {
    return false;
  }
  return existsSync(join(dir, "pint-ubl.sef.json")) && existsSync(join(dir, "pint-ae.sef.json"));
}
