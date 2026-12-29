import { Eye, Lock, PackageX } from "lucide-react";
import { MessagePage } from "@/components/message-page";
import { permissionRefusal } from "@/core/permissions/module-access";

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
      <MessagePage icon={PackageX} title="Not turned on for your account" href={returnHref} linkLabel={returnLabel}>
        {planFeature ? `${planFeature} isn't turned on for your account.` : `${capitalize(moduleName(module))} isn't turned on for your account.`} Ask your platform administrator.
      </MessagePage>
    );
  }
  if (readOnlyMessage) return <MessagePage icon={Eye} title="Read-only" href={returnHref} linkLabel={returnLabel}>{readOnlyMessage}</MessagePage>;
  return <MessagePage icon={Lock} title="You can't open this page" href={returnHref} linkLabel={returnLabel}>{permissionRefusal(module, action)}</MessagePage>;
}

/** "einvoicing" → "e-invoicing"; "sales,purchases" → "sales or purchases". */
function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function moduleName(module: string | undefined) {
  if (!module) return "this module";
  return module.split(",").map((key) => (key === "einvoicing" ? "e-invoicing" : key)).join(" or ");
}
