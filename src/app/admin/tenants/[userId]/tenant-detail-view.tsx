"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, ChevronLeft } from "lucide-react";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { ListTableCard } from "@/components/ui/data-table";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { formatDate } from "@/core/format";
import { getModuleDefinition, moduleKeys, type ModuleKey } from "@/core/permissions/module-access";
import type { AdminBusinessSummaryRow, TenantDetails } from "@/core/admin/tenant-service";
import { AccountActionsMenu } from "../../account-actions";
import { AdminSection, ModuleChecklist } from "../../admin-ui";
import { BusinessesTable } from "../../businesses-table";
import { SettingsTabs } from "@/components/settings-tabs";
import { updateTenantModulesAction, updateTenantQuotasAction } from "../../actions";

function LimitsSection({ details }: { details: TenantDetails }) {
  const router = useRouter();
  const [maxBusinesses, setMaxBusinesses] = useState(String(details.user.maxBusinesses));
  const [maxUsers, setMaxUsers] = useState(String(details.user.maxUsers));
  const [errors, setErrors] = useState<{ businesses?: string; users?: string }>({});
  const [pending, setPending] = useState(false);
  const usedBusinesses = details.businesses.filter((b) => b.status !== "trash").length;
  const usedUsers = new Set(details.subUsers.map((u) => u.userId)).size;
  const dirty = maxBusinesses !== String(details.user.maxBusinesses) || maxUsers !== String(details.user.maxUsers);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const b = Number(maxBusinesses);
    const u = Number(maxUsers);
    const next: typeof errors = {};
    if (!Number.isInteger(b) || b < 1 || b > 1000) next.businesses = "Enter a whole number from 1 to 1000.";
    if (!Number.isInteger(u) || u < 1 || u > 10000) next.users = "Enter a whole number from 1 to 10000.";
    setErrors(next);
    if (Object.keys(next).length) return;
    setPending(true);
    const result = await updateTenantQuotasAction(details.user.id, { maxBusinesses: b, maxUsers: u });
    setPending(false);
    if (result.error) return toast.error(result.error);
    if (result.belowUsage) toast.warning("Limits saved. The account already uses more than this; nothing is removed.");
    else toast.success("Limits saved.");
    router.refresh();
  }

  return (
    <AdminSection title="Limits">
      <form onSubmit={save} className="grid items-start gap-4 sm:grid-cols-[1fr_1fr_auto]">
        <FormField
          label="Businesses"
          htmlFor="max-businesses"
          hint={`${usedBusinesses} in use`}
          error={errors.businesses}
        >
          <Input id="max-businesses" type="number" min={1} value={maxBusinesses} onChange={(e) => setMaxBusinesses(e.target.value)} />
        </FormField>
        <FormField label="Team members" htmlFor="max-users" hint={`${usedUsers} in use`} error={errors.users}>
          <Input id="max-users" type="number" min={1} value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} />
        </FormField>
        <Button type="submit" className="sm:mt-[22px]" disabled={!dirty} loading={pending}>
          Save
        </Button>
      </form>
      {(Number(maxBusinesses) < usedBusinesses || Number(maxUsers) < usedUsers) && (
        <p className="mt-3 text-xs text-warning">
          This is below what the account already uses. Nothing is removed; they just can&apos;t add more.
        </p>
      )}
    </AdminSection>
  );
}

function ModulesSection({ details }: { details: TenantDetails }) {
  const router = useRouter();
  const initial = useMemo(() => details.user.allowedModules ?? [...moduleKeys], [details.user.allowedModules]);
  const [value, setValue] = useState<ModuleKey[]>(initial);
  const [pending, setPending] = useState(false);
  const dirty = moduleKeys.some((m) => m !== "settings" && value.includes(m) !== initial.includes(m));

  async function save() {
    setPending(true);
    const result = await updateTenantModulesAction(details.user.id, value);
    setPending(false);
    if (result.error) return toast.error(result.error);
    toast.success("Modules saved.");
    router.refresh();
  }

  return (
    <AdminSection
      title="Modules"
      description="What this account's businesses can use. Turned-off modules are hidden for everyone in them."
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={() => setValue([...moduleKeys])} disabled={pending}>
            Select all
          </Button>
          <Button size="sm" onClick={save} disabled={!dirty} loading={pending}>
            Save
          </Button>
        </>
      }
    >
      <ModuleChecklist value={value} onChange={setValue} disabled={pending} />
    </AdminSection>
  );
}

function TeamSection({ details }: { details: TenantDetails }) {
  const rows = details.subUsers;
  return (
    <section>
      <ListTableCard>
        {rows.length === 0 ? (
          <div className="px-4 py-10 text-center text-sm text-muted-foreground">No team members yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-md">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Business</th>
                  <th>Role</th>
                  <th>Modules</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={`${u.userId}-${u.businessId}`}>
                    <td className="py-2">
                      <p className="font-medium text-foreground">{u.name}</p>
                      <p className="text-xs text-muted-foreground">{u.email}</p>
                    </td>
                    <td>{u.businessName}</td>
                    <td>{u.role === "administrator" ? "Administrator" : "Standard"}</td>
                    <td className="col-wrap text-muted-foreground">
                      {u.role === "administrator"
                        ? "All"
                        : u.modules.map((m) => getModuleDefinition(m)?.label.split(" ")[0] ?? m).join(", ") || "None"}
                    </td>
                    <td>
                      <Badge tone={u.status === "active" ? "success" : "warning"}>
                        {u.status === "active" ? "Active" : "Suspended"}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListTableCard>
    </section>
  );
}

export function TenantDetailView({ details, businessRows }: { details: TenantDetails; businessRows: AdminBusinessSummaryRow[] }) {
  const { user } = details;
  const state = user.status === "suspended" ? "suspended" : user.invited ? "invited" : "active";
  const badge = {
    active: { tone: "success", label: "Active" },
    invited: { tone: "info", label: "Invited" },
    suspended: { tone: "warning", label: "Suspended" },
  } as const;
  const teamCount = new Set(details.subUsers.map((u) => u.userId)).size;

  return (
    <>
      <Link
        href="/admin"
        className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronLeft className="size-3.5" /> Accounts
      </Link>

      <PageHeader
        title={user.name}
        titleClassName="truncate"
        badges={<Badge tone={badge[state].tone}>{badge[state].label}</Badge>}
        description={<>{user.email} · Created {formatDate(new Date(user.createdAt).toISOString().slice(0, 10))}</>}
      >
        <AccountActionsMenu
          account={{ id: user.id, name: user.name, email: user.email, status: user.status, invited: user.invited }}
          trigger={
            <Button variant="secondary">
              Actions <ChevronDown className="size-4" />
            </Button>
          }
        />
      </PageHeader>

      <SettingsTabs
        ariaLabel="Account sections"
        tabs={[
          {
            value: "permissions",
            label: "Permissions",
            content: (
              <div className="space-y-5">
                <LimitsSection details={details} />
                <ModulesSection details={details} />
              </div>
            ),
          },
          {
            value: "businesses",
            label: `Businesses (${businessRows.length})`,
            content: <BusinessesTable rows={businessRows} compact />,
          },
          {
            value: "team",
            label: `Team (${teamCount})`,
            content: <TeamSection details={details} />,
          },
        ]}
      />
    </>
  );
}
