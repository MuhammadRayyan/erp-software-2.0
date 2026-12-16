"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { PasswordInput } from "@/components/ui/password-input";
import { FormError } from "@/components/form-error";
import { completePasswordResetAction } from "./actions";

export function ResetPasswordForm({
  token,
  email,
  userName,
}: {
  token: string;
  email: string;
  userName: string;
}) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!password || password.length < 8) {
      setError("Password must be at least 8 characters long.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setPending(true);
    try {
      const res = await completePasswordResetAction({
        token,
        password,
        confirmPassword,
      });

      if (res.error) {
        setError(res.error);
        setPending(false);
        return;
      }

      router.push(`/login?reset=1&email=${encodeURIComponent(res.email || email)}`);
      router.refresh();
    } catch {
      setError("Could not reset your password. Try again.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div>
        <h1 className="text-[25px] font-semibold tracking-[-0.03em] text-foreground">
          Choose a new password
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Resetting password for {userName ? `${userName} (${email})` : <strong className="text-foreground">{email}</strong>}
        </p>
      </div>

      {error && <FormError message={error} />}

      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="password">New password</Label>
          <InfoTip label="About password">At least 8 characters.</InfoTip>
        </div>
        <PasswordInput
          id="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          required
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="confirmPassword">Confirm new password</Label>
        <PasswordInput
          id="confirmPassword"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
        />
      </div>

      <div className="pt-2">
        <Button type="submit" size="lg" className="w-full gap-1.5" loading={pending}>
          Update password & sign in <ArrowRight className="size-4" />
        </Button>
      </div>

      <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground pt-1">
        <ShieldCheck className="size-3.5 text-success" />
        <span>You will be signed out on other devices</span>
      </div>
    </form>
  );
}
