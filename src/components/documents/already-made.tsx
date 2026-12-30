import { Fragment } from "react";
import Link from "@/components/ui/link";

/** A document named in a sentence, with its page. */
export type NamedDocument = { number: string; href: string };

const SHOWN = 4;

/**
 * "INV-00059 was already made from this quote and isn't on this order.": what
 * exists already, each a link to it. `rest`: the sentence after the verb.
 */
export function AlreadyMade({ documents, rest, className = "text-sm text-warning" }: { documents: readonly NamedDocument[]; rest: (many: boolean) => string; className?: string }) {
  if (!documents.length) return null;
  const shown = documents.slice(0, SHOWN);
  const more = documents.length - shown.length;
  const many = documents.length > 1;
  return (
    <p className={className}>
      {shown.map((document, index) => (
        <Fragment key={document.href}>
          {index > 0 && (index === shown.length - 1 && !more ? " and " : ", ")}
          <Link href={document.href} className="tabular font-medium underline">{document.number}</Link>
        </Fragment>
      ))}
      {more > 0 && ` and ${more} more`} {many ? "were" : "was"} {rest(many)}
    </p>
  );
}

/** The sentences, each in one place. */
export const ALREADY_MADE = {
  fromQuote: () => "already made from this quote.",
  fromProforma: () => "already made from this pro forma.",
  willBeOnOrder: () => "already made from this quote and will be on this order once it is issued.",
  notOnOrder: (many: boolean) => `already made from this quote and ${many ? "aren't" : "isn't"} on this order.`,
  changesThere: () => "made from this quote. Changes are made there.",
} as const;

/** Above an order: what was made from its quote before it, and whether the order takes that along. */
export function QuoteDocumentsNotice({ businessId, documents, className }: { businessId: string; documents: { takes: readonly { number: string; path: string }[]; stays: readonly { number: string; path: string }[] }; className?: string }) {
  if (!documents.takes.length && !documents.stays.length) return null;
  const named = (list: readonly { number: string; path: string }[]) => list.map(({ number, path }) => ({ number, href: `/b/${businessId}${path}` }));
  return (
    <div className={className}>
      <AlreadyMade documents={named(documents.takes)} rest={ALREADY_MADE.willBeOnOrder} className="text-sm text-muted-foreground" />
      <AlreadyMade documents={named(documents.stays)} rest={ALREADY_MADE.notOnOrder} />
    </div>
  );
}
