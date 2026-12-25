"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import Link from "@/components/ui/link";
import { cn } from "@/lib/cn";

/** A column title that sorts a report through its address (`sort`, `dir`), so its CSV, PDF and saved views come in the same order. */
export function ReportSortHeader({ column, label, sort, numeric = true }: { column: string; label: string; sort: { key: string; dir: "asc" | "desc" }; numeric?: boolean }) {
  const pathname = usePathname();
  const query = new URLSearchParams(useSearchParams());
  const active = sort.key === column;
  const first = numeric ? "desc" : "asc";
  query.set("sort", column);
  query.set("dir", active && sort.dir === first ? (numeric ? "asc" : "desc") : first);
  const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th scope="col" aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"} className={cn("group/th", numeric && "text-right!")}>
      <Link href={`${pathname}?${query}`} scroll={false} className={cn("inline-flex items-center gap-1.5 rounded-sm py-1 hover:text-foreground", numeric && "flex-row-reverse")}>
        {label}
        <Icon className={cn("size-3 shrink-0", active ? "text-primary" : "text-muted-foreground/40 opacity-0 transition-opacity group-hover/th:opacity-100 group-focus-within/th:opacity-100")} aria-hidden="true" />
      </Link>
    </th>
  );
}
