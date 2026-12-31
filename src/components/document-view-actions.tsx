"use client";
import { askedNumber } from "@/lib/document-name";
import { LinkedText } from "@/components/linked-text";
import type { DocumentLink } from "@/lib/document-links";
import { keepWord } from "@/lib/undo-words";
import { useState } from "react";
import Link from "@/components/ui/link";
import { Ban, CheckCircle2, ChevronDown, Copy, Download, FileEdit, FileText, Mail, MoreHorizontal, Trash2, Undo2 } from "lucide-react";
import { useOpenedBy } from "@/hooks/use-opened-by";
import { COMPOSE_EMAIL } from "@/lib/open-window";
import { toast } from "@/lib/toast";
import { useAccountFeature, useActionPermission } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger, useHasMenuEntries } from "@/components/ui/dropdown-menu";
import { actionErrorMessage, isRedirectError } from "@/lib/action-result";

type CopyToAction = {
  label: string;
  href?: string;
  action?: () => Promise<void | { error?: string }>;
  icon?: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
};

/** Cancelling or voiding. What it says is true: when something stands in the way, it names that (`links`) and offers no button that would be refused. */
export type TakeBack = {
  label: string;
  description: string;
  links?: readonly DocumentLink[];
  /** Null: it can't be done, `description` says why and what to do first. */
  action: (() => Promise<void | { error?: string }>) | null;
  /** The button does something else than the label says: "Mark as completed" on an order. */
  confirmLabel?: string;
  tone?: "primary" | "danger";
  /** Why it can't be done now, said instead of `description` and without the button. */
  held?: React.ReactNode;
  /** Of the window, when it isn't the label and the number. */
  title?: string;
  /** In the place of `description`, with a field the action reads (the day it leaves the books). */
  content?: React.ReactNode;
};

type DocumentViewActionsProps = {
  documentNumber: string;
  editHref?: string;
  pdfHref?: string;
  xmlHref?: string;
  /** Optional email handler — when provided, the Email button is wired to this callback (e.g. opens a compose dialog). */
  onEmail?: () => void;
  onDuplicate?: () => Promise<void | { error?: string }>;
  onVoid?: TakeBack;
  /** The bank took the money of a receipt or payment back. */
  onCameBack?: TakeBack;
  onDelete?: TakeBack;
  onClose?: {
    label: string;
    description: string;
    action: () => Promise<void | { error?: string }>;
    tone?: "primary" | "danger";
    icon?: "check" | "ban";
  };
  copyToActions?: CopyToAction[];
  /** What is made from it. */
  extraActions?: React.ReactNode;
  /** Menu entries that end it or bring it back, beside `onClose` and `onVoid`. */
  moreEndings?: React.ReactNode;
  /** The next step, the one blue button; nothing when nothing is left to do. */
  extraPrimaryActions?: React.ReactNode;
  /** Who can finish a draft, for somebody who can't. */
  hint?: React.ReactNode;
};

type Asked = TakeBack & { keep: string };

