"use client";

import { useState, useTransition } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { CircleCheck, CircleSlash, Filter, Plus, Sparkles, Wand2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useActionPermission } from "@/components/permissions-provider";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogRoot, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { InfoTip } from "@/components/ui/info-tip";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ListRowActions } from "@/components/list-row-actions";
import { EmptyState } from "@/components/empty-state";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { StatusBadge } from "@/components/status-badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { BankRule, BankRuleDirection, BankRuleMatchField, BankRuleMatchType } from "@/modules/banking/bank-rule-service";
import { deleteBankRuleAction, saveBankRuleAction, toggleBankRuleActiveAction } from "@/modules/banking/actions";
import { Callout } from "@/components/ui/callout";
import { useSavedHere, useWayBack } from "@/hooks/use-way-back";
import { saveAnswer } from "@/lib/action-result";
import { recordNotice } from "@/lib/saved-notice";
import { isSelfAssessedVatCategory, taxCodeUsableFor } from "@/modules/tax/uae-vat-config";

type AccountOption = { id: string; name: string; type: string };
type TaxCodeOption = { id: string; name: string; rateBasisPoints: number; direction: string; vatCategory: string | null };
type BankAccountOption = { id: string; name: string; currency_code: string };

const DIRECTION_OPTIONS = [
  { value: "money_out", label: "Money out" },
  { value: "money_in", label: "Money in" },
  { value: "both", label: "Both" },
];
const MATCH_FIELD_OPTIONS = [
  { value: "description", label: "Description" },
  { value: "reference", label: "Reference" },
  { value: "any", label: "Description or reference" },
];
const MATCH_TYPE_OPTIONS = [
  { value: "contains", label: "Contains" },
  { value: "exact", label: "Exact match" },
  { value: "starts_with", label: "Starts with" },
];

const directionLabel = (rule: BankRule) => DIRECTION_OPTIONS.find((option) => option.value === rule.direction)?.label ?? rule.direction;
const matchLabel = (rule: BankRule) =>
  `${MATCH_FIELD_OPTIONS.find((option) => option.value === rule.match_field)?.label ?? rule.match_field} ${(MATCH_TYPE_OPTIONS.find((option) => option.value === rule.match_type)?.label ?? rule.match_type).toLowerCase()}`;
const ruleSearchText = (rule: BankRule) => [rule.name, rule.match_text, rule.target_account_name, rule.bank_account_name].filter(Boolean).join(" ");
const RULE_FILTERS: SimpleListFilter<BankRule>[] = [
  { key: "direction", label: "Type", all: "Money in and out", options: DIRECTION_OPTIONS, matches: (rule, value) => rule.direction === value },
  { key: "status", label: "Status", all: "All statuses", options: [{ value: "active", label: "Active" }, { value: "inactive", label: "Inactive" }], matches: (rule, value) => Boolean(rule.is_active) === (value === "active") },
];
const RULE_CSV = [
  { header: "Rule name", accessorKey: "name" },
  { header: "Type", accessorFn: directionLabel },
  { header: "Match", accessorFn: (rule: BankRule) => `${matchLabel(rule)} "${rule.match_text}"` },
  { header: "Account", accessorFn: (rule: BankRule) => rule.target_account_name ?? "" },
  { header: "Tax code", accessorFn: (rule: BankRule) => rule.target_tax_code_name ?? "" },
  { header: "Bank account", accessorFn: (rule: BankRule) => rule.bank_account_name ?? "" },
  { header: "Status", accessorFn: (rule: BankRule) => (rule.is_active ? "Active" : "Inactive") },
];

const accountOption = (account: AccountOption) => ({ value: account.id, label: `${account.name} (${account.type})` });

