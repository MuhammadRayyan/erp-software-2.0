"use client";

import type { ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";

/** The red line over a document whose e-invoice went wrong. The E-invoice tab says it itself. */
export function EInvoiceNotice({ tab, children }: { tab: string; children: ReactNode }) {
  if (useSearchParams().get("tab") === tab) return null;
  return (
    <Callout tone="danger" icon={AlertTriangle} role="status" className="no-print mb-4">
      {children}{" "}
      <Link href={`?tab=${tab}`} scroll={false} className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline">
        Review <ChevronRight className="size-3.5" aria-hidden />
      </Link>
    </Callout>
  );
}
