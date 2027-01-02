import "server-only";

import { Children, Fragment, type ReactNode } from "react";
import Link from "@/components/ui/link";
import { AmendedNote } from "@/components/documents/posting-history";
import { hasActionPermission } from "@/core/permissions/permissions";
import { emailedNote } from "@/modules/email/emailed-note";
import type { DocumentFactsData, FactKind } from "./document-facts";

/**
 * The one line under the customer's or supplier's name, the same on every
 * document page: its own dates (`children`, one entry each), what the other
 * side calls it, its project and when it was last emailed. What isn't there
 * is left out.
 */
export function DocumentFactLine({ businessId, userId, kind, id, facts, referenceLabel, edits = 0, children }: {
  businessId: string;
  userId: string;
  kind: FactKind;
  id: string;
  facts: DocumentFactsData;
  /** Said before the reference where it alone says too little. */
  referenceLabel?: string;
  /** How often it was changed after posting: "Amended 2×". */
  edits?: number;
  children: ReactNode;
}) {
  const mayOpenProjects = hasActionPermission(businessId, userId, "projects", "view");
  const entries = [
    ...Children.toArray(children),
    facts.reference && (referenceLabel ? `${referenceLabel}: ${facts.reference}` : facts.reference),
    facts.ourNumber && <Fragment key="ours">Our no. <span className="tabular">{facts.ourNumber}</span></Fragment>,
    ...facts.projects.map((project) => mayOpenProjects
      ? <Link key={project.id} href={`/b/${businessId}/projects/${project.id}`} className="text-primary hover:underline">{project.name}</Link>
      : project.name),
    emailedNote({ businessId, userId, type: kind, id }),
    edits > 0 && <AmendedNote key="amended" times={edits} />,
  ].filter(Boolean);
  return (
    <p className="mt-1 text-sm text-muted-foreground">
      {entries.map((entry, index) => <span key={index} className="inline-block whitespace-pre-wrap">{entry}{index < entries.length - 1 && " · "}</span>)}
    </p>
  );
}