/** A rule records money in or out of the bank: self-assessed VAT belongs on a purchase invoice. */
function usableByRule(code: TaxCodeOption, direction: BankRuleDirection) {
  // "No VAT (0%)" at the top of the list is this code already.
  if (code.id === "tax-no-vat" || !code.vatCategory || isSelfAssessedVatCategory(code.vatCategory)) return false;
  return (direction === "money_out" || taxCodeUsableFor(code, "sales")) && (direction === "money_in" || taxCodeUsableFor(code, "purchases"));
}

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
  const back = useWayBack();
  const savedHere = useSavedHere();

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
  const [targetAccountId, setTargetAccountId] = useState("");
  const [targetTaxCodeId, setTargetTaxCodeId] = useState("none");
  const [autoDescription, setAutoDescription] = useState("");
  const [isActive, setIsActive] = useState(true);

  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();
  const { ask, dialog: confirmDialog } = useConfirmDialog();

  // What an old rule has stays in its lists, to be seen and changed, even where it is no longer offered.
  const accountOptions = editingRule && !accounts.some((account) => account.id === editingRule.target_account_id)
    ? [{ value: editingRule.target_account_id, label: editingRule.target_account_name ?? "" }, ...accounts.map(accountOption)]
    : accounts.map(accountOption);
  const taxOptions = taxCodes.filter((code) => code.id === targetTaxCodeId || usableByRule(code, direction));

  function openCreateModal() {
    setEditingRule(null);
    setName("");
    setDirection("money_out");
    setMatchField("description");
    setMatchType("contains");
    setMatchText("");
    setBankAccountId("all");
    setTargetAccountId("");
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
      setError("Choose an account.");
      return;
    }

    setError("");
    startTransition(async () => {
      const res = await saveAnswer(saveBankRuleAction(businessId, editingRule ? editingRule.id : null, {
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
      }));

      if (res.error) {
        setError(res.error);
      } else {
        setModalOpen(false);
        savedHere(recordNotice("Bank rule", !editingRule));
      }
    });
  }

  /** Cancel of a rule made from a statement line goes back to the statement, like Save. */
  function closeModal() {
    if (back && !editingRule) router.replace(back.href);
    else setModalOpen(false);
  }

  function handleDelete(ruleId: string) {
    ask({
      title: "Delete bank rule?",
      description: "Are you sure you want to delete this bank rule? Existing categorized transactions will remain unchanged.",
      confirmLabel: "Delete rule",
      tone: "danger",
      onConfirm: async () => {
        const res = await saveAnswer(deleteBankRuleAction(businessId, ruleId));
        if (res.error) {
          throw new Error(res.error);
        }
        toast.success("Bank rule deleted");
        router.refresh();
      },
    });
  }

  function handleToggle(ruleId: string, current: number) {
    startTransition(async () => {
      const res = await saveAnswer(toggleBankRuleActiveAction(businessId, ruleId, !current));
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(current ? "Bank rule deactivated" : "Bank rule activated");
        router.refresh();
      }
    });
  }

  // The menu's actions are the component's own functions, so the columns are made on each draw.
  type Cell = { row: { original: BankRule } };
  const columns = [
    {
      accessorKey: "name",
      header: "Rule name",
      enableHiding: false,
      cell: ({ row: { original: rule } }: Cell) => (
        <div className="py-1.5 font-medium">
          <div className="flex items-center gap-1.5">
            <Sparkles className="size-3.5 shrink-0 text-primary" />
            <span>{rule.name}</span>
          </div>
          {rule.auto_description && <p className="mt-0.5 line-clamp-1 text-xs font-normal text-muted-foreground">Description: &ldquo;{rule.auto_description}&rdquo;</p>}
        </div>
      ),
    },
    { id: "direction", accessorFn: directionLabel, header: "Type", cell: ({ row: { original: rule } }: Cell) => <Badge tone={rule.direction === "money_in" ? "success" : rule.direction === "money_out" ? "warning" : "neutral"}>{directionLabel(rule)}</Badge> },
    {
      id: "match",
      accessorFn: (rule: BankRule) => rule.match_text,
      header: "Match",
      cell: ({ row: { original: rule } }: Cell) => (
        <>
          <span className="text-muted-foreground">{matchLabel(rule)}</span>{" "}
          <code className="rounded border border-border bg-surface-muted px-1.5 py-0.5 font-mono text-xs text-foreground">&ldquo;{rule.match_text}&rdquo;</code>
        </>
      ),
    },
    {
      id: "account",
      accessorFn: (rule: BankRule) => rule.target_account_name || "—",
      header: "Account",
      cell: ({ row: { original: rule } }: Cell) => <>{rule.target_account_name}{rule.account_refusal && <span className="block text-xs text-warning" title={rule.account_refusal}>Choose another account</span>}</>,
    },
    { id: "taxCode", accessorFn: (rule: BankRule) => rule.target_tax_code_name || "No VAT (0%)", header: "Tax code" },
    { id: "bankAccount", accessorFn: (rule: BankRule) => rule.bank_account_name || "All accounts", header: "Bank account" },
    { id: "status", accessorFn: (rule: BankRule) => (rule.is_active ? "Active" : "Inactive"), header: "Status", cell: ({ row: { original: rule } }: Cell) => <StatusBadge status={rule.is_active ? "active" : "inactive"} /> },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      enableHiding: false,
      meta: { className: "w-24 text-right" },
      cell: ({ row: { original: rule } }: Cell) => (
        <ListRowActions
          name={rule.name}
          onEdit={() => openEditModal(rule)}
          onDelete={() => handleDelete(rule.id)}
          menu={
            canEdit ? (
              <DropdownMenuItem disabled={pending} onSelect={() => handleToggle(rule.id, rule.is_active)}>
                {rule.is_active ? (
                  <><CircleSlash className="size-4 text-muted-foreground" /> Deactivate</>
                ) : (
                  <><CircleCheck className="size-4 text-muted-foreground" /> Activate</>
                )}
              </DropdownMenuItem>
            ) : null
          }
        />
      ),
    },
  ];
  const newRule = <Button permission="edit" onClick={openCreateModal}><Plus className="size-4" /> New bank rule</Button>;

  return (
    <div className="space-y-4">
      {rules.length === 0 ? (
        <EmptyState
          icon={<Wand2 className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No bank rules yet"
          description="Rules put repeating bank lines, like utility bills or bank charges, in the right account."
          action={newRule}
        />
      ) : (
        <SimpleList
          storageKey="bank-rules"
          businessId={businessId}
          rows={rules}
          columns={columns}
          noun="bank rules"
          searchText={ruleSearchText}
          filters={RULE_FILTERS}
          csv={RULE_CSV}
          onRowClick={canEdit ? openEditModal : undefined}
          minWidth="min-w-table-xl"
          actions={newRule}
        />
      )}

      {/* Create / Edit Rule Modal */}
      <DialogRoot open={modalOpen} onOpenChange={(open) => (open ? setModalOpen(true) : closeModal())}>
        <DialogContent className="max-w-xl" aria-describedby={undefined}>
          <form onSubmit={handleSave}>
            <div>
              <DialogTitle className="flex items-center gap-2">
                <Wand2 className="size-5 text-primary" />
                {editingRule ? "Edit bank rule" : "New bank rule"}
              </DialogTitle>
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
                  Rule name
                </Label>
                <Input
                  id="rule-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="h-8.5 text-xs"
                  required
                />
              </div>

              {/* Direction & Bank Account Scope */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="rule-direction" className="text-xs font-semibold">
                    Type
                  </Label>
                  <Select
                    id="rule-direction"
                    ariaLabel="Type"
                    size="sm"
                    value={direction}
                    onValueChange={(value) => setDirection(value as BankRuleDirection)}
                    options={DIRECTION_OPTIONS}
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="rule-bank-account" className="text-xs font-semibold">
                    Bank account
                  </Label>
                  <Select searchable
                    id="rule-bank-account"
                    ariaLabel="Bank account"
                    size="sm"
                    value={bankAccountId}
                    onValueChange={setBankAccountId}
                    options={[{ value: "all", label: "All bank accounts" }, ...bankAccounts.map((ba) => ({ value: ba.id, label: `${ba.name} (${ba.currency_code})` }))]}
                  />
                </div>
              </div>

              {/* Match Criteria */}
              <div className="rounded-md border border-border/70 bg-surface-muted/30 p-3 space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Filter className="size-3.5 text-primary" /> Match
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <Label htmlFor="rule-match-field" className="text-[11px] text-muted-foreground">Match in</Label>
                    <Select
                      id="rule-match-field"
                      ariaLabel="Match in"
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
                  <div className="flex items-center gap-1.5">
                    <Label htmlFor="rule-match-text" className="text-[11px] text-muted-foreground" required>
                      Text
                    </Label>
                    <InfoTip label="About text">Capital letters don&apos;t matter.</InfoTip>
                  </div>
                  <Input
                    id="rule-match-text"
                    value={matchText}
                    onChange={(e) => setMatchText(e.target.value)}
                    className="h-8 text-xs bg-surface font-mono"
                    required
                  />
                </div>
              </div>

              {/* Categorization Mapping */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="rule-target-account" className="text-xs font-semibold" required>
                    Account
                  </Label>
                  <Select searchable
                    id="rule-target-account"
                    ariaLabel="Account"
                    size="sm"
                    value={targetAccountId}
                    onValueChange={setTargetAccountId}
                    placeholder="Select account…"
                    options={accountOptions}
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="rule-target-tax" className="text-xs font-semibold">
                    Tax code
                  </Label>
                  <Select searchable
                    id="rule-target-tax"
                    ariaLabel="Tax code"
                    size="sm"
                    value={targetTaxCodeId}
                    onValueChange={setTargetTaxCodeId}
                    options={[{ value: "none", label: "No VAT (0%)" }, ...taxOptions.map((tc) => ({ value: tc.id, label: `${tc.name} (${tc.rateBasisPoints / 100}%)` }))]}
                  />
                </div>
              </div>

              {/* Auto Description */}
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <Label htmlFor="rule-auto-desc" className="text-xs font-semibold">
                    Description
                  </Label>
                  <InfoTip label="About description">Replaces the bank&apos;s description. Leave empty to keep it.</InfoTip>
                </div>
                <Input
                  id="rule-auto-desc"
                  value={autoDescription}
                  onChange={(e) => setAutoDescription(e.target.value)}
                  className="h-8.5 text-xs"
                />
              </div>

              {/* Active Toggle */}
              <CheckboxField
                id="rule-active"
                className="pt-1"
                checked={isActive}
                onCheckedChange={(checked) => setIsActive(checked === true)}
                label="Active"
              />
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <Button press
                type="button"
                variant="secondary"
                size="sm"
                onClick={closeModal}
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
