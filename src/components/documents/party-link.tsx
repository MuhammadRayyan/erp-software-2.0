"use client";

import Link from "@/components/ui/link";
import { useActionPermission } from "@/components/permissions-provider";

/** The customer's or supplier's name in a list: the way to their page, for people who may open it. On a phone the name is the row itself, which opens the document. */
export function PartyLink({ businessId, party, id, name }: { businessId: string; party: "customer" | "supplier"; id: string | null | undefined; name: string }) {
  const mayOpen = useActionPermission("view", party === "customer" ? "sales" : "purchases");
  return id && mayOpen ? <Link href={`/b/${businessId}/${party}s/${id}`} className="hover:text-primary hover:underline max-sm:pointer-events-none">{name}</Link> : name;
}
