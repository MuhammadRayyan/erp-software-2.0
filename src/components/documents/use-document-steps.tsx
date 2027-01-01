"use client";

import { useEditQuestion } from "@/components/documents/edit-question-dialog";
import { VoidDayText } from "@/modules/history/void-day-text";
import { askedNumber, shownNumber } from "@/lib/document-name";
import { createContext, use, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { MoreHorizontal } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { LinkedText } from "@/components/linked-text";
import { useAccountFeature, useCanRecordPayment, useMayEditDocument, usePermissionChecker, useSubmitsForApproval } from "@/components/permissions-provider";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { actionErrorMessage, isRedirectError, saveAnswer } from "@/lib/action-result";
import { someoneElseCan, type ActionKey } from "@/core/permissions/module-access";
import type { DocumentLink } from "@/lib/document-links";
import { COMPOSE_EMAIL } from "@/lib/open-window";
import { toast } from "@/lib/toast";
import { cameBackTitle, keepWord } from "@/lib/undo-words";
import { DOCUMENT_STEPS, offersOf, STEP_GROUPS, type DocumentKind, type Step, type StepAnswer, type StepName } from "@/modules/documents/document-steps";

/** Which steps this person is offered for documents of one kind, and how each runs: for a document's page and for its row in the list. */
export function useDocumentSteps(businessId: string, kind: DocumentKind) {
  const router = useRouter();
  const { path, module, steps } = DOCUMENT_STEPS[kind];
  const may = usePermissionChecker();
  const mayEdit = useMayEditDocument();
  const canRecordPayment = useCanRecordPayment();
  const emailOn = useAccountFeature("email.send_documents");
  const submits = useSubmitsForApproval(may(steps.issue?.permission, module)) && Boolean(steps.issue?.approvable);
  const page = (id: string) => `/b/${businessId}${path}/${id}`;
  const editQuestion = useEditQuestion();

  /** `id`: in a list, whose own page says nothing about the row. */
  function offered(name: StepName, status: string, id?: string): boolean {
    const step = steps[name];
    if (!step || !offersOf(kind, status).includes(name)) return false;
    if (name === "edit") return mayEdit(status, module, id);
    if (name === "pay") return canRecordPayment;
    if (name === "cancelInvoice") return may("delete", module) || may("post", module);
    if (name === "issue" && submits) return may("edit", module);
    if (name === "email" && !emailOn) return false;
    return may(step.permission, step.module ?? module, id);
  }
  const stepOf = (name: StepName): Step => (name === "issue" && submits ? { ...steps.issue!, label: "Submit for approval", permission: "edit" } : steps[name]!);

  /** Said on a draft this person can't post or issue. */
  const hintOf = (status: string) => (steps.issue && offersOf(kind, status).includes("issue") && !offered("issue", status) ? someoneElseCan(module, steps.issue.label) : undefined);

  /** Runs a step, says what happened and shows it: the document it made, or this page again (`after`: somewhere else; a deleted draft revision leads to the version in force). */
  async function run(name: StepName, id: string, options: { quiet?: boolean; after?: string; /** When it leaves the books, from its window. */ day?: string } = {}): Promise<StepAnswer> {
    const step = steps[name]!;
    let answer: StepAnswer;
    try {
      answer = (await saveAnswer(step.run!(businessId, id, submits, options.day))) ?? {};
      if (answer.question) {
        const answers = await editQuestion.ask(answer.question);
        if (!answers) return {};
        answer = (await saveAnswer(step.run!(businessId, id, submits, options.day, answers))) ?? {};
        if (answer.question) answer = { error: "It has changed meanwhile. Try again." };
      }
    } catch (error) {
      // A copy: the server opens its form.
      if (isRedirectError(error)) return { left: true };
      answer = { error: actionErrorMessage(error, "Something went wrong. Try again.") };
    }
    if (answer.error) {
      if (!options.quiet) {
        const made = answer.made;
        toast.error(answer.error, made ? { action: { label: `Open${askedNumber(made.number) || " draft"}`, onClick: () => router.push(made.href) } } : undefined);
        // The page is behind: it shows the document now.
        if (made) router.refresh();
      }
      return answer;
    }
    broadcastLiveRefresh();
    const submitted = (answer.status ?? answer.documentStatus) === "pending_approval";
    if (submitted) toast.success("Submitted for approval");
    else if (step.success) toast.success([answer.done || step.success, answer.said].filter(Boolean).join(". "));
    const opens = step.opens?.(answer) ?? (options.after && typeof answer.currentId === "string" ? page(answer.currentId) : options.after);
    if (opens) router.push(opens.startsWith("/b/") ? opens : `/b/${businessId}${opens}`);
    if (!opens || options.after) router.refresh();
    return { ...answer, left: Boolean(opens) };
  }
  /** `question`: the window a step may ask in; to be rendered once. */
  return { question: editQuestion.dialog, offered, stepOf, hintOf, run, page, may: (action?: ActionKey | ActionKey[]) => may(action, module), listHref: `/b/${businessId}${path}` };
}

/** Drawn once the menu is open: a page of the list has up to 200 closed ones. */
const WhenOpen = ({ children }: { children: () => ReactNode }) => children();

export type RowDocument = { id: string; number: string; status: string };

const RowMenus = createContext<(row: never) => ReactNode>(() => null);
/** The menu at the end of a row, inside `DocumentRowMenus`. */
export const DocumentRowMenu = ({ row }: { row: RowDocument }) => use(RowMenus)(row as never);

/**
 * Around a list: the menu of each of its rows (`DocumentRowMenu`), and one
 * confirmation window for all of them. `without`: steps this row's own figures
 * rule out. `onPay` and `onCancel` open the windows the table has for them.
 */
export function DocumentRowMenus<Row extends RowDocument>({ businessId, kind, only, without, onPay, onCancel, children }: {
  businessId: string;
  kind: DocumentKind;
  /** In a list of several kinds, one inside the other: the rows this one is for. */
  only?: (row: Row) => boolean;
  without?: (row: Row) => readonly StepName[];
  onPay?: (row: Row) => void;
  onCancel?: (row: Row) => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const around = use(RowMenus);
  const { question, offered, stepOf, run, page } = useDocumentSteps(businessId, kind);
  const [asked, setAsked] = useState<{ name: StepName; row: Row } | null>(null);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const day = useRef<string | undefined>(undefined);
  const [refusal, setRefusal] = useState<{ error: string; links?: readonly DocumentLink[] } | null>(null);

  function choose(name: StepName, row: Row) {
    if (name === "pay") return onPay?.(row);
    if (name === "cancelInvoice" || name === "correctedCopy") return onCancel?.(row);
    if (name === "email") return router.push(`${page(row.id)}?${COMPOSE_EMAIL}=1`);
    const step = stepOf(name);
    if (step.asks) {
      setRefusal(null);
      setAsked({ name, row });
      return setAsking(true);
    }
    void run(name, row.id);
  }

  async function goAhead() {
    if (!asked) return;
    setPending(true);
    const answer = await run(asked.name, asked.row.id, { quiet: true, day: day.current });
    setPending(false);
    if (answer.error) setRefusal({ error: answer.error, links: answer.links as readonly DocumentLink[] | undefined });
    else setAsking(false);
  }

  const item = (name: StepName, row: Row) => {
    const step = stepOf(name);
    const content = <><step.icon className="size-4 text-muted-foreground" /> {step.label}</>;
    if (name === "edit") return <DropdownMenuItem key={name} asChild><DetourLink href={`${page(row.id)}/edit`}>{content}</DetourLink></DropdownMenuItem>;
    if (name === "pdf") return <DropdownMenuItem key={name} asChild><a href={`/api/businesses/${businessId}/documents/${DOCUMENT_STEPS[kind].paper ?? kind}/${row.id}/pdf`} target="_blank" rel="noreferrer">{content}</a></DropdownMenuItem>;
    if (step.form) return <DropdownMenuItem key={name} asChild><DetourLink back="cancel" href={`/b/${businessId}${step.form(row.id)}`}>{content}</DetourLink></DropdownMenuItem>;
    const danger = ["cancel", "cancelInvoice", "void", "deleteDraft", "delete"].includes(name);
    return (
      <DropdownMenuItem key={name} className={danger ? "text-danger focus:text-danger" : undefined} onSelect={() => choose(name, row)}>
        {danger ? <><step.icon className="size-4" /> {step.label}</> : content}
      </DropdownMenuItem>
    );
  };

  const menu = (row: Row) => {
    if (only && !only(row)) return around(row as never);
    const left = without?.(row) ?? [];
    const groups = STEP_GROUPS.map((names) => names.filter((name) => !left.includes(name) && offered(name, row.status, row.id)));
    if (groups.every((names) => !names.length)) return null;
    const entries = () => groups.map((names) => names.map((name) => item(name, row))).filter((group) => group.length).map((group, index) => [index > 0 && <DropdownMenuSeparator key={`line-${index}`} />, ...group]);
    return (
      <div className="flex items-center justify-end gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${shownNumber(row.number)}`}>
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <WhenOpen>{entries}</WhenOpen>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  };

  const step = asked && stepOf(asked.name);
  return (
    <RowMenus value={menu as (row: never) => ReactNode}>
      {children}
      {question}
      {asked && step && (
        <ConfirmDialog
          open={asking}
          onOpenChange={(open) => { if (!open && !pending) setAsking(false); }}
          title={step.asks?.day?.cameBack ? cameBackTitle(asked.row.number) : `${step.label}${askedNumber(asked.row.number)}${refusal ? "" : "?"}`}
          description={refusal ? <LinkedText text={refusal.error} links={refusal.links} /> : step.asks?.day ? undefined : step.asks?.description}
          confirmLabel={refusal ? null : step.asks?.confirm ?? step.label}
          cancelLabel={refusal ? "Close" : step.asks?.tone === "primary" ? "Cancel" : keepWord(step.label)}
          tone={refusal ? "warning" : step.asks?.tone ?? "danger"}
          pending={pending}
          onConfirm={goAhead}
        >
          {asking && !refusal && step.asks?.day && <VoidDayText key={`${asked.name}-${asked.row.id}`} businessId={businessId} id={asked.row.id} text={step.asks.description} dayRef={day} {...step.asks.day} />}
        </ConfirmDialog>
      )}
    </RowMenus>
  );
}
