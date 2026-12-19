import { TopShell } from "@/components/top-shell";
import { AccountBanner } from "@/components/account-banner";
import { requireUser } from "@/core/auth/session";
import { accountStateForOwnerId } from "@/core/permissions/account-state";

export default async function BusinessesLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return (
    <TopShell user={user}>
      {/* The signed-in person's own account, when it is a trial or read-only. */}
      <AccountBanner account={accountStateForOwnerId(user.id)} />
      {children}
    </TopShell>
  );
}
