import * as Sentry from "@sentry/nextjs";
import { configureZod } from "@/lib/plain-zod-messages";

export async function register() {
  configureZod();
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { resolveBetterAuthSecret } = await import("@/core/auth/auth-config");
    const { getTrustedOrigins } = await import("@/core/config/app-url");
    resolveBetterAuthSecret();
    getTrustedOrigins();
    await import("./sentry.server.config");

    // PDFs print through Chromium; load its driver now rather than during the first PDF request.
    void import("@/modules/document-templates/html-templates/browser-pool").then((pool) => pool.preloadHtmlPdfRenderer()).catch(() => undefined);

    const { cleanStaleScratch } = await import("@/core/db/paths");
    cleanStaleScratch();
    const { startMemoryMonitor } = await import("@/core/memory-monitor");
    const { logger } = await import("@/core/logger");
    // Every unexpected server action error (shown to the person as a plain message) goes to the error log
    // with who and where; old log lines are pruned daily.
    const { setActionErrorReporter } = await import("@/lib/action-result");
    const { logActionError, pruneOldLogs } = await import("@/core/logging/server-log");
    setActionErrorReporter((error) => void logActionError(error));
    pruneOldLogs();
    setInterval(pruneOldLogs, 86_400_000).unref();
    startMemoryMonitor((message, metadata) => {
      logger.warn(message, { metadata });
      Sentry.captureMessage(message, { level: "warning", extra: metadata });
    });

    const { finishInterruptedRestores, startDailyRestorePoints } = await import("@/core/businesses/restore-point-service");
    finishInterruptedRestores();
    // Durable background jobs (e-invoice submission, retries). Disabled with ERP_BACKGROUND_JOBS=off.
    const { startBackgroundRunner } = await import("@/core/jobs/runner");
    const { registerEInvoiceJobHandlers } = await import("@/modules/einvoicing/outbox/jobs");
    registerEInvoiceJobHandlers();
    startBackgroundRunner();
    startDailyRestorePoints();

    // Loading puppeteer-core blocks the event loop for ~0.5 s. Do it once shortly
    // after startup instead of during the first custom-template PDF request.
    if (process.env.NODE_ENV === "production") {
      setTimeout(() => void import("puppeteer-core").catch(() => undefined), 5_000).unref();
    }
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError: typeof Sentry.captureRequestError = async (err, request, context) => {
  // Capture unhandled error in Sentry
  await Sentry.captureRequestError(err, request, context);

  // Mirror correlated error to local system_logs and structured console in non-edge runtimes
  if (process.env.NEXT_RUNTIME !== "edge") {
    const { logger } = await import("@/core/logger");
    const { businessIdFromPath, userIdFromHeaders } = await import("@/core/logging/server-log");
    const requestHeaders = new Headers();
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      if (typeof value === "string") requestHeaders.set(name, value);
      else if (Array.isArray(value)) requestHeaders.set(name, value.join(", "));
    }
    logger.error(
      `Unhandled error in ${context.routeType} (${context.routePath}): ${err instanceof Error ? err.message : String(err)}`,
      {
        businessId: typeof request.path === "string" ? businessIdFromPath(request.path) : undefined,
        userId: await userIdFromHeaders(requestHeaders),
        error: err,
        metadata: {
          path: request.path,
          method: request.method,
          routePath: context.routePath,
          routeType: context.routeType,
          routerKind: context.routerKind,
          renderSource: (context as { renderSource?: string }).renderSource,
          digest: (err as { digest?: string })?.digest,
        },
      },
    );
  }
};

