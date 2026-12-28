import { requireUser } from "@/core/auth/session";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { notFound, redirect } from "next/navigation";
import { listApprovalRequests } from "@/modules/approvals/approval-service";
import { approvalsEnabled } from "@/modules/approvals/approvals-switch";
import { ApprovalsClient } from "./approvals-client";

export const metadata = {
  title: "Approval queue",
};

export default async function ApprovalsPage({
  params,
}: {
  params: Promise<{ businessId: string }>;
}) {
  const { businessId } = await params;
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) notFound();
  if (!approvalsEnabled()) redirect(`/b/${businessId}/overview`);

  const requests = listApprovalRequests(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <ApprovalsClient
      businessId={businessId}
      currentUserId={user.id}
      isAdmin={access.membership.role === "administrator"}
      requests={requests}
      serverSnapshot={columnSnapshots["approval-queue"]}
    />
  );
}
