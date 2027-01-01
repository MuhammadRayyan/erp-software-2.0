"use client";

import { useEffect, useMemo, useState } from "react";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { SettingsShell } from "@/components/settings-shell";
import { moduleKeys, type ModuleCapabilities, type ModuleKey } from "@/core/permissions/module-access";
import { updateMembershipAction } from "./actions";
import { MemberActionsMenu } from "./member-actions-menu";
import { RoleField, type CopySource } from "./permission-editor";
import { sameRights } from "./permission-matrix";
import { saveAnswer } from "@/lib/action-result";

type Member = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: "administrator" | "standard";
  status: "registered" | "invited" | "suspended";
  isOwner: boolean;
  current: boolean;
  /** Their Standard-user permissions (kept while they're an Administrator). */
  capabilities: ModuleCapabilities;
};

const STATUS_BADGE = {
  registered: { tone: "success", label: "Active" },
  invited: { tone: "info", label: "Invited" },
  suspended: { tone: "warning", label: "Suspended" },
} as const;

export type MemberDetailProps = {
  businessId: string;
  member: Member;
  allowedModules: ModuleKey[];
  copySources: CopySource[];
  /** Where it was opened from, when not the business's own Users page (the account's page in the platform admin). */
  from?: { href: string; label: string; note?: string };
};

export function MemberDetail({ businessId, member, allowedModules, copySources, from }: MemberDetailProps) {
  const router = useRouter();
  const back = from ?? { href: `/b/${businessId}/settings/users`, label: "Users" };
  const modules = moduleKeys.filter((m) => allowedModules.includes(m));
  const locked = member.isOwner || member.current;
  const [role, setRole] = useState(member.role);
  const [capabilities, setCapabilities] = useState<ModuleCapabilities>(member.capabilities);
  const [saving, setSaving] = useState(false);

  // After a save + refresh, start again from what the server stored (e.g. switching to
  // Administrator keeps the stored Standard permissions, not the unsaved edits).
  const serverKey = JSON.stringify([member.role, member.capabilities]);
  useEffect(() => {
    setRole(member.role);
    setCapabilities(member.capabilities);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  const dirty = useMemo(
    () =>
      role !== member.role ||
      (role === "standard" && !sameRights(capabilities, member.capabilities, modules)),
    [role, capabilities, member, modules],
  );
  useUnsavedChanges(dirty && !saving);

  async function save() {
    if (role === "standard" && !modules.some((m) => (capabilities[m]?.length ?? 0) > 0)) {
      return toast.error("Choose a role.");
    }
    setSaving(true);
    const result = await saveAnswer(updateMembershipAction(
      businessId,
      member.membershipId,
      role,
      modules.filter((m) => (capabilities[m]?.length ?? 0) > 0),
      role === "standard" ? (capabilities as Record<string, string[]>) : undefined,
    ));
    setSaving(false);
    if (result.error) return toast.error(result.error);
    toast.success(`Saved ${member.name}'s access`);
    router.refresh();
  }

  const badge = STATUS_BADGE[member.status];

  return (
    <SettingsShell
      businessId={businessId}
      title={
        <span className="flex flex-wrap items-center gap-2">
          {member.name}
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </span>
      }
      description={from?.note ? `${member.email} · ${from.note}` : member.email}
      backHref={back.href}
      backLabel={back.label}
      actions={
        locked ? undefined : (
          <MemberActionsMenu
            businessId={businessId}
            member={{ membershipId: member.membershipId, userId: member.userId, name: member.name, email: member.email, status: member.status }}
            onRemoved={() => router.push(back.href)}
            trigger={
              <Button variant="secondary">
                Actions <ChevronDown className="size-4" />
              </Button>
            }
          />
        )
      }
    >
      {locked && (
        <Callout tone="info">
          {member.isOwner ? "The business owner always has full access." : "Another administrator has to change your own access."}
        </Callout>
      )}
      <RoleField
        id="member-role"
        className="w-full sm:w-80"
        role={role}
        capabilities={capabilities}
        allowedModules={allowedModules}
        copySources={copySources}
        disabled={locked}
        onChange={(next, rights) => { setRole(next); if (rights) setCapabilities(rights); }}
      />
      {!locked && (
        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          {dirty && (
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setRole(member.role);
                setCapabilities(member.capabilities);
              }}
            >
              Discard
            </Button>
          )}
          <Button onClick={save} disabled={!dirty} loading={saving}>
            Save changes
          </Button>
        </div>
      )}
    </SettingsShell>
  );
}
