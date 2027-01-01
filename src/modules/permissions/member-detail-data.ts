import "server-only";

import { listBusinessUsers } from "@/core/permissions/membership-service";
import { getBusinessAccess } from "@/core/permissions/permissions";
import type { MemberDetailProps } from "./member-detail";

/**
 * One team member's access as an administrator of the business edits it, or
 * the platform admin from the account's page: within the modules the account
 * has. Null when the viewer is neither, or there is no such member.
 */
export function getMemberDetail(businessId: string, viewerUserId: string, membershipId: string): Omit<MemberDetailProps, "from"> | null {
  const access = getBusinessAccess(businessId, viewerUserId);
  if (!access || access.membership.role !== "administrator") return null;
  const all = listBusinessUsers(businessId, viewerUserId);
  const row = all.find((entry) => entry.membership.id === membershipId);
  if (!row) return null;

  return {
    businessId,
    member: {
      membershipId: row.membership.id,
      userId: row.user.id,
      name: row.user.name,
      email: row.user.email,
      role: row.membership.role,
      status: row.invitationStatus,
      isOwner: Boolean(row.isOwner),
      current: row.user.id === viewerUserId,
      capabilities: row.standardCapabilities,
    },
    allowedModules: access.allowedModules,
    copySources: all
      .filter((entry) => entry.membership.id !== membershipId && entry.membership.role === "standard")
      .map((entry) => ({ id: entry.user.id, name: entry.user.name, capabilities: entry.standardCapabilities })),
  };
}
