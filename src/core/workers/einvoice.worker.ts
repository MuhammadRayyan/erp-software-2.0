/**
 * Worker entry for PINT AE Schematron validation (see run-in-worker.ts).
 * Saxon-JS holds ~440 MB and 90–330 ms of CPU per document, so it never runs
 * on the main event loop. The payload is checked against the artefacts of the
 * PINT AE version it was generated for.
 */
import { validatePintAe } from "@/modules/einvoicing/pint-ae/validator";
import { serveWorkerTask } from "./worker-protocol";

serveWorkerTask({
  "einvoice.validate": (payload: { specificationVersion: string; xml: string }) => validatePintAe(payload.specificationVersion, payload.xml),
});
