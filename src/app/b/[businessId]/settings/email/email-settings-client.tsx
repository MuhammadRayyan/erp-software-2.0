"use client";

import { useState, useTransition, type ReactNode } from "react";
import { toast } from "@/lib/toast";
import { CheckCircle2, ChevronDown, Eye, EyeOff, Mail, Pencil, Power, Send, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Wizard, type WizardStep } from "@/components/ui/wizard";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { formatDateTime } from "@/core/format";
import { cn } from "@/lib/cn";
import type { BusinessEmailSettings } from "@/modules/email/email-types";
import {
  EMAIL_PROVIDERS,
  detectEmailProvider,
  getEmailProvider,
  securityLabel,
  type EmailProviderId,
} from "@/modules/email/email-providers";
import { saveEmailSettingsAction, sendTestEmailAction } from "@/modules/email/email-settings-actions";
import type { SmtpTestStage } from "@/modules/email/smtp-errors";
import { EmailTestChecklist, type EmailTestResult } from "./email-test-checklist";

/** How email is delivered while the business has not connected its own account. */
export type EmailFallback = { kind: "platform"; fromEmail: string | null } | { kind: "simulated" } | { kind: "none" };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const STEPS: WizardStep[] = [
  { key: "provider", label: "Provider" },
  { key: "account", label: "Account" },
  { key: "sender", label: "Sender" },
  { key: "test", label: "Test" },
];

type Draft = {
  providerId: EmailProviderId;
  email: string;
  password: string;
  host: string;
  port: string;
  secure: boolean;
  username: string;
  /** Sign-in name is typed separately instead of following the email address. */
  customUsername: boolean;
  senderName: string;
  replyTo: string;
};

function isConfigured(settings: BusinessEmailSettings) {
  return Boolean(settings.smtpHost && settings.smtpPort && (settings.senderEmail || settings.smtpUser));
}

function draftFromSettings(settings: BusinessEmailSettings, businessName: string): Draft {
  const provider = settings.smtpHost ? detectEmailProvider(settings.smtpHost) : getEmailProvider("google");
  const email = settings.senderEmail || settings.smtpUser || "";
  const username = settings.smtpUser || "";
  return {
    providerId: provider.id,
    email,
    password: "",
    host: settings.smtpHost || provider.host,
    port: String(settings.smtpPort || provider.port),
    secure: settings.smtpHost ? settings.smtpSecure : provider.secure,
    username,
    customUsername: Boolean(username && username.toLowerCase() !== email.toLowerCase()) || !provider.usernameIsEmail,
    senderName: settings.senderName || businessName,
    replyTo: settings.replyToEmail || "",
  };
}

function signInName(draft: Draft) {
  return (draft.customUsername ? draft.username : draft.email).trim();
}

