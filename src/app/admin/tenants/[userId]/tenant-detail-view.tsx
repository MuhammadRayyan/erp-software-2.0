"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { PageHeader } from "@/components/page-header";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { EmptyState } from "@/components/empty-state";
import { ListTableCard } from "@/components/ui/data-table";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { formatDate } from "@/core/format";
import { cn } from "@/lib/cn";
import { DEFAULT_TRIAL_DAYS, PLAN_KEYS, PLANS, planOf, trialLastDayForLength, type PlanKey } from "@/core/admin/plans";
import { Select } from "@/components/ui/select";
import { getModuleDefinition, moduleKeys, type ModuleKey } from "@/core/permissions/module-access";
import { ACCOUNT_FEATURES, type AccountFeatureDefinition, type AccountFeatureKey } from "@/core/permissions/account-features";
import type { AdminBusinessSummaryRow, TenantDetails } from "@/core/admin/tenant-service";
import { AccountActionsMenu } from "../../account-actions";
import { AccountStatusBadge, AdminSection, ModuleChecklist, accountStatusOf } from "../../admin-ui";
import { BusinessesTable } from "../../businesses-table";
import { SettingsTabs } from "@/components/settings-tabs";
import { updateAccountFeaturesAction, updateAccountPlanAction, updateTenantModulesAction, updateTenantQuotasAction } from "../../actions";

const PLAN_OPTIONS = PLAN_KEYS.map((key) => ({ value: key, label: PLANS[key].label }));

/** Asked before e-invoicing is switched off for an account (by its modules or by a plan without it). */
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

