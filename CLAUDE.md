@AGENTS.md

## How work is routed in this project

The main session runs on the strongest model and keeps the plan and the conversation with the owner. It hands pieces to the project agents in `.claude/agents/`:

| Stage | Agent | Model | Effort |
| --- | --- | --- | --- |
| Research, impact analysis, planning | `erp-researcher` | Fable | medium |
| Implementing one agreed plan step | `erp-implementer` | Opus | high |
| Final independent verification | `erp-verifier` | Fable | medium |
| Small mechanical tasks | `erp-chore` | Sonnet | high |

Run `erp-researcher` or `erp-verifier` at high effort instead of medium when the work is very complex: it touches ledger postings, tax or e-invoicing across several modules, or an earlier pass at medium came back with errors or missed things. Do not go above high unless the owner asks.

The product is UAE-specific and takes Manager.io as its main inspiration (simple, very editable), while borrowing the better automation of Odoo, Zoho Books, TallyPrime and similar products, and doing better than all of them where they are clumsy. Research looks at how those products handle a feature, and at whether the change affects UAE e-invoicing; if it does, that gets proper research before any code.

These rules and the agents' own instructions describe the usual ground, not its limits. Follow whatever a change actually leads to.

Every change is also checked against four areas that are easy to forget: accounting (accounts posted to, ledger, financial reports), users and permissions (roles, permission settings, server-side checks), the super admin platform (`src/app/super-admin`, `src/app/admin`), and logging (business activity log, admin audit log, error log), along with the business settings screens. Where one of them needs updating, that is part of the change, not a follow-up.

For any feature, removal or change that could reach more than one module:

1. **Research first.** Run `erp-researcher` (several in parallel for independent areas, for example one on the codebase and one on other products and e-invoicing) before any code is written. When it returns a question that changes direction, ask the owner and send it back in with the answer. Put the options and plan to the owner and wait for agreement when it changes behaviour.
2. **Implement in steps.** Each step is small enough to test on its own. Hand self-contained steps to `erp-implementer` with the files, the expected behaviour and the plan; keep tightly coupled cross-module edits in the main session, where the context already is. Two implementers never edit the same files at once.
3. **Test during, not after.** Typecheck, lint and the narrowest covering test suite after each step, with self-designed edge-case data.
4. **Verify at the end.** Run `erp-verifier` on the full diff before reporting the work as ready. Fix what it finds and run it again if the fixes were not trivial.

One-file fixes and questions skip this and are done directly.

### The plan is not fixed

Research does not end when implementation starts. At any stage, including during coding and testing:

- When something learned along the way shows a better approach, or shows the plan was wrong, stop and think again instead of finishing the plan as written. Re-run `erp-researcher` on the new question if it needs it. Small improvements are made and mentioned; anything that changes behaviour, the data model or what the owner agreed to goes back to the owner with the options and a recommendation.
- When a question comes up that only the owner can answer, ask it then, and carry on with whatever does not depend on the answer. Agents cannot ask the owner themselves; they report back and the main session asks.
- Look things up whenever unsure: the codebase, how Manager.io and the other products behave, library documentation.

### UAE rules are checked fresh

VAT, corporate tax, FTA guidance and e-invoicing (Peppol, PINT AE, accredited service providers, the rollout timetable) are still changing. Never rely on memory or on an earlier plan for them. Whenever work depends on such a rule, check it against a current official source (FTA, Ministry of Finance) and give the date and link. If the rule has changed since `docs/EINVOICING_PLAN.md` or the code was written, tell the owner.
