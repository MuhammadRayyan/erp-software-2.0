"use client";

import { ShoppingCart } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";

/** In the menu of a quote that has an order already: a further one starts as a form. */
export function NewOrderFromQuote({ href }: { href: string }) {
  return (
    <DropdownMenuItem permission="create" asChild>
      <DetourLink back="cancel" href={href}><ShoppingCart className="size-4" /> New order from quote</DetourLink>
    </DropdownMenuItem>
  );
}
