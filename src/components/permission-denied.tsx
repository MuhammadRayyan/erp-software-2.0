import Link from "@/components/ui/link";
import { ShieldX } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PermissionDenied({
  module,
  action,
  returnHref = "/businesses",
  returnLabel = "Return to businesses",
  readOnlyMessage,
  planExcluded = false,
  planFeature,
}: {
  module?: string;
  action?: string;
  returnHref?: string;
  returnLabel?: string;
  /** The account is read-only (trial ended or switched by the platform admin): say that instead. */
  readOnlyMessage?: string;
  /** The account's plan leaves the module out (not the person's role): say that instead. */
  planExcluded?: boolean;
  /** With planExcluded: the account feature left out (its label), instead of a module. */
  planFeature?: string;
}) {
  if (planExcluded) {
    return (
      <div className="page-container">
        <div className="max-w-xl rounded-lg border border-border bg-surface-raised p-6">
          <h1 className="text-xl font-semibold">Not turned on for your account</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            {planFeature ? `${planFeature} isn't turned on for your account.` : `${capitalize(moduleName(module))} isn't turned on for your account.`} Ask your platform administrator.
          </p>
          <Button asChild className="mt-5"><Link href={returnHref}>{returnLabel}</Link></Button>
        </div>
      </div>
    );
  }
  if (readOnlyMessage) {
    return (
      <div className="page-container">
        <div className="max-w-xl rounded-lg border border-border bg-surface-raised p-6">
          <h1 className="text-xl font-semibold">Read-only</h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">{readOnlyMessage}</p>
          <Button asChild className="mt-5"><Link href={returnHref}>{returnLabel}</Link></Button>
        </div>
      </div>
    );
  }
  return (
    <div className="page-container">
      <div className="max-w-xl rounded-lg border border-border bg-surface-raised p-6">
        <span className="grid size-10 place-items-center rounded-md bg-danger/10 text-danger">
          <ShieldX className="size-5" />
        </span>
        <h1 className="mt-4 text-xl font-semibold">{action ? "Action permission required" : "Module access required"}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {action ? `Your role does not allow you to ${action} records in ${module ?? "this module"}.` : `Your role does not include access to ${module ?? "this module"}.`} Ask a business administrator to update your permissions.
        </p>
        <Button asChild className="mt-5"><Link href={returnHref}>{returnLabel}</Link></Button>
      </div>
    </div>
  );
}

/** "einvoicing" → "e-invoicing"; "sales,purchases" → "sales or purchases". */
function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function moduleName(module: string | undefined) {
  if (!module) return "this module";
  return module.split(",").map((key) => (key === "einvoicing" ? "e-invoicing" : key)).join(" or ");
}
