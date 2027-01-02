import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import Link from "@/components/ui/link";
import { GoBackButton } from "@/components/go-back-button";
import { Button } from "@/components/ui/button";

/** A page that says why there is nothing to see: not found, no right to it, not part of the plan. One look for all of them. Without `linkLabel` its button goes back, to `href` when there is nothing to go back to. */
export function MessagePage({ icon: Icon, title, children, href, linkLabel }: { icon: LucideIcon; title: string; children?: ReactNode; href: string; linkLabel?: string }) {
  return (
    <div className="grid min-h-[60dvh] place-items-center p-6">
      <div className="max-w-md text-center">
        <Icon className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
        <h1 className="mt-4 page-title">{title}</h1>
        {children && <p className="mt-2 text-sm leading-6 text-muted-foreground">{children}</p>}
        {linkLabel ? <Button asChild className="mt-5"><Link href={href}>{linkLabel}</Link></Button> : <GoBackButton href={href} className="mt-5" />}
      </div>
    </div>
  );
}
