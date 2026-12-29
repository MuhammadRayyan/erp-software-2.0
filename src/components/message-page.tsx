import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import Link from "@/components/ui/link";
import { Button } from "@/components/ui/button";

/** A page that says why there is nothing to see: not found, no right to it, not part of the plan. One look for all of them. */
export function MessagePage({ icon: Icon, title, children, href, linkLabel }: { icon: LucideIcon; title: string; children: ReactNode; href: string; linkLabel: string }) {
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6">
      <div className="max-w-md text-center">
        <Icon className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
        <h1 className="mt-4 page-title">{title}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{children}</p>
        <Button asChild className="mt-5"><Link href={href}>{linkLabel}</Link></Button>
      </div>
    </div>
  );
}
