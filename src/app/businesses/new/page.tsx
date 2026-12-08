import { redirect } from "next/navigation";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
import { requireUser } from "@/core/auth/session";
import { assertActiveUser } from "@/core/auth/active-user";
import { canCreateBusinesses } from "@/core/businesses/business-service";
import { BusinessForm } from "./business-form";

export const metadata = { title: "New business" };

export default async function NewBusinessPage() {
  const user = await requireUser();
  if (!canCreateBusinesses(assertActiveUser(user.id))) redirect("/businesses");
  return (
    <main className="page-container max-w-[850px]">
      <Link href="/businesses" className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> My businesses</Link>
      <div className="mb-7"><h1 className="page-title">New business</h1><p className="page-description">You can change the name later.</p></div>
      <BusinessForm />
    </main>
  );
}
