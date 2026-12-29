import Link from "@/components/ui/link";
import { History } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** "Amended 2×" in the line under a document's name; opens Details, where the history is. */
export function AmendedNote({ times }: { times: number }) {
  return <Link href="?tab=operations" scroll={false} className="hover:text-primary hover:underline">Amended {times}×</Link>;
}

/** The same beside the status, on pages without that line (payroll). */
export function AmendedBadge({ times }: { times: number }) {
  if (!times) return null;
  return (
    <Link href="?tab=operations" scroll={false} title="Show the history" className="rounded-[5px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      <Badge className="gap-1 hover:brightness-95"><History className="size-3" aria-hidden />Amended {times}×</Badge>
    </Link>
  );
}
