import { TopShell } from "@/components/top-shell";
import { requireUser } from "@/core/auth/session";

export default async function BusinessesLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  return <TopShell user={user}>{children}</TopShell>;
}
