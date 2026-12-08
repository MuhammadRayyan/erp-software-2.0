import { redirect } from "next/navigation";
import { getCurrentSession } from "@/core/auth/session";
import { isSetupComplete } from "@/core/auth/setup-service";
import { listBusinessesForUser } from "@/core/businesses/business-service";

export default async function HomePage() {
  if (!isSetupComplete()) {
    redirect("/setup");
  }

  const session = await getCurrentSession();
  if (!session) redirect("/login");
  // The platform admin lands on the admin area unless they also run businesses of their own.
  if (session.user.isSuperAdmin && listBusinessesForUser(session.user.id, false, { isolateForSuperAdmin: true }).length === 0) {
    redirect("/admin");
  }
  redirect("/businesses");
}
