"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { ArrowLeft, ArrowRight, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormError } from "@/components/form-error";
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
      setError("Please enter a valid email address.");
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to request password reset.");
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

        <Button asChild variant="secondary" className="w-full gap-2">
          <Link href="/login">
            <ArrowLeft className="size-4" /> Return to sign in
          </Link>
        </Button>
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
          Enter your account email and we&apos;ll send you instructions to reset your password.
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
          placeholder="colleague@company.com"
          autoFocus
          required
        />
      </div>

      <div className="pt-2 space-y-3">
        <Button type="submit" size="lg" className="w-full gap-1.5" loading={pending}>
          Send reset link <ArrowRight className="size-4" />
        </Button>

        <div className="text-center">
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="size-3.5" /> Back to sign in
          </Link>
        </div>
      </div>
    </form>
  );
}
