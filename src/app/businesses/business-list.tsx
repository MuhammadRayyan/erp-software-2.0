"use client";

import { useMemo, useRef, useState } from "react";
import Link from "@/components/ui/link";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Building2,
  Download,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { EmptyState } from "@/components/empty-state";
import { DragGrip } from "@/components/drag-grip";
import { moveItem } from "@/components/reorder-list-model";
import { SmoothOrder } from "@/components/smooth-order";
import { useChosenOrder, useDragReorder } from "@/components/use-drag-reorder";
import { Button } from "@/components/ui/button";
import { DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  archiveBusinessAction,
  deleteBusinessAction,
  moveBusinessAction,
  renameBusinessAction,
  unarchiveBusinessAction,
} from "./actions";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useUnsentEInvoiceWarning } from "./use-unsent-einvoices";

export type BusinessCard = {
  id: string;
  name: string;
  country: string;
  currency: string;
  role: string;
  isOwner: boolean;
};

export type ArchivedBusinessCard = {
  id: string;
  name: string;
  country: string;
  currency: string;
  archivedOn: string;
};

/** Yes / no before deleting a business (the platform admin can still restore it). */
function DeleteBusinessConfirm({
  business,
  open,
  onOpenChange,
}: {
  business: { id: string; name: string };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const unsentWarning = useUnsentEInvoiceWarning(business.id, open);

  async function confirmDelete() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const result = await deleteBusinessAction(business.id);
      if (result.error) return setError(result.error);
      onOpenChange(false);
      toast.success("Business deleted");
    } catch {
      setError("Could not delete the business. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setError("");
        onOpenChange(next);
      }}
      title={`Delete ${business.name}?`}
      description={
        <>
          Deleting the business will permanently delete it. Please back it up first if you may need it.
          {unsentWarning && <span className="mt-2 block text-warning">{unsentWarning}</span>}
        </>
      }
      confirmLabel="Yes, delete"
      cancelLabel="No"
      tone="danger"
      pending={pending}
      error={error}
      onConfirm={confirmDelete}
    />
  );
}

function BusinessMenu({ business, canMoveUp, canMoveDown, onMove }: { business: BusinessCard; canMoveUp: boolean; canMoveDown: boolean; onMove: (by: -1 | 1) => void }) {
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [name, setName] = useState(business.name);
  const [pendingAction, setPendingAction] = useState<"rename" | "archive" | null>(null);
  const admin = business.role === "administrator";
  const canMove = canMoveUp || canMoveDown;
  if (!admin && !canMove) return null;

  async function rename(e?: React.FormEvent) {
    e?.preventDefault();
    if (!name.trim() || pendingAction) return;
    setPendingAction("rename");
    try {
      const result = await renameBusinessAction(business.id, name.trim());
      if (result.error) return toast.error(result.error);
      setRenameOpen(false);
      toast.success("Business renamed");
    } catch {
      toast.error("Could not rename the business. Try again.");
    } finally {
      setPendingAction(null);
    }
  }

  async function archive() {
    if (pendingAction) return;
    setPendingAction("archive");
    try {
      const result = await archiveBusinessAction(business.id);
      if (result.error) return toast.error(result.error);
      setArchiveOpen(false);
      toast.success("Business archived");
    } catch {
      toast.error("Could not archive the business. Try again.");
    } finally {
      setPendingAction(null);
    }
  }


  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${business.name}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canMove && (
            <>
              <DropdownMenuItem disabled={!canMoveUp} onSelect={() => onMove(-1)}>
                <ArrowUp className="size-4" /> Move up
              </DropdownMenuItem>
              <DropdownMenuItem disabled={!canMoveDown} onSelect={() => onMove(1)}>
                <ArrowDown className="size-4" /> Move down
              </DropdownMenuItem>
            </>
          )}
          {canMove && admin && <DropdownMenuSeparator />}
          {admin && (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  setName(business.name);
                  setRenameOpen(true);
                }}
              >
                <Pencil className="size-4" /> Rename
              </DropdownMenuItem>
              <DropdownMenuItem asChild>
                <a href={`/api/businesses/${business.id}/backup`}>
                  <Download className="size-4" /> Backup
                </a>
              </DropdownMenuItem>
            </>
          )}
          {admin && business.isOwner && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setArchiveOpen(true)}>
                <Archive className="size-4" /> Archive
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-danger focus:text-danger"
                onSelect={() => setDeleteOpen(true)}
              >
                <Trash2 className="size-4" /> Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <DialogRoot
        open={renameOpen}
        onOpenChange={(open) => {
          if (!pendingAction) {
            if (open) setName(business.name);
            setRenameOpen(open);
          }
        }}
      >
        <DialogContent>
          <DialogTitle>Rename business</DialogTitle>
          <DialogDescription>
            This changes the display name only. Its isolated database identity stays the same.
          </DialogDescription>
          <form onSubmit={rename}>
            <div className="mt-5 space-y-1.5">
              <Label htmlFor={`rename-${business.id}`} required>Business name</Label>
              <Input
                id={`rename-${business.id}`}
                value={name}
                disabled={pendingAction === "rename"}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <Button press type="button" variant="ghost" disabled={pendingAction === "rename"} onClick={() => setRenameOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={pendingAction === "rename"} disabled={!name.trim()}>
                Save name
              </Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>

      <DialogRoot
        open={archiveOpen}
        onOpenChange={(open) => {
          if (!pendingAction) setArchiveOpen(open);
        }}
      >
        <DialogContent>
          <DialogTitle>Archive {business.name}?</DialogTitle>
          <DialogDescription>
            It&apos;s hidden for everyone and still counts toward your business limit. You can unarchive it from Archived.
          </DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="secondary" disabled={pendingAction === "archive"} onClick={() => setArchiveOpen(false)}>
              Cancel
            </Button>
            <Button onClick={archive} loading={pendingAction === "archive"}>
              <Archive className="size-4" /> Archive business
            </Button>
          </div>
        </DialogContent>
      </DialogRoot>

      <DeleteBusinessConfirm business={business} open={deleteOpen} onOpenChange={setDeleteOpen} />
    </>
  );
}

