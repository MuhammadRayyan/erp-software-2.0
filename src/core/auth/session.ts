import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "./auth";
import { SignedOutError } from "@/lib/save-failure";
import { assertActiveUser } from "./active-user";

export const getCurrentSession = cache(async () => {
  return auth.api.getSession({ headers: await headers() });
});

export const requireUser = cache(async () => {
  const session = await getCurrentSession();
  // A form that is being saved stays open and says so; opening the sign-in page over it would take away what was typed.
  if (!session && (await headers()).has("next-action")) throw new SignedOutError();
  if (!session) redirect("/login");
  try { assertActiveUser(session.user.id); } catch { redirect("/login?suspended=1"); }
  const user = session.user as typeof session.user & { status?: string };
  if (user.status === "suspended") {
    redirect("/login?suspended=1");
  }
  return session.user;
});

export async function requireSuperAdmin() {
  const user = await requireUser();
  // Read the flag from the database: the session cookie cache can lag a demotion by minutes.
  let isSuperAdmin = false;
  try {
    isSuperAdmin = Boolean(assertActiveUser(user.id).isSuperAdmin);
  } catch {
    redirect("/login?suspended=1");
  }
  if (!isSuperAdmin) redirect("/businesses");
  return user;
}

/** For server actions: refuse with an error instead of redirecting (a redirect inside try/catch surfaces as "NEXT_REDIRECT"). */
export async function requireSuperAdminForAction() {
  const session = await getCurrentSession();
  if (!session) throw new SignedOutError();
  const user = assertActiveUser(session.user.id);
  if (!user.isSuperAdmin) throw new Error("Only the platform admin can do this.");
  return session.user;
}
