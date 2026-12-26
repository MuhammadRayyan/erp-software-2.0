"use client";

import { useEffect, useState } from "react";
import Link from "@/components/ui/link";
import { useParams } from "next/navigation";
import { captureBrowserException } from "@/lib/browser-error-tracking";
import { reportClientError } from "@/lib/report-client-error";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Shown when a section of the app fails to load. Says what failed in plain
 * words, offers to try again or go to the Overview, and keeps the technical
 * message (and the reference used in error tracking) behind "Show details".
 */
export function SectionError({
  label,
  error,
  reset,
}: {
  /** What failed, e.g. "sales" or "your settings". */
  label: string;
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const params = useParams<{ businessId?: string }>();

  useEffect(() => {
    captureBrowserException(error);
    reportClientError(error);
  }, [error]);

  return (
    <div className="page-container">
      <div role="alert" className="mx-auto mt-8 max-w-lg rounded-lg border border-border bg-surface-raised p-6 text-center shadow-xs">
        <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-danger/10 text-danger">
          <TriangleAlert className="size-5" aria-hidden="true" />
        </div>
        <h1 className="mt-3 text-lg font-semibold text-foreground">We couldn&apos;t load {label}</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">
          Nothing was changed. Try again; if it keeps happening, send the details below to your administrator.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button onClick={() => reset()}>Try again</Button>
          {params?.businessId ? (
            <Button asChild variant="secondary">
              <Link href={`/b/${params.businessId}/overview`}>Go to overview</Link>
            </Button>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setShowDetails((value) => !value)}
          aria-expanded={showDetails}
          className="mt-4 text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {showDetails ? "Hide details" : "Show details"}
        </button>
        {showDetails ? (
          <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-muted px-3 py-2 text-left font-mono text-[11.5px] text-muted-foreground">
            {error.message || "No message"}
            {error.digest ? `\nReference: ${error.digest}` : ""}
          </pre>
        ) : null}
      </div>
    </div>
  );
}
