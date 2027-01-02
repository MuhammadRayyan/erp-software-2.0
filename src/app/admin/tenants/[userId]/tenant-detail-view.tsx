"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { PageHeader } from "@/components/page-header";
import { BreadcrumbTrail } from "@/components/breadcrumb-trail";
import { EmptyState } from "@/components/empty-state";
import { SimpleList } from "@/components/simple-list";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { formatDate } from "@/core/format";
import {
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_TYPES,
  DEFAULT_TRIAL_DAYS,
  trialLastDayForLength,
  type AccountType,
  type TrialLength,
} from "@/core/admin/plans";
import { getModuleDefinition, moduleKeys, type ModuleKey } from "@/core/permissions/module-access";
import { ACCOUNT_FEATURES, type AccountFeatureDefinition, type AccountFeatureKey } from "@/core/permissions/account-features";
import type { AdminBusinessSummaryRow, TenantDetails } from "@/core/admin/tenant-service";
import { AccountActionsMenu } from "../../account-actions";
import { AccountStatusBadge, AdminSection, ChecklistCard, ModuleChecklist, TRIAL_LENGTH_OPTIONS, accountStatusOf } from "../../admin-ui";
import { BusinessesTable } from "../../businesses-table";
import Link from "@/components/ui/link";
import { SettingsTabs } from "@/components/settings-tabs";
import { setAccountTypeAction, updateAccountFeaturesAction, updateTenantModulesAction, updateTenantQuotasAction } from "../../actions";

const TYPE_OPTIONS = ACCOUNT_TYPES.map((type) => ({ value: type, label: ACCOUNT_TYPE_LABELS[type] }));

/** Asked before e-invoicing is switched off for an account's modules. */
function EinvoicingOffDialog({ open, onOpenChange, pending, onConfirm }: { open: boolean; onOpenChange: (open: boolean) => void; pending: boolean; onConfirm: () => Promise<unknown> }) {
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !pending && onOpenChange(next)}
      title="Turn off e-invoicing?"
      description="Documents waiting to go to the e-invoicing provider are held until it is switched back on."
      confirmLabel="Turn off"
      tone="warning"
      pending={pending}
      onConfirm={async () => {
        await onConfirm();
      }}
    />
  );
}

/**
 * Full or Trial. Picking a trial length sets the trial again from today, which
 * also extends an ended one; until one is picked an existing trial keeps its end.
 */
