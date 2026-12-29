"use client";

import { usePathname } from "next/navigation";
import { Download, Mail } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { Button } from "@/components/ui/button";
import { businessOfPath } from "@/lib/way-back";

/** Instead of a message nobody could send: set up email (and come back here), or take the PDF. */
export function EmailNotConnected({ canConnect, pdfHref }: { canConnect: boolean; pdfHref?: string }) {
  const businessId = businessOfPath(usePathname());
  return (
    <div className="mt-4 space-y-5">
      <p className="text-sm">{canConnect ? "Email isn't connected yet." : "Email isn't connected yet. An administrator can set it up."}</p>
      <div className="flex flex-wrap justify-end gap-2">
        {pdfHref && (
          <Button asChild variant={canConnect ? "secondary" : "primary"}>
            <a href={pdfHref} target="_blank" rel="noreferrer"><Download className="size-4" /> Download PDF</a>
          </Button>
        )}
        {canConnect && (
          <Button asChild>
            <DetourLink href={`/b/${businessId}/settings/email`}><Mail className="size-4" /> Set up email</DetourLink>
          </Button>
        )}
      </div>
    </div>
  );
}
