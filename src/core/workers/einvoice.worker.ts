/**
 * Worker entry for PINT AE Schematron validation (see run-in-worker.ts).
 * Saxon-JS holds ~440 MB and 90–330 ms of CPU per document, so it never runs
 * on the main event loop.
 */
import { validatePintAe104 } from "@/modules/einvoicing/pint-ae/v1.0.4/validator";
import { serveWorkerTask } from "./worker-protocol";

serveWorkerTask({
  "einvoice.validate": (payload: { specificationVersion: string; xml: string }) => {
    if (payload.specificationVersion !== "1.0.4") throw new Error(`No validator for PINT AE ${payload.specificationVersion}.`);
    return validatePintAe104(payload.xml);
  },
});
