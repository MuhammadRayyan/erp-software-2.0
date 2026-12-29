import Link from "@/components/ui/link";
import { AlertCircle, GitBranch } from "lucide-react";
import { Callout } from "@/components/ui/callout";
import type { DocumentRevisionItem } from "./document-revision-switcher";

/**
 * One line above a quote or order with more than one version: an earlier
 * version points to the one in force, a draft revision says that the other
 * still counts, and the one in force names the draft that waits beside it.
 */
export function RevisionBanner({ viewingId, revisions, baseHref }: { viewingId: string; revisions: DocumentRevisionItem[]; baseHref: string }) {
  const viewing = revisions.find((revision) => revision.id === viewingId);
  const current = revisions.find((revision) => revision.isLatestRevision);
  const waiting = (revision: DocumentRevisionItem) => revision.documentStatus === "draft" || revision.documentStatus === "pending_approval";
  if (!viewing || !current) return null;
  const link = (revision: DocumentRevisionItem) => <Link href={`${baseHref}/${revision.id}`} className="tabular font-medium underline hover:text-foreground">{revision.documentNumber}</Link>;
  if (viewing.id === current.id) {
    const draft = revisions.find((revision) => !revision.isLatestRevision && waiting(revision));
    return draft ? <Callout icon={GitBranch} className="mb-5">Revision {draft.revisionNumber} is a draft: {link(draft)}</Callout> : null;
  }
  if (waiting(viewing)) return <Callout icon={GitBranch} className="mb-5">{link(current)} stays in force until this revision is issued.</Callout>;
  return <Callout tone="warning" icon={AlertCircle} className="mb-5">This is an earlier version. The current one is {link(current)}.</Callout>;
}
