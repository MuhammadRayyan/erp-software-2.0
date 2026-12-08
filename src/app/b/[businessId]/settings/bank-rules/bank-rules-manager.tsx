"use client";

import { useMemo, useState, useTransition } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import {
  CircleCheck,
  CircleSlash,
  Edit2,
  Filter,
  MoreHorizontal,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useActionPermission } from "@/components/permissions-provider";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DialogRoot,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/empty-state";
import { SearchInput } from "@/components/list-toolbar";
import { StatusBadge } from "@/components/status-badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { BankRule, BankRuleDirection, BankRuleMatchField, BankRuleMatchType } from "@/modules/banking/bank-rule-service";
import {
  deleteBankRuleAction,
  saveBankRuleAction,
  toggleBankRuleActiveAction,
} from "@/modules/banking/actions";
import { Callout } from "@/components/ui/callout";

type AccountOption = { id: string; name: string; type: string };
type TaxCodeOption = { id: string; name: string; rateBasisPoints: number };
type BankAccountOption = { id: string; name: string; currency_code: string };

const DIRECTION_OPTIONS = [
  { value: "money_out", label: "Money Out (Payment)" },
  { value: "money_in", label: "Money In (Receipt)" },
  { value: "both", label: "Both (Any)" },
];
const MATCH_FIELD_OPTIONS = [
  { value: "description", label: "Description" },
  { value: "reference", label: "Reference" },
  { value: "any", label: "Description or Reference" },
];
const MATCH_TYPE_OPTIONS = [
  { value: "contains", label: "Contains (substring)" },
  { value: "exact", label: "Exact Match" },
  { value: "starts_with", label: "Starts With" },
];

