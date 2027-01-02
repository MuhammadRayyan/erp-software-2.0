"use client";

import { DetourLink } from "@/components/detour-link";
import { Button } from "@/components/ui/button";

/**
 * On a receipt without an invoice, for a business registered for VAT: a payment
 * for a job makes its VAT due, and it needs a tax invoice.
 */
export function AdvanceLine({ href }: { href: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
      <p>For a job you haven&apos;t invoiced yet? VAT is due now.</p>
      <Button size="sm" variant="secondary" permission="create" permissionModule="sales" asChild><DetourLink back="cancel" href={href}>Make the invoice</DetourLink></Button>
    </div>
  );
}