function ArchivedBusinessMenu({ business }: { business: ArchivedBusinessCard }) {
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pending, setPending] = useState(false);

  async function unarchive() {
    if (pending) return;
    setPending(true);
    try {
      const result = await unarchiveBusinessAction(business.id);
      if (result.error) return toast.error(result.error);
      toast.success(`${business.name} unarchived`);
    } catch {
      toast.error("Could not unarchive the business. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8" disabled={pending} aria-label={`Actions for ${business.name}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void unarchive()}>
            <ArchiveRestore className="size-4" /> Unarchive
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setDeleteOpen(true)}>
            <Trash2 className="size-4" /> Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DeleteBusinessConfirm business={business} open={deleteOpen} onOpenChange={setDeleteOpen} />
    </>
  );
}

function ArchivedBusinessList({ businesses }: { businesses: ArchivedBusinessCard[] }) {
  if (businesses.length === 0) {
    return <div className="rounded-lg border border-border bg-surface py-10 text-center text-sm text-muted-foreground">No archived businesses.</div>;
  }
  return (
    <div className="grid gap-2.5">
      {businesses.map((business) => (
        <article
          key={business.id}
          className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-4 py-3"
        >
          <div className="flex min-w-0 items-center gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-md border border-border/80 bg-surface text-muted-foreground">
              <Archive className="size-4" />
            </div>
            <div className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold tracking-tight text-foreground">{business.name}</span>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {business.country} · {business.currency} · Archived {business.archivedOn}
              </p>
            </div>
          </div>
          <ArchivedBusinessMenu business={business} />
        </article>
      ))}
    </div>
  );
}

export function BusinessList({
  businesses,
  archived = [],
  canCreate,
}: {
  businesses: BusinessCard[];
  archived?: ArchivedBusinessCard[];
  canCreate: boolean;
}) {
  // The Archived tab appears once the owner has archived something.
  if (archived.length === 0) return <ActiveBusinessList businesses={businesses} canCreate={canCreate} />;
  return (
    <Tabs defaultValue="active">
      <TabsList aria-label="Businesses" className="mb-4">
        <TabsTrigger value="active">Active</TabsTrigger>
        <TabsTrigger value="archived">Archived ({archived.length})</TabsTrigger>
      </TabsList>
      <TabsContent value="active">
        <ActiveBusinessList businesses={businesses} canCreate={canCreate} />
      </TabsContent>
      <TabsContent value="archived">
        <ArchivedBusinessList businesses={archived} />
      </TabsContent>
    </Tabs>
  );
}

function ActiveBusinessList({ businesses, canCreate }: { businesses: BusinessCard[]; canCreate: boolean }) {
  const [query, setQuery] = useState("");
  const cards = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const { order, choose } = useChosenOrder(businesses.map((business) => business.id));

  const filtered = useMemo(
    () => order.map((id) => businesses.find((business) => business.id === id)!).filter((business) => business.name.toLowerCase().includes(query.toLowerCase().trim())),
    [businesses, order, query],
  );

  async function move(next: string[], id: string) {
    choose(next);
    setMoving(true);
    const result = await moveBusinessAction(id, next.indexOf(id)).catch(() => ({ error: "Could not move the business. Try again." }));
    setMoving(false);
    if (result.error) {
      choose(null);
      toast.error(result.error);
    }
  }
  // A place in the whole list, so not while a search hides some of it.
  const canArrange = !query.trim() && businesses.length > 1;
  const { gripProps } = useDragReorder({ container: cards, disabled: !canArrange || moving, onReorder: (next, id) => void move(next, id) });

  return (
    <>
      <div className="relative mb-4 max-w-md">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search businesses…"
          aria-label="Search businesses"
          className="pl-9"
        />
      </div>

      {businesses.length === 0 ? (
        <EmptyState
          icon={<Building2 className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No businesses yet"
          description={canCreate ? "Create your first business to get started." : "Ask your account owner to give you access to a business."}
          action={
            canCreate ? (
              <Button asChild>
                <Link href="/businesses/new">New business</Link>
              </Button>
            ) : undefined
          }
        />
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-border bg-surface py-10 text-center">
          <p className="font-medium">No businesses match “{query}”</p>
          <Button variant="ghost" className="mt-2" onClick={() => setQuery("")}>
            Clear search
          </Button>
        </div>
      ) : (
        <div ref={cards} className="grid gap-2.5">
          <SmoothOrder container={cards} order={filtered.map((business) => business.id).join("|")}>
          {filtered.map((business) => {
            const place = order.indexOf(business.id);
            return (
            <article
              key={business.id}
              data-reorder-id={business.id}
              className="group relative flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-4 py-3 transition-colors hover:border-border-strong hover:bg-surface-muted/30"
            >
              <Link
                href={`/b/${business.id}`}
                className="absolute inset-0 z-[1] rounded-lg"
                tabIndex={-1}
                aria-label={`Open ${business.name}`}
              />

              <div className="flex items-center gap-3 min-w-0">
                {canArrange ? <DragGrip {...gripProps(business.id)} className="relative z-[2] -mr-1.5 -ml-2.5" /> : null}
                <div className="grid size-9 shrink-0 place-items-center rounded-md border border-border/80 bg-surface text-muted-foreground group-hover:text-primary group-hover:border-primary/40 transition-colors">
                  <Building2 className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-foreground text-sm tracking-tight group-hover:underline truncate block">
                    {business.name}
                  </span>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {business.country} · {business.currency}
                  </p>
                </div>
              </div>

              <div className="relative z-[2] flex items-center gap-1.5 shrink-0">
                <Button asChild variant="secondary" size="sm" className="h-8 gap-1.5 font-medium">
                  <Link href={`/b/${business.id}`}>
                    Open <ArrowRight className="size-3.5" />
                  </Link>
                </Button>
                <BusinessMenu
                  business={business}
                  canMoveUp={canArrange && !moving && place > 0}
                  canMoveDown={canArrange && !moving && place < businesses.length - 1}
                  onMove={(by) => void move(moveItem(order, business.id, place + by), business.id)}
                />
              </div>
            </article>
            );
          })}
          </SmoothOrder>
        </div>
      )}
    </>
  );
}
