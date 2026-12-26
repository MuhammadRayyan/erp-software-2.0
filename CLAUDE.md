@AGENTS.md

## What this is

An ERP for businesses in the UAE. Manager.io is the main inspiration (simple screens, very editable), with the better automation of Odoo, Zoho Books, TallyPrime and similar products, and better than all of them where they are clumsy. It is UAE-only today and is meant to become a SaaS product later, so avoid choices that would block that, without building for it early.

Nothing is live yet. All data is test data, and the "production" server (erp-portal.rapidtss.com) is a link where friends and key users try the app. What matters most now is speed: quick previews, quick deploys to that server, and quick feedback.

## How to work here

This is guidance, not a rulebook. Read the situation, decide what the task needs, and change course when something you learn calls for it. Match the effort to the risk: a label change needs an edit and a look, while a change to postings, tax or migrations needs care and proof.

- Small and medium work is done directly in the main session. Research first when a change is unclear or reaches across modules; how much is your judgement.
- Raise anything that changes behaviour, the data model or something the owner already agreed to, with options and a recommendation. Settle routine choices yourself and mention them.
- When only the owner can answer a question, ask it and carry on with whatever does not depend on the answer.
- Run the narrowest checks that cover the change. The full suite belongs to PR CI.

Some areas are easy to forget. Think about whether the change touches them: accounting (accounts posted to, ledger, reports), users and permissions (including server-side checks), the super admin platform (`src/app/super-admin`, `src/app/admin`), activity and error logging, business settings, and linked documents.

## Keep it fast

The app was made fast in December 2026 and should stay so while features are added. Before finishing work on a page, list, report or form, ask: does it run a query per row, draw or send every row, or make every page load a library? `docs/ARCHITECTURE.md`, "Keeping it fast", has the habits that made it slow, what to use instead, and what is left for later.

- `npm run lint` refuses the slow formatters; the speed check in CI opens every page of a business with 5,000 invoices. After a change to a list, report, form, layout or the shell, run it here too: `npm run preview:build && npm run speed:check` (about two minutes).
- When it fails, fix the page. Raise a limit in `scripts/speed/limits.json` only with a reason written beside it, and tell the owner.
- The same goes for the pipeline: a pull request takes about 3.5 minutes and `npm run deploy:test` about one. If a change makes either clearly slower, say so.

## Agents and models

The agents in `.claude/agents/` are there when they help; none of them is a required step. An agent has to rebuild context, so use one when a piece of work is large and independent enough to repay that.

- `erp-researcher`: wide investigation across modules, other products or UAE rules.
- `erp-implementer`: a self-contained step of an agreed plan.
- `erp-verifier`: a fresh pair of eyes on risky work such as postings, tax, e-invoicing, migrations or permissions.
- `erp-chore`: mechanical edits.

They run on Opus or Sonnet. Use Fable (a `model` override on the agent call) only when the problem needs it: a hard design or accounting question that Opus has not settled, or a final check on a change where a mistake would be costly and hard to spot. Say so when you use it.

## UAE rules

VAT, corporate tax, FTA guidance and e-invoicing (Peppol, PINT AE, accredited service providers, the rollout timetable) are still changing, so memory and earlier plans go stale. When work depends on such a rule, check a current official source (FTA, Ministry of Finance) and give the date and link. If it has changed since `docs/EINVOICING_PLAN.md` or the code was written, tell the owner.
