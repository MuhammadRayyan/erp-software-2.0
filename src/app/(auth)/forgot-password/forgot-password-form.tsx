"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
import { authLinkClassName } from "../auth-link";
import { requestPasswordResetAction } from "../reset-password/actions";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!email.trim() || !email.includes("@")) {
      setError("Enter a valid email address.");
      return;
    }

    setPending(true);
    try {
      const res = await requestPasswordResetAction(email);
      if (res.error) {
        setError(res.error);
        setPending(false);
        return;
      }

      setSubmitted(true);
    } catch {
      setError("Could not send the reset link. Try again.");
    } finally {
      setPending(false);
    }
  }

  if (submitted) {
    return (
      <div className="space-y-5">
        <Callout tone="success" icon={CheckCircle2}>
          <p className="font-semibold">Check your inbox</p>
          <p className="mt-0.5 text-muted-foreground">
            If an account is associated with <strong>{email}</strong>, a password reset link has been dispatched to your email.
          </p>
        </Callout>

        <Link href="/login" className={authLinkClassName}>
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div>
        <h1 className="text-[25px] font-semibold tracking-[-0.03em] text-foreground">
          Forgot your password?
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          We&apos;ll email you a link to reset it.
        </p>
      </div>

      {error && <FormError message={error} />}

      <div className="space-y-1.5">
        <Label htmlFor="email">Email address</Label>
        <Input
          id="email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
          required
        />
      </div>

      <div className="flex items-center justify-between gap-4 pt-1">
        <Button type="submit" size="lg" loading={pending}>
          Send reset link
        </Button>
        <Link href="/login" className={authLinkClassName}>
          Back to sign in
        </Link>
      </div>
    </form>
  );
}
