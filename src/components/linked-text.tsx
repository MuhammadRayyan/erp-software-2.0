"use client";

import { nameDraft } from "@/lib/document-name";
import { useParams } from "next/navigation";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";
import { splitAtLinks, type DocumentLink } from "@/lib/document-links";

/** A sentence in which the documents it names are links to their pages. `newTab`: beside a form that isn't saved. */
export function LinkedText({ text, links, linkClassName = "underline underline-offset-2", newTab = false }: { text: string; links?: readonly DocumentLink[]; linkClassName?: string; newTab?: boolean }) {
  const { businessId } = useParams<{ businessId: string }>();
  if (!links?.length) return nameDraft(text).text;
  return splitAtLinks(text, links).map((part, index) =>
    typeof part === "string" ? part : <Link key={index} {...(newTab ? { target: "_blank", rel: "noreferrer" } : {})} href={`/b/${businessId}/${part.path}`} className={cn("whitespace-nowrap font-medium", linkClassName)}>{part.number}</Link>);
}
