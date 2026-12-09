import { redirect } from "next/navigation";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { BrandMark } from "@/components/brand-mark";
import { Callout } from "@/components/ui/callout";
import { getCurrentSession } from "@/core/auth/session";
import { isSetupComplete } from "@/core/auth/setup-service";
import { LoginForm } from "./login-form";

export const metadata = { title: "Sign in" };

/** Same-origin paths only: rejects //host, /\host, control characters and anything that resolves elsewhere. */
function safeRedirect(url?: string): string {
  if (!url || typeof url !== "string") return "/";
  if (!url.startsWith("/") || url.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(url)) return "/";
  try {
    const resolved = new URL(url, "http://app.local");
    if (resolved.host !== "app.local") return "/";
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return "/";
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ setup?: string; redirect?: string; suspended?: string; reset?: string; registered?: string; email?: string }>;
}) {
  if (!isSetupComplete()) {
    redirect("/setup");
  }

  const params = searchParams ? await searchParams : {};
  const redirectTo = safeRedirect(params.redirect);
  if (await getCurrentSession()) redirect(redirectTo);
  const showSetupSuccess = params.setup === "success";
  const showSuspendedNotice = params.suspended === "1";
  const showResetSuccess = params.reset === "1";
  const showRegisteredSuccess = params.registered === "1";
  return (
    <main className="grid min-h-dvh place-items-center p-4 sm:p-8">
      <div className="grid w-full max-w-[980px] overflow-hidden rounded-xl border border-border bg-surface-raised shadow-2xl dark:shadow-none md:grid-cols-[1.05fr_0.95fr]">
        <section className="relative hidden min-h-[570px] overflow-hidden border-r border-border bg-surface-muted p-10 text-foreground md:flex md:flex-col dark:bg-surface dark:text-foreground">
          <BrandMark />
          <div className="my-auto max-w-sm">
            <p className="mb-4 text-xs font-semibold tracking-[0.15em] text-primary uppercase">Accounting, clearly</p>
            <h2 className="text-[38px] leading-[1.08] font-semibold tracking-[-0.045em]">Simple books for real businesses.</h2>
            <p className="mt-5 max-w-xs text-[15px] leading-7 text-muted-foreground dark:text-muted-foreground">
              Direct workflows, portable business data, and a quieter place to get financial work done.
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2" aria-hidden="true">
            {[34, 52, 43, 64, 47, 72, 58, 82, 68].map((height, index) => (
              <span key={index} className="flex h-14 items-end rounded-md border border-border bg-white/45 p-2 dark:border-border dark:bg-white/[0.03]">
                <span className="w-full rounded-[2px] bg-primary/45" style={{ height: `${height}%` }} />
              </span>
            ))}
          </div>
        </section>
        <section className="flex min-h-[540px] items-center px-6 py-10 sm:px-12 md:min-h-[570px]">
          <div className="mx-auto w-full max-w-sm">
            <BrandMark className="mb-10 md:hidden" />
            {showSetupSuccess && (
              <Callout tone="success" icon={CheckCircle2} className="mb-6">
                <strong className="font-semibold">Super admin setup complete</strong>
                <p className="mt-0.5 text-muted-foreground">Your platform root account is active. Sign in below using your master credentials.</p>
              </Callout>
            )}
            {showResetSuccess && (
              <Callout tone="success" icon={CheckCircle2} className="mb-6">
                <strong className="font-semibold">Password reset successful</strong>
                <p className="mt-0.5 text-muted-foreground">Your new password has been set. Please sign in with your updated credentials.</p>
              </Callout>
            )}
            {showRegisteredSuccess && (
              <Callout tone="success" icon={CheckCircle2} className="mb-6">
                <strong className="font-semibold">Account setup complete</strong>
                <p className="mt-0.5 text-muted-foreground">Your account registration is verified. Sign in below to enter your workspace.</p>
              </Callout>
            )}
            {showSuspendedNotice && (
              <Callout tone="warning" icon={AlertTriangle} className="mb-6">
                <strong className="font-semibold">Account suspended</strong>
                <p className="mt-0.5 text-muted-foreground">This account has been suspended by the platform administrator. Access has been temporarily restricted.</p>
              </Callout>
            )}
            <LoginForm redirectTo={redirectTo} initialEmail={params.email || ""} />
            <p className="mt-7 text-center text-xs leading-5 text-muted-foreground">
              UAE Manager · Your business data stays private.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
