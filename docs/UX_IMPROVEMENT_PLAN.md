# UX Improvement Plan

Status: approved. Phases 0–7 done; follow-ups are listed under each phase. Written 2026-12-01 from a read of the current code (schema v53).

Goal: make the app feel simple and professional for non-technical users, without breaking what works. Seven phases, each shippable on its own.

## How each phase runs

1. **Research first.** Before coding a phase, re-read the files it touches, check the "Open research" items listed under it, and read the relevant Next.js guide in `node_modules/next/dist/docs/`.
2. **One PR per phase** (large phases split further). Schema changes bump the schema version.
3. **Update tests in the same PR.** Each phase lists the tests known to assert on the UI it changes.
4. **You test on the dev server before anything is merged or deployed.**
5. **Update `docs/DESIGN_SYSTEM.md`** whenever a phase adds a shared pattern.

## What the audit found

| Area | Finding |
|---|---|
| Email setup | One long page: status banner, presets, two form columns, save, then a separate test box. Saving does not require a passing test. A separate "Enable" checkbox means a tested connection can still be off. Wording is technical ("SMTP handshake", "Inactive (Local Simulation)"). Failures show the raw mail-server error. |
| Email compose | With no custom template, the message box is filled with a full HTML document (`<!doctype html>…` with inline styles), and the user edits that source. No signature, no Bcc, no preview. |
| Settings | 25 pages. None uses the shared tabs component; two hand-roll their own. Save buttons sit in five different places with eight different labels. Hub titles differ from page titles on 9 pages. |
| Helper text | About 68 always-visible hints under fields, 87 page descriptions. No info-icon component exists. The shared `FormField` is used in only 2 files; every other form hand-builds label + input + hint. |
| PDF templates | A 1,587-line editor. Typing a colour code breaks the preview until the code is complete. "Download" shows the saved template, not the one being edited. Images are stored inline and can exceed the 1 MB save limit. Nothing shows whether a document type has its own design or inherits the invoice's. |
| First run | After creating a business the user lands on an empty dashboard. No checklist or guided setup exists anywhere. |
| App-wide | No loading indicators on any page (zero `loading.tsx`). Every error screen says "Failed to load data" plus the raw error. Developer wording reaches users ("A dedicated SQLite database…", "Maker-Checker", "GL Reversal Posted"). About 390 hard-coded colours outside the theme tokens. |

---

## Phase 0 — Shared building blocks

Small, mostly invisible. Everything later depends on it.

| Piece | What it is | Notes |
|---|---|---|
| `InfoTip` | A small, muted info icon. Hover or keyboard focus shows the text; tap or click opens it too, so it works on touch. | Built on the existing Radix tooltip/popover. Must sit **outside** the `<label>` element: 105 e2e locators use exact label text. Keep `aria-describedby` so screen readers still get the hint. |
| `FormField` `info` prop | `hint` stays for text that must remain visible; new `info` renders an `InfoTip` beside the label. | Then migrate forms onto `FormField` as each phase touches them. |
| `SettingsTabs` | Wrapper around `ui/tabs` that keeps the open tab in `?tab=`. | Same convention as `DocumentViewLayout`, which is the existing precedent. |
| `Wizard` | Step header, body, Back / Next footer. | Extract from `statement-import-wizard.tsx`, which already has this inline, and restyle with design tokens. Renders inside the page, not as a pop-up. |
| `SaveBar` | One sticky bottom bar: "Save changes", disabled until something changed, plus "Discard". | Replaces the five current placements. Uses the existing `useUnsavedChanges`. |
| Wording rules | Sentence case everywhere; "Save changes" for edits, "Create …" for new records; no internal terms. | Added to `DESIGN_SYSTEM.md`. |
| `TooltipProvider` at the root | Today it is mounted only in the business shell, so `/setup`, `/businesses` and login have no tooltips. | |

---

## Phase 1 — Email setup

### Flow

**Not set up yet:** the Email settings page shows a short empty state ("Send invoices and quotes from your own email address") with one button, **Set up email**. Places that send email (the compose dialog, invitations) link here when email is not connected.

**Wizard** (in the page, app theme, four steps):

