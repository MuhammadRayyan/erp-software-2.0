"use client";

import { useMemo, useState } from "react";
import Link from "@/components/ui/link";
import {
  Archive,
  ArrowRight,
  Building2,
  Download,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { EmptyState } from "@/components/empty-state";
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
import {
  archiveBusinessAction,
  deleteBusinessAction,
  renameBusinessAction,
} from "./actions";

export type BusinessCard = {
  id: string;
  name: string;
  country: string;
  currency: string;
  lastOpened: string;
  role: string;
  isOwner: boolean;
};

function BusinessMenu({ business }: { business: BusinessCard }) {
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [name, setName] = useState(business.name);
  const [pendingAction, setPendingAction] = useState<"rename" | "archive" | "delete" | null>(null);
  const admin = business.role === "administrator";
  if (!admin) return null;

  async function rename(e?: React.FormEvent) {
    e?.preventDefault();
    if (!name.trim() || pendingAction) return;
    setPendingAction("rename");
    try {
      const result = await renameBusinessAction(business.id, name.trim());
      if (result.error) return toast.error(result.error);
      setRenameOpen(false);
      toast.success("Business renamed.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not rename business.");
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
      toast.success("Business archived.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not archive business.");
    } finally {
      setPendingAction(null);
    }
  }

  async function remove() {
    if (pendingAction) return;
    setPendingAction("delete");
    try {
      const result = await deleteBusinessAction(business.id);
      if (result.error) return toast.error(result.error);
      setDeleteOpen(false);
      toast.success("Business and its local files were deleted.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete business.");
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
          {business.isOwner && (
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
            Archiving hides the business for everyone. Its data is kept, and the platform administrator can restore it.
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

      <DialogRoot
        open={deleteOpen}
        onOpenChange={(open) => {
          if (!pendingAction) setDeleteOpen(open);
        }}
      >
        <DialogContent>
          <DialogTitle>Delete {business.name}?</DialogTitle>
          <DialogDescription>
            This permanently removes the business database and attachments from local storage. Export a backup first if
            you may need it again.
          </DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="secondary" disabled={pendingAction === "delete"} onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={remove} loading={pendingAction === "delete"}>
              Delete business
            </Button>
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

export function BusinessList({ businesses, canCreate }: { businesses: BusinessCard[]; canCreate: boolean }) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(
    () => businesses.filter((business) => business.name.toLowerCase().includes(query.toLowerCase().trim())),
    [businesses, query],
  );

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
        <div className="grid gap-2.5">
          {filtered.map((business) => (
            <article
              key={business.id}
              className="group relative flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised px-4 py-3 transition-colors hover:border-border-strong hover:bg-surface-muted/30"
            >
              <Link
                href={`/b/${business.id}`}
                className="absolute inset-0 z-[1] rounded-lg"
                tabIndex={-1}
                aria-label={`Open ${business.name}`}
              />

              <div className="flex items-center gap-3 min-w-0">
                <div className="grid size-9 shrink-0 place-items-center rounded-md border border-border/80 bg-surface text-muted-foreground group-hover:text-primary group-hover:border-primary/40 transition-colors">
                  <Building2 className="size-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <span className="font-semibold text-foreground text-sm tracking-tight group-hover:underline truncate block">
                    {business.name}
                  </span>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {business.country} · {business.currency} · {business.lastOpened}
                  </p>
                </div>
              </div>

              <div className="relative z-[2] flex items-center gap-1.5 shrink-0">
                <Button asChild variant="secondary" size="sm" className="h-8 gap-1.5 font-medium">
                  <Link href={`/b/${business.id}`}>
                    Open <ArrowRight className="size-3.5" />
                  </Link>
                </Button>
                <BusinessMenu business={business} />
              </div>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
