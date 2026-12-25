/**
 * Audit trail vocabulary, shared by the server (audit-service) and the
 * platform admin's audit log page. No server imports here.
 */
export type AuditActorKind = "user" | "platform_admin" | "system";

export const AUDIT_ACTIONS = {
  "business.created": "Business created",
  "business.renamed": "Business renamed",
  "business.archived": "Business archived",
  "business.unarchived": "Business unarchived",
  "business.deleted": "Business deleted",
  "business.restored": "Deleted business restored",
  "business.purged": "Business permanently deleted",
  "business.suspended": "Business suspended",
  "business.reactivated": "Business reactivated",
  "business.backup_downloaded": "Backup downloaded",
  "business.restore_point_created": "Restore point created",
  "business.restore_point_deleted": "Restore point deleted",
  "business.restored_to_point": "Restored to an earlier point",
  "business.backup_imported": "Backup imported",
  "business.manager_imported": "Manager.io file imported",
  "business.admin_viewed": "Platform admin viewed business",
  "member.invited": "Team member invited",
  "member.added": "Team member added",
  "member.removed": "Team member removed",
  "member.access_changed": "Access changed",
  "member.suspended": "Team member suspended",
  "member.reactivated": "Team member reactivated",
  "member.invite_resent": "Invite resent",
  "member.invite_link_created": "Invite link copied",
  "member.password_reset_sent": "Password reset emailed",
  "member.password_reset_link_created": "Password reset link copied",
  "account.created": "Account created",
  "account.limits_changed": "Account limits changed",
  "account.modules_changed": "Account modules changed",
  "account.type_changed": "Account type changed",
  "account.trial_changed": "Trial end changed",
  /** Before 2026-12-18 (plans); kept so old entries read well. */
  "account.plan_changed": "Account plan changed",
  "account.read_only": "Account made read-only",
  "account.writable": "Account made active",
  "account.suspended": "Account suspended",
  "account.reactivated": "Account reactivated",
  "account.password_reset": "Account password reset",
  "account.invite_sent": "Account invite sent",
  "account.password_reset_sent": "Account reset link sent",
  "account.features_changed": "Account features changed",
  "account.owner_updated": "Account owner edited",
  "account.deleted": "Account deleted",
  "platform_admin.added": "Platform admin added",
  "platform_admin.removed": "Platform admin removed",
  "platform_admin.invite_sent": "Platform admin invite sent",
  "platform.settings_changed": "Platform settings changed",
  "activity_log.purged": "Activity log purged",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export function auditActionLabel(action: string) {
  return (AUDIT_ACTIONS as Record<string, string>)[action] ?? action;
}


export type AuditEventRow = {
  id: string;
  at: string;
  action: string;
  actionLabel: string;
  actorKind: AuditActorKind;
  actorUserId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  businessId: string | null;
  businessName: string | null;
  targetType: string | null;
  targetId: string | null;
  targetName: string | null;
  ip: string | null;
  metadata: Record<string, unknown> | null;
};

