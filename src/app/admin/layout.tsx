import { requireSuperAdmin } from "@/core/auth/session";
import { AdminShell } from "./admin-shell";

export const metadata = {
  title: "Platform admin | UAE Manager",
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const superAdmin = await requireSuperAdmin();
  return <AdminShell user={{ name: superAdmin.name, email: superAdmin.email }}>{children}</AdminShell>;
}
