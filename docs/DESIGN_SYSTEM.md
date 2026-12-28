# UAE Manager — Design System & UI Guidelines

This specification defines the tokens, navigation architecture, primitives, table paradigms, and interaction patterns used across UAE Manager. All styling is implemented with Tailwind CSS v4 utilities backed by semantic CSS custom properties in [globals.css](../src/app/globals.css).

---

## 1. Visual Design Principles

1. **Calm, High-Contrast Clarity**: Light surfaces layer cleanly (`--background` → `--surface` → `--surface-raised`), avoiding harsh borders or saturated backgrounds while maintaining WCAG AA legibility across Light and Dark modes.
2. **Tabular Financial Precision**: Monetary totals, invoice numbers, exchange rates, quantities, and dates render with `tabular-nums` (`.tabular` utility) and right-aligned numeric columns so columns scan vertically without horizontal jitter.
3. **Predictable Workspace Rhythm**: Standard page shells, card padding, form grids, and Z-pattern document builders give users identical muscle memory across Sales, Purchases, Banking, Payroll, and Settings.
4. **Keyboard-First Productivity**: Every major navigation jump (`Ctrl/Cmd+K`), search/filter select (`Combobox`), and multi-line document grid (`Tab` / `Shift+Tab` + spreadsheet TSV paste) supports rapid keyboard entry.

---

## 2. Color Tokens & Global Styles (`src/app/globals.css`)

Do not hardcode Tailwind palette colors (like `bg-gray-100` or `text-red-600`) in shared chrome, badges, or surfaces where semantic variables apply.

| Token | Light Mode | Dark Mode | Purpose |
| :--- | :--- | :--- | :--- |
| `--background` | `#f2f5f8` | `#171c24` | Outer canvas background |
| `--surface` | `#f8fafc` | `#1c222c` | Navigation rails & secondary bands |
| `--surface-raised` | `#ffffff` | `#222a35` | Cards, panels, tables, popovers, inputs |
| `--surface-muted` | `#edf1f5` | `#29323e` | Table headers, hover washes, totals strips |
| `--foreground` | `#202936` | `#e7ebf1` | Primary text |
| `--muted-foreground` | `#657184` | `#9aa6b5` | Labels, helper copy, table captions |
| `--border` / `--border-strong` | `#dce2e9` / `#cbd4df` | `#303a47` / `#3b4756` | Panel dividers & interactive borders |
| `--primary` / `--primary-foreground` | `#356fd0` / `#ffffff` | `#6294e6` / `#101722` | Primary CTAs, active nav highlights |
| `--accent` / `--accent-foreground` | `#e9f0fb` / `#245cac` | `#263853` / `#b9d2f8` | Selected states, active nav pills |
| `--success` | `#20815a` | `#58b88c` | Paid, Posted, Cleared, Approved |
| `--warning` | `#a56514` | `#d7a353` | Draft, Pending Approval, Attention |
| `--danger` | `#c44040` | `#e27676` | Overdue, Void, Bounced, Errors |
| `--info` | `#2d6fbd` | `#72a7e6` | Sent, Informational, Issued |
| `--ring` | `#4b7fd2` | `#72a7ed` | Accessible keyboard focus outlines |

- **Borders are one neutral colour**: `* { border-color: var(--border) }` in `globals.css` is deliberately outside `@layer`, so it also overrides Tailwind border-colour utilities (`border-primary`, `border-warning/30`, …). For a coloured indicator use a background or a shadow (e.g. `shadow-[inset_0_-2px_0_var(--primary)]`), not a border colour. Invalid inputs, selects, comboboxes and text areas get their red border from the `!important` rule for `[aria-invalid="true"]`.

### Colour styles (Settings → My account → Appearance)

`data-accent` on `<html>` picks one of six palettes: *Classic* (the table above), *Paper* (plain paper greys and blue-black ink), *Gulf*, *Palm*, *Plum* and *Graphite*. A style changes the greys, the accent and `--nav`, never the status colours. `data-nav="colour"` makes the sidebar (`.nav-surface`) dark in the style's `--nav`; inside it the ordinary tokens mean "on the sidebar", so nothing there needs special classes. Both belong to the login (`user_settings`, system v18), read by the root layout; someone who never chose gets *Classic*, whoever used the browser before. The cookies `ui-accent` and `ui-nav` only colour the signed-out pages. Add a style in `globals.css` (light and dark), `appearance-options.ts` and `appearance-form.tsx`; [colour-styles.test.ts](../tests/unit/colour-styles.test.ts) checks that its text is readable.

