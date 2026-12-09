"use client";

import { useActionState, useState } from "react";
import { ArrowRight, KeyRound, Mail, ShieldCheck, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { FormError } from "@/components/form-error";
import { setupSuperAdminAction, type SetupActionResult } from "./actions";
import { InfoTip } from "@/components/ui/info-tip";

export function SetupForm({ initialKey = "" }: { initialKey?: string }) {
  const [state, formAction, pending] = useActionState(setupSuperAdminAction, null as SetupActionResult | null);
  const [setupKey, setSetupKey] = useState(initialKey);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {state?.error && <FormError message={state.error} />}

      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5">
          <Label htmlFor="setupKey" className="flex items-center gap-1.5 font-medium">
          <KeyRound className="size-3.5 text-primary" /> Setup key
        </Label>
          <InfoTip label="About the setup key">The one-time key set on the server (SETUP_KEY). It proves you are allowed to set up this installation.</InfoTip>
        </div>
        <Input
          id="setupKey"
          name="setupKey"
          type="text"
          value={setupKey}
          onChange={(e) => setSetupKey(e.target.value)}
          placeholder="Paste server SETUP_KEY"
          className="font-mono text-xs"
          required
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="name" className="flex items-center gap-1.5 font-medium">
          <UserRound className="size-3.5 text-muted-foreground" /> Super admin full name
        </Label>
        <Input
          id="name"
          name="name"
          type="text"
          placeholder="e.g. Master Administrator"
          autoComplete="name"
          required
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="email" className="flex items-center gap-1.5 font-medium">
          <Mail className="size-3.5 text-muted-foreground" /> Super admin email
        </Label>
        <Input
          id="email"
          name="email"
          type="email"
          placeholder="admin@yourcompany.com"
          autoComplete="email"
          required
        />
        <p className="text-[11px] text-muted-foreground">
          This account will hold platform-level root credentials and cannot be deleted.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="password" className="font-medium">Password (min. 8 characters)</Label>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          placeholder="••••••••••••"
          required
        />
      </div>

      <div className="pt-2">
        <Button type="submit" size="lg" className="w-full gap-2" loading={pending}>
          <ShieldCheck className="size-4" /> Initialize platform super admin <ArrowRight className="size-4" />
        </Button>
      </div>
    </form>
  );
}
