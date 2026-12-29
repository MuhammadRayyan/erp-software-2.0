"use client";

import type { ComponentProps } from "react";
import Link from "@/components/ui/link";
import { NO_QUESTION_ATTRIBUTE } from "@/hooks/use-unsaved-changes";
import { useDetour } from "@/hooks/use-way-back";
import type { Detour } from "@/lib/way-back";

/**
 * A link to a form (or to a record on the way to one) that comes back here:
 * after saving and on Cancel ("save", the usual one: completing something), on
 * Cancel only ("cancel": a new document made from this one opens itself), or
 * from inside a form that is not saved yet ("resume": its text is put back).
 * A record's own page hands on the way back it was opened with ("pass").
 */
export function DetourLink({ href, back = "save", ...props }: Omit<ComponentProps<typeof Link>, "href"> & { href: string; back?: Detour }) {
  const detour = useDetour();
  return <Link {...props} {...(back === "resume" ? { [NO_QUESTION_ATTRIBUTE]: "" } : {})} href={detour(href, back)} />;
}
