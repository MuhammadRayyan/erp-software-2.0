import "server-only";

import { BackLink } from "@/components/back-link";
import { BreadcrumbTrail, type BreadcrumbItem } from "@/components/breadcrumb-trail";
import { pageSearch } from "@/lib/open-saved";
import { wayBackOf } from "@/lib/way-back";
import { wayBackLabel } from "@/modules/shared/way-back-label";

/** The top of a page: where it is in the menu or, opened from another page, the way back there by name ("← INV-00055"). */
export async function Breadcrumbs({ items, businessId, className }: { items: BreadcrumbItem[]; businessId: string; className?: string }) {
  const back = wayBackOf(await pageSearch(), businessId);
  if (!back) return <BreadcrumbTrail items={items} businessId={businessId} className={className} />;
  return <BackLink href={back.href}>{await wayBackLabel(businessId, back.href)}</BackLink>;
}

/** The same for a page that names one page above it instead of a path. */
export async function PageBackLink({ businessId, href, children }: { businessId: string; href: string; children: React.ReactNode }) {
  const back = wayBackOf(await pageSearch(), businessId);
  return <BackLink href={back?.href ?? href}>{back ? await wayBackLabel(businessId, back.href) : children}</BackLink>;
}
