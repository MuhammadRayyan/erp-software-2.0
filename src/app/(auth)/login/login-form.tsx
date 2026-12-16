"use client";
import { FormError } from "@/components/form-error";

import { useEffect, useState } from "react";
import { ArrowRight } from "lucide-react";
import { authClient } from "@/core/auth/auth-client";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";

import Link from "@/components/ui/link";

export function LoginForm({
  redirectTo = "/",
  initialEmail = "",
}: {
  redirectTo?: string;
  initialEmail?: string;
}) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("uae_manager_remember_me");
      if (saved !== null) {
        setRememberMe(saved === "true");
      }
    } catch {
      // LocalStorage unavailable
    }
  }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    // currentTarget is cleared once the handler awaits, so keep the element.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);

    try {
      localStorage.setItem("uae_manager_remember_me", String(rememberMe));
    } catch {
      // LocalStorage write ignored
    }

    // Rate limiting is enforced server-side by the auth handler
    // (better-auth hooks + built-in rate limits); error messages surface here.
    try {
      const result = await authClient.signIn.email({
        email: String(form.get("email")),
        password: String(form.get("password")),
        rememberMe: Boolean(rememberMe),
      });

      if (result.error) {
        setError(result.error.message ?? "Sign in failed. Check your details and try again.");
        setPending(false);
        // Keep the email, clear the password and put the cursor back in it.
        const passwordInput = formElement.elements.namedItem("password");
        if (passwordInput instanceof HTMLInputElement) {
          passwordInput.value = "";
          passwordInput.focus();
        }
        return;
      }

      // Full document navigation ensures the newly set session cookie is immediately
      // committed and applied across all server components and layouts.
      let safeRedirect = "/";
      try {
        const resolved = new URL(redirectTo, window.location.origin);
        if (resolved.origin === window.location.origin && !/[\\\u0000-\u001f\u007f]/.test(redirectTo)) {
          safeRedirect = `${resolved.pathname}${resolved.search}${resolved.hash}`;
        }
      } catch {
        // keep "/"
      }
      // Full page load on purpose: the new session cookie must reach the server render.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = safeRedirect;
    } catch {
      setError("Could not sign in. Check your connection and try again.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} method="POST" className="space-y-5" noValidate>
      <div>
        <h1 className="text-[25px] font-semibold tracking-[-0.03em]">Welcome back</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Sign in to continue to your businesses.</p>
      </div>
      {error && (
        <FormError message={error} />
      )}
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          defaultValue={initialEmail || (process.env.NODE_ENV === "development" ? "admin@demo.local" : "")}
          required
        />
      </div>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">Password</Label>
          <div className="flex items-center gap-2">
            <Link
              href="/forgot-password"
              className="text-xs text-muted-foreground hover:text-foreground transition-colors hover:underline"
            >
              Forgot password?
            </Link>
            {process.env.NODE_ENV === "development" && (
              <span className="text-xs text-muted-foreground">· Demo: demo12345</span>
            )}
          </div>
        </div>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="current-password"
          defaultValue={process.env.NODE_ENV === "development" ? "demo12345" : ""}
          required
        />
      </div>
      <div className="flex items-center justify-between">
        <CheckboxField
          id="rememberMe"
          name="rememberMe"
          checked={rememberMe}
          onCheckedChange={(checked) => setRememberMe(checked === true)}
          label="Remember me on this device"
        />
      </div>
      <Button type="submit" size="lg" className="w-full" loading={pending}>
        Sign in <ArrowRight className="size-4" />
      </Button>
    </form>
  );
}
