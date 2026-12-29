import type { ReactNode } from "react";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";

/** A name or number in a report: a link, or plain text where this person may not go (`openableLinks` says null). */
export function OpenableLink({ href, className, children }: { href: string | null; className?: string; children: ReactNode }) {
  return href ? <Link href={href} className={cn("text-primary hover:underline", className)}>{children}</Link> : <span className={className}>{children}</span>;
}
