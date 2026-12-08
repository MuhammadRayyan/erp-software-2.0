"use client";

import { useState } from "react";
import { CircleCheck, CircleSlash, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useActionPermission } from "@/components/permissions-provider";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/status-badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FormError } from "@/components/form-error";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import type { UnitOfMeasure } from "../uom-service";
import { createUnitOfMeasureAction, deleteUnitOfMeasureAction, setDefaultUnitAction, setUnitUneceCodeAction, toggleUnitOfMeasureAction } from "../actions";
import { Combobox } from "@/components/ui/combobox";
import { UNECE_UNITS } from "@/modules/einvoicing/domain/codelists/generated/units";

const UNECE_OPTIONS = UNECE_UNITS.map((unit) => ({ value: unit.code, label: `${unit.code} — ${unit.name}`, keywords: [unit.name] }));

export function UomManager({
  businessId,
  units,
}: {
  businessId: string;
  units: UnitOfMeasure[];
}) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const canDelete = useActionPermission("delete");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [uneceCode, setUneceCode] = useState("");
  const [pending, setPending] = useState(false);
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [error, setError] = useState("");

  async function handleAdd() {
    if (!code.trim() || !name.trim() || !uneceCode) {
      setError("Provide the unit code (e.g. 'box'), name (e.g. 'Boxes') and its UN/ECE code.");
      return;
    }
    setPending(true);
    setError("");
    const res = await createUnitOfMeasureAction(businessId, code, name, uneceCode);
    setPending(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setCode("");
    setName("");
    setUneceCode("");
    toast.success("Unit of measure added.");
    router.refresh();
  }

  function handleDelete(id: string, name: string) {
    ask({
      title: "Delete unit?",
      description: `${name} will be deleted. A unit already used by items or documents can only be deactivated.`,
      confirmLabel: "Delete unit",
      tone: "danger",
      onConfirm: async () => {
        setPending(true);
        const res = await deleteUnitOfMeasureAction(businessId, id);
        setPending(false);
        if (res.error) throw new Error(res.error);
        toast.success("Unit of measure removed.");
        router.refresh();
      },
    });
  }

  async function handleUneceChange(id: string, value: string) {
    if (!value) return;
    const res = await setUnitUneceCodeAction(businessId, id, value);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success("E-invoice unit code saved.");
    router.refresh();
  }

  async function handleMakeDefault(id: string) {
    const res = await setDefaultUnitAction(businessId, id);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success("Default unit changed.");
    router.refresh();
  }

  async function handleToggle(id: string, current: boolean) {
    const res = await toggleUnitOfMeasureAction(businessId, id, !current);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(!current ? "Unit activated." : "Unit deactivated.");
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div className="data-panel p-6">
        <h2 className="text-sm font-semibold">Add Custom Unit of Measure</h2>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="w-32 space-y-1.5">
            <Label htmlFor="uom-code" required>Code</Label>
            <Input
              id="uom-code"
              placeholder="e.g. box"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              disabled={!canEdit || pending}
              className="h-9"
            />
          </div>
          <div className="w-56 space-y-1.5">
            <Label htmlFor="uom-name" required>Full Name</Label>
            <Input
              id="uom-name"
              placeholder="e.g. Boxes"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={!canEdit || pending}
              className="h-9"
            />
          </div>
          <div className="w-72 space-y-1.5">
            <Label htmlFor="uom-unece" required>E-invoice code (UN/ECE)</Label>
            <Combobox
              id="uom-unece"
              value={uneceCode}
              onValueChange={setUneceCode}
              options={UNECE_OPTIONS}
              placeholder="Search e.g. box, piece, hour…"
              searchPlaceholder="Search UN/ECE units…"
              disabled={!canEdit || pending}
            />
          </div>
          <Button permission="edit" onClick={handleAdd} disabled={pending || !code.trim() || !name.trim() || !uneceCode}>
            <Plus className="size-4" /> Add unit
          </Button>
        </div>

        {error && <div className="mt-3"><FormError message={error} /></div>}
      </div>

      <div className="data-panel">
        <div className="border-b border-border bg-surface px-4 py-2.5 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Available Units of Measure</h2>
          <span className="text-xs text-muted-foreground">{units.length} units configured</span>
        </div>
        <div className="overflow-x-auto">
          <table className="data-table min-w-table-sm">
            <thead>
              <tr>
                <th className="w-24">Code</th>
                <th>Unit Name</th>
                <th className="w-72">E-invoice code</th>
                <th className="w-28">Default</th>
                <th className="w-28">Status</th>
                <th className="w-24 text-right!"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {units.map((u) => (
                <tr key={u.id}>
                  <td>
                    <Badge tone="neutral" className="font-mono text-xs font-semibold">
                      {u.code}
                    </Badge>
                  </td>
                  <td className="font-medium">{u.name}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <Combobox
                        size="sm"
                        ariaLabel={`UN/ECE code for ${u.name}`}
                        value={u.uneceCode ?? ""}
                        onValueChange={(value) => handleUneceChange(u.id, value)}
                        options={UNECE_OPTIONS}
                        placeholder="Choose code"
                        searchPlaceholder="Search UN/ECE units…"
                        disabled={!canEdit || pending}
                      />
                      {!u.uneceCode && <Badge tone="warning">Needs code</Badge>}
                    </div>
                  </td>
                  <td>
                    {u.isDefault ? (
                      <Badge tone="info">Default</Badge>
                    ) : (
                      <Button permission="edit" variant="ghost" size="sm" onClick={() => handleMakeDefault(u.id)} disabled={!u.isActive || pending}>
                        Make default
                      </Button>
                    )}
                  </td>
                  <td>
                    <StatusBadge status={u.isActive ? "active" : "inactive"} />
                  </td>
                  <td className="text-right">
                    {canEdit || canDelete ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-7 text-muted-foreground hover:text-foreground"
                            aria-label={`Actions for ${u.name}`}
                          >
                            <MoreHorizontal className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-44">
                          <DropdownMenuItem permission="edit" disabled={pending} onSelect={() => handleToggle(u.id, u.isActive)}>
                            {u.isActive ? (
                              <><CircleSlash className="size-4 text-muted-foreground" /> Deactivate</>
                            ) : (
                              <><CircleCheck className="size-4 text-muted-foreground" /> Activate</>
                            )}
                          </DropdownMenuItem>
                          {canEdit && canDelete ? <DropdownMenuSeparator /> : null}
                          <DropdownMenuItem
                            permission="delete"
                            className="text-danger focus:text-danger"
                            disabled={pending}
                            onSelect={() => handleDelete(u.id, u.name)}
                          >
                            <Trash2 className="size-4" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {confirmDialog}
    </div>
  );
}
