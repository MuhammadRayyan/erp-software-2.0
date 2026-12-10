"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { FormError } from "@/components/form-error";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { moduleKeys, type ModuleKey } from "@/core/permissions/module-access";
import { DEFAULT_TRIAL_DAYS, MAX_TRIAL_DAYS, PLAN_KEYS, PLANS, type PlanKey } from "@/core/admin/plans";
import { Select } from "@/components/ui/select";
import { ModuleChecklist } from "./admin-ui";
import { LinkResultDialog, PasswordField } from "./account-actions";
import { createTenantAction } from "./actions";

type Errors = Partial<Record<"name" | "email" | "password" | "maxBusinesses" | "maxUsers" | "trialDays", string>>;

const PLAN_OPTIONS = PLAN_KEYS.map((key) => ({ value: key, label: PLANS[key].label }));

export function CreateTenantDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [sendInvite, setSendInvite] = useState(true);
  const [password, setPassword] = useState("");
  const [maxBusinesses, setMaxBusinesses] = useState("3");
  const [maxUsers, setMaxUsers] = useState("5");
  const [modules, setModules] = useState<ModuleKey[]>([...moduleKeys]);
  const [plan, setPlan] = useState<PlanKey>("custom");
  const [trialDays, setTrialDays] = useState(String(DEFAULT_TRIAL_DAYS));
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState("");
  const [pending, setPending] = useState(false);
  const [linkResult, setLinkResult] = useState<{ title: string; description: string; link: string; goTo: string } | null>(null);

  function reset() {
    setName("");
    setEmail("");
    setSendInvite(true);
    setPassword("");
    setMaxBusinesses("3");
    setMaxUsers("5");
    setModules([...moduleKeys]);
    setPlan("custom");
    setTrialDays(String(DEFAULT_TRIAL_DAYS));
    setErrors({});
    setFormError("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const next: Errors = {};
    const b = Number(maxBusinesses);
    const u = Number(maxUsers);
    const days = Number(trialDays);
    const custom = plan === "custom";
    if (name.trim().length < 2) next.name = "Enter at least 2 characters.";
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) next.email = "Enter a valid email address.";
    if (!sendInvite && password.length < 8) next.password = "Use at least 8 characters.";
    if (custom && (!Number.isInteger(b) || b < 1 || b > 1000)) next.maxBusinesses = "1 to 1000.";
    if (custom && (!Number.isInteger(u) || u < 1 || u > 10000)) next.maxUsers = "1 to 10000.";
    if (plan === "trial" && (!Number.isInteger(days) || days < 1 || days > MAX_TRIAL_DAYS)) next.trialDays = `1 to ${MAX_TRIAL_DAYS}.`;
    setErrors(next);
    if (Object.keys(next).length) return;

    setPending(true);
    setFormError("");
    const result = await createTenantAction({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      sendInvite,
      password: sendInvite ? undefined : password,
      maxBusinesses: custom ? b : undefined,
      maxUsers: custom ? u : undefined,
      modules: custom ? modules : undefined,
      plan,
      trialDays: plan === "trial" ? days : undefined,
    });
    setPending(false);
    if (result.error || !result.data) return setFormError(result.error ?? "Could not create the account.");

    const created = result.data;
    const goTo = `/admin/tenants/${created.id}`;
    setOpen(false);
    reset();
    if (created.invite && !created.invite.emailSent) {
      setLinkResult({
        title: "Account created, email not sent",
        description: `${created.invite.emailError ?? "Platform email isn't working."} Copy this link and send it to ${created.name} so they can set their password.`,
        link: created.invite.link,
        goTo,
      });
      return;
    }
    toast.success(created.invite ? `Invite sent to ${created.email}.` : `Account created for ${created.name}.`);
    router.push(goTo);
  }

  return (
    <>
      <DialogRoot
        open={open}
        onOpenChange={(next) => {
          if (pending) return;
          setOpen(next);
          if (!next) reset();
        }}
      >
        <DialogTrigger asChild>
          <Button>
            <Plus className="size-4" /> New account
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogTitle>New account</DialogTitle>
          <DialogDescription>The owner can create businesses and invite their team within these limits.</DialogDescription>

          <form onSubmit={submit} noValidate className="mt-4 space-y-5">
            {formError && <FormError message={formError} />}

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Owner name" htmlFor="tenant-name" required error={errors.name}>
                <Input id="tenant-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
              </FormField>
              <FormField label="Email" htmlFor="tenant-email" required error={errors.email}>
                <Input id="tenant-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </FormField>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Plan" htmlFor="tenant-plan">
                <Select id="tenant-plan" ariaLabel="Plan" value={plan} onValueChange={(v) => setPlan(v as PlanKey)} options={PLAN_OPTIONS} />
              </FormField>
              {plan === "trial" && (
                <FormField label="Trial days" htmlFor="tenant-trial-days" required error={errors.trialDays}>
                  <Input id="tenant-trial-days" type="number" min={1} max={MAX_TRIAL_DAYS} value={trialDays} onChange={(e) => setTrialDays(e.target.value)} />
                </FormField>
              )}
            </div>

            {plan === "custom" && (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label="Businesses" htmlFor="max-businesses" required error={errors.maxBusinesses}>
                    <Input id="max-businesses" type="number" min={1} value={maxBusinesses} onChange={(e) => setMaxBusinesses(e.target.value)} />
                  </FormField>
                  <FormField label="Team members" htmlFor="max-users" required error={errors.maxUsers}>
                    <Input id="max-users" type="number" min={1} value={maxUsers} onChange={(e) => setMaxUsers(e.target.value)} />
                  </FormField>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium text-foreground">Modules</p>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setModules([...moduleKeys])}>
                      Select all
                    </Button>
                  </div>
                  <ModuleChecklist value={modules} onChange={setModules} disabled={pending} />
                </div>
              </>
            )}

            <div className="space-y-3">
              <CheckboxField id="tenant-send-invite" className="w-fit" checked={sendInvite} onCheckedChange={(v) => setSendInvite(v === true)} label="Email an invite" />
              {!sendInvite && (
                <PasswordField id="tenant-password" label="Password" value={password} onChange={setPassword} error={errors.password} />
              )}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="secondary" disabled={pending} onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={pending}>{sendInvite ? "Create and send invite" : "Create account"}</Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
      <LinkResultDialog
        result={linkResult}
        onClose={() => {
          const goTo = linkResult?.goTo;
          setLinkResult(null);
          if (goTo) router.push(goTo);
        }}
      />
    </>
  );
}
