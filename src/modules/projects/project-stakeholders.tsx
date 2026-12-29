"use client";

import Link from "@/components/ui/link";
import { useState } from "react";
import { MoreHorizontal, Trash2, UserPlus } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent, DialogDescription, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { RevealField } from "@/components/ui/reveal-field";
import { Select } from "@/components/ui/select";
import { formatMoney } from "@/core/format";
import { FormError } from "@/components/form-error";
import { addProjectCustomerAction, removeProjectCustomerAction } from "./actions";
import { ProjectCustomerRoleBadge } from "./project-status";
import { useActionPermission } from "@/components/permissions-provider";
import type { ProjectCustomerSummary } from "./project-service";
import type { ProjectCustomerRole } from "./project-input";
import { saveAnswer } from "@/lib/action-result";

const PROJECT_ROLE_OPTIONS = [
  { value: "co_client", label: "Co-client" },
  { value: "joint_venture", label: "Joint venture partner" },
  { value: "tenant", label: "Tenant / fit-out" },
  { value: "bill_to", label: "Bill-to party" },
  { value: "sponsor", label: "Project sponsor" },
  { value: "consultant", label: "Consultant / rep" },
  { value: "primary_client", label: "Primary client" },
];

export function ProjectStakeholders({
  businessId,
  projectId,
  currency,
  customers,
  allCustomers,
  showAmounts,
}: {
  businessId: string;
  projectId: string;
  currency: string;
  customers: ProjectCustomerSummary[];
  allCustomers: Array<{ id: string; name: string }>;
  /** Invoiced / Collected / Outstanding need sales access. */
  showAmounts: boolean;
}) {
  const [openAdd, setOpenAdd] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const canDeleteProject = useActionPermission("delete", "projects");

  const [selectedCustomerId, setSelectedCustomerId] = useState("");
  const [selectedRole, setSelectedRole] = useState<ProjectCustomerRole>("co_client");
  const [billingPercentage, setBillingPercentage] = useState("");
  const [notes, setNotes] = useState("");
  const [showShare, setShowShare] = useState(false);
  const [showNotes, setShowNotes] = useState(false);

  // Customer removal confirmation state
  const [removingCustomer, setRemovingCustomer] = useState<ProjectCustomerSummary | null>(null);

  const availableCustomers = allCustomers.filter(
    (c) => !customers.some((existing) => existing.customerId === c.id),
  );

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCustomerId) {
      setError("Please select a customer.");
      return;
    }
    setPending(true);
    setError("");
    const result = await saveAnswer(addProjectCustomerAction(businessId, projectId, {
      customerId: selectedCustomerId,
      role: selectedRole,
      billingPercentage: billingPercentage || undefined,
      notes: notes || undefined,
      isPrimary: selectedRole === "primary_client",
    }));
    setPending(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    toast.success("Client added to project");
    setOpenAdd(false);
    setSelectedCustomerId("");
    setSelectedRole("co_client");
    setBillingPercentage("");
    setNotes("");
    setShowShare(false);
    setShowNotes(false);
  }

  async function handleRemove() {
    if (!removingCustomer) return;
    setPending(true);
    setError("");
    const result = await saveAnswer(removeProjectCustomerAction(businessId, projectId, removingCustomer.customerId));
    setPending(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    toast.success("Client removed from project");
    setRemovingCustomer(null);
  }

  return (
    <div className="data-panel">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 className="text-sm font-semibold">Clients & stakeholders</h2>
        <Button permission="edit" size="sm" variant="secondary" onClick={() => { setError(""); setOpenAdd(true); }}>
          <UserPlus className="size-4" /> Add client / stakeholder
        </Button>
      </div>

      {customers.length ? (
        <div className="overflow-x-auto">
          <table className="data-table min-w-table-lg">
            <thead>
              <tr>
                <th>Client / stakeholder</th>
                <th>Project role</th>
                <th className="text-right!">Share %</th>
                {showAmounts && <th className="text-right!">Invoiced</th>}
                {showAmounts && <th className="text-right!">Collected</th>}
                {showAmounts && <th className="text-right!">Outstanding</th>}
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {customers.map((c) => {
                return (
                  <tr key={c.id}>
                    <td>
                      <div className="flex items-center gap-2">
                        <div>
                          <Link
                            href={`/b/${businessId}/customers/${c.customerId}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {c.customerName}
                          </Link>
                          {c.notes && (
                            <p className="text-xs text-muted-foreground line-clamp-1">{c.notes}</p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <ProjectCustomerRoleBadge role={c.role} />
                    </td>
                    <td className="money text-right">
                      {c.billingPercentage !== null ? `${c.billingPercentage}%` : "—"}
                    </td>
                    {showAmounts && <td className="money text-right">{formatMoney(c.invoicedMinor, currency)}</td>}
                    {showAmounts && <td className="money text-right text-success">{formatMoney(c.collectedMinor, currency)}</td>}
                    {showAmounts && (
                      <td className="money text-right font-medium">
                        {formatMoney(c.outstandingMinor, currency)}
                      </td>
                    )}
                    <td className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        {!c.isPrimary && canDeleteProject && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${c.customerName}`}>
                                <MoreHorizontal className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                permission="delete"
                                className="text-danger"
                                onSelect={() => {
                                  setError("");
                                  setRemovingCustomer(c);
                                }}
                              >
                                <Trash2 className="size-4 mr-2" /> Remove from project
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="py-8 text-center text-sm text-muted-foreground">
          No clients or stakeholders assigned to this project yet.
        </div>
      )}

      {/* Add Client Dialog */}
      <DialogRoot open={openAdd} onOpenChange={setOpenAdd}>
        <DialogContent className="max-w-md">
          <DialogTitle>Add client / stakeholder</DialogTitle>
          {error && <FormError message={error} />}
          <form onSubmit={handleAdd} className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="customerSelect" required>Customer</Label>
              <Select searchable
                id="customerSelect"
                ariaLabel="Customer"
                value={selectedCustomerId}
                onValueChange={setSelectedCustomerId}
                options={[{ value: "", label: "Select a customer…" }, ...availableCustomers.map((c) => ({ value: c.id, label: c.name }))]}
              />
              {availableCustomers.length === 0 && (
                <p className="text-xs text-muted-foreground">All existing customers are already attached to this project.</p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="roleSelect">Project role</Label>
              <Select
                id="roleSelect"
                ariaLabel="Project role"
                value={selectedRole}
                onValueChange={(value) => setSelectedRole(value as ProjectCustomerRole)}
                options={PROJECT_ROLE_OPTIONS}
              />
            </div>

            <RevealField
              label="Share %"
              checked={showShare}
              onCheckedChange={(next) => {
                setShowShare(next);
                if (!next) setBillingPercentage("");
              }}
              contentClassName={FIELD_WIDTH.xs}
            >
              <Input
                id="splitPercent"
                aria-label="Share %"
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={billingPercentage}
                onChange={(e) => setBillingPercentage(e.target.value)}
              />
            </RevealField>

            <RevealField
              label="Notes"
              checked={showNotes}
              onCheckedChange={(next) => {
                setShowNotes(next);
                if (!next) setNotes("");
              }}
              contentClassName={FIELD_WIDTH.lg}
            >
              <Input
                id="stakeholderNotes"
                aria-label="Notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </RevealField>

            <div className="mt-5 flex justify-end gap-2">
              <DialogClose asChild>
                <Button press type="button" variant="secondary" disabled={pending}>
                  Cancel
                </Button>
              </DialogClose>
              <Button permission="edit" type="submit" loading={pending} disabled={!selectedCustomerId}>
                Add client
              </Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>

      {/* Remove Confirmation Dialog */}
      <DialogRoot open={Boolean(removingCustomer)} onOpenChange={(open) => !open && setRemovingCustomer(null)}>
        <DialogContent>
          <DialogTitle>Remove client from project?</DialogTitle>
          <DialogDescription>
            Are you sure you want to remove <strong>{removingCustomer?.customerName}</strong> from this project? Clients with existing billed invoices or linked orders cannot be removed.
          </DialogDescription>
          {error && <FormError message={error} />}
          <div className="mt-5 flex justify-end gap-2">
            <DialogClose asChild>
              <Button press variant="secondary" disabled={pending}>
                Cancel
              </Button>
            </DialogClose>
            <Button permission="delete" variant="danger" loading={pending} onClick={handleRemove}>
              Remove client
            </Button>
          </div>
        </DialogContent>
      </DialogRoot>
    </div>
  );
}
