"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, KeyRound, Shield, UserRound } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { FormError } from "@/components/form-error";
import { changePasswordAction, updateDisplayNameAction } from "./actions";

type ProfileProps = {
  user: {
    id: string;
    name: string;
    email: string;
  };
  role: string;
};

export function ProfileClient({ user, role }: ProfileProps) {
  const router = useRouter();

  // Display Name state
  const [displayName, setDisplayName] = useState(user.name);
  const [savedName, setSavedName] = useState(user.name);
  const [namePending, setNamePending] = useState(false);
  const [nameError, setNameError] = useState("");
  const [nameSuccess, setNameSuccess] = useState(false);

  // Change Password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOthers, setRevokeOthers] = useState(false);


  const [passwordPending, setPasswordPending] = useState(false);
  const [passwordError, setPasswordError] = useState("");

  async function handleUpdateName(e: React.FormEvent) {
    e.preventDefault();
    setNameError("");
    setNameSuccess(false);

    const trimmed = displayName.trim();
    if (trimmed.length < 2) {
      setNameError("Display name must be at least 2 characters long.");
      return;
    }

    setNamePending(true);
    const res = await updateDisplayNameAction(trimmed);
    setNamePending(false);

    if (res.error) {
      setNameError(res.error);
      toast.error(res.error);
    } else {
      setDisplayName(trimmed);
      setSavedName(trimmed);
      setNameSuccess(true);
      toast.success("Display name updated successfully.");
      router.refresh();
      setTimeout(() => setNameSuccess(false), 4000);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPasswordError("");

    if (!currentPassword) {
      setPasswordError("Please enter your current password.");
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters long.");
      return;
    }
    if (newPassword.length > 128) {
      setPasswordError("New password cannot exceed 128 characters.");
      return;
    }
    if (currentPassword === newPassword) {
      setPasswordError("New password must be different from current password.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }

    setPasswordPending(true);
    const res = await changePasswordAction(currentPassword, newPassword, revokeOthers);
    setPasswordPending(false);

    if (res.error) {
      setPasswordError(res.error);
      toast.error(res.error);
    } else {
      toast.success("Password changed successfully.");
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
    }
  }

  return (
    <div className="space-y-6">
      {/* Account Overview Header Card */}
      <div className="rounded-lg border border-border bg-surface p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="grid size-14 place-items-center rounded-full bg-primary/10 text-primary font-semibold text-xl">
              {savedName ? savedName.charAt(0).toUpperCase() : <UserRound className="size-6" />}
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-semibold text-foreground">{savedName}</h2>
                <Badge tone={role === "standard" ? "neutral" : "info"}>
                  <Shield className="size-3 mr-1" />
                  {role === "administrator" ? "Administrator" : role === "standard" ? "Standard user" : role}
                </Badge>
              </div>
              <p className="text-sm text-muted-foreground">{user.email}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Profile Details Form */}
      <div className="rounded-lg border border-border bg-surface p-6 shadow-xs space-y-4">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <UserRound className="size-4 text-primary" /> Display Name
          </h3>
          <p className="text-sm text-muted-foreground">
            Update how your name appears on activity logs, document histories, and notifications.
          </p>
        </div>

        {nameError && <FormError message={nameError} />}

        <form onSubmit={handleUpdateName} className="space-y-4 max-w-lg">
          <div className="space-y-1.5">
            <Label htmlFor="displayName" required>Full Name</Label>
            <Input
              id="displayName"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (nameError) setNameError("");
              }}
              placeholder="Your full name"
              maxLength={100}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="emailReadonly">Email Address</Label>
            <Input
              id="emailReadonly"
              value={user.email}
              disabled
              readOnly
              className="bg-surface-muted text-muted-foreground cursor-not-allowed"
            />
            <p className="text-[12px] text-muted-foreground">
              Email changes are managed through administrator directory settings.
            </p>
          </div>

          <div className="flex items-center gap-3 pt-1">
            <Button type="submit" loading={namePending} disabled={displayName.trim() === savedName || displayName.trim().length < 2}>
              Save name
            </Button>
            {nameSuccess && (
              <span className="flex items-center gap-1.5 text-xs text-success font-medium">
                <Check className="size-4" /> Name updated
              </span>
            )}
          </div>
        </form>
      </div>

      {/* Password & Security Card */}
      <div className="rounded-lg border border-border bg-surface p-6 shadow-xs space-y-4">
        <div>
          <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
            <KeyRound className="size-4 text-primary" /> Change Password
          </h3>
          <p className="text-sm text-muted-foreground">
            Ensure your account is protected with a secure password of at least 8 characters.
          </p>
        </div>

        {passwordError && <FormError message={passwordError} />}

        <form onSubmit={handleChangePassword} className="space-y-4 max-w-lg">
          <div className="space-y-1.5">
            <Label htmlFor="currentPassword" required>Current password</Label>
            <PasswordInput
              id="currentPassword"
              value={currentPassword}
              onChange={(e) => {
              setCurrentPassword(e.target.value);
              if (passwordError) setPasswordError("");
              }}
              placeholder="Enter current password"
              maxLength={128}
              required
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="newPassword" required>New password</Label>
            <PasswordInput
              id="newPassword"
              value={newPassword}
              onChange={(e) => {
              setNewPassword(e.target.value);
              if (passwordError) setPasswordError("");
              }}
              placeholder="At least 8 characters"
              minLength={8}
              maxLength={128}
              required
            />
            {newPassword.length > 0 && newPassword.length < 8 && (
              <p className="text-[12px] text-warning">
                Password must be at least 8 characters long (currently {newPassword.length}).
              </p>
            )}
            {newPassword.length >= 8 && currentPassword === newPassword && (
              <p className="text-[12px] text-warning">
                New password must be different from current password.
              </p>
            )}
            {newPassword.length > 128 && (
              <p className="text-[12px] text-destructive">
                Password cannot exceed 128 characters.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirmPassword" required>Confirm new password</Label>
            <PasswordInput
              id="confirmPassword"
              value={confirmPassword}
              onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (passwordError) setPasswordError("");
              }}
              placeholder="Re-enter new password"
              maxLength={128}
              required
            />
            {confirmPassword.length > 0 && newPassword !== confirmPassword && (
              <p className="text-[12px] text-destructive">
                Passwords do not match.
              </p>
            )}
          </div>

          <div className="pt-1">
            <label htmlFor="revokeOthers" className="flex items-center gap-2 cursor-pointer select-none text-xs text-muted-foreground hover:text-foreground">
              <Checkbox
                id="revokeOthers"
                checked={revokeOthers}
                onCheckedChange={(checked) => setRevokeOthers(checked === true)}
              />
              <span>Sign out of all other active devices and sessions</span>
            </label>
          </div>

          <div className="pt-2">
            <Button
              type="submit"
              loading={passwordPending}
              disabled={
                !currentPassword ||
                newPassword.length < 8 ||
                newPassword.length > 128 ||
                currentPassword === newPassword ||
                newPassword !== confirmPassword
              }
            >
              Update password
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
