import { registerJobHandler } from "@/core/jobs/runner";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { JOB_POLL, JOB_SUBMIT, JOB_VALIDATE } from "./document-service";
import { JOB_REFRESH } from "./job-kinds";
import { handleRefreshJob } from "./refresh";
import { handlePollJob, handleSubmitJob, handleValidateJob } from "./processor";

/**
 * Validating and submitting wait, unclaimed, while the account's e-invoicing
 * module is switched off. Building is not held: the snapshot is frozen at
 * posting whatever the module. Polling keeps running: those documents are
 * already with the provider, and their final status should still arrive.
 */
const held = { holdWhile: (businessId: string) => !eInvoicingAllowedForAccount(businessId) };

/** Registers the outbox handlers with the background runner (called from instrumentation.ts). */
export function registerEInvoiceJobHandlers() {
  registerJobHandler(JOB_VALIDATE, ({ sqlite, businessId, job }) => handleValidateJob(sqlite, businessId, job.payload as { documentId: string }), held);
  registerJobHandler(JOB_SUBMIT, ({ sqlite, businessId, job }) => handleSubmitJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } }), held);
  registerJobHandler(JOB_REFRESH, ({ sqlite, businessId, job }) => handleRefreshJob(sqlite, businessId, job), held);
  registerJobHandler(JOB_POLL, ({ sqlite, businessId, job }) => handlePollJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } }));
}
