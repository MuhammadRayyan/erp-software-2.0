import Link from "@/components/ui/link";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { AuthSplitLayout } from "@/components/auth-split-layout";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { verifyInvitationToken } from "@/core/permissions/invitation-service";
import { AcceptInviteForm } from "./accept-invite-form";

export const metadata = {
  title: "Accept invitation · UAE Manager",
};

export default async function AcceptInvitePage({
  searchParams,
}: {
  searchParams?: Promise<{ token?: string }>;
}) {
  const params = searchParams ? await searchParams : {};
  const token = params.token || "";

  const verification = verifyInvitationToken(token);

  return (
    <AuthSplitLayout
      eyebrow="Team collaboration"
      heading="Join your company books in one click."
      text="Work together on quotes, invoices, bills, and accounting with fine-grained access control." bars={[45, 60, 50, 75, 55, 85, 70, 95, 80]}
    >
      {!verification.valid || !verification.data ? (
        <div className="space-y-5">
          <Callout tone="warning" icon={AlertCircle}>
            <p className="font-semibold">Invitation link expired or invalid</p>
            <p className="mt-0.5 text-muted-foreground">
              {verification.error ||
                "This invitation link has expired or has already been used. Please contact your workspace administrator to send you a fresh invitation."}
            </p>
          </Callout>
          <Button asChild variant="secondary" className="w-full gap-2">
            <Link href="/login">
              <ArrowLeft className="size-4" /> Return to sign in
            </Link>
          </Button>
        </div>
      ) : (
        <AcceptInviteForm
          token={token}
          email={verification.data.email}
          defaultName={verification.data.name}
          businessName={verification.data.businessName}
        />
      )}
    </AuthSplitLayout>
  );
}
