"use client";

import { useParams } from "next/navigation";
import Link from "@/components/ui/link";
import { splitAtLinks, type DocumentLink } from "@/lib/document-links";

/** A sentence in which the documents it names are links to their pages. */
export function LinkedText({ text, links }: { text: string; links?: readonly DocumentLink[] }) {
  const { businessId } = useParams<{ businessId: string }>();
  if (!links?.length) return text;
  return splitAtLinks(text, links).map((part, index) =>
    typeof part === "string" ? part : <Link key={index} href={`/b/${businessId}/${part.path}`} className="font-medium underline underline-offset-2">{part.number}</Link>);
}