### What a login remembers
How a person left the app goes with their login, never only with the browser: look (`user_settings` columns, [actions.ts](../src/modules/appearance/actions.ts)), the narrow sidebar, closed menu groups, the PDF fields panel and dragged line column widths (`user_settings.ui_state_json`: add a key to [ui-state.ts](../src/modules/appearance/ui-state.ts) and its schema, read it with `useUiState`), columns, cards and periods per business (preferences API). List pages keep a copy in the browser for speed; [browser-choices.ts](../src/lib/browser-choices.ts) drops it when somebody else signs in (the platform admin's lists have no business to save under and stay in the browser).

### Global Layout & Panel Classes
- `.page-container`: Centered workspace (`max-w: 1280px`, `padding: 22px 26px 40px`).
- `.page-header`, `.page-title` (`24px`, `font-weight: 650`, `-0.025em`), `.page-description`.
- `.data-panel`: Rounded raised container framing scrollable tables and toolbars.
- `.form-section`: Bordered white/raised card grouping header metadata or bottom summaries.

---

## 3. App Shell, Navigation & Command Palette

- **App Shell** ([app-shell.tsx](../src/components/app-shell/app-shell.tsx)):
  - **Collapsible left sidebar**: Collapse state and closed groups are remembered per login (`useUiState`) with tooltip labels when collapsed and an accessible mobile drawer on `< lg` viewports. Group headings collapse with a 24 px arrow whose tooltip says "Expand" or "Collapse"; a collapsed group still shows the page you are on. **Settings → Customize menu** hides items, orders items and groups, moves items between groups and adds own groups; it is stored per business as `{ hiddenPaths, groups }` in `form_defaults` (`groups: null` = the default setup), and `completeNavGroups` in [nav-customization.ts](../src/components/app-shell/nav-customization.ts) puts anything not in a saved layout (a new release's item, a deleted group's items) in its default place.
  - **Active Business Label & Settings Footer**: Displays the active workspace name cleanly at the top-left (switching/creating workspaces lives exclusively in `AccountMenu` → `/businesses`) and provides a sticky bottom **Settings** link (**Customize Modules** via [customize/page.tsx](../src/app/b/[businessId]/settings/customize/page.tsx) live inside Settings; the per-business **System health** page there is super-admin only). The platform admin has its own shell at `/admin` ([admin-shell.tsx](../src/app/admin/admin-shell.tsx): Accounts · Platform admins · Audit log · System health · Settings), reached from the account menu and the command palette; `/super-admin` redirects there.
  - **Header utilities**: Notification bell with unread/pending-approval badges (hidden while approvals are switched off), Quick-search trigger button, and Account menu.
- **Global Command Palette (`Ctrl/Cmd + K`)** ([command-palette.tsx](../src/components/command-palette.tsx) & [command.tsx](../src/components/ui/command.tsx)):
  - Built on `cmdk` inside Radix `DialogRoot` (`CommandDialog`).
  - Groups commands deterministically in order: **Create** → **Navigation** → **Settings**, filtered dynamically by granted module permissions (`ModuleKey[]`), per-business [nav-customization.ts](../src/components/app-shell/nav-customization.ts) visibility, and super-admin status.
- **Settings Information Architecture**:
  - **Single-Column Settings Layout** ([settings/layout.tsx](../src/app/b/[businessId]/settings/layout.tsx)): every page uses [SettingsShell](../src/components/settings-shell.tsx) (back link to the hub, "Jump to setting" switcher, title, one-line description). No left settings rail.
  - **Searchable Settings Hub**: [SettingsHubClient](../src/app/b/[businessId]/settings/settings-hub-client.tsx) shows one card per page from [settings-registry.ts](../src/modules/settings/settings-registry.ts). A page lists its tabs there too; tabs other than the first are not hub cards but are found by search and Ctrl+K (shown as "Page › Tab", linking to `?tab=`). Settings pages carry a title only — no subtitle.
  - **Grouped pages with tabs** ([SettingsTabs](../src/components/settings-tabs.tsx), open tab in `?tab=`, all tabs stay mounted so unsaved edits survive tab switches): Business profile (Details · Contact & address · Branding · Regional formats), My account (Profile & password · Appearance · Display preferences), Tax (VAT registration · Tax codes · E-invoicing), Currencies (Currencies · Exchange rates · FX accounts), Document numbering (Sales · Purchases · Inventory & projects · Banking & journals), Document defaults (Form defaults · Payment terms · Units of measure), Email (Connection · Style & signature · Templates), Books setup (Opening balances · Lock date), Users & permissions (users table, then a per-user page at `settings/users/[membershipId]` with Permissions · Approvals tabs, ready-made roles and copy-from-user). Former standalone routes redirect to their tab via `_lib/redirect-to-tab.ts`; page content shared between routes lives in `settings/_sections/`.
  - The server page decides which tabs a user sees (e.g. Lock date and Users only for administrators, E-invoicing only with the e-invoicing module).

---

## 4. Shared UI Primitives (`src/components/ui/`)

Configured via [components.json](../components.json) (`new-york` conventions, `lucide-react` icons, `cn()` class merging):

| Primitive | Source | Behavior & Key Rules |
| :--- | :--- | :--- |
| **Button** | [button.tsx](../src/components/ui/button.tsx) | Variants: `primary`, `secondary`, `ghost`, `danger`; Sizes: `default` (`h-9`), `sm` (`h-8`), `lg` (`h-10`), `icon` (`size-9`). Accepts optional `permission?: ActionKey \| ActionKey[]` and automatically hides when unauthorized via `useActionPermission()`. |
| **PageHeader** | [page-header.tsx](../src/components/page-header.tsx) | Every page title. `badges` sit beside the h1 (outside it, so the heading's name is just the title); `meta` holds lines under it (party, dates, totals); `children` are the actions; `stacked` keeps actions under the title below `lg`. `.page-header` in globals.css is outside `@layer`, so display/alignment overrides passed in `className` need `!`. |
| **Callout** | [callout.tsx](../src/components/ui/callout.tsx) | Inline notice (read-only mode, locks, test mode, things to fix, load errors). Tones `info`, `warning`, `danger`, `success`; optional leading `icon`; `role="status"` for states that change while the page is open, `role="alert"` for errors. Use it instead of hand-styled `border-*/bg-*` boxes. |
| **Badge** | [badge.tsx](../src/components/ui/badge.tsx) | Semantic tones: `neutral`, `info`, `warning`, `success`, `danger` (`h-[22px] rounded-[5px] text-[11.5px]`). |
| **Select / FormSelect** | [select.tsx](../src/components/ui/select.tsx) | The one dropdown for picking a value (see *Dropdowns* below). |
| **Combobox** | [combobox.tsx](../src/components/ui/combobox.tsx) | Searchable Radix `Popover` + `cmdk` selector with `allowClear`, `disabled`, keyboard `Escape`/`Arrow` navigation, grid cell focus advance (`onGridTabAdvance`), and automatic `@tanstack/react-virtual` list virtualization when `options.length > 40`. |
| **InfoTip** | [info-tip.tsx](../src/components/ui/info-tip.tsx) | Small muted info icon that opens on hover, keyboard focus and tap. Use for background a field doesn't strictly need; keep format rules, irreversible effects and tax/legal consequences as visible text. Place it next to a `<Label>`, never inside it. `FormField` accepts it as `info` (and still links it via `aria-describedby`). The bubble renders at the page root, so dialogs never clip it. |
| **FormField** | [form-field.tsx](../src/components/ui/form-field.tsx) | Label + control + error. `hint` = always-visible text (use sparingly); `info` = InfoTip beside the label; `required` / `optional` markers. New forms use it instead of hand-built label/input/`<p>` stacks. |
| **Label** | [label.tsx](../src/components/ui/label.tsx) | `required` adds a red asterisk (`aria-hidden`). Mark every field the schema or server rejects when empty, and only those; optional fields keep the muted "(optional)". Never type `*` into label text. Browser tests match these labels with an anchored regex (`getByLabel(/^Customer/)`), not `{ exact: true }`. |
| **SimpleList** | [simple-list.tsx](../src/components/simple-list.tsx) | A whole list whose rows are all loaded: search, filters with chips, sorting, columns, density, CSV and pages, with its state in the address. Use it for every new list of that kind; lists with row selection or server paging put the same pieces together themselves (`invoice-list-table.tsx`, `einvoice-register-table.tsx`). |
| **LogList** | [log-list.tsx](../src/components/log-list.tsx) | A log as the same list, filtered, sorted and paged by the server from the address (`loadLogListParams`). The activity log, the audit log and the error logs use it; give any new log its columns and filters, never cards or a timeline. |
| **TabIndicator / TabNav** | [tab-indicator.tsx](../src/components/ui/tab-indicator.tsx) | The sliding highlight shared by every horizontal tab bar. `TabsList` renders the pill version itself, so every Radix tab bar animates; `TabNav` is the underline bar for record pages (link tabs move the line on click, before the next page arrives; modifier clicks don't). The first placement never animates, and reduced motion turns it off. Tab buttons have no focus ring: the focused tab is always the active one. New tab bars use `Tabs` or `TabNav`, never hand-styled `border-b-2` links. |
| **SegmentedControl** | [segmented-control.tsx](../src/components/ui/segmented-control.tsx) | Single-choice toggle that looks like `TabsList` and slides the same pill: filters, quick presets, view modes (log level, overview period, custom-field scope). Use `Tabs` when each choice shows its own panel. `value` may match no option (custom range), which hides the pill; arrow keys move and choose. Never hand-roll `isActive ? "bg-…" : "…"` button groups. |
| **Wizard / WizardProgress** | [wizard.tsx](../src/components/ui/wizard.tsx) | In-page multi-step card (not a pop-up): numbered progress, step title, body, Cancel / Back / Continue footer. The parent owns the step index and validation; focus moves to the step heading on change. First used by Email setup. |
| **SaveBar** | [save-bar.tsx](../src/components/ui/save-bar.tsx) | The one save bar for settings forms: sticky at the bottom, "Save changes" enabled only when dirty, optional "Discard". Pair with `useUnsavedChanges`. |
| **SettingsTabs** | [settings-tabs.tsx](../src/components/settings-tabs.tsx) | Tabs for a settings page that groups related areas; the open tab is kept in `?tab=` (first tab omitted). The server page passes only the tabs the user may see. |
| **RichTextEditor** | [rich-text-editor.tsx](../src/components/ui/rich-text-editor.tsx) | Tiptap editor for emails and signatures: bold, italic, underline, lists, quote, link, image by web address, undo/redo. Seeded once from `defaultValue` (remount with `key` to reset). `imageUpload` enables uploads (shrunk in the browser by `src/lib/image-upload.ts`, limits in `email-image-limits.ts`). Output is cleaned again on the server with `sanitizeEmailHtml`; uploaded images are sent as inline (cid) attachments. |
| **RichTextToolbarButton / useEditorRerender** | [rich-text-toolbar.tsx](../src/components/ui/rich-text-toolbar.tsx) | Shared toolbar button (keeps the selection on click; `size="sm"` for compact editors) and the hook that re-renders a toolbar on each editor transaction. Used by both Tiptap editors. |
| **RichDocField** | [rich-doc-field.tsx](../src/modules/document-sections/components/rich-doc-field.tsx) | The one Tiptap editor for text printed on documents (section text, terms). It shows every tool everywhere: headings, marks, colours, numbering styles, indent, alignment, undo and tables. Forms get it through `useDocumentSectionSlots` (sections and terms), Settings → Terms directly. `asTable` ("Show as table"): the tables in the text reach the sides of its box, as the merged frame of the PDF does (`framedParts`, `framedTextHtml`). Stores sanitised editor JSON (`rich-text.ts`), never HTML, so the PDF and the on-screen document draw it without trusting markup. A tool or node is added in three places: `rich-doc-extensions.ts` (editor), `rich-text.ts` (what is kept) and `layout-html.ts` `richDocHtml` (PDF). Tables: size picker under the toolbar's Table button, handles on the table ([rich-doc-table.tsx](../src/modules/document-sections/components/rich-doc-table.tsx)); widths are shares of the table, and the "#" column and total row are worked out, not stored. Word and Excel paste: `rich-doc-paste.ts`. |
| **SectionImages** | [section-images-editor.tsx](../src/modules/document-sections/components/section-images-editor.tsx) | The pictures of a section, on every document: under each its name, its own size (S, M, L) and a menu (move, new row, remove), with *All images* above when there are several. They are drawn in the rows they print in: `imageRows` in `section-images.ts` has the sizes and the rule (a picture joins the row when it fits, and its size never depends on its neighbours), which the PDF uses too (`sectionImageRows` in `layout-html.ts`). Dragging shows a line at the place they land, also in another section; the menu does the same for a keyboard or a phone. Uploads are kept by `useImageUploads` for the whole document; a form refuses to save while `sectionSlots.busy`. A page to print goes through `embedDocumentImages`: the printer has no network. |
| **LineDescriptionField** | [line-description-field.tsx](../src/components/documents/line-description-field.tsx) | A line item's description, with lists, bold, italic, underline, red and indents, on every document. `DocumentLineTable` draws it; its buttons stand in the header of the lines, which `DocumentWorkspaceLayout` provides (`line-tools.tsx`). Plain text stays an ordinary text box; the editor mounts only for the line being edited. The formatted text (`descriptionRich`) counts only while it says the same as the plain `description`, which everything else reads. For a new document, and for every new way to copy lines: `lineDescriptionShape` in the line input, `storedFormattedDescription(line)` where the lines are inserted (`description_rich`), `formattedDescription(line)` wherever stored lines become form input or print data ([line-description.ts](../src/modules/documents/line-description.ts)). Posting a draft saves it again from what is stored, so its input needs it too. `tests/accounting/formatted-text-everywhere.test.ts` goes through every path. |
| **SettingsListManager / ListRowActions** | [settings-list-manager.tsx](../src/components/settings-list-manager.tsx), [list-row-actions.tsx](../src/components/list-row-actions.tsx) | Settings lists (payment terms, terms & conditions, units of measure): a card list whose rows open on click, with an Add / Edit dialog. Every settings row ends in `ListRowActions`: a visible Edit pencil (button or link) with an "Edit" tooltip, a red Delete bin (the list asks to confirm) and a "⋯" menu for the rest (Make default, Move up/down, Activate / Deactivate, Clone, Rename). Edit and Delete never repeat inside the menu. Tables in settings (tax codes, custom fields, bank rules, currencies, users) put it in their last cell. Buttons hide without the permission or a handler; the menu hides when empty. |
| **EditableTitle** | [editable-title.tsx](../src/components/editable-title.tsx) | A page title with a small pencil that turns it into a text box: Enter or leaving the box saves, Esc cancels, empty names are refused. Passed to `SettingsShell` as `titleSlot` (PDF template edit page). |
| **TradeDocumentForm / TradeDocumentTable / TradeDocumentViewActions** | [src/components/documents/](../src/components/documents/) | The one form, list table and header actions of sales/purchase quotes and orders. A module passes a config (direction sales/purchases, labels, issued status, source-quote link; statuses, row links and totals; which header actions apply) from a thin client wrapper that keeps its exported name and props. Add behaviour here once rather than in four modules. |
| **SettlementDocumentViewActions / MoneyDocumentTable** | [settlement-document-actions.tsx](../src/components/documents/settlement-document-actions.tsx), [money-document-table.tsx](../src/modules/settlement/money-document-table.tsx) | Receipts, supplier payments and refunds: post or submit, delete draft, void, journal link; the Receipts and Payments lists with every kind of money in or out, a type filter and batch void/delete. Wording comes from `settlement-document-config.ts` (`RECEIPT_CONFIG`, `SUPPLIER_PAYMENT_CONFIG`, `REFUND_CONFIG`, `MONEY_LISTS`). |
| **MoneyKindSwitch** | [money-kind-switch.tsx](../src/components/documents/money-kind-switch.tsx) | A form whose first choice decides which fields follow: a labelled `SegmentedControl` above the form, the choice in the address so the server loads only that kind, and what was typed carried over without the unsaved-changes question. Not shown when one choice is left. |
| **NoteDocumentForm / NoteDocumentTable / NoteDocumentViewActions** | [src/components/documents/](../src/components/documents/) | Sales credit notes and debit notes: one form (party, source invoice, credited/debited lines, credit-only reason and e-invoice reason code), list and header actions, configured per module; the credit note's e-invoice source lock hides Edit/Void. |
| **CancelOrCorrectDialog** | [cancel-or-correct-dialog.tsx](../src/components/documents/cancel-or-correct-dialog.tsx) | The one way to cancel or correct a posted sales or purchase invoice, from its More menu or its row menu. Two `ChoiceCard`s, one question when both ways are open, the server's sentences in a `Callout`, a reason. When nothing can be done it says what to do first and has no confirm button. Mount it when it opens. |
| **InvoiceListTable** | [invoice-list-table.tsx](../src/components/documents/invoice-list-table.tsx) | The sales and purchase invoice lists (filters, columns, row menu, batch post/void/delete/ZIP/CSV, totals). The sales wrapper adds e-invoice and custom-field columns and the batch email button. The two invoice forms stay separate. |
| **PartyTable** | [party-table.tsx](../src/modules/shared/party-table.tsx) | Customer and supplier lists; each wrapper adds its own columns (Phone / Outstanding) and metrics. |
| **OlderRevisionBanner / MakeRevisionCurrentButton** | [src/components/documents/](../src/components/documents/) | On an earlier revision of a quote or order: the banner links to the revision that is current now; the button (edit + approve) makes the viewed revision current again. |
| **Input / Textarea / control-styles** | [input.tsx](../src/components/ui/input.tsx), [control-styles.ts](../src/components/ui/control-styles.ts) | One control look (border, focus ring, invalid, disabled) for every text-like field. Date/time fields open their picker on a click anywhere in the empty part of the field (the date text stays editable) via [DatePickerAssist](../src/components/date-picker-assist.tsx), mounted once in the root layout. |
| **ChoiceCard / ChoiceCardGroup** | [choice-card.tsx](../src/components/ui/choice-card.tsx) | Large single-choice options (letterhead, layout, provider). `role="radio"` cards in a `radiogroup`; selection is a primary tint plus an inset primary ring — borders stay neutral app-wide (`* { border-color: var(--border) }` in globals.css), so never mark selection with `border-primary`. Extra preview content goes in `children`. |
| **Slider** | [slider.tsx](../src/components/ui/slider.tsx) | A whole number picked by dragging (PDF spacing, row height): a native range input in the primary colour, small up/down arrows (one step per click) and its value beside it ("24 pt"). `onValueChange` follows the thumb and the arrows for a live preview; `onValueCommit` fires once on release (pointer up, key up, blur) and on each arrow click, when the value changed, so a drag saves once. Wrap it in `FormField` for its label. |
| **ReorderList** | [reorder-list.tsx](../src/components/reorder-list.tsx) | The one list the user puts in order: drag the grip, the row's arrow buttons, or Alt+↑/↓; Escape cancels a drag only. `renderItem` draws the row, `renderBelow` adds content that moves with it (a nested list). Used by the "Columns" chooser, the chart of accounts' Arrange dialog and Customize menu. Move up / Move down in row menus use `moveBesideShown` from [reorder-list-model.ts](../src/components/reorder-list-model.ts). |
| **Switch** | [switch.tsx](../src/components/ui/switch.tsx) | On/off for a setting that applies as a whole (`checked` / `onCheckedChange`, `role="switch"`). Use `Checkbox` for items inside a list or a form saved separately. |
| **CheckboxField** | [checkbox-field.tsx](../src/components/ui/checkbox-field.tsx) | The one "checkbox with text" row: `Checkbox` + normal-weight `label` (clicking it toggles; it is the accessible name) + optional muted `description` (linked via `aria-describedby`). Takes every `Checkbox` prop (`checked` incl. `"indeterminate"`, `onCheckedChange`, `defaultChecked`, `id`, `name`, `value`, `disabled`, `aria-*`), so it drops into a react-hook-form `Controller`; `disabled` dims the whole row. `className` styles the row only (spacing, `text-xs` in compact toolbars). Never hand-build `<label><Checkbox/> text</label>`; table-row selection boxes stay a bare `Checkbox` with `aria-label`, and large options are `ChoiceCard`s. |
| **PasswordInput** | [password-input.tsx](../src/components/ui/password-input.tsx) | `Input` with a show/hide button; accepts `register(...)` and a ref. The one password field for sign-in, setup, reset, invites, profile and SMTP. |
| **Dialog / Sheet / ConfirmDialog / DropdownMenu** | `src/components/ui/*.tsx` | Radix dialog, side sheet, the one confirm prompt, and row/action menus. |
| **Checkbox / Popover / Tabs / Tooltip** | `src/components/ui/*.tsx` | Built on `@radix-ui/react-checkbox`, `react-popover`, `react-tabs`, and `react-tooltip` (`TooltipProvider` delay `250ms`) with unified focus rings (`focus-visible:ring-2 focus-visible:ring-ring`; tab buttons excepted, see TabIndicator) and `z-[70]` overlays. |

---

### Dropdowns (one look everywhere)

Every "pick one value" field uses **`Select`** ([select.tsx](../src/components/ui/select.tsx)), or **`FormSelect`** inside a react-hook-form form. It is the `Combobox` popover with the app's styling; the operating system's native select list is not used anywhere.

- **Search**: lists of **records** always have a search box, so a name or number can be typed or pasted: customers, suppliers, employees, items, accounts, tax codes, bank accounts, currencies, countries, locations, projects, and documents to link (quotes, orders, invoices). `Combobox` searches by default; on a `Select` pass `searchable`. **Fixed lists** (status, type, direction, emirate, role, %/Amount, calculation type) have no search box unless they are longer than 10 options (`COMBOBOX_SEARCH_THRESHOLD`).
- **Type or paste to search**: on a closed record picker, typing a letter or pasting text (an invoice number, a customer name) opens it already filtered; only the first pasted line is used.
- **Empty option**: an option with the value `""` ("All", "None", "Not set") becomes the placeholder and the clear row.
- **Forms**: `FormSelect control={control} name="…"` replaces `register("…")`; side effects go in `onValueChange`. Plain HTML forms (server-rendered report filters) pass `name` and `defaultValue`; the value is submitted through a hidden input.
- **Size**: `size="sm"` in compact places (the pricing box under line items, line-table cells, toolbars).
- **Groups**: set `group` on options to show them under headings.
- **Record pickers with "create new" or rich rows** (customers, suppliers, items on line items) use `Combobox` directly.
- **Menus of actions** (Add section, Add terms, row menus) use `DropdownMenu`, not `Select`.
- Options are module-level constants when fixed; labels are sentence case and match the visible field label (`ariaLabel`), which browser tests select by.
- ESLint rejects `<select>` elements and the old `SelectNative` import outside `src/components/ui/`.

## 5. Three Standardized Table Paradigms

All tabular interfaces across the application must use one of three canonical patterns:

### Paradigm A — Primary List / Data Tables
- Used by Customers, Suppliers, Sales Quotes/Orders/Invoices, Purchase Quotes/Orders/Invoices, Receipts, Payments, Payroll Employees, Payslips, Items, and Bank Accounts.
- **Implementation**: `@tanstack/react-table` wrapped in [DataTable](../src/components/ui/data-table.tsx).
- **URL-Synced Server State (`nuqs`)**: Search (`q`), status (`status`), date bounds (`from`, `to`), server sort (`sort`, `dir`), and pagination (`page`, `pageSize`) bind cleanly to URL parameters ([list-query-params.ts](../src/lib/list-query-params.ts)) so reloads, deep links, and Back navigation retain exact filters.
- **Document lists paged by the server**: describe the list in [document-list-sources.ts](../src/modules/documents/lists/document-list-sources.ts), load it with `listDocuments`, use `useUrlListState({ server: true })` and `ClientListPagination`, and pass `loadAll` to `ExportCsvButton`.
- **Custom fields as columns**: `listedCustomFields()` gives a record type's fields marked "Shows in list", `customFieldColumns()` their columns.
- **Import from CSV**: `CsvImportButton` ([csv-import-button.tsx](../src/modules/csv-import/csv-import-button.tsx)) is the one import. A new record type is an entry in `import-definitions.ts` and its save in `csv-import-service.ts`.
- **Delete for records nothing uses**: `useDeleteRecords()` and `RowDeleteMenuItem` ([use-delete-records.tsx](../src/components/batch/use-delete-records.tsx)). A new record type is an entry in `deletable-records.ts` and its table in `delete-unused-service.ts`.
- **Zero-Match Preservation**: When filters match 0 rows, `DataTable` renders its empty card **below** the active toolbar and `ActiveFiltersRow` (`FilterChip` + reset control) — never unmount search/filter controls on empty results.
- **Table Widths**: Minimum table widths use the named tokens `--container-table-sm|md|lg|xl|2xl` (32.5 / 40 / 47.5 / 56.25 / 67.5 rem, defined in `@theme` in [globals.css](../src/app/globals.css)) as `min-w-table-*`; `DataTable` defaults to `min-w-table-lg`. Arbitrary pixel widths such as `min-w-[720px]` are rejected by [table-width-tokens.test.ts](../tests/unit/table-width-tokens.test.ts).
- **Toolbar**: search, selects, `DateRangeFilter` (one button: usual periods, or two typed dates; statements use it too, with periods that end today because the end date prints), and on the right Export CSV and the Columns icon, which holds the columns, their order and the row height. What is filtered shows as chips underneath with *Clear all*.
- **Columns, Density & Totals**: Supports `data-density="compact" | "default" | "comfortable"` via `.data-table`, sticky first column (`pinFirstColumn`), column visibility toggles (`useColumns`), hover/focus-revealed `.row-actions`, CSV export (`exportCsv`), batch selection checkboxes + `BatchActionBar`, and [TableTotalsBar](../src/components/table-totals-bar.tsx) showing DB-wide multi-currency totals rather than page-only sums.

### Paradigm B — Editable Document Line-Item Tables & Workspace Layout
- Used by Quote, Order, Invoice, Purchase Invoice, Credit Note, and Debit Note editors.
- **Workspace Structure** ([document-workspace-layout.tsx](../src/components/documents/document-workspace-layout.tsx)):
  1. Top `.form-section`: Counterparty, Document Dates, Currency/FX, Reference header fields.
  2. Middle `.form-section`: Full-width line items workspace ([DocumentGrid](../src/components/documents/grid/document-grid.tsx) / [DocumentLineTable](../src/components/documents/document-line-table.tsx)) with column visibility toggles, multi-row TSV spreadsheet paste (`parseTSV`), and `@tanstack/react-virtual` row virtualization above `25` lines.
  3. Line items header: title on the left, [LineColumnsMenu](../src/components/documents/document-column-toggles.tsx) ("Line columns") on the right.
  4. Custom sections above/below the lines and the Terms & conditions editor at the end, all from [useDocumentSectionSlots](../src/modules/document-sections/components/document-section-slots.tsx) (every commercial document; values `contentSections` / `termsSections`, input shape `documentSectionsShape`, storage `documentSectionColumns`).
  5. Bottom split (`lg:grid-cols-[1.25fr_0.75fr]`): [DocumentPricingOptions](../src/components/documents/document-column-toggles.tsx) (Default tax, Amounts are tax inclusive, Discount on total) and custom fields on the left; sticky `IsolatedDocumentTotals` on the right (Subtotal → Discount → Taxable amount → VAT → Total).
- **Form actions** ([document-form-footer.tsx](../src/components/document-form-footer.tsx)): `DocumentFormFooter` is the end-of-form row used by every form — Cancel and the save button(s), right aligned in the page like the customer form, no sticky bar, no repeated total or status. Commercial documents use `DocumentSaveButton`: "Save draft" for drafts, "Save changes" for issued/posted documents; issuing, posting and submitting for approval happen on the document page. Documents without a post action on their page (delivery notes, goods receipts, stock adjustments, payslips aside) keep Save draft + Post buttons. Settings pages keep the pinned `SaveBar` (appears only with unsaved changes).
- **A form that saves a record uses `useSaveForm`** ([use-save-form.ts](../src/hooks/use-save-form.ts)) instead of react-hook-form's `useForm`: the save buttons stay busy from the first click until the page is left, so a double click never makes two records, and work again when the save is refused. A form with its own busy state does the same: end it on a refusal, not on success. A dialog or side panel ignores clicks while it fades out (`closingGuard` in [dialog.tsx](../src/components/ui/dialog.tsx)), so one that closes after saving needs nothing more. `double-click-save.spec.ts` clicks through the forms.

### Paradigm C — Read-Only Detail & Financial Report Tables
- Used by Document Paper Views (`DocumentViewLayout`), Activity Logs, Statements, Trial Balance / P&L / Balance Sheet, and HR Payroll EOSB breakdowns.
- Applies `.data-panel` and `.data-table` styling without inline row-selection checkboxes, pairing clickable source numbers and comparative drill-down triggers with semantic `StatusBadge` indicators and aligned `.col-numeric` figures.
- **Detail-page tabs**: `DocumentViewLayout` shows *Document View (Paper)*, *Operational & Ledger* and any module tab passed in `extraTabs` (e.g. *E-invoice*), with an optional status dot. The open tab lives in `?tab=` so header badges, list cells and reloads open it; keep secondary information (history, technical detail, integrations) in a tab rather than above the document. A header badge that summarises a tab links to it (`?tab=…`), and a one-line notice above the tabs appears only when the user must act.
- **Report tables**: `ReportSortHeader` ([report-sort-header.tsx](../src/components/reports/report-sort-header.tsx)) is a column title that sorts through the address, so CSV, PDF and saved views follow it; `ExpandableReportRows` ([expandable-report-rows.tsx](../src/components/reports/expandable-report-rows.tsx)) is a summary row that opens to its parts.
- **Progress trackers** reuse [DocumentFlowStepper](../src/components/documents/document-flow-stepper.tsx) (`completed`, `current`, `pending`, `skipped`, and `error` for a step that ended badly). A step says its state once, and the strip leaves out what has its own card below (the journal entry).

---

## 6. Settlement Allocation & HR Payroll Conventions

- **FIFO Settlement Allocation** ([settlement-allocation-form.tsx](../src/components/documents/settlement-allocation-form.tsx) & [settlement-allocation-math.ts](../src/components/documents/settlement-allocation-math.ts)):
  - Shared by receipts, payments and the refunds of both sides (`kind`); the wording of each is in `COPY`.
  - A refund takes its whole amount from the credits listed: typing the amount fills the lines oldest first, typing a line sets the amount. More than there is, or no credit at all, is refused with a sentence and a link to the note that makes credit. Parties with credit come first in the list, with the amount beside the name.
  - `allocateFifo()` orders open documents strictly by `dueDate ASC` → `invoiceDate ASC` → `documentNumber ASC`, filtered to active settlement currency, displaying exact **Allocated** vs. **Advance / Unallocated Surplus** vs. **Over-allocated** states cleanly.
  - Money already refunded from the receipt or payment being edited (`refundedMinor`) is shown as *Refunded* and is no credit.
- **One name per thing, for money**: the account is *Paid into* (money in) or *Paid from* (money out) on every form, panel, window and list; the button that saves is *Post receipt*, *Post payment* or *Post refund*, whoever it is for, and the message *Receipt posted*, *Payment posted* or *Refund posted*. An employee's advance is given (*Give advance*). A supplier's invoice is a *purchase invoice*; *bill* is only the uploaded paper that is read with AI.
- **HR & payroll**: employees, payslips, salary payments and advances are ordinary lists and pages (Paradigm A/C); amounts use the business currency (`formatMoney(minor, currency)`). A month of payslips is a list too: nothing is typed in it, a row opens a side panel ([month-pay-sheet.tsx](../src/modules/payroll/components/month-pay-sheet.tsx)), and one item for many people is a dialog. A salary payment is a table of ticked rows with a total under it: the page carries the first 40 rows and the browser draws the rest (`useRowLimit`), because every row has fields.
- **A month** is chosen with `MonthInput` ([month-input.tsx](../src/components/ui/month-input.tsx)), never typed; it is stored as `YYYY-MM`.
- **A message above a long form** whose Save is at the bottom: `<FormError reveal />` brings it into view.
- **A dialog or side panel where people type a lot** closes through `useGuardedClose(dirty, onClose)` ([use-guarded-close.tsx](../src/hooks/use-guarded-close.tsx)): Escape, the backdrop and Cancel ask before anything typed is lost.

---

### Page or dialog for create/edit

- **A page with its own URL** (`…/new`, `…/[id]/edit`) when the record is a document or a party, has more than one section or a line table, or takes more than a minute to fill in: quotes, orders, invoices, notes, receipts and payments, cheques, bank accounts and transactions, customers, suppliers, items, locations, projects, employees, payslips, advances and salary payments. People need to reload, share the link and come back to it, and leaving with unsaved changes asks first.
- **A dialog** for small reference data edited from its list, with a handful of fields and no sub-lists: departments, payslip items, a salary, a leave, bank rules, tax codes. Save closes the dialog and the list refreshes.
- **An inline add row** above the list when an entry is only two or three fields: units of measure, payment terms.
- **A side sheet or dialog** for a quick action on the record you are looking at that starts from it and returns to it: record payment, apply credit, repay an advance, WPS file, email.
- **Never** put a document with a line table in a dialog, and never open a dialog on top of another dialog — open the page instead.

## 7. Wording

- Sentence case for buttons, titles, tabs and labels ("Save changes", "Test connection").
- "Save changes" saves edits; "Create …" creates a record; avoid "Update …" and "Submit".
- Say what the user will notice, not how it works: no "SMTP handshake", "driver", "simulation", database names, account codes or raw error text. Put raw errors behind "Show details".

## 8. Loading and errors

- No route-level `loading.tsx`: pages are fast, and a skeleton on every click feels slower. The current page stays until the next is ready; [NavigationProgress](../src/components/navigation-progress.tsx) shows a thin top bar only when navigation takes over 300 ms.
- Import `Link` from `@/components/ui/link`, not `next/link`: it preloads the page when the pointer rests on the link, so clicks feel instant. Use a plain `<a>` for downloads and API routes.
- Use a Suspense skeleton only inside a section that is genuinely slow (heavy reports, charts), so the rest of the page shows immediately.
- Route `error.tsx` files use [SectionError](../src/components/section-error.tsx) with a plain section name; technical details stay behind "Show details".

## 9. Accessibility & Motion

- Semantic `<button>`, `<th scope="col">`, explicit `aria-label` on `Combobox` triggers/search inputs, and Radix dialog/popover focus trapping ensure full keyboard and Playwright accessibility-locator compatibility.
- Interactive row and control transitions stay brief (`120ms ease`) and respect system reduced-motion preferences (`@media (prefers-reduced-motion: reduce)`).
- Motion is subtle and short: hover and press 75–150 ms, popups 100–180 ms in, dialog and sheet exits 100–140 ms, rows changing place 200 ms, a dropped row 240 ms. Keyboard navigation and focus rings stay instant. Everything stops under reduced motion (the global CSS rule, Sonner's own, and the check in `smooth-order.tsx`).
- Rows that change place slide there, through one pair of helpers: [smooth-order.tsx](../src/components/smooth-order.tsx) (`SmoothOrder` inside any list, `SmoothRows` for a `tbody`; `DataTable` has it) and [use-drag-reorder.ts](../src/components/use-drag-reorder.ts) (`useDragReorder`, with [DragGrip](../src/components/drag-grip.tsx)). Do not write another drag or row animation, and always offer *Move up* / *Move down* beside a drag. `useChosenOrder` shows a dropped order at once while the server saves it.
- Digits are tabular everywhere (set on `body`; page headings excepted), so no `tabular-nums` is needed on new markup.
- Main action buttons (create, save, post, cancel, edit, convert, record payment, add line…) shrink to 97% while pressed. `Button` does this by default for `primary` and `danger`; pass `press` on a secondary or ghost main action and `press={false}` on a primary filter or tool button. Icon buttons and anything that opens a menu, dropdown or popup (`aria-haspopup`) never press. A loading button keeps its width (spinner over a hidden label).
- Dialogs, sheets and tooltips animate in and out; popovers, comboboxes and dropdown menus animate in and close instantly (`erp-*-animate` classes in `globals.css`). Do not add exit animations to popovers or menus: a popup reopened during its fade is reused without moving focus into it, so keyboard users lose their place.
- Document lines slide when dragged, moved, added or removed (`SmoothOrder` in `document-grid.tsx`). A line moved from its menu gets a short tint. Above 25 lines the grid is virtualized: rows do not animate and move from their menu only.
- Drawn PDF pages (the document paper view, the starting-design pictures, the Simple editor page) change in place through `morph-dom.ts` / `MorphFrame` (document-templates): only changed nodes are replaced, the paper view cross-fades inside its frame (180 ms) and eases its height. A whole-page view transition (`withViewTransition`, 180 ms, set in `globals.css`) is kept for occasional changes such as picking a starting design, never for typing or ticking.

### Toasts

- Import `toast` from `@/lib/toast`, not `sonner` (lint enforces this). It sets lifetimes per type (success 4 s, info 5 s, warning 8 s, error 10 s, 10 s minimum with an action) and replaces an identical toast already on screen instead of stacking a copy.
- Toasts are a readable list (`expand`), **bottom-right** (owner's choice, 10 Dec 2026), 340 px wide, on the normal surface with a coloured icon and no coloured edge or fill; they grow out of the corner slightly on arrival (off with reduced motion). Success toasts leave after 4 s because they can sit over the last row "⋯" menus. Short confirmations have no trailing full stop ("Receipt posted").
- Approvals are switched off for now (ARCHITECTURE, section 3). When on: approving a submitted document is one button everywhere: **Approve** (the queue and the document banner); rejecting asks for a reason.
- One toast per operation: give long jobs a fixed `id` and go loading → success/error under it; put details (failed documents, links) in `description`, not the title.
- Prefer inline errors for form validation; use toasts for the outcome of an action.