export function BankRulesManager({
  businessId,
  rules,
  accounts,
  taxCodes,
  bankAccounts,
}: {
  businessId: string;
  rules: BankRule[];
  accounts: AccountOption[];
  taxCodes: TaxCodeOption[];
  bankAccounts: BankAccountOption[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const canEdit = useActionPermission("edit");

  const [search, setSearch] = useState("");
  const [modalOpen, setModalOpen] = useState(canEdit && searchParams.get("create") === "1");
  const [editingRule, setEditingRule] = useState<BankRule | null>(null);

  // Form states
  const [name, setName] = useState("");
  const [direction, setDirection] = useState<BankRuleDirection>(
    (searchParams.get("direction") as BankRuleDirection) || "money_out",
  );
  const [matchField, setMatchField] = useState<BankRuleMatchField>("description");
  const [matchType, setMatchType] = useState<BankRuleMatchType>("contains");
  const [matchText, setMatchText] = useState(
    searchParams.get("matchText") || searchParams.get("description") || "",
  );
  const [bankAccountId, setBankAccountId] = useState(
    searchParams.get("bankAccountId") || "all",
  );
  const [targetAccountId, setTargetAccountId] = useState(accounts[0]?.id || "");
  const [targetTaxCodeId, setTargetTaxCodeId] = useState("none");
  const [autoDescription, setAutoDescription] = useState("");
  const [isActive, setIsActive] = useState(true);

  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const { ask, dialog: confirmDialog } = useConfirmDialog();

  function openCreateModal() {
    setEditingRule(null);
    setName("");
    setDirection("money_out");
    setMatchField("description");
    setMatchType("contains");
    setMatchText("");
    setBankAccountId("all");
    setTargetAccountId(accounts[0]?.id || "");
    setTargetTaxCodeId("none");
    setAutoDescription("");
    setIsActive(true);
    setError("");
    setModalOpen(true);
  }

  function openEditModal(rule: BankRule) {
    setEditingRule(rule);
    setName(rule.name);
    setDirection(rule.direction);
    setMatchField(rule.match_field);
    setMatchType(rule.match_type);
    setMatchText(rule.match_text);
    setBankAccountId(rule.bank_account_id || "all");
    setTargetAccountId(rule.target_account_id);
    setTargetTaxCodeId(rule.target_tax_code_id || "none");
    setAutoDescription(rule.auto_description || "");
    setIsActive(Boolean(rule.is_active));
    setError("");
    setModalOpen(true);
  }

  function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("Please enter a rule name.");
      return;
    }
    if (!matchText.trim()) {
      setError("Please enter the text pattern to match.");
      return;
    }
    if (!targetAccountId) {
      setError("Please choose a target GL account.");
      return;
    }

    setError("");
    startTransition(async () => {
      const res = await saveBankRuleAction(businessId, editingRule ? editingRule.id : null, {
        name: name.trim(),
        direction,
        matchField,
        matchType,
        matchText: matchText.trim(),
        bankAccountId: bankAccountId === "all" ? null : bankAccountId,
        targetAccountId,
        targetTaxCodeId: targetTaxCodeId === "none" ? null : targetTaxCodeId,
        autoDescription: autoDescription.trim() || null,
        isActive,
      });

      if (res.error) {
        setError(res.error);
      } else {
        setModalOpen(false);
        router.refresh();
      }
    });
  }

  function handleDelete(ruleId: string) {
    ask({
      title: "Delete bank rule?",
      description: "Are you sure you want to delete this bank rule? Existing categorized transactions will remain unchanged.",
      confirmLabel: "Delete rule",
      tone: "danger",
      onConfirm: async () => {
        const res = await deleteBankRuleAction(businessId, ruleId);
        if (res.error) {
          throw new Error(res.error);
        }
        toast.success("Bank rule deleted.");
        router.refresh();
      },
    });
  }

  function handleToggle(ruleId: string, current: number) {
    startTransition(async () => {
      const res = await toggleBankRuleActiveAction(businessId, ruleId, !current);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(current ? "Bank rule deactivated." : "Bank rule activated.");
        router.refresh();
      }
    });
  }

  const filteredRules = useMemo(() => {
    if (!search.trim()) return rules;
    const q = search.toLowerCase().trim();
    return rules.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.match_text.toLowerCase().includes(q) ||
        (r.target_account_name && r.target_account_name.toLowerCase().includes(q)) ||
        (r.bank_account_name && r.bank_account_name.toLowerCase().includes(q)),
    );
  }, [rules, search]);

  return (
    <div className="space-y-4">
      {/* Action Header & Filter */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search bank rules…" />

        <Button permission="edit" size="sm" onClick={openCreateModal} className="shrink-0 shadow-xs">
          <Plus className="size-4" /> New bank rule
        </Button>
      </div>

      {/* Rules Table / Cards */}
      {filteredRules.length === 0 ? (
        <EmptyState
          icon={<Wand2 className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title={search ? "No bank rules match your search" : "No bank rules yet"}
          description={
            search
              ? undefined
              : "Bank rules automatically categorize recurring bank statement transactions (utility bills, subscriptions, bank charges, revenue)."
          }
          action={
            search ? undefined : (
              <Button permission="edit" size="sm" onClick={openCreateModal}>
                <Plus className="size-4" /> New bank rule
              </Button>
            )
          }
        />
      ) : (
        <div className="data-panel overflow-hidden border border-border rounded-lg bg-surface-raised">
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl w-full text-left text-xs">
              <thead className="bg-surface border-b border-border text-muted-foreground uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">Rule Name</th>
                  <th className="py-2.5 px-3 font-semibold">Direction</th>
                  <th className="py-2.5 px-3 font-semibold">Match Criteria</th>
                  <th className="py-2.5 px-3 font-semibold">Target Account</th>
                  <th className="py-2.5 px-3 font-semibold">Tax Code</th>
                  <th className="py-2.5 px-3 font-semibold">Bank Scope</th>
                  <th className="py-2.5 px-3 font-semibold">Status</th>
                  <th className="py-2.5 px-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredRules.map((rule) => {
                  return (
                    <tr
                      key={rule.id}
                      className={`hover:bg-surface-muted/30 transition-colors ${
                        !rule.is_active ? "opacity-60 bg-surface-muted/10" : ""
                      }`}
                    >
                      <td className="py-2.5 px-3 font-semibold text-foreground">
                        <div className="flex items-center gap-1.5">
                          <Sparkles className="size-3.5 text-primary shrink-0" />
                          <span>{rule.name}</span>
                        </div>
                        {rule.auto_description && (
                          <p className="text-[10px] text-muted-foreground mt-0.5 line-clamp-1">
                            Sets desc: &ldquo;{rule.auto_description}&rdquo;
                          </p>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        <Badge
                          tone={
                            rule.direction === "money_in"
                              ? "success"
                              : rule.direction === "money_out"
                              ? "warning"
                              : "neutral"
                          }
                        >
                          {rule.direction === "money_in"
                            ? "Money In"
                            : rule.direction === "money_out"
                            ? "Money Out"
                            : "Both"}
                        </Badge>
                      </td>

                      <td className="py-2.5 px-3">
                        <span className="capitalize font-medium text-muted-foreground">
                          {rule.match_field}
                        </span>{" "}
                        <span className="text-[11px] text-muted-foreground/75">
                          {rule.match_type.replace("_", " ")}
                        </span>{" "}
                        <code className="rounded bg-surface-muted px-1.5 py-0.5 text-foreground font-mono text-[11px] border border-border/60">
                          &ldquo;{rule.match_text}&rdquo;
                        </code>
                      </td>

                      <td className="py-2.5 px-3 font-medium text-foreground">
                        {rule.target_account_name || "—"}
                      </td>

                      <td className="py-2.5 px-3 text-muted-foreground">
                        {rule.target_tax_code_name || "No VAT (0%)"}
                      </td>

                      <td className="py-2.5 px-3 text-muted-foreground">
                        {rule.bank_account_name ? (
                          <span className="font-medium text-foreground">
                            {rule.bank_account_name}
                          </span>
                        ) : (
                          <span className="italic text-muted-foreground/70">
                            All Accounts
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3">
                        <StatusBadge status={rule.is_active ? "active" : "inactive"} />
                      </td>

                      <td className="py-2.5 px-3 text-right">
                        {canEdit ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="size-7 text-muted-foreground hover:text-foreground"
                                aria-label={`Actions for ${rule.name}`}
                              >
                                <MoreHorizontal className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-44">
                              <DropdownMenuItem onSelect={() => openEditModal(rule)}>
                                <Edit2 className="size-4 text-muted-foreground" /> Edit
                              </DropdownMenuItem>
                              <DropdownMenuItem disabled={pending} onSelect={() => handleToggle(rule.id, rule.is_active)}>
                                {rule.is_active ? (
                                  <><CircleSlash className="size-4 text-muted-foreground" /> Deactivate</>
                                ) : (
                                  <><CircleCheck className="size-4 text-muted-foreground" /> Activate</>
                                )}
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => handleDelete(rule.id)}>
                                <Trash2 className="size-4" /> Delete
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create / Edit Rule Modal */}
      <DialogRoot open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent className="max-w-xl">
          <form onSubmit={handleSave}>
            <div>
              <DialogTitle className="flex items-center gap-2">
                <Wand2 className="size-5 text-primary" />
                {editingRule ? "Edit bank rule" : "New bank rule"}
              </DialogTitle>
              <DialogDescription>
                Define criteria to automatically categorize incoming or outgoing statement lines.
              </DialogDescription>
            </div>

            <div className="space-y-3.5 py-4 text-xs">
              {error && (
                <Callout tone="danger" role="alert" className="text-xs text-danger">
                  {error}
                </Callout>
              )}

              {/* Rule Name */}
              <div className="space-y-1">
                <Label htmlFor="rule-name" className="text-xs font-semibold" required>
                  Rule Name
                </Label>
                <Input
                  id="rule-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. DEWA Electricity Bill, Etisalat Internet, Bank Service Charge"
                  className="h-8.5 text-xs"
                  required
                />
              </div>

              {/* Direction & Bank Account Scope */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="rule-direction" className="text-xs font-semibold">
                    Direction
                  </Label>
                  <Select
                    id="rule-direction"
                    ariaLabel="Direction"
                    size="sm"
                    value={direction}
                    onValueChange={(value) => setDirection(value as BankRuleDirection)}
                    options={DIRECTION_OPTIONS}
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="rule-bank-account" className="text-xs font-semibold">
                    Bank Account Scope
                  </Label>
                  <Select searchable
                    id="rule-bank-account"
                    ariaLabel="Bank Account Scope"
                    size="sm"
                    value={bankAccountId}
                    onValueChange={setBankAccountId}
                    options={[{ value: "all", label: "All Bank Accounts" }, ...bankAccounts.map((ba) => ({ value: ba.id, label: `${ba.name} (${ba.currency_code})` }))]}
                  />
                </div>
              </div>

              {/* Match Criteria */}
              <div className="rounded-md border border-border/70 bg-surface-muted/30 p-3 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Filter className="size-3.5 text-primary" /> Matching Condition
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <Label htmlFor="rule-match-field" className="text-[11px] text-muted-foreground">Match In</Label>
                    <Select
                      id="rule-match-field"
                      ariaLabel="Match In"
                      size="sm"
                      value={matchField}
                      onValueChange={(value) => setMatchField(value as BankRuleMatchField)}
                      options={MATCH_FIELD_OPTIONS}
                    />
                  </div>

                  <div className="space-y-1">
                    <Label htmlFor="rule-match-type" className="text-[11px] text-muted-foreground">Condition</Label>
                    <Select
                      id="rule-match-type"
                      ariaLabel="Condition"
                      size="sm"
                      value={matchType}
                      onValueChange={(value) => setMatchType(value as BankRuleMatchType)}
                      options={MATCH_TYPE_OPTIONS}
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="rule-match-text" className="text-[11px] text-muted-foreground" required>
                    Pattern Text (case-insensitive)
                  </Label>
                  <Input
                    id="rule-match-text"
                    value={matchText}
                    onChange={(e) => setMatchText(e.target.value)}
                    placeholder="e.g. DEWA, ETISALAT, SALIK, SERVICE CHARGE, AWS"
                    className="h-8 text-xs bg-surface font-mono"
                    required
                  />
                </div>
              </div>

              {/* Categorization Mapping */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="rule-target-account" className="text-xs font-semibold" required>
                    Target GL Account
                  </Label>
                  <Select searchable
                    id="rule-target-account"
                    ariaLabel="Target GL Account"
                    size="sm"
                    value={targetAccountId}
                    onValueChange={setTargetAccountId}
                    options={accounts.map((acct) => ({ value: acct.id, label: `${acct.name} (${acct.type})` }))}
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="rule-target-tax" className="text-xs font-semibold">
                    Tax Code
                  </Label>
                  <Select searchable
                    id="rule-target-tax"
                    ariaLabel="Tax Code"
                    size="sm"
                    value={targetTaxCodeId}
                    onValueChange={setTargetTaxCodeId}
                    options={[{ value: "none", label: "No VAT (0%)" }, ...taxCodes.map((tc) => ({ value: tc.id, label: `${tc.name} (${tc.rateBasisPoints / 100}%)` }))]}
                  />
                </div>
              </div>

              {/* Auto Description */}
              <div className="space-y-1">
                <Label htmlFor="rule-auto-desc" className="text-xs font-semibold">
                  Auto-Generated Description (Optional)
                </Label>
                <Input
                  id="rule-auto-desc"
                  value={autoDescription}
                  onChange={(e) => setAutoDescription(e.target.value)}
                  placeholder="Leave blank to preserve original statement line description"
                  className="h-8.5 text-xs"
                />
              </div>

              {/* Active Toggle */}
              <div className="flex items-center gap-2 pt-1">
                <Checkbox
                  id="rule-active"
                  checked={isActive}
                  onCheckedChange={(checked) => setIsActive(checked === true)}
                />
                <Label htmlFor="rule-active" className="text-xs cursor-pointer font-medium">
                  Rule is active and will evaluate imported statement lines
                </Label>
              </div>
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <Button press
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setModalOpen(false)}
                disabled={pending}
              >
                Cancel
              </Button>
              <Button permission="edit" type="submit" size="sm" loading={pending}>
                {editingRule ? "Save changes" : "Create rule"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </DialogRoot>
      {confirmDialog}
    </div>
  );
}