1. **Provider** — Google Workspace / Gmail, Microsoft 365 / Outlook, Hostinger, Zoho, Amazon SES, Other. Choosing one pre-fills server, port and security.
2. **Account** — email address and password. Provider-specific guidance appears here (for example Gmail needs an app password). Server, port and security sit under a collapsed "Advanced" section, already filled in; only "Other" shows them open.
3. **Sender** — the name customers see, and an optional reply-to address.
4. **Test** — runs automatically and shows each check as it passes: find the server → connect securely → sign in → send a test message (to the signed-in user's own address by default). A failure names the step and says what to fix in plain language, with the technical detail behind a "Show details" link.

**Finish** saves and turns email on in one action. The separate "Enable" checkbox goes away. A "Save without testing" link stays available for people who know what they are doing.

**After setup:** the page becomes a summary — status (Connected, last tested when), provider, sending address, sender name, reply-to — with **Test connection**, **Change settings** (reopens the wizard pre-filled) and **Turn off**.

### One Email page, three tabs

`Connection` | `Signature` | `Templates`. This merges today's "Email & SMTP Configuration" and "Email Templates" pages. The Signature tab is added in Phase 2.

### Backend

- Split `verifyAndSendTestEmail` so it reports each stage separately.
- Map mail-library error codes (wrong password, server not found, timeout, certificate problem) to plain messages.
- Keep `smtp-host-guard` and encrypted password storage exactly as they are.
- No schema change expected. Optionally store the chosen provider so the summary can name it.

### Open research

- ~~Sign in with Google / Microsoft (OAuth)~~ — deferred (decision 4). The Microsoft 365 step should tell the user if their tenant has SMTP sign-in turned off, since Microsoft has been retiring password-based SMTP.
- Whether to auto-detect settings from the email domain.

### Tests to update

`tests/platform/email-settings-and-domain.test.ts`, `tests/e2e/manager-features-browser.spec.ts` (email-templates link and "Save Template"), plus the two hardening suites that mention SMTP.

---

## Phase 2 — Email compose and signatures

### Compose

- The message box shows what the recipient will read, never HTML source. The server wraps the message in the branded layout (header, document summary table, footer) when sending.
- Fields: To, Cc and Bcc (shown on demand), "Send me a copy", Subject, Message, attachment chip with a link to view the PDF.
- Template picker to switch wording; "Preview" shows the final email.
- Signature is appended automatically and can be edited or removed per email.
- The batch email dialog gets the same editor.

### Signature

New **Signature** tab under Email settings. Recommendation: one business signature, plus an optional personal one in My Profile that takes priority when present. Needs a schema bump (v54).

### Editor choice

| Option | For | Against |
|---|---|---|
| **Light rich-text editor (recommended)** — bold, italic, lists, links, image for a signature logo | Matches what people expect from "compose"; signatures with a logo need it | New dependency; output must be cleaned server-side before sending |
| Plain text only | No dependency; current templates are already plain text with `{{variables}}` | No formatting, no logo in signature |

Leading candidate is Tiptap; confirm React 19 / Next 16 compatibility and bundle size during phase research. Existing saved templates are plain text and convert cleanly either way.

### Must not break

`sendDocumentEmailAction`'s contract, the Sent Emails log (stores the final HTML), and PDF attachment generation.

---

## Phase 3 — Settings structure

### Approach

Keep the searchable settings hub; group related pages into single pages with tabs. A permanent left-hand settings menu (ERPNext style) was removed from this app earlier and a test asserts it stays gone, so this plan does not bring it back.

### Proposed grouping (25 pages → 14)

| Page | Tabs | Replaces |
|---|---|---|
| Business profile | Details · Contact & address · Branding · Regional | business-profile, localization |
| My account | Profile & password · Appearance · Display preferences | profile, appearance, preferences |
| Tax | VAT registration · Tax codes · E-invoicing | tax, tax-codes, einvoicing |
| Currencies | Currencies · Exchange rates · FX accounts | currencies (split) |
| Numbering | Sales · Purchases · Inventory & projects · Banking | numbering (split) |
| Document defaults | Form defaults · Payment terms · Units of measure | form-defaults, payment-terms, units-of-measure |
| Email | Connection · Signature · Templates | email, email-templates |
| Books setup | Opening balances · Lock date | opening-balances, lock-date |
| Users & approvals | Users · Approval rules | users, approvals |
| Activity log | Log · Retention | activity-log (split) |
| Unchanged | — | document-templates (Phase 5), custom-fields, bank-rules, customize, system-health |

### Rules

- Old addresses redirect to the new page and tab, so bookmarks and the ~10 in-app deep links keep working.
- Access is checked per tab. E-invoicing is gated by its own module; profile, appearance, preferences and the activity log are open to every member. These exemptions live in `module-access.ts` and must survive the merge.
- Every page: same header, `SaveBar`, `FormField`, `Callout` for notices, matching hub and page titles, shorter descriptions.
- Server files imported by tests (`settings/profile/validation`, `settings/system-health/actions`) stay where they are.

### Tests to update

`sprint-3-modernization.spec.ts`, `settings-reactivity-and-flows.spec.ts`, `manager-features-browser.spec.ts`, `pillars.spec.ts`, `comprehensive-qa-audit.spec.ts`, `eval-tax-vat.spec.ts`, `einvoicing.spec.ts`, `phase-3-ux-unification.test.ts` (settings registry). Do the merge one group per PR so failures stay easy to trace.

---

### Phase 3 — what was built, and follow-ups

Built: the grouped pages above (Business profile has 2 tabs, not 4: the profile form is one form with one save, and splitting it is left for later). Currencies and Document numbering are split into tabs; Numbering uses the shared `SaveBar`. Hub titles are plain and match the pages; old names stay searchable.

Left for later: split Business profile's form into Details / Contact & address / Branding; Activity log Log / Retention tabs; move the remaining settings forms onto `SaveBar` and `FormField`.

## Phase 4 — Helper text

Go through the ~68 field hints and 87 page descriptions with one rule:

| Kind | Action | Example |
|---|---|---|
| Format rules, things that cannot be undone, tax or legal effect | Stay visible | "The currency cannot change once the account has transactions." |
| Useful background | Move to an `InfoTip` | "Used when generating WPS (.SIF) files." |
| Repeats the label | Delete | "The business name shown next to the From email address." |

Page descriptions are cut to one short sentence or removed. No test asserts on the field hints found; one asserts on a hub subtitle.

---

### Phase 4 — what was built

About 50 help texts across 28 files reviewed: background moved behind info icons (e.g. supply emirate, payment terms days, opening balances date, e-invoicing address, bank transfer amount received, WPS details, setup key), redundant ones deleted, and essential ones kept visible (lock date, VAT filing note, currency lock on bank accounts, stock adjustment cost rule, VAT recalculation on recode). About 20 jargon page descriptions rewritten in plain words. The PDF template editor's help texts are left for Phase 5.

## Phase 5 — PDF template editor

### Fix first

- Typing a colour code no longer breaks the preview (validate the field, send only valid values).
- "Download" and "Open in new tab" use what is on screen, not the saved version.
- Uploaded images are checked for size and type, and stored in a way that cannot exceed the save limit.
- The unused accent-colour setting is either wired up or removed.
- Presets stop overwriting document wording (a preset can currently put "COMMERCIAL INVOICE" on a delivery note).
- Choosing pre-printed stationery and switching back restores the previous margins.

### Then make it clearer

- Show whether a document type has its own design or follows the invoice design, with "Apply to all documents" and "Go back to the shared design".
- Warn before leaving with unsaved changes.
- Use the shared tabs, keep the open tab in the address, plain labels ("Text size" rather than "Document Density").
- One logo: taken from the business profile unless overridden here; statements use it too.
- Margins get number boxes beside the sliders.
- Custom HTML moves behind an "Advanced" option, with a starter template, a complete variable list, click-to-insert, and readable error messages.

### Must not break

Three renderers read these settings: react-pdf (built-in designs), headless Chrome (custom HTML), and the on-screen paper view on 13 detail pages. Consumers include PDF download, batch PDF, statements and email attachments. Around 20 test files cover them; e2e tests assert on "Template Studio", "Live Reactive Preview", the "Style & Colors" button and the PDF `<object>` element.

### Open research

Whether the preview can update without a server round-trip per change; where to store uploaded images.

---

### Phase 5 — what was built, and follow-ups

Built: colour codes only apply when complete (preview never breaks mid-typing); the preview skips invalid settings, cancels stale requests and shows a readable reason (including custom HTML errors); Open/Download use the on-screen (unsaved) design; uploads are checked, shrunk and capped (per image and 650 KB in total, under the 1 MB save limit); presets no longer set wording or the unused accent colour; pre-printed paper remembers and restores the earlier margins and header; save only when changed, Discard, and a warning before leaving or switching document with unsaved changes; "own design / follows Sales invoice design" shown, with "Use the Sales invoice design" and "Apply to all documents"; the selector marks types with their own design; Radix tabs kept in `?tab=`; plain labels; margins with number boxes; the business profile logo is shown and used (statements now too); custom HTML gets a full placeholder list, click-to-insert, a starter sample, and honours the margin settings.

Left for later: preview without a server round-trip per change; storing images outside the settings JSON (would lift the 650 KB total); the template editor is still one large component.

## Phase 6 — First run

- **Setup checklist** on the dashboard for a new business: business details, VAT registration, numbering, email, document design, opening balances, first customer. Each item links to its page and ticks itself off; the list can be dismissed.
- The new-business form asks for VAT registration and address, and drops "A dedicated SQLite database and attachments directory will be created".
- Empty dashboard cards get a button each ("Create an invoice").

---

### Phase 6 — what was built (decisions 2026-12-02)

Decided with the user: no buttons or quick actions on the Overview cards (the Overview stays an overview), and the checklist is never mandatory.

Built (moved on request from an Overview card to a floating panel): a "Setup 4/6" button with a progress ring in the top bar, for administrators only, that opens a floating "Finish setting up" checklist on any page, whose steps tick themselves off from the business's data (company details, logo, VAT, email, PDF design, first customer; opening balances optional). "Remind me later" hides it for a week, "Skip setup" hides it for good, Help → "Show setup checklist" brings it back, and it disappears once done. The new-business form has an optional, collapsed "Address and VAT" section that fills two steps in advance.

## Phase 7 — App-wide polish

| Item | Change |
|---|---|
| Loading | Add loading placeholders for the main list and detail pages (none exist today). |
| Errors | Each section names itself ("Could not load customers"), gives a retry, and hides the raw error behind "Show details". Review the 68 places that pass raw error text to toasts. |
| Wording | Replace developer and accounting jargon with plain terms; add a tooltip where the term is needed. |
| Buttons and titles | Apply the Phase 0 wording rules across all forms. |
| Statuses | All detail pages use `StatusBadge`; several print the raw stored value. |
| Empty states | Payroll, journal and VAT periods get proper first-use states with an action. |
| Colours | Replace hard-coded palette classes with theme tokens, worst files first (`cash-flow-forecast-view` has 110). |
| Forms | Remaining raw inputs, checkboxes and labels move to the shared components. |
| Create / edit pattern | Decide one rule (full page for main records, dialog for small lookups) and note the exceptions. Changing existing screens is optional and can wait. |

---

## Suggested order

0 → 1 → 2 → 3 → 4 → 5 → 6 → 7. Loading placeholders and error screens from Phase 7 are cheap and can be pulled forward alongside Phase 0 if you want a visible improvement early.

## Decisions (agreed 2026-12-01)

1. **Compose editor:** light rich-text editor.
2. **Signatures:** one business signature plus a personal signature per user (the personal one wins when set).
3. **Settings grouping:** the 25 → 14 table above is approved.
4. **Google / Microsoft sign-in for email:** not for now. Manual server settings only, for long-term stability.

### Phase 7 — what was built (decisions 2026-12-02)

Loading (decided with the user: the app should feel instant, no loading screen on every page). Pages render in roughly 50–150 ms on the server, so route-level `loading.tsx` skeletons would only flash on every click. Instead: no route loading screens (the current page stays until the next is ready); a thin progress bar at the top appears only when a navigation takes longer than 300 ms (`src/components/navigation-progress.tsx`); skeletons are used only inside genuinely slow sections, streamed with Suspense (the Overview charts already do this). Pages are preloaded on hover (below), so most clicks open an already-loaded page.

Hover preloading (decided with the user, instead of migrating to Cache Components):
- Cache Components + Partial Prefetching was assessed and not adopted. Its speed comes from a page frame built ahead of time, which cannot carry the per-request CSP nonce set in `src/proxy.ts`; every page here also shows signed-in, per-business data, so that frame would hold only the sidebar and header, and each click would show a skeleton (which the user ruled out); avoiding that would mean caching business data on the server and clearing it correctly on every save, which is risky for accounting figures.
- Instead, every app link (`src/components/ui/link.tsx`, which all `Link` imports now use) preloads the full page once the pointer rests on it for 60 ms, or on keyboard focus or touch. Visible links are no longer preloaded (the sidebar used to preload every item on each page load). API links are never preloaded.
- A preloaded page is reused for at most 30 s (`experimental.staleTimes.static`, the minimum Next allows); any save that revalidates clears it sooner. List pages with `<LiveRefresh>` still refresh as they open, so they show the preloaded copy first and then update silently.
- The setup button now reads its status from `GET /api/businesses/[businessId]/setup-status`; as a server action, the read on every page change made Next refresh the page and discard the preload.
- Preloading only runs in production builds (`next start`), not on `next dev`.
- Covered by `tests/e2e/hover-prefetch.spec.ts`.

Also built: error screens name the section, say nothing was changed, offer Try again / Go to Overview, and keep the technical message and reference behind "Show details" (reported to Sentry); Approvals, E-invoicing, Sent emails and Payroll got their own. Raw status values on detail pages now use `StatusBadge`. Payroll empty states distinguish "none yet" from "no matches". Button labels follow sentence case ("Save changes", "Create item"). About 450 hard-coded palette classes were mapped to theme tokens (success / warning / danger / info / neutrals) so they work in dark mode; the paper document view deliberately keeps its print colours.

Left for later: reviewing the ~68 places that pass raw server error text to toasts; moving remaining raw inputs/labels to the shared components; a written rule for page vs dialog for create/edit.
