"use client";

import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { DetourLink } from "@/components/detour-link";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { CONVERT, convertTo } from "@/modules/documents/document-words";

export type Conversion = { key: string; /** "Convert to delivery note" */ label: string; icon: ReactNode; href: string };

/** "Delivery note" of "Convert to delivery note": under the button that says Convert. */
const nounOf = (label: string) => {
  const noun = label.slice(convertTo("").length);
  return noun.charAt(0).toUpperCase() + noun.slice(1);
};

/**
 * The Convert button of a document page: what can be made from it, always at
 * the same place and never under More. Blue while it is the next step; then one
 * choice alone is the button itself.
 */
export function ConvertMenu({ conversions, next = false }: { conversions: readonly Conversion[]; next?: boolean }) {
  if (!conversions.length) return null;
  if (next && conversions.length === 1) return <Button asChild><DetourLink back="cancel" href={conversions[0].href}>{conversions[0].label}</DetourLink></Button>;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant={next ? undefined : "secondary"} press={!next}>{CONVERT} <ChevronDown className="size-4" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {conversions.map(({ key, label, icon, href }) => (
          <DropdownMenuItem key={key} asChild><DetourLink back="cancel" href={href}>{icon} {nounOf(label)}</DetourLink></DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
