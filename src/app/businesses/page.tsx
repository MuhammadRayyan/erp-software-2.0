import Link from "@/components/ui/link";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { requireUser } from "@/core/auth/session";
import { assertActiveUser } from "@/core/auth/active-user";
import { canCreateBusinesses, getAccountUsage, listArchivedBusinessesForOwner, listBusinessesForUser } from "@/core/businesses/business-service";
import { formatDate, formatRelativeOpened } from "@/core/format";
import { BusinessList } from "./business-list";
import { ImportDialog } from "./import-dialog";

export const metadata = { title: "My businesses" };

export default async function BusinessesPage() {
  const user = await requireUser();
  const account = assertActiveUser(user.id);
  const canCreate = canCreateBusinesses(account);
  const usage = getAccountUsage(user.id);
  const atBusinessLimit = Boolean(usage && usage.businesses >= usage.maxBusinesses);
  const rows = listBusinessesForUser(user.id, false, { isolateForSuperAdmin: true }).map(({ business, membership }) => ({
    id: business.id,
    name: business.name,
    country: business.country,
    currency: business.currency,
    lastOpened: formatRelativeOpened(business.lastOpenedAt),
    role: membership.role,
    isOwner: business.ownerUserId === user.id || Boolean(account.isSuperAdmin),
  }));
  // Only an owner can see, unarchive or delete their archived businesses (they count toward the limit).
  const archived = listArchivedBusinessesForOwner(user.id).map((business) => ({
    id: business.id,
    name: business.name,
    country: business.country,
    currency: business.currency,
    archivedOn: formatDate(business.updatedAt.slice(0, 10)),
  }));

  return (
    <main className="page-container mx-auto max-w-[960px]">
      <PageHeader
        title="My businesses"
        description={
          usage ? (
            <span className="tabular-nums">
              {usage.businesses} of {usage.maxBusinesses} businesses · {usage.teamMembers} of {usage.maxTeamMembers} team members
            </span>
          ) : undefined
        }
      >
        {canCreate && !atBusinessLimit ? (
          <>
            <ImportDialog />
            <Button asChild>
              <Link href="/businesses/new">
                <Plus className="size-4" /> New business
              </Link>
            </Button>
          </>
        ) : null}
      </PageHeader>
      <BusinessList businesses={rows} archived={archived} canCreate={canCreate && !atBusinessLimit} />
    </main>
  );
}