function PlanSection({ details }: { details: TenantDetails }) {
  const router = useRouter();
  const current = details.user.plan;
  const initialLastDay = current.trialLastDay ?? "";
  const [planKey, setPlanKey] = useState<PlanKey>(current.planKey);
  const [lastDay, setLastDay] = useState(initialLastDay || trialLastDayForLength(DEFAULT_TRIAL_DAYS));
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [confirmEinvoicingOff, setConfirmEinvoicingOff] = useState(false);
  const isTrial = planKey === "trial";
  const dirty = planKey !== current.planKey || (isTrial && lastDay !== initialLastDay);
  // Every plan but Custom sets the modules; one without e-invoicing switches it off.
  const hasEinvoicing = !details.user.allowedModules || details.user.allowedModules.includes("einvoicing");
  const planModules = PLANS[planKey].modules;
  const turnsEinvoicingOff = planKey !== current.planKey && hasEinvoicing && planModules !== null && !planModules.includes("einvoicing");

  async function save(e?: React.FormEvent, confirmed = false) {
    e?.preventDefault();
    if (isTrial && !/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return setError("Enter a date.");
    if (turnsEinvoicingOff && !confirmed) return setConfirmEinvoicingOff(true);
    setError("");
    setPending(true);
    const result = await updateAccountPlanAction(details.user.id, { planKey, trialLastDay: isTrial ? lastDay : null });
    setPending(false);
    setConfirmEinvoicingOff(false);
    if (result.error) return toast.error(result.error);
    if (result.belowUsage) toast.warning("Plan saved. The account already uses more than this; nothing is removed.");
    else toast.success("Plan saved");
    router.refresh();
  }

  const trialHint = current.isTrial && current.trialLastDay && planKey === "trial"
    ? current.readOnlyReason === "trial_ended"
      ? "Ended"
      : `${current.trialDaysLeft} ${current.trialDaysLeft === 1 ? "day" : "days"} left`
    : undefined;

  return (
    <AdminSection title="Plan">
      <form onSubmit={save} className="grid items-start gap-4 sm:grid-cols-[1fr_1fr_auto]">
        <FormField label="Plan" htmlFor="account-plan">
          <Select id="account-plan" ariaLabel="Plan" value={planKey} onValueChange={(v) => setPlanKey(v as PlanKey)} options={PLAN_OPTIONS} />
        </FormField>
        {isTrial ? (
          <FormField label="Last day" htmlFor="trial-last-day" hint={trialHint} error={error}>
            <Input id="trial-last-day" type="date" value={lastDay} onChange={(e) => setLastDay(e.target.value)} />
          </FormField>
        ) : (
          <div className="hidden sm:block" />
        )}
        <Button type="submit" className="sm:mt-[22px]" disabled={!dirty} loading={pending}>
          Save
        </Button>
      </form>
      <EinvoicingOffDialog open={confirmEinvoicingOff} onOpenChange={setConfirmEinvoicingOff} pending={pending} onConfirm={() => save(undefined, true)} />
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
  // Only Custom is edited by hand; the other plans set these.
  const locked = details.user.plan.planKey !== "custom";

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
          <Input id="max-businesses" type="number" min={1} value={maxBusinesses} disabled={locked} onChange={(e) => setMaxBusinesses(e.target.value)} />
        </FormField>
        <FormField label="Users" htmlFor="max-users" hint={`${usedUsers} in use`} error={errors.users}>
          <Input id="max-users" type="number" min={1} value={maxUsers} disabled={locked} onChange={(e) => setMaxUsers(e.target.value)} />
        </FormField>
        {/* Hidden, not removed, on a set plan so the fields line up with the Plan card above. */}
        <Button
          type="submit"
          className={cn("sm:mt-[22px]", locked && "max-sm:hidden sm:invisible")}
          disabled={!dirty || locked}
          loading={pending}
        >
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
  const locked = details.user.plan.planKey !== "custom";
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
        locked ? undefined : (
          <>
            <Button variant="ghost" size="sm" onClick={() => setValue([...moduleKeys])} disabled={pending}>
              Select all
            </Button>
            <Button size="sm" onClick={() => save()} disabled={!dirty} loading={pending}>
              Save
            </Button>
          </>
        )
      }
    >
      <ModuleChecklist value={value} onChange={setValue} disabled={pending || locked} />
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
                const checked = on && Boolean(value[feature.key]);
                const id = `feature-${feature.key}`;
                return (
                  <label
                    key={feature.key}
                    htmlFor={id}
                    className={cn(
                      "flex cursor-pointer items-center gap-2.5 rounded-[8px] border border-border px-3 py-2.5 transition-colors hover:bg-surface-muted",
                      checked && "border-primary/40 bg-primary/5",
                      (!on || pending) && "cursor-default hover:bg-transparent",
                    )}
                  >
                    <Checkbox
                      id={id}
                      checked={checked}
                      disabled={!on || pending}
                      onCheckedChange={(next) => setValue((current) => ({ ...current, [feature.key]: next === true }))}
                    />
                    <span className={cn("min-w-0 flex-1 text-[13px] font-medium", on ? "text-foreground" : "text-muted-foreground")}>{feature.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </AdminSection>
  );
}

function TeamSection({ details }: { details: TenantDetails }) {
  const rows = details.subUsers;
  if (rows.length === 0) return <EmptyState title="No team members yet" />;
  return (
    <ListTableCard>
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
    </ListTableCard>
  );
}

export function TenantDetailView({ details, businessRows }: { details: TenantDetails; businessRows: AdminBusinessSummaryRow[] }) {
  const { user } = details;
  const teamCount = new Set(details.subUsers.map((u) => u.userId)).size;
  const plan = user.plan;

  return (
    <>
      <Breadcrumbs items={[{ label: "Accounts", href: "/admin" }, { label: user.name }]} />

      <PageHeader
        title={user.name}
        titleClassName="truncate"
        badges={
          <>
            <AccountStatusBadge status={accountStatusOf(user)} />
            {plan.planKey !== "custom" && <Badge tone="neutral">{planOf(plan.planKey).label}</Badge>}
          </>
        }
        meta={
          <p className="mt-1 text-xs text-muted-foreground">
            {user.email} · Created {formatDate(new Date(user.createdAt).toISOString().slice(0, 10))}
          </p>
        }
      >
        <AccountActionsMenu
          ownerActions
          account={{ id: user.id, name: user.name, email: user.email, status: user.status, invited: user.invited, inviteSent: user.inviteSent, accountStatus: plan.status }}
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
            value: "plan",
            label: "Plan and limits",
            content: (
              <div className="space-y-5">
                {/* Keyed so a plan change (which sets limits and modules) shows the new values. */}
                <PlanSection key={`${plan.planKey}-${plan.trialEndsAt}`} details={details} />
                <LimitsSection key={`${plan.planKey}-${user.maxBusinesses}-${user.maxUsers}`} details={details} />
              </div>
            ),
          },
          {
            value: "features",
            label: "Features",
            content: (
              <div className="space-y-5">
                <ModulesSection key={`${plan.planKey}-${(user.allowedModules ?? []).join(",")}`} details={details} />
                <FeaturesSection
                  key={`${(user.allowedModules ?? []).join(",")}-${Object.entries(user.features).map(([k, v]) => `${k}:${v}`).join(",")}`}
                  details={details}
                />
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
