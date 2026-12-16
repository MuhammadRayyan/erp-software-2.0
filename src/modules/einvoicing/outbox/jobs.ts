import { registerJobHandler } from "@/core/jobs/runner";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import type { EInvoiceSourceType } from "@/modules/einvoicing/mapping/build-canonical";
import { JOB_BUILD, JOB_POLL, JOB_SUBMIT, JOB_VALIDATE } from "./document-service";
import { handleBuildJob, handlePollJob, handleSubmitJob, handleValidateJob } from "./processor";

/**
 * Building, validating and submitting wait, unclaimed, while the account's
 * e-invoicing module is switched off. Polling keeps running: those documents
 * are already with the provider, and their final status should still arrive.
 */
const held = { holdWhile: (businessId: string) => !eInvoicingAllowedForAccount(businessId) };

/** Registers the outbox handlers with the background runner (called from instrumentation.ts). */
export function registerEInvoiceJobHandlers() {
  registerJobHandler(JOB_BUILD, ({ sqlite, businessId, job }) => handleBuildJob(sqlite, businessId, job.payload as { sourceType: EInvoiceSourceType; sourceId: string }), held);
  registerJobHandler(JOB_VALIDATE, ({ sqlite, businessId, job }) => handleValidateJob(sqlite, businessId, job.payload as { documentId: string }), held);
  registerJobHandler(JOB_SUBMIT, ({ sqlite, businessId, job }) => handleSubmitJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } }), held);
  registerJobHandler(JOB_POLL, ({ sqlite, businessId, job }) => handlePollJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } }));
}
