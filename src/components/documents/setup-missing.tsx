import { DetourLink } from "@/components/detour-link";
import { Callout } from "@/components/ui/callout";

/** Instead of a form that has no account or no tax code to put on a line: names what is missing, and where it is switched on. */
export function SetupMissing({ businessId, account, taxCode }: { businessId: string; /** "sales account", when there is none. */ account?: string | false; /** "tax code for sales", when there is none. */ taxCode?: string | false }) {
  const link = (path: string, label: string) => <DetourLink href={`/b/${businessId}/${path}`} className="font-medium text-primary hover:underline">{label}</DetourLink>;
  return (
    <Callout tone="warning" className="max-w-xl">
      {account && <p>There is no active {account}. Add or activate one in {link("accounting/chart-of-accounts", "Chart of accounts")}.</p>}
      {taxCode && <p>There is no active {taxCode}. Activate one in {link("settings/tax?tab=codes", "Tax settings")}.</p>}
    </Callout>
  );
}
