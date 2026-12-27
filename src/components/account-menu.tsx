"use client";

import Link from "@/components/ui/link";
import { History, ShieldAlert, ShieldCheck, UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ThemeMenu } from "@/core/theme/theme-menu";
import { initials } from "@/lib/initials";

export function AccountMenu({
  user,
  isInsideAdmin = false,
  businessId,
}: {
  user: { name: string; email: string; isSuperAdmin?: boolean };
  isInsideAdmin?: boolean;
  businessId?: string;
}) {
  const profileHref = businessId ? `/b/${businessId}/settings/profile` : "/profile";
  const activityLogHref = businessId
    ? `/b/${businessId}/settings/activity-log`
    : isInsideAdmin || user.isSuperAdmin
      ? "/admin/audit"
      : "/businesses";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="gap-2 px-2" aria-label={`Account menu for ${user.name}`}>
          <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-secondary text-[11px] font-semibold text-secondary-foreground">{initials(user.name)}</span>
          <span className="hidden max-w-32 truncate text-[13px] sm:block md:max-w-48" title={user.name}>{user.name}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <span className="block font-medium text-foreground">{user.name}</span>
          <span className="block font-normal text-muted-foreground">{user.email}</span>
          {user.isSuperAdmin && (
            <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-warning/35 bg-warning/10 px-2 py-0.5 text-[10px] font-semibold text-warning">
              <ShieldCheck className="size-3" /> Platform admin
            </span>
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <ThemeMenu />
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href={profileHref} className="flex items-center gap-2">
            <UserRound className="size-4" /> My account
          </Link>
        </DropdownMenuItem>
        {Boolean(businessId || (user.isSuperAdmin && !isInsideAdmin)) && (
          <DropdownMenuItem asChild>
            <Link href={activityLogHref} className="flex items-center gap-2">
              <History className="size-4" /> {businessId ? "Activity log" : "Audit log"}
            </Link>
          </DropdownMenuItem>
        )}

        {user.isSuperAdmin && !isInsideAdmin && (
          <DropdownMenuItem asChild>
            <Link href="/admin" className="flex items-center gap-2">
              <ShieldAlert className="size-4" /> Platform admin
            </Link>
          </DropdownMenuItem>
        )}

        {Boolean(businessId) && (
          <DropdownMenuItem asChild>
            <Link href="/businesses">Switch business</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/logout">Sign out</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
