import { registerJobHandler } from "@/core/jobs/runner";
import { JOB_POLL, JOB_SUBMIT, JOB_VALIDATE } from "./document-service";
import { handlePollJob, handleSubmitJob, handleValidateJob } from "./processor";

/** Registers the outbox handlers with the background runner (called from instrumentation.ts). */
export function registerEInvoiceJobHandlers() {
  registerJobHandler(JOB_VALIDATE, ({ sqlite, businessId, job }) => handleValidateJob(sqlite, businessId, job.payload as { documentId: string }));
  registerJobHandler(JOB_SUBMIT, ({ sqlite, businessId, job }) => handleSubmitJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } }));
  registerJobHandler(JOB_POLL, ({ sqlite, businessId, job }) => handlePollJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } }));
}
