import "server-only";

import Link from "@/components/ui/link";
import { formatDate } from "@/core/format";
import { parseMailboxes } from "./mailbox-utils";
import { lastEmailOf } from "./email-service";

/** Under a document's date: "Emailed 29 Dec 2026 to accounts@palm.example", the last time, linked to that email. Nothing when it never was. */
export function EmailedLine({ businessId, userId, type, id }: { businessId: string; userId: string; type: string; id: string }) {
  const email = lastEmailOf(businessId, userId, type, id);
  if (!email) return null;
  const to = parseMailboxes(email.to).map((entry) => entry.email);
  return (
    <p className="mt-1 text-sm text-muted-foreground">
      <Link href={`/b/${businessId}/emails/${email.id}`} className="hover:text-primary hover:underline">
        Emailed {formatDate(email.at)} to {to[0]}{to.length > 1 ? ` and ${to.length - 1} more` : ""}{email.count > 1 ? ` · ${email.count} emails` : ""}
      </Link>
    </p>
  );
}