export function EmailSettingsClient({
  businessId,
  businessName,
  userEmail,
  initialSettings,
  fallback,
}: {
  businessId: string;
  businessName: string;
  userEmail: string;
  initialSettings: BusinessEmailSettings;
  fallback: EmailFallback;
}) {
  const [settings, setSettings] = useState(initialSettings);
  const [mode, setMode] = useState<"overview" | "wizard">("overview");
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => draftFromSettings(initialSettings, businessName));
  const [showPassword, setShowPassword] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [testRecipient, setTestRecipient] = useState(userEmail);
  const [wizardTest, setWizardTest] = useState<EmailTestResult>({ status: "idle" });
  const [overviewTest, setOverviewTest] = useState<EmailTestResult>({ status: "idle" });
  const [overviewTestOpen, setOverviewTestOpen] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [isSaving, startSaving] = useTransition();
  const [isTesting, startTesting] = useTransition();

  useUnsavedChanges(mode === "wizard");

  const provider = getEmailProvider(draft.providerId);
  const configured = isConfigured(settings);
  const hasSavedPassword = Boolean(settings.hasPassword);

  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      for (const key of Object.keys(patch)) delete next[key];
      return next;
    });
    // Any change to the connection makes an earlier wizard test meaningless.
    setWizardTest({ status: "idle" });
  };

  function chooseProvider(id: EmailProviderId) {
    const next = getEmailProvider(id);
    setAdvancedOpen(id === "other");
    update({
      providerId: id,
      host: next.host,
      port: String(next.port),
      secure: next.secure,
      customUsername: !next.usernameIsEmail,
    });
  }

  function startWizard() {
    setDraft(draftFromSettings(settings, businessName));
    setStep(0);
    setErrors({});
    setWizardTest({ status: "idle" });
    setShowPassword(false);
    setAdvancedOpen(settings.smtpHost ? detectEmailProvider(settings.smtpHost).id === "other" : false);
    setMode("wizard");
  }

  function validateStep(index: number): boolean {
    const next: Record<string, string> = {};
    if (index === 1) {
      if (!EMAIL_PATTERN.test(draft.email.trim())) next.email = "Enter the email address you send from.";
      if (!draft.password && !hasSavedPassword) next.password = `Enter the ${provider.passwordLabel.toLowerCase()}.`;
      if (draft.customUsername && !draft.username.trim()) next.username = "Enter the sign-in name.";
      if (!draft.host.trim()) next.host = "Enter the mail server name.";
      const port = Number(draft.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) next.port = "Enter a port between 1 and 65535.";
      if ((next.host || next.port || next.username) && !advancedOpen) setAdvancedOpen(true);
    }
    if (index === 2) {
      if (!draft.senderName.trim()) next.senderName = "Enter the name customers will see.";
      if (draft.replyTo.trim() && !EMAIL_PATTERN.test(draft.replyTo.trim())) next.replyTo = "Enter a valid email address.";
    }
    if (index === 3) {
      if (!EMAIL_PATTERN.test(testRecipient.trim())) next.testRecipient = "Enter where to send the test message.";
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function connectionPayload() {
    return {
      senderName: draft.senderName.trim() || null,
      senderEmail: draft.email.trim().toLowerCase(),
      smtpHost: draft.host.trim(),
      smtpPort: Number(draft.port),
      smtpSecure: draft.secure,
      smtpUser: signInName(draft),
      smtpPass: draft.password ? draft.password : undefined,
    };
  }

  function runTest(
    payload: ReturnType<typeof connectionPayload> | null,
    recipient: string,
    setResult: (result: EmailTestResult) => void,
  ) {
    setResult({ status: "running" });
    startTesting(async () => {
      const res = await sendTestEmailAction(businessId, { recipient: recipient.trim(), ...(payload ?? {}) });
      if (res.settings) setSettings(res.settings);
      if (res.ok) {
        setResult({ status: "passed", message: res.message ?? "Test message sent." });
      } else {
        const failed = res as { error?: string; stage?: SmtpTestStage; detail?: string };
        setResult({
          status: "failed",
          stage: failed.stage ?? "connect",
          message: failed.error ?? "The test message could not be sent.",
          detail: failed.detail,
        });
      }
    });
  }

  function goNext() {
    if (!validateStep(step)) return;
    if (step < 3) {
      const nextStep = step + 1;
      setStep(nextStep);
      // The test runs by itself when the user reaches the last step.
      if (nextStep === 3 && wizardTest.status !== "passed" && EMAIL_PATTERN.test(testRecipient.trim())) {
        runTest(connectionPayload(), testRecipient, setWizardTest);
      }
      return;
    }
    finish(true);
  }

  function finish(turnOn: boolean) {
    startSaving(async () => {
      const res = await saveEmailSettingsAction(businessId, {
        ...connectionPayload(),
        replyToEmail: draft.replyTo.trim() || "",
        isActive: turnOn,
      });
      if (res.ok && res.settings) {
        setSettings(res.settings);
        setMode("overview");
        setOverviewTest({ status: "idle" });
        setOverviewTestOpen(false);
        toast.success(turnOn ? "Email is connected and turned on." : "Email settings saved.");
      } else {
        toast.error("Email settings were not saved.", { description: res.error });
      }
    });
  }

  function setActive(isActive: boolean) {
    startSaving(async () => {
      const res = await saveEmailSettingsAction(businessId, { isActive });
      if (res.ok && res.settings) {
        setSettings(res.settings);
        setConfirmOff(false);
        toast.success(isActive ? "Email turned on." : "Email turned off.");
      } else {
        toast.error("Could not change the email setting.", { description: res.error });
      }
    });
  }

  if (mode === "wizard") {
    const testPassed = wizardTest.status === "passed";
    const stepContent = [
      {
        title: "Who provides your email?",
        description: "We’ll fill in the server details for you.",
        body: (
          <div role="radiogroup" aria-label="Email provider" className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {EMAIL_PROVIDERS.map((option) => {
              const selected = option.id === draft.providerId;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => chooseProvider(option.id)}
                  className={cn(
                    "flex flex-col items-start rounded-md border px-3.5 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-accent text-accent-foreground"
                      : "border-border bg-surface hover:border-border-strong hover:bg-surface-muted",
                  )}
                >
                  <span className="text-sm font-semibold">{option.name}</span>
                  <span className={cn("mt-0.5 text-xs", selected ? "text-accent-foreground/80" : "text-muted-foreground")}>
                    {option.tagline}
                  </span>
                </button>
              );
            })}
          </div>
        ),
      },
      {
        title: `Sign in to ${provider.id === "other" ? "your mail server" : provider.name}`,
        description: "These are the details you use to sign in to this mailbox.",
        body: (
          <div className="max-w-xl space-y-4">
            {provider.guidance ? <Callout tone="info">{provider.guidance}</Callout> : null}
            <FormField label="Email address" htmlFor="email-address" required error={errors.email}>
              <Input
                id="email-address"
                type="email"
                autoComplete="off"
                value={draft.email}
                onChange={(e) => update({ email: e.target.value })}
                placeholder="billing@yourcompany.com"
              />
            </FormField>
            <FormField
              label={provider.passwordLabel}
              htmlFor="email-password"
              required={!hasSavedPassword}
              error={errors.password}
              info={hasSavedPassword ? "A password is already saved. Leave this empty to keep it." : undefined}
            >
              <div className="relative">
                <Input
                  id="email-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={draft.password}
                  onChange={(e) => update({ password: e.target.value })}
                  placeholder={hasSavedPassword ? "Saved — leave empty to keep" : undefined}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </FormField>

            <div className="rounded-md border border-border">
              <button
                type="button"
                onClick={() => setAdvancedOpen((value) => !value)}
                aria-expanded={advancedOpen}
                className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-sm font-medium text-foreground"
              >
                <span>
                  Server settings
                  {!advancedOpen && draft.host ? (
                    <span className="ml-2 font-normal text-muted-foreground">
                      {draft.host} · {draft.port} · {securityLabel(draft.secure)}
                    </span>
                  ) : null}
                </span>
                <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", advancedOpen && "rotate-180")} />
              </button>
              {advancedOpen ? (
                <div className="space-y-4 border-t border-border px-3.5 py-4">
                  <div className="grid gap-4 sm:grid-cols-[1fr_7rem]">
                    <FormField label="Outgoing mail server" htmlFor="smtp-host" required error={errors.host}>
                      <Input
                        id="smtp-host"
                        value={draft.host}
                        onChange={(e) => update({ host: e.target.value })}
                        placeholder="smtp.yourprovider.com"
                      />
                    </FormField>
                    <FormField label="Port" htmlFor="smtp-port" required error={errors.port}>
                      <Input
                        id="smtp-port"
                        inputMode="numeric"
                        value={draft.port}
                        onChange={(e) => update({ port: e.target.value.replace(/\D/g, "") })}
                      />
                    </FormField>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span id="smtp-security-label" className="text-[13px] font-medium text-foreground">
                        Security
                      </span>
                    </div>
                    <div role="radiogroup" aria-labelledby="smtp-security-label" className="inline-flex rounded-md border border-border bg-surface-muted p-1">
                      {[
                        { secure: true, label: "SSL/TLS", port: "465" },
                        { secure: false, label: "STARTTLS", port: "587" },
                      ].map((option) => (
                        <button
                          key={option.label}
                          type="button"
                          role="radio"
                          aria-checked={draft.secure === option.secure}
                          onClick={() =>
                            update({
                              secure: option.secure,
                              // Keep the port in step with the usual pairing when it was the default.
                              port: draft.port === "465" || draft.port === "587" ? option.port : draft.port,
                            })
                          }
                          className={cn(
                            "rounded-[6px] px-3 py-1.5 text-xs font-medium transition-colors",
                            draft.secure === option.secure
                              ? "bg-surface-raised text-foreground shadow-xs"
                              : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {option.label}
                          <span className="ml-1 text-muted-foreground">({option.port})</span>
                        </button>
                      ))}
                    </div>
                  </div>
                  {provider.usernameIsEmail ? (
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <input
                        type="checkbox"
                        checked={draft.customUsername}
                        onChange={(e) => update({ customUsername: e.target.checked })}
                        className="size-4 accent-primary"
                      />
                      I sign in with a different name than my email address
                    </label>
                  ) : null}
                  {draft.customUsername ? (
                    <FormField label="Sign-in name" htmlFor="smtp-user" required error={errors.username}>
                      <Input
                        id="smtp-user"
                        autoComplete="off"
                        value={draft.username}
                        onChange={(e) => update({ username: e.target.value })}
                      />
                    </FormField>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ),
      },
      {
        title: "How should your emails look to customers?",
        description: "This is what appears in your customer’s inbox.",
        body: (
          <div className="max-w-xl space-y-4">
            <FormField label="Sender name" htmlFor="sender-name" required error={errors.senderName}>
              <Input
                id="sender-name"
                value={draft.senderName}
                onChange={(e) => update({ senderName: e.target.value })}
                placeholder={businessName}
              />
            </FormField>
            <FormField
              label="Reply-to address"
              htmlFor="reply-to"
              optional
              error={errors.replyTo}
              info="When a customer clicks Reply, their message goes here instead of to the sending address. Leave empty to receive replies at the sending address."
            >
              <Input
                id="reply-to"
                type="email"
                value={draft.replyTo}
                onChange={(e) => update({ replyTo: e.target.value })}
                placeholder="accounts@yourcompany.com"
              />
            </FormField>
            <div className="rounded-md border border-border bg-surface px-3.5 py-3 text-sm">
              <p className="text-xs text-muted-foreground">Customers will see</p>
              <p className="mt-1 font-medium text-foreground">
                {draft.senderName.trim() || businessName}{" "}
                <span className="font-normal text-muted-foreground">&lt;{draft.email.trim() || "you@yourcompany.com"}&gt;</span>
              </p>
            </div>
          </div>
        ),
      },
      {
        title: "Test the connection",
        description: "We’ll connect, sign in and send a test message.",
        body: (
          <div className="max-w-xl space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <FormField label="Send the test to" htmlFor="test-recipient" error={errors.testRecipient} className="flex-1">
                <Input
                  id="test-recipient"
                  type="email"
                  value={testRecipient}
                  onChange={(e) => {
                    setTestRecipient(e.target.value);
                    setErrors((current) => ({ ...current, testRecipient: "" }));
                  }}
                />
              </FormField>
              <Button
                variant="secondary"
                disabled={isTesting}
                onClick={() => {
                  if (validateStep(3)) runTest(connectionPayload(), testRecipient, setWizardTest);
                }}
              >
                <Send className="size-4" />
                {wizardTest.status === "idle" ? "Run test" : "Test again"}
              </Button>
            </div>
            <EmailTestChecklist result={wizardTest} />
            {wizardTest.status === "failed" ? (
              <p className="text-sm text-muted-foreground">
                Go <strong className="font-medium text-foreground">Back</strong> to fix the details, then test again.
              </p>
            ) : null}
          </div>
        ),
      },
    ][step];

    return (
      <Wizard
        steps={STEPS}
        current={step}
        title={stepContent.title}
        description={stepContent.description}
        onBack={() => setStep((value) => Math.max(0, value - 1))}
        onNext={goNext}
        nextLabel={step === 3 ? "Finish and turn on email" : "Continue"}
        nextDisabled={step === 3 && !testPassed}
        pending={isSaving || (step === 3 && isTesting)}
        onCancel={() => setMode("overview")}
        secondaryAction={
          step === 3 && wizardTest.status === "failed" ? (
            <Button press variant="ghost" onClick={() => finish(false)} disabled={isSaving}>
              Save without testing
            </Button>
          ) : null
        }
      >
        {stepContent.body}
      </Wizard>
    );
  }

  if (!configured) {
    return (
      <section className="rounded-lg border border-border bg-surface-raised px-6 py-12 text-center shadow-xs">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <Mail className="size-6" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-foreground">Send documents from your own email</h2>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-muted-foreground">
          Connect your business mailbox so invoices, quotes and statements reach customers from your address. It takes about two minutes.
        </p>
        <Button className="mt-6" onClick={startWizard}>
          Set up email
        </Button>
        <p className="mx-auto mt-5 max-w-md text-xs text-muted-foreground">
          {fallback.kind === "platform"
            ? `Until then, emails are sent from the shared address${fallback.fromEmail ? ` ${fallback.fromEmail}` : ""}.`
            : fallback.kind === "simulated"
              ? "Until then, emails are only recorded in Sent Emails, not delivered (development mode)."
              : "Until then, emails cannot be sent."}
        </p>
      </section>
    );
  }

  const savedProvider = detectEmailProvider(settings.smtpHost);
  const lastFailed = settings.lastTestStatus === "failed";
  const statusTone = !settings.isActive ? "neutral" : lastFailed ? "danger" : "success";
  const statusText = !settings.isActive ? "Turned off" : lastFailed ? "Needs attention" : "Connected";
  const sendingAddress = settings.senderEmail || settings.smtpUser || "";

  const rows: { label: string; value: ReactNode }[] = [
    { label: "Provider", value: savedProvider.name },
    {
      label: "Sending address",
      value: (
        <>
          {settings.senderName ? <span className="text-foreground">{settings.senderName} </span> : null}
          <span className="text-muted-foreground">&lt;{sendingAddress}&gt;</span>
        </>
      ),
    },
    { label: "Replies go to", value: settings.replyToEmail || <span className="text-muted-foreground">Sending address</span> },
    {
      label: "Mail server",
      value: (
        <span className="tabular">
          {settings.smtpHost} · port {settings.smtpPort} · {securityLabel(settings.smtpSecure)}
        </span>
      ),
    },
    ...(settings.smtpUser && settings.smtpUser.toLowerCase() !== sendingAddress.toLowerCase()
      ? [{ label: "Sign-in name", value: settings.smtpUser }]
      : []),
    {
      label: "Last tested",
      value: settings.lastTestedAt ? (
        <span className="inline-flex items-center gap-1.5">
          {lastFailed ? (
            <TriangleAlert className="size-3.5 text-danger" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
          )}
          {formatDateTime(settings.lastTestedAt)}
          {lastFailed ? <span className="text-danger">· failed</span> : null}
        </span>
      ) : (
        <span className="text-muted-foreground">Never</span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <section className="rounded-lg border border-border bg-surface-raised shadow-xs">
        <div className="flex flex-col gap-4 border-b border-border px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
              <Mail className="size-5" aria-hidden="true" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-foreground">Email connection</h2>
                <Badge tone={statusTone}>{statusText}</Badge>
              </div>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {settings.isActive
                  ? "Documents you email are sent from this mailbox."
                  : "Documents are not sent from this mailbox until you turn it on."}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setOverviewTestOpen(true);
                setOverviewTest({ status: "idle" });
              }}
            >
              <Send className="size-4" />
              Test connection
            </Button>
            <Button variant="secondary" onClick={startWizard}>
              <Pencil className="size-4" />
              Change settings
            </Button>
            {settings.isActive ? (
              <Button press variant="ghost" onClick={() => setConfirmOff(true)} disabled={isSaving}>
                <Power className="size-4" />
                Turn off
              </Button>
            ) : (
              <Button onClick={() => setActive(true)} disabled={isSaving}>
                <Power className="size-4" />
                Turn on
              </Button>
            )}
          </div>
        </div>

        {lastFailed && settings.lastTestError && !overviewTestOpen ? (
          <div className="border-b border-border px-5 py-3 sm:px-6">
            <Callout tone="danger" icon={TriangleAlert} role="alert">
              {settings.lastTestError}
            </Callout>
          </div>
        ) : null}

        <dl className="divide-y divide-border">
          {rows.map((row) => (
            <div key={row.label} className="grid gap-1 px-5 py-3 text-sm sm:grid-cols-[11rem_1fr] sm:px-6">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="min-w-0 break-words text-foreground">{row.value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {overviewTestOpen ? (
        <section className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs sm:p-6">
          <h3 className="text-base font-semibold text-foreground">Test connection</h3>
          <p className="mt-1 text-sm text-muted-foreground">Sends a short test message using the saved settings.</p>
          <div className="mt-4 max-w-xl space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <FormField label="Send the test to" htmlFor="overview-test-recipient" error={errors.overviewRecipient} className="flex-1">
                <Input
                  id="overview-test-recipient"
                  type="email"
                  value={testRecipient}
                  onChange={(e) => {
                    setTestRecipient(e.target.value);
                    setErrors((current) => ({ ...current, overviewRecipient: "" }));
                  }}
                />
              </FormField>
              <div className="flex gap-2">
                <Button
                  disabled={isTesting}
                  onClick={() => {
                    if (!EMAIL_PATTERN.test(testRecipient.trim())) {
                      setErrors((current) => ({ ...current, overviewRecipient: "Enter where to send the test message." }));
                      return;
                    }
                    runTest(null, testRecipient, setOverviewTest);
                  }}
                >
                  <Send className="size-4" />
                  {overviewTest.status === "idle" ? "Send test" : "Send again"}
                </Button>
                <Button press variant="ghost" onClick={() => setOverviewTestOpen(false)} disabled={isTesting}>
                  Close
                </Button>
              </div>
            </div>
            {overviewTest.status !== "idle" ? <EmailTestChecklist result={overviewTest} /> : null}
          </div>
        </section>
      ) : null}

      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        tone="warning"
        title="Turn off email?"
        description="Documents will no longer be sent from this mailbox. Your settings are kept, so you can turn it back on at any time."
        confirmLabel="Turn off"
        pending={isSaving}
        onConfirm={() => setActive(false)}
      />
    </div>
  );
}
