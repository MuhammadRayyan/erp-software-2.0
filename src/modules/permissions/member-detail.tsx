"use client";

import { useEffect, useMemo, useState } from "react";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useRouter } from "next/navigation";
import { ChevronDown, Check, X } from "lucide-react";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ListTableCard } from "@/components/ui/data-table";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs } from "@/components/settings-tabs";
import {
  hasPermission,
  moduleKeys,
  type ActionKey,
  type ModuleCapabilities,
  type ModuleKey,
} from "@/core/permissions/module-access";
import { updateMembershipAction } from "./actions";
import { MemberActionsMenu } from "./member-actions-menu";
import { PermissionEditor, SelectAllClear, StartFromSelect, type CopySource } from "./permission-editor";
import { APPROVAL_OPTIONS, ROLE_OPTIONS } from "./users-list";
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
  requiresApproval: boolean;
};

type ApprovalType = { type: string; label: string; module: ModuleKey; action: ActionKey; rule: string };

const STATUS_BADGE = {
  registered: { tone: "success", label: "Active" },
  invited: { tone: "info", label: "Invited" },
  suspended: { tone: "warning", label: "Suspended" },
} as const;

function sameCaps(a: ModuleCapabilities, b: ModuleCapabilities, modules: ModuleKey[]) {
  return modules.every((m) => {
    const x = [...(a[m] ?? [])].sort();
    const y = [...(b[m] ?? [])].sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
  });
}

export type MemberDetailProps = {
  businessId: string;
  member: Member;
  allowedModules: ModuleKey[];
  copySources: CopySource[];
  /** Null while the approval process is switched off: then there is nothing to show or set. */
  approvalTypes: ApprovalType[] | null;
  /** Where it was opened from, when not the business's own Users & permissions (the account's page in the platform admin). */
  from?: { href: string; label: string; note?: string };
};

export function MemberDetail({ businessId, member, allowedModules, copySources, approvalTypes, from }: MemberDetailProps) {
  const router = useRouter();
  const back = from ?? { href: `/b/${businessId}/settings/users`, label: "Users & permissions" };
  const modules = moduleKeys.filter((m) => allowedModules.includes(m));
  const locked = member.isOwner || member.current;
  const [role, setRole] = useState(member.role);
  const [capabilities, setCapabilities] = useState<ModuleCapabilities>(member.capabilities);
  const [alwaysApproval, setAlwaysApproval] = useState(member.requiresApproval);
  const [saving, setSaving] = useState(false);

  // After a save + refresh, start again from what the server stored (e.g. switching to
  // Administrator keeps the stored Standard permissions, not the unsaved edits).
  const serverKey = JSON.stringify([member.role, member.capabilities, member.requiresApproval]);
  useEffect(() => {
    setRole(member.role);
    setCapabilities(member.capabilities);
    setAlwaysApproval(member.requiresApproval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverKey]);

  const dirty = useMemo(
    () =>
      role !== member.role ||
      (role === "standard" &&
        (alwaysApproval !== member.requiresApproval || !sameCaps(capabilities, member.capabilities, modules))),
    [role, alwaysApproval, capabilities, member, modules],
  );
  useUnsavedChanges(dirty && !saving);

  async function save() {
    if (role === "standard" && !modules.some((m) => (capabilities[m]?.length ?? 0) > 0)) {
      return toast.error("Turn on at least one module.");
    }
    setSaving(true);
    const result = await saveAnswer(updateMembershipAction(
      businessId,
      member.membershipId,
      role,
      modules.filter((m) => (capabilities[m]?.length ?? 0) > 0),
      role === "standard" ? (capabilities as Record<string, string[]>) : undefined,
      role === "standard" ? alwaysApproval : undefined,
    ));
    setSaving(false);
    if (result.error) return toast.error(result.error);
    toast.success(`Saved ${member.name}'s access`);
    router.refresh();
  }

  const badge = STATUS_BADGE[member.status];
  const isAdmin = role === "administrator";

  const permissionsTab = (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <FormField label="Role" htmlFor="member-role" className="w-full sm:w-56">
            <Select
              id="member-role"
              ariaLabel="Role"
              value={role}
              disabled={locked}
              onValueChange={(v) => setRole(v as typeof role)}
              options={ROLE_OPTIONS}
            />
          </FormField>
          {!isAdmin && !locked && (
            <FormField label="Start from" htmlFor="member-start">
              <StartFromSelect id="member-start" allowedModules={allowedModules} copySources={copySources} onApply={setCapabilities} />
            </FormField>
          )}
        </div>
        {!isAdmin && !locked && <SelectAllClear modules={modules} onChange={setCapabilities} />}
      </div>

      {isAdmin ? (
        <p className="rounded-[8px] border border-border bg-surface-raised px-4 py-3 text-[13px] text-muted-foreground">
          Administrators can do everything in this business, including managing users.
          {!locked && " Their standard permissions are kept if you switch them back."}
        </p>
      ) : (
        <PermissionEditor value={capabilities} onChange={setCapabilities} modules={modules} disabled={locked} />
      )}
    </div>
  );

  const effectiveCaps = isAdmin ? null : capabilities;
  const approvalsTab = (
    <div className="space-y-5">
      <FormField label="Their documents" htmlFor={isAdmin ? undefined : "member-approval"} className="w-full sm:w-72">
        {isAdmin ? (
          <p className="text-[13px] text-muted-foreground">Administrators never need approval.</p>
        ) : (
          <Select
            id="member-approval"
            ariaLabel="Their documents"
            value={alwaysApproval ? "always" : "rules"}
            disabled={locked}
            onValueChange={(v) => setAlwaysApproval(v === "always")}
            options={APPROVAL_OPTIONS}
          />
        )}
      </FormField>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-foreground">Approval rules and who can approve</p>
          <Link href={`/b/${businessId}/settings/users?tab=approvals`} className="text-xs font-medium text-primary hover:underline">
            Edit approval rules
          </Link>
        </div>
        <ListTableCard>
          <table className="data-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>{isAdmin || alwaysApproval ? "Their documents" : "Needs approval"}</th>
                <th>{member.name.split(" ")[0]} can approve</th>
              </tr>
            </thead>
            <tbody>
              {approvalTypes?.map((t) => {
                const blocked = !isAdmin && alwaysApproval;
                const active = member.status === "registered";
                const can = active && (isAdmin || (!blocked && allowedModules.includes(t.module) && hasPermission(effectiveCaps, t.module, t.action)));
                return (
                  <tr key={t.type}>
                    <td className="py-2 text-foreground">{t.label}</td>
                    <td className="text-muted-foreground">{isAdmin ? "Never" : alwaysApproval ? "Always" : t.rule}</td>
                    <td>
                      {can ? (
                        <span className="inline-flex items-center gap-1 text-success"><Check className="size-4" /> Yes</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-muted-foreground"><X className="size-4" /> No</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ListTableCard>
        <p className="text-xs text-muted-foreground">
          Approving comes from the Post permission. People who always need approval, or haven&apos;t signed in yet, can&apos;t approve.
        </p>
      </div>
    </div>
  );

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
      <SettingsTabs
        ariaLabel={`${member.name} sections`}
        tabs={[
          { value: "permissions", label: "Permissions", content: permissionsTab },
          ...(approvalTypes ? [{ value: "approvals", label: "Approvals", content: approvalsTab }] : []),
        ]}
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
                setAlwaysApproval(member.requiresApproval);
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
