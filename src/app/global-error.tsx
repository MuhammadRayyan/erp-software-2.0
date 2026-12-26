"use client";

import { captureBrowserException } from "@/lib/browser-error-tracking";
import { reportClientError } from "@/lib/report-client-error";
import NextError from "next/error";
import { useEffect } from "react";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  useEffect(() => {
    captureBrowserException(error);
    reportClientError(error);
  }, [error]);

  return (
    <html>
      <body>
        <NextError statusCode={500} />
      </body>
    </html>
  );
}
