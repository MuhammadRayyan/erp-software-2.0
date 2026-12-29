"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InfoTip } from "@/components/ui/info-tip";
import { PasswordInput } from "@/components/ui/password-input";
import { FormError } from "@/components/form-error";
import { authClient } from "@/core/auth/auth-client";
import { noteSignIn } from "@/lib/browser-choices";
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

      // They have just chosen the password: nobody types it twice.
      const signedIn = await authClient.signIn.email({ email, password }).catch(() => null);
      if (signedIn?.data) noteSignIn(signedIn.data.user.id);
      const home = res.businessId ? `/b/${res.businessId}` : "/businesses";
      // Full page load on purpose: the new session cookie must reach the server render.
      window.location.assign(signedIn?.data ? home : `/login?registered=1&email=${encodeURIComponent(email)}&redirect=${encodeURIComponent(home)}`);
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
            <><strong className="text-foreground">{businessName}</strong> invited you. Choose your name and password.</>
          ) : "Choose your name and password."}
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
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="confirmPassword">Confirm password</Label>
        <PasswordInput
          id="confirmPassword"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          required
        />
      </div>

      <div className="pt-2">
        <Button type="submit" size="lg" className="w-full gap-1.5" loading={pending}>
          Continue
        </Button>
      </div>
    </form>
  );
}
