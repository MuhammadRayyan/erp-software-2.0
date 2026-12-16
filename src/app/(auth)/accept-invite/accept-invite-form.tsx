"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { PasswordInput } from "@/components/ui/password-input";
import { FormError } from "@/components/form-error";
import { completeInvitationAction } from "./actions";

export function AcceptInviteForm({
  token,
  email,
  defaultName,
  businessName,
}: {
  token: string;
  email: string;
  defaultName: string;
  businessName: string | null;
}) {
  const router = useRouter();
  const [name, setName] = useState(defaultName || "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (!name.trim() || name.trim().length < 2) {
      setError("Enter your full name (at least 2 characters).");
      return;
    }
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
      const res = await completeInvitationAction({
        token,
        name: name.trim(),
        password,
        confirmPassword,
      });

      if (res.error) {
        setError(res.error);
        setPending(false);
        return;
      }

      router.push(`/login?registered=1&email=${encodeURIComponent(res.email || email)}`);
      router.refresh();
    } catch {
      setError("Could not create your account. Try again.");
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      <div>
        <h1 className="text-[25px] font-semibold tracking-[-0.03em] text-foreground">
          Set up your account
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {businessName ? (
            <>
              You&apos;ve been invited to join <strong className="text-foreground">{businessName}</strong>. Choose your
              name and password.
            </>
          ) : (
            <>Your UAE Manager account is ready. Choose your name and password to sign in.</>
          )}
        </p>
      </div>

      {error && <FormError message={error} />}

      <div className="space-y-1.5">
        <Label htmlFor="email">Email address</Label>
        <Input id="email" type="email" value={email} readOnly disabled className="bg-surface-muted cursor-not-allowed opacity-80" />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="name">Full name</Label>
        <Input
          id="name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          autoFocus
          required
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="password">Password</Label>
          <InfoTip label="About password">At least 8 characters.</InfoTip>
        </div>
        <PasswordInput
          id="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="confirmPassword">Confirm password</Label>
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
          Complete registration <ArrowRight className="size-4" />
        </Button>
      </div>

      <div className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground pt-1">
        <ShieldCheck className="size-3.5 text-success" />
        <span>End-to-end encrypted session & isolated business access</span>
      </div>
    </form>
  );
}
