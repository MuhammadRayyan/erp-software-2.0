"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ChevronDown, Send, XCircle } from "lucide-react";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { EMAIL_PROVIDERS, detectEmailProvider, getEmailProvider, type EmailProviderId } from "@/modules/email/email-providers";
import type { PlatformEmailView } from "@/core/admin/platform-email-service";
import { AdminSection } from "../admin-ui";
import { savePlatformEmailAction, testPlatformEmailAction } from "../actions";
import { cn } from "@/lib/cn";

type Errors = Partial<Record<"senderName" | "senderEmail" | "smtpHost" | "smtpPort" | "smtpUser" | "smtpPass" | "recipient", string>>;

export function PlatformEmailForm({
  initial,
  adminEmail,
  environmentFallback,
}: {
  initial: PlatformEmailView;
  adminEmail: string;
  environmentFallback: string | null;
}) {
  const router = useRouter();
  const initialProvider: EmailProviderId = initial.configured
    ? ((initial.providerId as EmailProviderId | null) ?? detectEmailProvider(initial.smtpHost).id)
    : "google";
  const [providerId, setProviderId] = useState<EmailProviderId>(initialProvider);
  const [senderName, setSenderName] = useState(initial.senderName);
  const [senderEmail, setSenderEmail] = useState(initial.senderEmail);
  const [smtpUser, setSmtpUser] = useState(initial.smtpUser);
  const [smtpPass, setSmtpPass] = useState("");
  const [smtpHost, setSmtpHost] = useState(initial.configured ? initial.smtpHost : getEmailProvider(initialProvider).host);
  const [smtpPort, setSmtpPort] = useState(String(initial.configured ? initial.smtpPort : getEmailProvider(initialProvider).port));
  const [smtpSecure, setSmtpSecure] = useState(initial.configured ? initial.smtpSecure : getEmailProvider(initialProvider).secure);
  const [isActive, setIsActive] = useState(initial.configured ? initial.isActive : true);
  const [showServer, setShowServer] = useState(initialProvider === "other");
  const [recipient, setRecipient] = useState(adminEmail);
  const [errors, setErrors] = useState<Errors>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const provider = getEmailProvider(providerId);
  const usernameIsEmail = provider.usernameIsEmail;
  const status = useMemo(() => {
    if (!initial.configured) return { tone: "neutral" as const, label: "Not set up" };
    return initial.isActive ? { tone: "success" as const, label: "On" } : { tone: "neutral" as const, label: "Off" };
  }, [initial]);

  function chooseProvider(id: EmailProviderId) {
    const next = getEmailProvider(id);
    setProviderId(id);
    setSmtpHost(next.host);
    setSmtpPort(String(next.port));
    setSmtpSecure(next.secure);
    setShowServer(id === "other");
    setTestResult(null);
  }

  function payload() {
    return {
      providerId,
      smtpHost: smtpHost.trim(),
      smtpPort: Number(smtpPort),
      smtpSecure,
      smtpUser: (usernameIsEmail ? senderEmail : smtpUser).trim(),
      smtpPass: smtpPass || undefined,
      senderName: senderName.trim(),
      senderEmail: senderEmail.trim(),
      isActive,
    };
  }

  function validate(forTest: boolean) {
    const next: Errors = {};
    if (!senderName.trim()) next.senderName = "Enter a sender name.";
    if (!/^\S+@\S+\.\S+$/.test(senderEmail.trim())) next.senderEmail = "Enter a valid email address.";
    if (!usernameIsEmail && !smtpUser.trim()) next.smtpUser = "Enter the sign-in name.";
    if (!initial.hasPassword && !smtpPass) next.smtpPass = `Enter the ${provider.passwordLabel.toLowerCase()}.`;
    if (!smtpHost.trim()) next.smtpHost = "Enter the mail server.";
    const port = Number(smtpPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) next.smtpPort = "Enter a port from 1 to 65535.";
    if (forTest && !/^\S+@\S+\.\S+$/.test(recipient.trim())) next.recipient = "Enter where to send the test.";
    setErrors(next);
    if ((next.smtpHost || next.smtpPort) && !showServer) setShowServer(true);
    return Object.keys(next).length === 0;
  }

  async function save() {
    if (!validate(false)) return;
    setSaving(true);
    const result = await savePlatformEmailAction(payload());
    setSaving(false);
    if (result.error) return toast.error(result.error);
    setSmtpPass("");
    toast.success("Platform email saved.");
    router.refresh();
  }

  async function test() {
    if (!validate(true)) return;
    setTesting(true);
    setTestResult(null);
    const result = await testPlatformEmailAction(payload(), recipient.trim());
    setTesting(false);
    setTestResult(result.error ? { ok: false, message: result.error } : { ok: true, message: result.message ?? "" });
  }

  return (
    <AdminSection
      title="Platform email"
      description="Sends account invites and password resets, and is used by businesses that haven't connected their own email."
      actions={<Badge tone={status.tone}>{status.label}</Badge>}
    >
      <div className="space-y-5">
        {!initial.configured && environmentFallback && (
          <p className="text-xs text-muted-foreground">Until you save this, emails use the server&apos;s SMTP settings ({environmentFallback}).</p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Email provider" htmlFor="pe-provider">
            <Select
              id="pe-provider"
              ariaLabel="Email provider"
              value={providerId}
              onValueChange={(v) => chooseProvider(v as EmailProviderId)}
              options={EMAIL_PROVIDERS.map((p) => ({ value: p.id, label: p.name }))}
            />
          </FormField>
          <div />
          <FormField label="Sender name" htmlFor="pe-sender-name" required error={errors.senderName}>
            <Input id="pe-sender-name" value={senderName} onChange={(e) => setSenderName(e.target.value)} />
          </FormField>
          <FormField label="Sender email" htmlFor="pe-sender-email" required error={errors.senderEmail}>
            <Input id="pe-sender-email" type="email" value={senderEmail} onChange={(e) => setSenderEmail(e.target.value)} />
          </FormField>
          {!usernameIsEmail && (
            <FormField label="Sign-in name" htmlFor="pe-user" required error={errors.smtpUser}>
              <Input id="pe-user" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} autoComplete="off" />
            </FormField>
          )}
          <FormField
            label={provider.passwordLabel}
            htmlFor="pe-pass"
            required={!initial.hasPassword}
            hint={initial.hasPassword ? "Leave empty to keep the saved one." : undefined}
            error={errors.smtpPass}
          >
            <Input id="pe-pass" type="password" value={smtpPass} onChange={(e) => setSmtpPass(e.target.value)} autoComplete="new-password" />
          </FormField>
        </div>

        {provider.guidance && <p className="text-xs leading-5 text-muted-foreground">{provider.guidance}</p>}

        <div className="rounded-[8px] border border-border">
          <button
            type="button"
            onClick={() => setShowServer((v) => !v)}
            aria-expanded={showServer}
            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-[13px] font-medium text-foreground"
          >
            <span>
              Server details
              {!showServer && (
                <span className="ml-2 font-normal text-muted-foreground">
                  {smtpHost || "—"} · {smtpPort} · {smtpSecure ? "SSL/TLS" : "STARTTLS"}
                </span>
              )}
            </span>
            <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", showServer && "rotate-180")} />
          </button>
          {showServer && (
            <div className="grid gap-4 border-t border-border px-4 py-4 sm:grid-cols-[2fr_1fr_1fr]">
              <FormField label="Mail server" htmlFor="pe-host" required error={errors.smtpHost}>
                <Input id="pe-host" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} />
              </FormField>
              <FormField label="Port" htmlFor="pe-port" required error={errors.smtpPort}>
                <Input id="pe-port" type="number" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} />
              </FormField>
              <FormField label="Security" htmlFor="pe-secure">
                <Select
                  id="pe-secure"
                  ariaLabel="Security"
                  value={smtpSecure ? "ssl" : "starttls"}
                  onValueChange={(v) => setSmtpSecure(v === "ssl")}
                  options={[
                    { value: "starttls", label: "STARTTLS" },
                    { value: "ssl", label: "SSL/TLS" },
                  ]}
                />
              </FormField>
            </div>
          )}
        </div>

        <label htmlFor="pe-active" className="flex cursor-pointer items-center gap-2.5 text-[13px] text-foreground">
          <Checkbox id="pe-active" checked={isActive} onCheckedChange={(v) => setIsActive(v === true)} />
          Send platform emails from this mailbox
        </label>

        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex items-end gap-2">
            <FormField label="Send a test to" htmlFor="pe-recipient" error={errors.recipient} className="w-64">
              <Input id="pe-recipient" type="email" value={recipient} onChange={(e) => setRecipient(e.target.value)} />
            </FormField>
            <Button type="button" variant="secondary" onClick={test} loading={testing}>
              <Send className="size-4" /> Send test
            </Button>
          </div>
          <Button type="button" onClick={save} loading={saving}>Save</Button>
        </div>

        {testResult && (
          <p className={cn("flex items-start gap-2 text-[13px]", testResult.ok ? "text-success" : "text-danger")}>
            {testResult.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <XCircle className="mt-0.5 size-4 shrink-0" />}
            {testResult.message}
          </p>
        )}
      </div>
    </AdminSection>
  );
}
