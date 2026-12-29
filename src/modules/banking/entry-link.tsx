"use client";

import type { ReactNode } from "react";
import Link from "@/components/ui/link";
import { useOpenable } from "@/components/permissions-provider";

/** A link to the page of an entry; its plain text for somebody who may not open that page (a payslip, the opening balances). */
export function EntryLink({ href, children, ...link }: { href: string | null; className?: string; target?: "_blank"; children: ReactNode }) {
  const open = useOpenable()(href);
  return open ? <Link href={open} {...link}>{children}</Link> : children;
}
