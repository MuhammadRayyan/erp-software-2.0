"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { usePathname } from "next/navigation";
import { Activity, Bug, Building2, History, LayoutGrid, Menu, Settings, ShieldCheck, Users } from "lucide-react";
import { AccountMenu } from "@/components/account-menu";
import { BrandMark } from "@/components/brand-mark";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogRoot, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { navItemClassName, navItemIconClassName } from "@/components/app-shell/nav-link-styles";

/** People and businesses, then logs and health, then settings; groups are split by a small gap. */
const NAV_GROUPS = [
  [
    { href: "/admin", label: "Accounts", icon: Users, match: (p: string) => p === "/admin" || p.startsWith("/admin/tenants") },
    { href: "/admin/businesses", label: "Businesses", icon: Building2, match: (p: string) => p.startsWith("/admin/businesses") },
    { href: "/admin/admins", label: "Platform admins", icon: ShieldCheck, match: (p: string) => p.startsWith("/admin/admins") },
  ],
  [
    { href: "/admin/audit", label: "Audit log", icon: History, match: (p: string) => p.startsWith("/admin/audit") },
    { href: "/admin/logs", label: "Error log", icon: Bug, match: (p: string) => p.startsWith("/admin/logs") },
    { href: "/admin/engine-health", label: "System health", icon: Activity, match: (p: string) => p.startsWith("/admin/engine-health") },
  ],
  [{ href: "/admin/settings", label: "Settings", icon: Settings, match: (p: string) => p.startsWith("/admin/settings") }],
];

function AdminNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Platform admin" className="flex min-h-0 flex-1 flex-col px-2.5 pb-3">
      <div className="space-y-3 py-3">
        {NAV_GROUPS.map((group) => (
          <div key={group[0].href} className="space-y-0.5">
            {group.map((item) => {
              const active = item.match(pathname);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={active ? "page" : undefined}
                  className={navItemClassName({ active })}
                >
                  <Icon className={navItemIconClassName} />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </div>
      <div className="mt-auto border-t border-border pt-2">
        <Link
          href="/businesses"
          onClick={onNavigate}
          className={navItemClassName()}
        >
          <LayoutGrid className={navItemIconClassName} />
          <span className="truncate">My businesses</span>
        </Link>
      </div>
    </nav>
  );
}

function AreaLabel() {
  return <p className="truncate px-2.5 py-1.5 text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">Platform admin</p>;
}

export function AdminShell({
  user,
  children,
}: {
  user: { name: string; email: string };
  children: React.ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-40 flex h-14 items-center border-b border-border bg-surface/95 px-3 backdrop-blur-sm lg:pl-4">
        <div className="flex w-full items-center gap-2">
          <DialogRoot open={mobileOpen} onOpenChange={setMobileOpen}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation">
                <Menu className="size-5" />
              </Button>
            </DialogTrigger>
            <DialogContent className="nav-surface top-0 left-0 h-dvh w-[290px] max-w-[86vw] translate-x-0 translate-y-0 rounded-none border-y-0 border-l-0 p-0">
              <DialogTitle className="sr-only">Navigation</DialogTitle>
              <div className="flex h-full flex-col pt-4">
                <div className="px-4 pb-3"><BrandMark /></div>
                <div className="border-y border-border px-2.5 py-2"><AreaLabel /></div>
                <AdminNav onNavigate={() => setMobileOpen(false)} />
              </div>
            </DialogContent>
          </DialogRoot>

          <Link href="/admin" className="hidden w-[222px] shrink-0 lg:block">
            <BrandMark />
          </Link>
          <div className="min-w-0 flex-1 lg:hidden">
            <p className="truncate text-sm font-semibold">Platform admin</p>
          </div>
          <div className="hidden flex-1 lg:block" />

          <AccountMenu user={{ name: user.name, email: user.email, isSuperAdmin: true }} isInsideAdmin />
        </div>
      </header>

      <div className="flex min-h-[calc(100dvh-3.5rem)]">
        <aside className="nav-surface sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-60 shrink-0 flex-col border-r border-border bg-surface lg:flex">
          <div className="border-b border-border px-2.5 py-2"><AreaLabel /></div>
          <AdminNav />
        </aside>
        <main className="min-w-0 flex-1 overflow-x-clip">{children}</main>
      </div>
    </div>
  );
}