function AccountTypeSection({ details }: { details: TenantDetails }) {
  const router = useRouter();
  const plan = details.user.plan;
  const currentType: AccountType = plan.isTrial ? "trial" : "full";
  const [type, setType] = useState<AccountType>(currentType);
  // null: an existing trial keeps its end.
  const [days, setDays] = useState<TrialLength | null>(plan.isTrial ? null : DEFAULT_TRIAL_DAYS);
  const [pending, setPending] = useState(false);
  const isTrial = type === "trial";
  const keepsEnd = isTrial && currentType === "trial" && days === null;
  const dirty = type !== currentType || (isTrial && days !== null);
  const currentEnd = plan.trialLastDay
    ? `${plan.trialDaysLeft === 0 ? "Ended" : "Ends"} ${formatDate(plan.trialLastDay, "DD MMM YYYY")}`
    : "";
  const hint = !isTrial
    ? undefined
    : keepsEnd
      ? plan.trialDaysLeft ? `${plan.trialDaysLeft} ${plan.trialDaysLeft === 1 ? "day" : "days"} left` : undefined
      : `Ends ${formatDate(trialLastDayForLength(days ?? DEFAULT_TRIAL_DAYS), "DD MMM YYYY")}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    const result = await setAccountTypeAction(details.user.id, { accountType: type, trialDays: isTrial ? days ?? DEFAULT_TRIAL_DAYS : undefined });
    setPending(false);
    if (result.error) return toast.error(result.error);
    if (result.readOnly) toast.warning("Saved. The account stays read-only until it is made active in Actions.");
    else toast.success("Account type saved");
    router.refresh();
  }

  return (
    <AdminSection title="Account type">
      <form onSubmit={save} className="grid items-start gap-4 sm:grid-cols-[1fr_1fr_auto]">
        <FormField label="Account type" htmlFor="account-type">
          <Select id="account-type" ariaLabel="Account type" value={type} onValueChange={(v) => setType(v as AccountType)} options={TYPE_OPTIONS} />
        </FormField>
        {isTrial ? (
          <FormField label="Trial length" htmlFor="trial-length" hint={hint}>
            <Select
              id="trial-length"
              ariaLabel="Trial length"
              value={days === null ? "" : String(days)}
              onValueChange={(v) => setDays(v ? (Number(v) as TrialLength) : null)}
              // An existing trial shows its end until a new length is picked.
              options={currentType === "trial" ? [{ value: "", label: currentEnd }, ...TRIAL_LENGTH_OPTIONS] : TRIAL_LENGTH_OPTIONS}
              allowClear={false}
            />
          </FormField>
        ) : (
          <div className="hidden sm:block" />
        )}
        <Button type="submit" className="sm:mt-[22px]" disabled={!dirty} loading={pending}>
          Save
        </Button>
      </form>
    </AdminSection>
  );
}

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
    else toast.success("Limits saved");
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
          <Input id="max-businesses" type="number" inputMode="numeric" value={maxBusinesses} onChange={(e) => setMaxBusinesses(e.target.value)} />
        </FormField>
        <FormField label="Users" htmlFor="max-users" hint={`${usedUsers} in use`} error={errors.users}>
          <Input id="max-users" type="number" inputMode="numeric" value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} />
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
  const [confirmEinvoicingOff, setConfirmEinvoicingOff] = useState(false);
  const dirty = moduleKeys.some((m) => m !== "settings" && value.includes(m) !== initial.includes(m));
  const turnsEinvoicingOff = initial.includes("einvoicing") && !value.includes("einvoicing");

  async function save(confirmed = false) {
    if (turnsEinvoicingOff && !confirmed) return setConfirmEinvoicingOff(true);
    setPending(true);
    const result = await updateTenantModulesAction(details.user.id, value);
    setPending(false);
    setConfirmEinvoicingOff(false);
    if (result.error) return toast.error(result.error);
    toast.success("Modules saved");
    router.refresh();
  }

  return (
    <AdminSection
      title="Modules"
      actions={
        <>
          <Button variant="ghost" size="sm" onClick={() => setValue([...moduleKeys])} disabled={pending}>
            Select all
          </Button>
          <Button size="sm" onClick={() => save()} disabled={!dirty} loading={pending}>
            Save
          </Button>
        </>
      }
    >
      <ModuleChecklist value={value} onChange={setValue} disabled={pending} />
      <EinvoicingOffDialog open={confirmEinvoicingOff} onOpenChange={setConfirmEinvoicingOff} pending={pending} onConfirm={() => save(true)} />
    </AdminSection>
  );
}

type FeatureGroup = { label: string; features: AccountFeatureDefinition[] };

/** Features grouped under their module's name, or their own group ("PDFs", "Email"), in registry order. */
function featureGroups(): FeatureGroup[] {
  const groups = new Map<string, FeatureGroup>();
  for (const feature of ACCOUNT_FEATURES as readonly AccountFeatureDefinition[]) {
    const label = feature.module ? getModuleDefinition(feature.module)?.label ?? feature.module : feature.group ?? "Other";
    const group = groups.get(label) ?? { label, features: [] };
    group.features.push(feature);
    groups.set(label, group);
  }
  return [...groups.values()];
}

function FeaturesSection({ details }: { details: TenantDetails }) {
  const router = useRouter();
  const initial = details.user.features;
  const [value, setValue] = useState<Record<string, boolean>>({ ...initial });
  const [pending, setPending] = useState(false);
  const allowed = details.user.allowedModules;
  // A feature of a module the account doesn't have is off and can't be switched on.
  const available = (feature: AccountFeatureDefinition) => !feature.module || !allowed || allowed.includes(feature.module);
  const editable = (ACCOUNT_FEATURES as readonly AccountFeatureDefinition[]).filter(available);
  const dirty = editable.some((f) => value[f.key] !== initial[f.key as AccountFeatureKey]);

  async function save() {
    setPending(true);
    const result = await updateAccountFeaturesAction(details.user.id, Object.fromEntries(editable.map((f) => [f.key, value[f.key]])));
    setPending(false);
    if (result.error) return toast.error(result.error);
    toast.success("Features saved");
    router.refresh();
  }

  return (
    <AdminSection
      title="Features"
      actions={
        <Button size="sm" onClick={save} disabled={!dirty} loading={pending}>
          Save
        </Button>
      }
    >
      <div className="space-y-5">
        {featureGroups().map((group) => (
          <div key={group.label} className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">{group.label}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {group.features.map((feature) => {
                const on = available(feature);
                return (
                  <ChecklistCard
                    key={feature.key}
                    id={`feature-${feature.key}`}
                    label={feature.label}
                    checked={on && Boolean(value[feature.key])}
                    disabled={!on || pending}
                    muted={!on}
                    onCheckedChange={(next) => setValue((current) => ({ ...current, [feature.key]: next }))}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </AdminSection>
  );
}

type TeamRow = TenantDetails["subUsers"][number] & { id: string };
const roleOf = (row: TeamRow) => (row.role === "administrator" ? "Administrator" : "Standard");
const statusOfMember = (row: TeamRow) => (row.status === "active" ? "Active" : "Suspended");
const modulesOf = (row: TeamRow) => (row.role === "administrator" ? "All" : row.modules.map((key) => getModuleDefinition(key)?.label.split(" ")[0] ?? key).join(", ") || "None");
const teamSearchText = (row: TeamRow) => `${row.name} ${row.email} ${row.businessName}`;

function TeamSection({ details }: { details: TenantDetails }) {
  const accountId = details.user.id;
  const rows = useMemo(() => details.subUsers.map((user): TeamRow => ({ ...user, id: user.membershipId })), [details.subUsers]);
  const columns = useMemo(() => {
    type Cell = { row: { original: TeamRow } };
    return [
      {
        accessorKey: "name",
        header: "Name",
        enableHiding: false,
        cell: ({ row: { original: row } }: Cell) => (
          <div className="py-1.5">
            <Link href={`/admin/tenants/${accountId}/team/${row.membershipId}`} className="font-medium text-primary hover:underline">{row.name}</Link>
            <p className="text-xs text-muted-foreground">{row.email}</p>
          </div>
        ),
      },
      { accessorKey: "businessName", header: "Business" },
      { id: "role", accessorFn: roleOf, header: "Role" },
      { id: "modules", accessorFn: modulesOf, header: "Modules", meta: { wrap: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{modulesOf(row)}</span> },
      { id: "status", accessorFn: statusOfMember, header: "Status", cell: ({ row: { original: row } }: Cell) => <Badge tone={row.status === "active" ? "success" : "warning"}>{statusOfMember(row)}</Badge> },
    ];
  }, [accountId]);
  if (rows.length === 0) return <EmptyState title="No team members yet" />;
  return (
    <SimpleList
      storageKey="admin-account-team"
      rows={rows}
      columns={columns}
      noun="team members"
      searchText={teamSearchText}
      csv={[{ header: "Name", accessorKey: "name" }, { header: "Email", accessorKey: "email" }, { header: "Business", accessorKey: "businessName" }, { header: "Role", accessorFn: roleOf }, { header: "Modules", accessorFn: modulesOf }, { header: "Status", accessorFn: statusOfMember }]}
      rowHref={(row) => `/admin/tenants/${accountId}/team/${row.membershipId}`}
      minWidth="min-w-table-md"
    />
  );
}

/** A platform admin's own account has no limits: one line instead of the controls. */
function NoLimitsSection({ title }: { title: string }) {
  return (
    <AdminSection title={title}>
      <p className="text-sm text-muted-foreground">No limits</p>
    </AdminSection>
  );
}

export function TenantDetailView({ details, businessRows }: { details: TenantDetails; businessRows: AdminBusinessSummaryRow[] }) {
  const { user } = details;
  const teamCount = new Set(details.subUsers.map((u) => u.userId)).size;
  const platformAdmin = user.isSuperAdmin;

  return (
    <>
      <BreadcrumbTrail items={[{ label: "Accounts", href: "/admin" }, { label: user.name }]} />

      <PageHeader
        title={user.name}
        titleClassName="truncate"
        badges={
          <>
            <AccountStatusBadge status={accountStatusOf(user)} />
            {platformAdmin && <Badge tone="info">Platform admin</Badge>}
            {user.plan.isTrial && <Badge tone="neutral">Trial</Badge>}
          </>
        }
        meta={
          <p className="mt-1 text-xs text-muted-foreground">
            {user.email} · Created {formatDate(new Date(user.createdAt).toISOString().slice(0, 10))}
          </p>
        }
      >
        {/* A platform admin is managed on the admins page. */}
        {!platformAdmin && (
          <AccountActionsMenu
            ownerActions
            account={{ id: user.id, name: user.name, email: user.email, status: user.status, invited: user.invited, inviteSent: user.inviteSent, accountStatus: user.plan.status }}
            trigger={
              <Button variant="secondary">
                Actions <ChevronDown className="size-4" />
              </Button>
            }
          />
        )}
      </PageHeader>

      <SettingsTabs
        ariaLabel="Account sections"
        tabs={[
          {
            value: "limits",
            label: "Limits",
            content: platformAdmin ? (
              <NoLimitsSection title="Limits" />
            ) : (
              <div className="space-y-5">
                {/* Keyed so a saved type or trial end shows the new values. */}
                <AccountTypeSection key={`${user.plan.planKey}-${user.plan.trialEndsAt}`} details={details} />
                <LimitsSection key={`${user.maxBusinesses}-${user.maxUsers}`} details={details} />
              </div>
            ),
          },
          {
            value: "features",
            label: "Features",
            content: platformAdmin ? (
              <div className="space-y-5">
                <NoLimitsSection title="Modules" />
                <NoLimitsSection title="Features" />
              </div>
            ) : (
              <div className="space-y-5">
                <ModulesSection key={(user.allowedModules ?? []).join(",")} details={details} />
                <FeaturesSection
                  key={`${(user.allowedModules ?? []).join(",")}-${Object.entries(user.features).map(([k, v]) => `${k}:${v}`).join(",")}`}
                  details={details}
                />
              </div>
            ),
          },
          {
            value: "businesses",
            label: `Businesses (${businessRows.filter((b) => b.status !== "trash").length})`,
            content: <BusinessesTable rows={businessRows} ofAccount />,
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