export function DocumentViewActions({
  documentNumber,
  editHref,
  pdfHref,
  xmlHref,
  onEmail: onEmailProp,
  onDuplicate,
  onVoid,
  onCameBack,
  onDelete,
  onClose,
  copyToActions,
  extraActions,
  moreEndings,
  extraPrimaryActions,
  hint,
}: DocumentViewActionsProps) {
  // The question stays as it was while its window fades out, also when the record it is about has just changed.
  const [asked, setAsked] = useState<Asked | null>(null);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const canEdit = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const canDelete = useActionPermission("delete");
  const canExport = useActionPermission("export");
  const hasMenuEntries = useHasMenuEntries();
  // No Email button (nor ?composeEmail=1 opening it) while the platform admin has emailing documents off for the account.
  const onEmail = useAccountFeature("email.send_documents") ? onEmailProp : undefined;

  const hasDesktopUpperItems = Boolean((xmlHref && canExport) || (onDuplicate && canCreate) || hasMenuEntries(extraActions));
  const hasDesktopLowerItems = Boolean(hasMenuEntries(moreEndings) || (onClose && canEdit) || (onVoid && canDelete) || ((onCameBack || onDelete) && canDelete));
  const hasAnyDesktopMoreItems = hasDesktopUpperItems || hasDesktopLowerItems;
  // On a phone the menu also holds Email and PDF.
  const hasMoreMenu = hasAnyDesktopMoreItems || (canExport && Boolean(onEmail || pdfHref));

  useOpenedBy(COMPOSE_EMAIL, canExport ? onEmail : undefined);

  const ask = (next: Asked) => {
    setError("");
    setAsked(next);
    setAsking(true);
  };

  /** Only makes a draft, so nothing is asked: its form opens. Busy until then, or a second click would make another. */
  async function duplicate() {
    if (!onDuplicate || pending) return;
    setPending(true);
    try {
      const result = await onDuplicate();
      if (result?.error) toast.error(result.error);
    } catch (err) {
      if (isRedirectError(err)) return;
      toast.error(actionErrorMessage(err, "Something went wrong. Try again."));
    }
    setPending(false);
  }

  async function handleConfirm() {
    setPending(true);
    setError("");
    let leaving = false;
    try {
      const res = await asked?.action?.();
      if (res?.error) {
        setError(res.error);
        return;
      }
      setAsking(false);
    } catch (err) {
      leaving = isRedirectError(err);
      if (!leaving) setError(actionErrorMessage(err, "Something went wrong. Try again."));
    } finally {
      if (!leaving) setPending(false);
    }
  }

  return (
    <>
      <div className={hint ? "grid min-w-64 gap-2" : "contents"}>
      <div className="flex flex-wrap gap-2 lg:justify-end">
        {editHref && (
          <Button press permission="edit" variant="secondary" asChild>
            <Link href={editHref}><FileEdit className="size-4" /> Edit</Link>
          </Button>
        )}

        {extraPrimaryActions}

        {copyToActions && copyToActions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" className="inline-flex items-center gap-1.5" aria-label="Copy to other document">
                <Copy className="size-4" />
                <span>Copy to</span>
                <ChevronDown className="size-3.5 opacity-70" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {copyToActions.map((actionItem, idx) => {
                const Icon = actionItem.icon;
                if (actionItem.href) {
                  return (
                    <DropdownMenuItem key={idx} asChild disabled={actionItem.disabled}>
                      <Link href={actionItem.href} className="flex items-center gap-2">
                        {Icon && <Icon className="size-4 text-muted-foreground" />}
                        <span>{actionItem.label}</span>
                      </Link>
                    </DropdownMenuItem>
                  );
                }
                if (actionItem.action) {
                  return (
                    <DropdownMenuItem
                      key={idx}
                      disabled={actionItem.disabled || pending}
                      onSelect={async () => {
                        setPending(true);
                        setError("");
                        try {
                          const res = await actionItem.action!();
                          if (res && typeof res === "object" && "error" in res && res.error) {
                            setError(res.error);
                            toast.error(res.error);
                          }
                        } catch (err) {
                          if (isRedirectError(err)) return;
                          const msg = actionErrorMessage(err, "Something went wrong. Try again.");
                          setError(msg);
                          toast.error(msg);
                        } finally {
                          setPending(false);
                        }
                      }}
                      className="flex items-center gap-2"
                    >
                      {Icon && <Icon className="size-4 text-muted-foreground" />}
                      <span>{actionItem.label}</span>
                    </DropdownMenuItem>
                  );
                }
                return null;
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {onEmail && (
          <Button press permission="export" variant="secondary" className="hidden md:inline-flex" onClick={onEmail}>
            <Mail className="size-4" /> Email
          </Button>
        )}

        {pdfHref && (
          <Button permission="export" asChild variant="secondary" className="hidden md:inline-flex">
            <a href={pdfHref} target="_blank" rel="noreferrer"><Download className="size-4" /> PDF</a>
          </Button>
        )}

        {hasMoreMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="secondary"
                aria-label="More actions"
                className={!hasAnyDesktopMoreItems ? "md:hidden" : undefined}
              >
                More <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-52">
              {onEmail && (
                <DropdownMenuItem permission="export" className="md:hidden" onSelect={(e) => { e.preventDefault(); onEmail(); }}>
                  <Mail className="size-4" /> Email
                </DropdownMenuItem>
              )}
              {xmlHref && (
                <DropdownMenuItem permission="export" asChild>
                  <Link href={xmlHref}><FileText className="size-4" /> View XML</Link>
                </DropdownMenuItem>
              )}

              {pdfHref && (
                <DropdownMenuItem permission="export" asChild className="md:hidden">
                  <a href={pdfHref} target="_blank" rel="noreferrer">
                    <Download className="size-4" /> Download PDF
                  </a>
                </DropdownMenuItem>
              )}

              {extraActions}

              {onDuplicate && (
                <DropdownMenuItem permission="create" disabled={pending} onSelect={() => void duplicate()}>
                  <Copy className="size-4" /> Duplicate
                </DropdownMenuItem>
              )}

              {hasDesktopLowerItems && (
                <DropdownMenuSeparator className={!hasDesktopUpperItems ? "md:hidden" : undefined} />
              )}

              {onClose && (
                <DropdownMenuItem permission="edit" onSelect={() => ask({ ...onClose, keep: "Cancel" })}>
                  {onClose.icon === "check" ? <CheckCircle2 className="size-4" /> : <Ban className="size-4" />} {onClose.label}
                </DropdownMenuItem>
              )}

              {moreEndings}

              {onVoid && (
                <DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={() => ask({ ...onVoid, keep: onVoid.action ? keepWord(onVoid.label) : "Close" })}>
                  <Ban className="size-4" /> {onVoid.label}
                </DropdownMenuItem>
              )}

              {onCameBack && (
                <DropdownMenuItem permission="delete" onSelect={() => ask({ ...onCameBack, keep: "Cancel" })}>
                  <Undo2 className="size-4 text-muted-foreground" /> {onCameBack.label}
                </DropdownMenuItem>
              )}
              {onDelete && (
                <DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={() => ask({ ...onDelete, keep: onDelete.action ? keepWord(onDelete.label) : "Close" })}>
                  <Trash2 className="size-4" /> {onDelete.label}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {/* As wide as the buttons: its own length would take the room of the document's name. */}
      {hint && <p className="w-0 min-w-full text-[13px] text-muted-foreground lg:text-right">{hint}</p>}
      </div>

      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && !pending) setAsking(false);
        }}
        title={asked && (asked.held ? `${documentNumber} can't be cancelled now` : asked.title ?? `${asked.label}${askedNumber(documentNumber)}${asked.action ? "?" : ""}`)}
        description={asked && (asked.held ?? (asked.content ? undefined : <LinkedText text={asked.description} links={asked.links} />))}
        confirmLabel={asked?.action ? asked.confirmLabel ?? asked.label : null}
        cancelLabel={asked?.held ? undefined : asked?.keep}
        tone={asked && (asked.held || !asked.action) ? "warning" : asked?.tone ?? "danger"}
        pending={pending}
        error={error}
        onConfirm={asked?.held ? undefined : handleConfirm}
      >
        {asking && !asked?.held && asked?.content}
      </ConfirmDialog>
    </>
  );
}
