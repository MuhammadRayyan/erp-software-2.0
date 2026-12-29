import Link from "@/components/ui/link";
import { ChevronRight } from "lucide-react";
import { FORM_TYPES } from "@/modules/form-defaults/form-defaults-service";
import { FORM_DEFAULT_FIELDS, type FormDefaultFields } from "@/modules/form-defaults/form-default-fields";

/** Links to each document type's defaults (tax, account, payment term, notes). */
export function FormDefaultsSection({ businessId, showStock }: { businessId: string; /** The business keeps stock. */ showStock: boolean }) {
  const groups: FormDefaultFields["group"][] = ["Sales", "Purchases", ...(showStock ? ["Inventory" as const] : [])];
  return (
    <div className="grid gap-4 md:grid-cols-3">
      {groups.map((group) => (
        <section key={group} className="rounded-xl border border-border bg-surface-raised p-2">
          <h2 className="px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group}</h2>
          <ul>
            {FORM_TYPES.filter((type) => FORM_DEFAULT_FIELDS[type].group === group).map((type) => (
              <li key={type}>
                <Link
                  href={`/b/${businessId}/settings/form-defaults/${type}`}
                  className="group flex items-center gap-3 rounded-md px-2.5 py-2 transition-colors hover:bg-surface-muted"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground group-hover:text-primary">
                    {FORM_DEFAULT_FIELDS[type].label}
                  </span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground/50 transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
