import Link from "@/components/ui/link";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { AuthSplitLayout } from "@/components/auth-split-layout";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { verifyPasswordResetToken } from "@/core/permissions/invitation-service";
import { ResetPasswordForm } from "./reset-password-form";

export const metadata = {
  title: "Reset password · UAE Manager",
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams?: Promise<{ token?: string }>;
}) {
  const params = searchParams ? await searchParams : {};
  const token = params.token || "";

  const verification = verifyPasswordResetToken(token);

  return (
    <AuthSplitLayout
      eyebrow="Account security"
      heading="Safe, fast password recovery."
      text="Protect your business books with robust password encryption and automatic session revoking." bars={[50, 70, 60, 80, 65, 90, 75, 100, 85]}
    >
      {!verification.valid || !verification.data ? (
        <div className="space-y-5">
          <Callout tone="warning" icon={AlertCircle}>
            <p className="font-semibold">Reset link expired or invalid</p>
            <p className="mt-0.5 text-muted-foreground">
              {verification.error ||
                "This password reset link is invalid or has expired. Please request a new password reset link."}
            </p>
          </Callout>
          <div className="flex flex-col gap-2">
            <Button asChild className="w-full">
              <Link href="/forgot-password">Request new reset link</Link>
            </Button>
            <Button asChild variant="ghost" className="w-full gap-2">
              <Link href="/login">
                <ArrowLeft className="size-4" /> Return to sign in
              </Link>
            </Button>
          </div>
        </div>
      ) : (
        <ResetPasswordForm
          token={token}
          email={verification.data.email}
          userName={verification.data.name}
        />
      )}
    </AuthSplitLayout>
  );
}
