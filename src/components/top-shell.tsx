import Link from "@/components/ui/link";
import { AccountMenu } from "@/components/account-menu";
import { BrandMark } from "@/components/brand-mark";

/**
 * Header for pages outside a business (business picker, account settings).
 * Same bar as the business app: full width, brand on the left, account on the right.
 */
export function TopShell({
  user,
  children,
}: {
  user: { name: string; email: string; isSuperAdmin?: boolean | null };
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-40 flex h-14 items-center border-b border-border bg-surface/95 px-3 backdrop-blur-sm lg:pl-4">
        <div className="flex w-full items-center gap-2">
          <Link href="/businesses" className="shrink-0">
            <BrandMark />
          </Link>
          <div className="flex-1" />
          <AccountMenu user={{ name: user.name, email: user.email, isSuperAdmin: Boolean(user.isSuperAdmin) }} />
        </div>
      </header>
      {children}
    </div>
  );
}
