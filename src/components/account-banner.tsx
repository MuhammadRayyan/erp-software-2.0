import { Lock } from "lucide-react";
import { accountBannerText, type AccountState } from "@/core/admin/plans";
import { cn } from "@/lib/cn";

/**
 * The slim line at the top of the app for a trial or read-only account
 * ("Trial account · ends 23 Dec 2026 · 5 days left"). Nothing for a Full,
 * writable account.
 */
export function AccountBanner({ account }: { account: AccountState }) {
  const text = accountBannerText(account);
  if (!text) return null;
  return (
    <div
      role="status"
      className={cn(
        "flex items-center gap-2 border-b px-4 py-1.5 text-xs",
        account.readOnly ? "border-warning/30 bg-warning/10 text-warning" : "border-info/25 bg-info/8 text-foreground",
      )}
    >
      {account.readOnly && <Lock className="size-3.5 shrink-0" />}
      <span className="truncate">{text}</span>
    </div>
  );
}
