"use client";

import { usePathname } from "next/navigation";
import { DetourLink } from "@/components/detour-link";
import { useMayOpen } from "@/components/permissions-provider";
import { businessOfPath } from "@/lib/way-back";

const RECORDS = {
  customer: { plural: "customers", path: "customers/new" },
  supplier: { plural: "suppliers", path: "suppliers/new" },
  employee: { plural: "employees", path: "payroll/employees/new" },
};

/**
 * What a customer, supplier or employee field says while there is none at all
 * (`noneYet` of `Combobox`): the way to the first one, which comes back to the
 * form with it chosen (`withMade`) and with everything typed so far. Only then:
 * otherwise forms offer no "New …".
 */
export function NoneYet({ kind, add = true }: { kind: keyof typeof RECORDS; /** False where a first one would have nothing to choose for, as in a refund. */ add?: boolean }) {
  const businessId = businessOfPath(usePathname());
  const mayOpen = useMayOpen();
  const { plural, path } = RECORDS[kind];
  const href = `/b/${businessId}/${path}`;
  return (
    <>
      <p>No {plural} yet</p>
      {add && mayOpen(href) && <DetourLink back="resume" href={href} className="mt-2 inline-block font-medium text-primary hover:underline">Add your first {kind}</DetourLink>}
    </>
  );
}
