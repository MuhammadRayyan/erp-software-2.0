import * as Sentry from "@sentry/nextjs";

// Session Replay is left out: it added ~156 KB (gzipped) to every page, and its
// recordings had to mask all text and inputs anyway. Errors and traces remain.
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN || "https://e2842b2814fadaa6c5422a6694b0b390@o4511977766191104.ingest.de.sentry.io/4511977771302992",
  tracesSampleRate: process.env.NODE_ENV === "development" ? 1.0 : 0.1,
  enableLogs: true,
});
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
