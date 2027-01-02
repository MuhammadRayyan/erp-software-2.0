# Changelog — UAE Manager

All notable changes since the original `erp-software-2.0-antigravity-edits` upload. Grouped by development wave and modernization sprints.

Full historical task detail is retained in [history/WORKLOG.md](history/WORKLOG.md) and the remaining point-in-time archive index in [history/README.md](history/README.md).

## Unreleased (Walk through the whole app: every path from a new business to the first closed month; edits overwrite and keep a History; business schema v105)

Where a line here differs from an older entry below, this one counts. In short: *Cancel* and *Credit note* replace *Cancel or correct*, a document is *cancelled*, no longer *void*, *Convert* opens the next form instead of a window, refunds take the payment and receipt numbers, and other currencies are off until someone switches them on.

### After the owner's test of 2 January 2027

Where a line here differs from one below, this one counts.

- **Overview:** *This month*, *Last month*, *This quarter*, *This year* and *All dates* stand on the page again, with the date button beside them for other periods.
- **Accounts** is the name of the bank and cash accounts again, in the menu and on the page. The lists of accounts show one balance; what it becomes *with later entries* stands on the account's own page. Its Details are fields under each other.
- **Ticked rows:** in a salary payment, and in a receipt or payment with many invoices, the buttons float at the bottom of the window while something is ticked, and settle in their place at the end of the form.
- **An expense is described on its lines only.** The text above the lines is gone.
- **Document pages** start with the paper: customer, dates and total no longer stand above it. They are in *Details*, with the project, the reference and when it was emailed. An invoice says its *Balance due* beside its status. *Made by* is gone; the activity log has it.
- **Convert** is a button of its own on every document that leads to another one, never an entry under *More*. Linking a delivery note (goods receipt) that exists already is in *Details*: *Add delivery notes*.
- **Credits** is a tab of customers and suppliers again: each receipt, payment or note with something unused, with *Use on an invoice* and *Refund*.
- **A cancelled document can be deleted:** invoices, credit and debit notes, delivery notes, goods receipts and stock adjustments. Its links go with it, and its number isn't given out again. It stays when it was emailed or sent as an e-invoice, when a note or refund is made for it, or when it left the books or the stock on a later day.
- **Deleted documents** is a tab of the activity log: everything deleted after it was posted, each with the full copy its history keeps. Shortening the activity log doesn't touch it.
- **Inventory items** have one *Stock* button: Receive, Deliver, Adjust, Transfer. A location has *Adjust stock* once, and *Transfer* on its items.
- **Email templates:** the look, the text for each document and the signature are on one page, beside the email as it will arrive.
- **The logo** is uploaded in *Business details → Details*. PDF templates and email signatures take it from there.

### Editing, History and closed months

- **One document, one journal entry.** Editing a posted document overwrites its entry, which keeps its number. No more *earlier version* and *reversal* lines in the journal, the ledger and the VAT lists. Old ones move into the history; no figure changes.
- **History** on every posted document: who changed what and when, from what to what. *Earlier versions* shows the document in full as it was. Nobody can change or delete it, and nothing is saved when it can't be written.
- **Delete** for receipts, payments, refunds, other money, transfers and journal entries, one or many. Invoices, credit and debit notes, payslips and stock papers keep their number and are marked *Cancelled*.
- **The day something is cancelled** is its own day while that month and its VAT return are open, else today. The window shows the day and lets it be changed. VAT is never taken back before the tax date, and stock goes back on the same day as its cost.
- **An invoice the customer has by email** asks once on *Save* when its total, VAT, customer or date changed: *Correct it with a credit note* or *Just change it and email it again*. Words, reference and due date never ask.
- **A paid invoice can be lowered,** sales and purchases; what was paid above it becomes unused money. When it goes to another customer or supplier, the form asks whether the money moves too.
- **Words can always be changed:** reference, description, files and due date, also in a closed month or after a filed VAT return. What is held is grey before you type, with one line that says why and what to do.
- **A supplier's invoice of a closed month** asks "Book it on 1 Dec 2026?" It keeps its own date; books, ageing, statement and VAT take the first open day, and its page says *Booked on*.
- **Open for a while** (*Settings → Close the books*): an administrator opens closed months with a reason, for themselves or for everyone, until the end of today or for 3 or 7 days. They close by themselves, and the page lists what was changed meanwhile.
- **Two people on one record:** the second save no longer undoes the first. It says who changed what, and *Show the new version* and *Continue* keep both changes.

### Sales and purchases

- **Cancel** and **Credit note** are two entries on a posted invoice. *Cancel* takes it out, or issues a credit note for all of it when the customer has it, it is paid or its month is closed; it says which before it does it. Its tick *Make a corrected copy* opens a draft to correct. *Credit note* (*Debit note*) opens the normal form filled in with what is left, for goods that came back or a lower price. A **refund** is an ordinary payment: money that is left over stands on the note with *Refund* and *Use on an invoice*.
- **Convert** on quotes, orders, pro formas, delivery notes and goods receipts opens the next form with what is left. *Everything left*, *Percentage* or *Amount* stands on top of the new invoice. Nothing is stored before you save.
- **Nothing is billed twice.** Quotes, orders and pro formas count what was already invoiced and delivered. When two people invoice the same order, the second save says so. An order made after its quote was invoiced takes that along.
- **A part invoice says its part** under each line, "30% of 5 at AED 2,750.00", on the form, the paper and in the e-invoice. *Less: already invoiced* is a line of its own.
- **Quotes** can be declined, reopened and revised; a quote the customer holds stays in force until its revision is issued. *Expired* shows by itself.
- **Numbers:** quotes, orders and pro formas have their final number from the first save; an invoice, note, receipt or payment that is not posted is simply *Draft*. Supplier's papers go by the supplier's own number, with ours small beside it. Money and pay have names, such as *Receipt from Palm Court*.
- **Credit notes have a reason,** as the VAT law asks. The e-invoice gets its code by itself.
- **Purchase quotes** are the offers you received; the tick *Request for prices* prints a request for quotation instead.
- **Purchase invoices:** goods used before their invoice came at another price no longer leave a rest in Inventory. A goods receipt of the order that isn't on the invoice is named, with one click to add it. Files can be attached while typing. An invoice line can go to an asset account.
- **Debit notes** have the supplier's own credit note number and know whether the goods arrived or went back.
- **Payment status** is the same in badge, list, filter and Details: *Unpaid*, *Partially paid*, *Overdue*, *Paid*.
- **VAT question:** a business that isn't registered for VAT starts with *No VAT* everywhere, and new documents ask until an administrator has answered. A supplier abroad without a TRN starts with reverse charge. VAT claimed from a supplier without a TRN is pointed out.
- Payment terms are chosen from the list on customers and suppliers. A customer over the credit limit is named on the form; nothing is refused.
- Emails say what is true: what is still open, or that it is paid. Drafts and cancelled documents have no *Email*. Every document shows when it was emailed.

### Printed documents

- Plain words on paper and forms: *Amount incl. VAT*, *Total before VAT*, *Balance due*. *TAX INVOICE* and *TAX CREDIT NOTE* only where the VAT law asks for it.
- *Received* and *Balance due* print whenever something was paid. Bank details print as soon as the chosen account has an IBAN. Our own quote and order numbers print only when ticked.
- *Terms & conditions* have one tick for all sales documents; a document made from another keeps that one's terms.
- Cancelled papers print CANCELLED. Totals stay together on one page. Arabic runs from the right, also in the PDF.
- A posted invoice prints the customer details it was posted with, until someone takes the new ones.

### Money and bank

- **Expense** and **Other income** are choices of *Record payment* and *Record receipt*, also under *New transaction* on an account, with *Duplicate* for the monthly rent. An expense with VAT asks for the supplier's TRN.
- **Owner's own money** can be chosen under *Paid from* and *Paid into*.
- **A typed amount fills the oldest invoices by itself.** Money that pays nothing yet has one word, *Unused*, and one step, *Use it here*, with *Undo*.
- **When a little less was paid:** *Still owed*, *Bank charge* or *Not worth chasing*. The rest is booked as a cost; VAT stays as it is.
- **Came back from the bank:** a returned payment is recorded on its day, and the invoice is open again from then on.
- **Refunds** take the next payment or receipt number. Old CRF- and SRF- numbers stay and are found.
- **A receipt without an invoice** offers *Make the invoice*, because VAT is due when an advance comes in.
- **Bank statements** are read as the bank gives them, with a preview of every row that is left out and why. *Delete import* takes a wrong file back. Bank rules never book money a second time.
- **Reconciliation** works without a file too: type the balance, tick the entries. *Undo* opens the newest completed one again. An account that had money in it before can be reconciled.
- **Accounts:** a new business starts with *Bank* and *Cash*. Every bank account has a *Starting balance* with its day. The IBAN is optional, and stands on one account only. Balances count up to today, with later entries named below.
- **Cheques** have their own words and one next step.

### Other currencies

- **Off for every business,** with one switch under *Settings → Currencies*. Documents that are already in another currency can still be opened, edited, paid and refunded. No figure changes either way.
- While they are on: the rate stands beside the currency and can be typed; a typed rate stays on its document; a rate more than 2% from the last one asks once; a receipt shows the dirhams that arrived; an emptied foreign account closes its rest as exchange gain or loss.

### Employees and payroll

- **Leave shows in the balance at once,** also a balance entered for a day still to come. Maternity, parental, bereavement and study leave are kinds of their own, and the tab counts sick days at full, half and no pay.
- **Overtime in hours:** normal, at night, on a rest day or holiday, worked out on the basic salary.
- **Paid too much** in an earlier month comes off by at most 20% of the pay a month.
- **One final payslip per person** with gratuity and unused leave, checked again when it is posted. *Left* begins the day after the leaving date.
- **Pay stays with payroll:** without that right the books show one line *Payroll* for each day and account, with the same totals.
- UAE and GCC nationals start without gratuity, because they come under the pension law. The import takes more columns.
- A deduction that stands under Earnings, or the other way round, is no longer posted.

### Stock, items and projects

- **Track stock** is a tick on each item. Without it, buying the item is a cost at once and nothing speaks of its stock; delivery notes and goods receipts work as papers. Items that ever moved are ticked already; no figure changes.
- Services never ask for stock. Where no stock is kept, no screen mentions it.
- A cancelled stock paper no longer holds the ones before it.
- **Projects:** *Collected* and *Paid* are less refunds, credit notes count for the project on their own lines, and *Income* and *Expenses* open every entry behind them.

### Accounts, VAT and reports

- **VAT return:** *Documents* counts documents, sales without an emirate have a row of their own, and only sales and purchases are in the VAT records. After reopening a filed return the page shows what was filed and what differs now. VAT periods can be changed until they are finalized for the first time.
- **VAT emirate:** a posted invoice keeps its emirate. Saving one in the VAT details gives it to sales in open returns that have none.
- **FTA audit file:** purchases carry the supplier's number and the date on the paper.
- **Reports** stand in four groups, open on *this year* and have one date button that remembers your choice. Everything counts up to today and says when later entries are left out. The CSV is the report, with totals. Saved views are gone.
- **General ledger, receivables, payables and statements** have balances brought forward, totals for each customer and supplier, and a link to each document.
- *Change accounts in bulk* (was Find & recode) and *Exchange rates at month end* (was FX revaluation) open from the chart of accounts and the journal.
- The balance sheet says *Profit this year* and *Profit of earlier years*. The financial year counts everywhere.
- Accounts with something on them can't be made inactive, and no two can have the same name.

### Users, settings and the first day

- **Ready-made roles:** Sales, Purchasing, Bookkeeper, HR & payroll, Storekeeper, Outside accountant. People who are in already keep exactly the rights they have. The bookkeeper makes the VAT return; marking it as filed stays with administrators. Purchase prices are hidden from whoever has no right to them, also on paper and in the history.
- Nothing leads to a refusal any more: where somebody may not go, there is no link or button.
- **Settings** has four groups: Business, Documents, Money and tax, Payroll. *Defaults* is one page. Old links still work.
- **Get started:** a new business shows six steps on its Overview, a short menu, plain account names and ten accounts for everyday costs. Existing businesses keep theirs.
- **E-invoicing** shows nowhere while it is off. When it is on, everything missing is named at once, with a link to the field. *Private person* takes a customer out of it.
- **Signing in:** 100 sign-ins from one address in 15 minutes; five wrong passwords stop that one account, no longer the whole office.
- **Approvals are gone for good.** Hidden since 28 December, the process is now out of the program: queue, rules, *Always needs approval*, its emails and the bell. Who may post does so alone; who may not keeps a draft. What still waited is a draft.
- **Activity log** says from what to what for changes of settings. Old activity is deleted only by hand, by an administrator.

### Forms, lists and words

- **Nothing typed is lost:** every form keeps its text until it is saved, after Back, a refresh, a lost connection or an ended session. Forms lead back to where they were opened.
- **Numbers and dates are easy to type.** "8,665.25" and "AED 8,665.25" are understood; every date field shows 29 Dec 2026 and takes the day first.
- Forms stand in white cards, and empty lines go by themselves. The first customer or supplier can be added from the form.
- Lists fit a laptop, keep long names in their column, and offer in the row what the page offers. Every list has *Export*, for all that matches.
- **Search** finds the customer's PO number, the supplier's number, a total, a bank account by IBAN, reports and settings.
- **Overview:** each card opens a list with the same total.
- One word for one thing: *Cancelled*, *Issued*, *Bank & cash*, *Save*, *Export*, *Keep it*.
- On a phone, lists and document lines show what matters, and forms stay on the screen.

### Speed

- **The forms for receipts, payments, credit and debit notes, delivery notes and goods receipts** load the documents of the chosen customer or supplier only. With 5,000 open invoices the receipt form is 0.1 MB instead of 1.6 MB.
- The email window, and the new-supplier form of an uploaded bill, load when they are opened. Every document page loads less, and all pages are within their limits.
- The Overview and the search ask the database less.

### Fixed on the way

- A page could load itself a second time just after it opened, and a list opened while a new form was still starting closed again.
- A refused save could empty the VAT registration form, and saving again then stored *Not VAT registered*.
- A reopened VAT return couldn't be corrected while a later one was finalized, and one that was filed and reopened counted as overdue.
- *Change accounts in bulk* lost the project of an invoice when only an account was changed.
- In the side window *Record receipt* or *Record payment* the money always went to the main bank account, whatever was chosen.
- Equal payments on one day in a bank file: only the first was imported.

### Database

- Business schema v104 and system schema v19 take the tables and the mark of the approval process out, v105 the five empty tables that were meant for receiving e-invoices.
- Business schema v96 to v103: VAT rows of other money without VAT are taken out (v96), history and opened months (v97), employees (v98), parts of sales documents (v99), closed rests of invoices (v100), *Track stock* (v101), the switch for other currencies (v102), the date on a supplier's paper (v103). Sales without an emirate in open returns get the one of the VAT details (v97). No account balance or VAT total changes.
- Steps 66 to 85 are folded into the starting schema. Backups since the release of 25 December 2026 still open; older ones need the release of 28 December first.

### Tests

- Sixteen browser test files that repeated others are gone. What only they checked is tested without a browser.

### Known

- A Manager.io import reads every amount as AED.

## 2026-12-28 (One form for receipts and payments, refunds, delivery notes linked from the invoice, Cancel or correct; business schema v95)

- **Approvals are put away for now.** The approval queue, the approval rules, *Always needs approval* and every "Submit for approval" are gone from the screens, and nothing asks for an approver any more, whatever the lines below say about it. Rights stay: whoever may not post keeps a draft. Documents that were waiting are drafts again. The notification bell is hidden too: every notification was about an approval. In *Users*, the right called *Approve* is now called *Post*, which is what it does: post and issue. The process can be switched on again later.
- **Record receipt** asks *Received from* customer, supplier, employee or other; **Record payment** asks *Paid to* supplier, customer, employee or other. The open documents of the one chosen are listed: invoices, purchase invoices, the credit to pay back, unpaid payslips, or an employee's advances. What was typed comes along when the choice changes. *Other* is for owner's money, bank charges, deposits: a name and an account.
- **Refunds are documents of their own.** Money back to a customer, or from a supplier, can take several receipts, payments and notes at once. Typing the amount spreads it over them, oldest first. A refund has a page, a number (*Settings → Numbering*), a PDF, email and attachments, can be edited and voided, and follows the approval rule of payments (to a customer) or receipts (from a supplier). The *Refund* buttons make the same record.
- **The Receipts and Payments lists** hold all of it, with *From* or *To* and a filter by type. Everyone sees only the kinds they have the right to. *Employee* is offered to people with payroll rights only, and what is paid to employees or comes back from them stays in the lists under *HR & payroll*.
- **Other money in and out** follows the approval rules of receipts and payments too: whoever needs approval saves a draft and asks an approver to post it. It has a PDF. Bank statement lines and bank rules are not affected. The same goes for salary payments and advances.
- **Credit and debit notes** follow the approval rules of sales and purchase invoices: whoever needs approval saves a draft and asks an approver to post it, and can't change the amounts of a posted one.
- **Bank reconciliation**: refunds are found and matched. Until now a refund on a statement kept the account from being reconciled.
- **Add delivery notes** on a sales invoice and **Add goods receipts** on a purchase invoice: tick several and save. It only links them; amounts stay. It also works on a paid invoice and after the e-invoice was sent. *Remove* takes one off again. *Fields* can print the delivery note numbers on the invoice.
- **Cancel or correct** replaces *Void*, *Cancel with credit note* and *Re-issue*, on sales and purchase invoices. It cancels the invoice, with a corrected draft copy if wanted, in the way that is allowed: it asks whether the customer has the invoice when both ways are open, and says what will happen and why. Also for paid invoices: the money becomes credit. A paid purchase invoice can be voided; its payment stays as supplier credit. The corrected copy of a purchase invoice keeps its dates while they are open, and counts once in that month and VAT return.
- Voiding an invoice takes delivery notes without stock off it; before, they had to be voided first.
- Customer and supplier pages list their refunds, and *Total received* is less refunds.
- A transaction can name who it is from or for.
- *Other* asks for the account instead of filling in Sales or General expenses, and the description is typed once: a line left empty takes the one above. Its page leads back to Receipts or Payments, and says *Receipt posted* or *Payment posted*.
- **One name for one thing.** The account is *Paid into* or *Paid from* everywhere, the button is *Post receipt*, *Post payment* or *Post refund*, also for employees and in the side panel, an advance is *given*, and a supplier's invoice is a *purchase invoice*, no longer a "bill". The refund window is the same for customers and suppliers.
- The invoice lists say *Draft* or *Void* under *Payment*, where they showed a dash. *In AED* in Receipts and Payments shows by itself only when something is in another currency; under *Columns* it can be switched on.
- A void invoice shows why it was voided, with a link to the entry that reversed it. An invoice cancelled in full no longer offers a new credit note, debit note, delivery note or goods receipt.
- Pages say things once: the journal entry, linked documents and *Paid* are no longer repeated in Details, nor the unused credit on a credit note.
- The menu marks where you are on refunds, transfers, payslip items and departments too.
- Printed documents keep the number and the dates on one line.
- *Less: advance received* on the invoice PDF now says *Less: amount received*.

Corrected on the way:
- An invoice cancelled by a credit note could be voided as well once its receipt was removed, which took the sale and its VAT back twice. The same when the credit note of a re-issued invoice was voided.
- An invoice, bill or note couldn't be voided, cancelled, corrected or edited any more once an account, VAT code, item, supplier or project on it had been made inactive. What was posted keeps what it uses, and the form shows it by name; quantities and prices can be changed too. A document that does not use it yet needs an active one. Part of an invoice can be credited at the VAT rate it was sold with. Refusals name the line and what is inactive.
- In a closed period, or with goods in stock, an invoice or bill couldn't be opened to change even the due date. The due date, reference and wording can now always be changed; the form says in one line what is held and what to do for the rest. Only an e-invoice that was sent still holds everything.
- Delivery notes and goods receipts that move no stock are no longer held by a closed period.
- *Void* for ticked invoices also voided invoices that were emailed to the customer. Emailed and paid ones are now left out, with *Use Cancel or correct on INV-…*; bills that were paid say the same.
- *Edit* was missing in the lists for paid and part-paid invoices and for posted delivery notes and goods receipts. Lists and pages now offer it alike, and where an e-invoice locks a document, its page says so.
- A cancelled paid invoice did not show its credit note and offered to be cancelled again. It now says *Cancelled with credit note*, and no longer turns up as unpaid when the receipt is taken off.
- A receipt or payment waiting for approval could be posted onto an invoice voided meanwhile.
- A bank rule with *No VAT (0%)* recorded money in as an exempt sale, and failed on money out.
- *Record receipt* and *Record payment* on a statement line opened with the first bank account instead of the statement's own.
- The list behind a cash-basis profit and loss figure left refunds out.
- The cash-basis profit and loss left salaries out. They now count on the day they are paid, with the deductions on the payslip. An advance counts when a payslip takes it back, not when it is given.
- The cash flow forecast forgot money recorded with a date ahead, such as salaries for next week: the payslip was paid and the money still in the bank. It now goes out, or comes in, on its day.
- The FX revaluation still counted a foreign purchase invoice that a debit note had cancelled, and left out what is left on credit and debit notes. It now takes the same open documents as the ageing.
- *Posted sales* on the Overview counted a corrected invoice twice. It is now less credit notes, and an invoice cancelled in full is not counted.
- *Bank & cash* on the Overview included money dated in the future, unlike the Financial summary below it.
- A cheque held or deposited for an invoice stayed on it when the invoice was corrected, so the copy stayed open after the cheque cleared. It now goes to the copy, on both sides; the window says so.
- *Record receipt* and *Record payment* on a statement line marked the line as done only for *Other*. A receipt, payment, refund, salary payment or repayment of exactly that amount in that account is now matched to it too.
- The name on *Other* money was missing in the VAT transactions report and the FTA audit file. That file also left out the supplier's TRN on debit notes and the customer's country on credit notes.
- The *Balance* column of the bank transactions report was wrong as soon as *Source* or *Reconciled* was chosen.
- On a phone, the pages of a salary payment and of an advance were cut off: *Attach file* and *Void* could not be reached.
- Editing a receipt or payment counted money already refunded as credit that is still there. It could not be used twice: such a receipt or payment can't be changed until the refund is voided.
- The suppliers list showed 0.00 for a supplier who owes you money. It now shows the same figure below zero as the supplier's page, and so does its total.
- A foreign purchase invoice corrected after its payment was voided could leave the payables ageing apart from the ledger on the days between. Its copy is then dated today.
- Anyone who may read the ledger could see what each employee earns, by name on older payslips, by Employee ID or a typed note on newer ones. Ledger entries of payslips, salary payments, advances and gratuity now only say which document and which pay item, also those already posted. Gratuity is one line for the month. Figures are unchanged.
- Someone with the right to post but not to edit saw *Post* on invoices, orders, receipts, payments, refunds and notes and was always refused. Posting a draft as it was saved now only takes the right to post; changing it still takes the right to edit.
- A draft of other money can be posted from its page (*Post receipt*, *Post payment*). Before, one had to open *Edit* for it.
- *Record receipt* and *Record payment* on the lists are shown only to people who may record one, and *Edit* on a posted document only to people who may save the change.
- Refusals say which right is missing in the words used in *Users*: "You don't have the right to post in Sales & invoicing. Ask an administrator."
- A pro forma, delivery note or goods receipt made from a quote was invoiced beside the order made later from that quote, so the job could be invoiced twice. The invoice now belongs to that order and takes what is left of it. *Convert to invoice* in the quote list does the same. A quote with several orders: a notice names them.
- The PDF of the corrected copy of a paid invoice showed no payment. It now says *Less: amount received* and what is still due. The order page counted that money as *Credited*, on both sides; it is *Received* (*Paid*).
- An invoice cancelled by its credit note was added to its corrected copy in the total at the top of the order and the quote. It is left out and shown as credited.
- Duplicating a foreign invoice with VAT from an earlier day was refused, and so was a new one filled in from a quote, order, goods receipt or supplier pro forma. A copy now takes today's rate. Copies of quotes, orders and pro formas too.
- The corrected copy of an invoice fell due on the customer's terms, often the same day. It now has as many days as the original.
- *New credit note* on an invoice put our invoice number where the customer's PO number belongs, on the PDF and in the e-invoice.
- A delivery note or goods receipt could not be saved any more once its quote was revised or cancelled.
- *New revision* was offered on an order with a delivery note or goods receipt and then refused. It is no longer offered there: edit the order.
- *Convert to order* in the quote list made the quote's validity date the delivery date of the order.
- An order without inventory items said *Delivered* and *Complete* after its first delivery note, however little was on it. It now names the notes.
- The customer page has *Credit notes*, like *Debit notes* on the supplier page, so its figures add up.
- A message such as *Draft saved* came back when the page was loaded again.

<details><summary>Technical</summary>

- Migration 95: `customer_refund_lines` and `supplier_refund_lines` (every older refund gets its one line), refund statuses draft and pending approval, `customer_refund_*` and `supplier_refund_*` numbering, `bank_transactions.contact_name`, `purchase_invoices.replaces_invoice_id` and `void_reason`. Nothing posted changes, except the texts of payroll entries, which no longer say whose they are. Read what a credit has left through `REFUND_LINES` (`settlement/refund-sql.ts`).
- `settlement/refund-service.ts` with `settlement-engine.ts`: receipts, payments and refunds share permission, approval, activity and action code. `note-credit.ts` puts a note back on its own invoice when that opens again.
- `documents/engine/`: `cancel-or-correct.ts`, `invoice-notes.ts` (notes of an invoice, one set of rules for both sides), `delivery-links.ts`.
- The two lists are sources of the shared document list engine (a paged UNION); permission scope `payments`; new kinds of money are one entry in `money-form-page.tsx`.
- `tests/accounting/figures-across-modules.test.ts` and `cheques-and-statement-lines-follow.test.ts` compare the same money across reports, lists and ledger.
- `tests/accounting/customer-credit-property.test.ts` also cancels, corrects and refunds at random and compares ageing, statements and ledger after every step.

</details>

## 2026-12-28 (HR & payroll rebuilt; business schema v94)

- **Employees** have an *Employee ID* (given automatically, `EMP-0001`, or typed), a **department** chosen from a list or added while typing, nationality, date of birth, documents with expiry dates (Emirates ID, visa, passport…), a leaving date, and any set of salary items instead of four fixed boxes. Every field can be a column and is in the CSV; few are shown at first. The employee page shows each figure once, and its payslips, payments and advances have the same search, filters and columns as everywhere. Employees can be **imported from CSV**.
- **Payslips is one place.** It opens on the month at hand with everyone employed in it. Pay is worked out live from the salary valid for that month, days of leave and advances due, so a raise or a new advance is always in it. A row opens a side panel for overtime, bonus, unpaid days, other pay or deductions and notes; *Enter amounts* does one item for many people, and a column can be pasted from a spreadsheet. One button does the next thing: *Post payslips*, then *Pay*. WPS, bank transfers and cash are paid in one step from an account each. Someone who joined or left in the month is paid for their days, the same month can't be paid twice, and what differs from last month can be filtered. *All months* shows the plain list.
- **Salary history.** A salary is valid from a month on: a raise keeps the one before it and can be entered ahead, for one person or for several at once (a percentage or an amount). Starting in a month already posted, it offers to pay the difference with the next payslip. It says how the gratuity owed changes, and that paying less needs the employee's consent. Under it: every bonus and deduction with its month.
- **Leave** on the employee: annual, sick, unpaid and other. What is left of the annual leave is worked out (30 days a year, two a month between six and twelve months). Unpaid days come off the pay of their month. When the month is posted already, the next payslip takes them off, or gives them back when the leave is deleted or changed. Unused days go into the final settlement.
- **Advances**: given to one employee, taken back from the next payslip or in monthly amounts (500, 100 a month). The short form says in words what will be deducted and until when. The amount can be changed or left out for a month; what is left shows on the advance, the employee and the payslip. Money can be handed back too. The advance prints as a form with the employee's consent and a signature line, which the Labour Law asks for before deducting.
- **Salary payments** (their own list, apart from *Purchases → Payments*): in full or in part, one line at the bank or one per employee when the bank shows them so. Payslips show *Unpaid*, *Partially paid* or *Paid*.
- **WPS file** is made from a salary payment, so it holds what was really paid, with fixed and variable pay and days of leave. What is missing is listed with a link to put it right.
- **End of service** is one entry: a list of everybody with their gratuity to date and what is set aside, a page per person for the final settlement, and a tab to set gratuity aside month by month, which can also be done while posting the payslips. UAE and GCC nationals under pension law are left out (tick box on the employee). Gratuity leaves out days of unpaid leave (Labour Law, Article 51), counts gratuity paid while still employed only once, and is kept for someone made inactive before being settled. Posting the final payslip records the last working day on the employee.
- **Payslip PDF**: earnings beside deductions, net pay in words, the advances with what is left, how it was paid, and the year so far if wanted.
- **Payslip items** and **Departments** are ordinary lists, opened from Payslips, Employees and Settings.
- **Cash flow forecast** counts salaries still to be paid, by month, on the 1st of the next one.
- **Payslips from before the update** show as paid as far as the old bank transactions to Payroll Payable had paid them, the newest ones as unpaid.
- The ledger does not name employees, because more people read it than may see salaries. (It still showed the Employee ID and typed notes until v95.)
- Payroll Payable and Employee Advances can no longer be posted to by hand once payroll is used, so they always match what employees are owed and owe.

Corrected on the way: *Other allowance* was posted to an income account; a month could be run twice; the WPS month came from the payslip's date; advances could be deducted without limit.

<details><summary>Technical</summary>

- Migration 93 adds `departments`, `employee_documents`, `employee_advances`, `employee_advance_repayments`, `salary_payments` and `salary_payment_lines`; `payslips.period` (YYYY-MM, read from the old text or the date; other text goes to the notes), `payslip_lines.advance_id` and `quantity_micros`, `payslip_items.kind` and `is_variable`. The four salary columns, the department text and `wps_enabled` of employees are moved and dropped. Nothing posted changes.
- Migration 94 adds `employee_salaries` with `employee_salary_items`, `payroll_entries` (what is typed for a month), `employee_leave`, `employees.annual_leave_days` and `date_of_birth`, `payslips.salary_minor`, `paid_days` and `leave_micros` (what a payslip's salary was made from), `payslips.last_day` (final payslip), `payslip_lines.corrects_period`, and the payslip item *Salary Difference*. Dates that are no calendar date move to the notes.
- `payroll-service.ts` is split by record under `src/modules/payroll/services/`. `pay-lines.ts` holds the whole calculation of a month's pay without the database; the month, a new payslip and the posting use the same lines (`payroll-month-service.ts`); `corrections.ts` works out what the next payslip makes up for. `docs/ARCHITECTURE.md`, *Payroll*.
- `payslips.settled_minor`: what entries from before salary payments had paid, worked out from the balance of Payroll Payable by the migration and by the Manager.io import.
- Shared: `MonthInput`; `useGuardedClose` (a dialog or panel asks before typed text is thrown away); `FormError` brings a message into view (`reveal`); document lists can be scoped to one employee (`employeeId`); `PartyTable` takes row menu entries, batch buttons and a CSV of all pages; settings entries can belong to a module; `employee-advance` is a printable document type; `payroll.attachments`.
- `/payroll/eosb-calculator` and `/payroll/gratuity` lead to the new pages.

## 2026-12-28 (A double click never saves twice)

- Fixed: a second click on *Save*, *Post* or *Record* while the next page was opening saved a second record: two receipts, transfers, invoices, customers. The button now stays busy until the page is left, in every document, money, customer, supplier, item and project form and in *New business*. Panels and dialogs that close after saving (*Record receipt*, *Record payment*, *Refund*) take no more clicks while they close, and *Duplicate* on a document makes one copy. When a save is refused the button works again.

<details><summary>Technical</summary>

- `useSaveForm` (`src/hooks/use-save-form.ts`) replaces react-hook-form's `useForm` in these forms, and `closingGuard` (`src/components/ui/dialog.tsx`) is on every dialog and side panel; `tests/e2e/double-click-save.spec.ts` covers both.

</details>

## 2026-12-28 (Formatted text and images on every document, sales invoice from a delivery note, purchase invoice from a goods receipt, row alignment on PDFs, account transfers; business schema v92)

- **One kind of section, on every document with line items.** *Add section* adds a text at once, and tables are part of the text: the *Table* button asks for the size. Menus on the table insert, move, align and delete rows and columns; "+" along its edges adds one; borders are dragged. Under the *Table* button: header row, number rows, total row, merge and split cells, cell colour. Older table sections open as such a table, with their widths, numbering and totals.
- **More formatting**, in sections, terms (on documents and in Settings) and inside table cells: three headings, italic, strikethrough, five text colours, five highlights, numbering as 1. a. A. i. I., indent, alignment, undo and redo. Tables pasted from Excel and Word stay tables.
- **Show as table** prints a section as one table: its title is the first row, text above and below a table is a row as wide as the table, and a section without a table is a title and a row of text, as before.
- **Line descriptions** can have bullets, numbering, bold, italic, underline, red text and indents. The buttons stand beside *Line items* and work on the description being edited; typing "- " starts a list.
- **Formatting stays when a document is copied, revised, posted or made into another one**, on the sales side, the purchase side, and to delivery notes and goods receipts.
- **Images, on every document with line items.** *Add image section*, under the line items, asks for the files and adds a section with them; a section with text has the same button in its toolbar. Files can also be dropped on a section or pasted. Every image has its own size: Large (the width of the page), Medium (half) or Small (a third); *All images* sets them together. Images follow each other and share a row where they fit, so a small logo stands beside a tall letterhead; *Start a new row* in an image's menu puts it below. They are dragged into place, also from one section to another, with a line showing where they land. Under each is a name, filled in from the file's name (left empty for a camera's number) and printed only if there is one. Nothing is cropped or numbered. *Show as table* works for a section of images too. Copies and documents made from another keep their images.
- **PDF: Row alignment** (*Page → Spacing* of a template, and *Fields → Spacing* of one document): top, middle or bottom for a line item's quantity, price and amounts beside a longer description. They now stand in the middle, on templates saved before too; until now, at the top.
- **Purchase invoice from a goods receipt**: *New purchase invoice* on a posted receipt and in the list's row menu fills the bill with the received quantities at the order's (or quote's) prices, discounts, VAT, project, formatting and sections. One receipt goes on one bill. Goods of the order that were billed in advance lower the price, never the quantity, and the form says how much is already invoiced or that the bill goes above the order. Posting the bill gives the received stock the bill's cost; goods already used, a closed period, a bill with fewer goods or an advance keep the old cost, and the bill's activity entry names the difference. Deleting or voiding the bill keeps the goods received and lets the receipt be billed again; a bill debited in full has to be voided first. *New goods receipt* on a bill shows only while something is left to receive.
- **Sales invoice from a delivery note**: *New sales invoice* on a posted note and in the list's row menu fills the invoice with the delivered quantities at the order's (or quote's) prices, discounts, VAT, project, formatting, sections and terms. Without an order it takes the price on the note, else the item's. One note goes on one invoice. When goods of the order are already invoiced, the form says how much and on which invoice. The note alone moves stock and cost, so a posted invoice made from it can still be edited, and voiding it or deleting the draft keeps the goods delivered (on the order too) and lets the note be invoiced again.
- **Re-issue** takes the invoice's delivery notes along to the copy; before, the copy showed the goods as still to deliver. An invoice made from a delivery note is voided when it is re-issued, not credited. *New delivery note* on an invoice shows only while something is left to deliver. When the original was cancelled with a credit note, its delivery notes go back to it if the copy is deleted or voided, or is given to another customer or order.
- **One item on a purchase order at two prices**: goods received count on the line of the order they were received for, so the next goods receipt and its bill take what is left at the right price. Before, the dearer line could be billed twice.
- *Money in & out* is now called **Account transfers**.
- **Custom HTML templates** can print the sections with their tables and images, the formatted terms and the formatted line descriptions: `{{sectionsAbove}}`, `{{sectionsBelow}}`, `{{formattedTerms}}` and `{{this.formattedDescription}}`, listed beside the code and part of the starting template. Templates saved before stay as they are.
- **Lists pasted from Word** keep their levels, their numbering (1. a. i.), a number that goes on after a paragraph, and the further paragraphs of an item.
- The example document in the template editor shows a section above and below the lines, and a formatted line.
- Fixed: a bulleted list pasted from Word into a line description became several lines.
- Fixed: a list pasted after text lost its first bullet; a PDF whose content just filled a page got an empty page after it; a save that could not be sent (no connection) said nothing, and now says so and keeps what was typed.

<details><summary>Technical</summary>

- Business migration 91 adds `description_rich` (JSON, null without formatting) to the lines of all twelve documents, and to the locks on a submitted e-invoice's lines. `description` stays the plain text that search, matching, CSV and e-invoices read. `src/modules/documents/line-description.ts` has the input, what is stored and what is read.
- Business migration 92 adds `document_images`; the files are under `attachments/document-images`, so backups and restore points have them. A section names its images by id (`src/modules/document-sections/section-images.ts` has the sizes and rows for the form and the PDF alike). Photos are made smaller in the browser (1,600 px JPEG, `preparePhoto`). An image no document names for a week is removed.
- The permission scope `documents` is a right in Sales, Purchases or Inventory; it covers uploading and seeing images.
- An e-invoice line without an item takes the first line of its description as its name, now without a list's bullet; so do the reports by item (`lineTitle`).
- `ERP_BROWSER_DEVICE` runs any browser test in another browser (Safari's engine, Firefox, a phone).
- A PDF too large for the mail server is now refused before sending, also when nothing else is attached.
- One editor for all document text (`docs/DESIGN_SYSTEM.md`, *RichDocField* and *LineDescriptionField*). The separate table grid is gone; sections of kind `table` still print and open as a text (`tablesAsFormattedText`).
- Purchase invoice from a goods receipt, no schema change: `purchase-invoices/bill-from-receipt.ts` (the form), `revalueReceiptsFromBill` in `inventory/goods-receipt-service.ts`, `planInvoiceForQuantities` in `documents/engine/order-invoicing-math.ts`.
- Sales invoice from a delivery note, no schema change: `sales-invoices/invoice-from-delivery-note.ts` (the form). Both sides share `documents/engine/invoice-from-delivery.ts` (lines, prices, notices) and `documents/engine/invoice-deliveries.ts` (link, release, move, locks), told apart by `FulfilmentSide`.
- `@tiptap/extension-table` added; `@tiptap/extension-list` replaces `@tiptap/extension-bullet-list`.

</details>

## 2026-12-27 (The look follows the login, dates on statements; system schema v18)

- **Remembered per login** instead of per browser: colour style, plain or coloured sidebar, the narrow sidebar, closed menu groups, the PDF fields panel and dragged column widths. Someone else signing in on the same computer gets their own. After the update these start once from the standard.
- **Customer and supplier statements** (the tab and the reports): the period is the date button of the lists. *This month*, *This quarter* and *This year* end today, so a statement never prints a later date.

<details><summary>Technical</summary>

- System migration 18 adds `theme_accent`, `nav_style` and `ui_state_json` to `user_settings` (empty until chosen). Business schema unchanged.
- `useUiState` reads and saves what a login remembers; `docs/DESIGN_SYSTEM.md`, *What a login remembers*.

</details>

## 2026-12-27 (Picked screen changes; no schema change)

Everything else on the screens stays as it was.

- **Sign in, forgot password, reset password**: the button and the link stand side by side; the line under the sign-in form is gone.
- **My businesses**: no search box and no drag dots (*Move up* and *Move down* are in the "⋯" menu), and the first letter instead of an icon. The account button at the top right shows the person's initials.
- **Overview**: the tabs are called *Summary* and *Charts*.
- **Lists**: the date filter is one button with the usual periods and two dates to type; columns and row height are behind one icon; filter chips end with *Clear all*.
- **Business profile → Branding**: no letterhead preview.
- **My account → Appearance**: six colour styles, a plain or coloured sidebar, light or dark, row height, and a sample line that shows the chosen typeface and text size before saving.
- **Inventory items**: *Recent movements* shows the unit value of each movement.

## 2026-12-26 (Speed: pages, checks and deploys; no schema change)

Measured on the test server with 5,000 invoices, unless it says otherwise.

- **Reports of a large business**: general ledger 9.5 s → 0.13 s, VAT transactions 3.7 s → 0.10 s, accounts receivable 1.6 s → 0.13 s, accounts payable 0.44 s → 0.05 s. They show 100 rows a page; totals, running balances, PDF and CSV still cover every row.
- **New receipt, sales credit note, payment and debit note**: 0.3–0.8 s → 0.06–0.17 s. The credit note form ran 10,000 queries, now a few.
- **First visit** loads about 30% less code, and after a deploy only the files that changed are downloaded again (before: all of them).
- **A click reads a page once**; most lists were read twice.
- **Permission checks** are 11 times faster, so every save is too.
- Records saved in the same millisecond keep the order they were written in: in lists, in the rule that stock documents can't be changed once stock has moved again, for earlier invoices of an order on e-invoices, and when invoices are posted together.
- **Deploys**: requests wait 4 seconds at most instead of 11 (and no longer waits 30 s to stop); `npm run deploy:test` deploys straight from the development machine.
- **Checks**: type check 60 s → 6 s, all unit and accounting tests 11 min → 7 min on the development machine; pull request checks 6–7 min → 3.5 min.
- The image no longer contains the source code, docs and tests.

<details><summary>Technical</summary>

- **So that it stays fast**: a speed check on every pull request (`npm run speed:check`), lint rules against the slow patterns, and the rules and open points in [ARCHITECTURE.md](ARCHITECTURE.md), "Keeping it fast".
- `src/lib/page-rows.ts` (report pages), `src/lib/compare-text.ts` (one collator), `src/core/db/access-rows.ts` (prepared access queries), `src/lib/browser-error-tracking.ts` (Sentry loads when the page is idle), `useLiveRefresh` refreshes on opening only when the page is old.
- `core/format.ts` works without decimal.js; compared with the old functions on 2.7 million amounts and dates, no difference.
- Scripts: `build-release.sh`, `deploy-direct.sh`, `compress-static.mjs`, `build-tests.mjs`, `run-shard.mjs`. See [DEPLOYMENT.md](DEPLOYMENT.md).

</details>

## 2026-12-24 (Editable receipts and payments, import from CSV, sales, purchase and cash flow reports; business schema v90)

- **Receipts and payments can be edited**, drafts and posted ones: customer or supplier, date, account, amount, what it settles, reference, description. A posted one keeps its number; its old entry is reversed on its own date and the new version posted, as on invoices (*Amended 1×*, *Posting history* on *Details*). Nothing is posted again when only the wording, or in one currency what it settles, changes. Refused: a void one, one waiting for approval, a closed period, a change that would need approval, and, with what to do instead, one that is partly refunded, was made by a cleared cheque, or is in a completed bank reconciliation. The currency and exchange rate of a posted one stay. The bank account page and bank reconciliation list only what stands now. A form opened before something else changed the receipt is refused, so it can't undo credit applied since. The activity log says what it settles now and before.
- **Unused customers, suppliers, items and bank or cash accounts can be deleted**, from the row menu, and several customers or suppliers at once. One in use stays, and the message says what uses it.
- **Import from CSV**: customers, suppliers, inventory items and opening balances have an Import button. Choose a file (or download the template), match the columns, check the rows, import. All rows go in or none; names already in use are skipped and nothing existing is changed. Bank statement import uses the same CSV reader.
- **Reports: Sales by customer, Sales by item and Purchases by supplier**, with credit and debit notes, VAT, project filter, sorting, CSV, PDF and saved views. Each shows how its total agrees with the profit and loss.
- **Report: Cash flow statement**, with money in and out of all bank and cash accounts by operating, investing and financing activities, tied to the ledger balances.
- **Custom fields on receipts, payments, delivery notes and goods receipts**: on the form, the list and the PDF; on delivery notes and goods receipts for the lines too.
- **Files can be attached** to money in, money out and bank transfers.
- **Quotes, orders, pro formas, credit and debit notes, delivery notes, goods receipts and the journal load page by page.** Search, totals and CSV still cover every page. Fields marked "Shows in list" now show on these lists too.
- **Dates on documents** (*Settings → Business profile → Regional formats*): the date format, which did nothing until now, applies to documents, statements, report PDFs and emails. They look as before until another format is chosen. The time format is gone.
- Fixed: ticked invoices no longer change when the page changes or a new invoice arrives.
- Fixed: accounts receivable and payable at a past date agree with the ledger when an invoice was settled again after its receipt or payment was voided. Until the void date the invoice shows as a credit, marked *Overpaid*.
- Fixed: the opening balances screen names the right account for a difference (Opening Balance Equity), and shows that account's full amount.

## 2026-12-23 (Tester changes, restore points, statements, e-invoices for more cases, optional stock locations; business schema v89, system schema v17)

- **Delivery notes and goods receipts are ordinary documents.** Make one from a quote, order or invoice (*More → New delivery note* / *New goods receipt*) or from nothing. Lines take free text, with or without an item; subject, sections, notes and terms work as on the other documents. The documents they are linked to print on the PDF. Prices, amounts and totals are off until you tick them under *Fields*. They need no inventory module: only lines with an item move stock, and only while *Update stock* is on. People with sales (or purchases) rights can use them.
- **Payments** is the new name of *Supplier payments*, everywhere.
- **Journal entries**: *New journal entry* in the journal (draft, post, edit, void, duplicate, attachments; own `MJ-` numbers). Receivables, payables, bank, cash, inventory and gratuity accounts are refused, with what to use instead. The VAT accounts can only be cleared to other asset or liability accounts; *Clear VAT* on a finalized VAT period opens that entry filled in, once per period. Every document that posts links to its journal entry under *Details*.
- **Customize menu**: move items and groups, make your own groups. Bigger arrows with *Expand* / *Collapse*.
- **Cheques**: *Register cheque* asks *Issue* or *Receive* and shows only the fields that fit. The receipt or payment of a cleared cheque says "Cheque 000123 from …".
- **PDF templates and Fields** work on receipts, payments and payslips too. React-PDF is gone.
- **Statements of account** are documents of their own (*Customer statement*, *Supplier statement* in *Settings → PDF templates*): one table per currency with its closing balance, on the template's logo, colours and letterhead, without what belongs to an invoice. The *Statement* tab of a customer or supplier is one view: the period, the transactions, *PDF* and *Email*, which print with the default statement template. The aging is off until that template turns it on. *Reports → Customer statement* and *Supplier statement* show the same statement. Without an end date a statement stops today; later-dated documents are counted under the table.
- **Reports print**: every report has a *PDF* and a *CSV* button (the VAT return under *Export*): what is on screen, filters included; the PDF on the business's letterhead, up to 2,000 lines. The VAT CSV files give amounts in the currency, not in fils.
- **Ctrl+K finds records**: customers, suppliers, documents, items, projects, employees, cheques, bank transactions and journal entries by number, name or reference, among what the user may view.
- **Delivery notes and goods receipts from an order's invoice** offer at most what the order still has to come, so goods already delivered against the order are not offered again.
- **Rows move instead of jumping.** Sorting a list slides its rows to their new place. Lines of a document (drag the line number), custom sections and their rows, custom fields, *My businesses*, list columns, menu items, the chart of accounts and the parts of a PDF template are all dragged the same way: the row lifts, the others make room, and it settles where it is let go; *Escape* puts it back. Short, and off for people who ask their system for less motion.
- **Digits are all the same width** in lists, boxes and totals, so amounts line up and do not shift while they change.
- **One kind of list.** The e-invoice register, *Users & permissions*, *Bank rules* and the platform admin's accounts, businesses, team and admins have the search, filters, sorting, columns, density, CSV and pages of every other list; so do the three logs (next point). In the e-invoice register you can also select rows and send them. The sales invoice list has a *Reference* column (the customer's PO number) under *Columns*, and in its CSV.
- **Logs are lists.** The activity log, the platform admin's audit log and both error logs are tables like every other list, instead of cards: search, filters by person, action, type or business, dates, sorting, columns (email, IP address and reference start hidden), density, CSV and pages. The activity log no longer stops at the newest 50 entries, its *Action* and *Type* filters offer what the log holds, and its days are UAE days. An error opens in a dialog with its likely cause and reference.
- **Money in & out** (menu, under *Accounts*): every money in, money out and transfer of all bank and cash accounts in one list, with *New transaction*. Before, they were only reachable from an account's own page.
- **Quick deploy**: the image of every pushed branch is built in the background (`quick-image.yml`), so a quick deploy takes about a minute.
- **Stock**: transfer stock between locations, and adjust it from a location. The *System* tag is gone from the chart of accounts.
- **Stock locations are optional.** With one location, no form, list, report or PDF names it: stock is simply on hand. Add a second one and *Location* shows everywhere, filled in with the default; documents made before show theirs too. A document saved without a location uses the default one, so a delivery note saved with *Update stock* off can be switched on later. *Transfer stock* shows only when there is another location to send it to.
- **Opening stock on a new item**: tick *Opening stock* and give the quantity, unit cost and date (and the location, with more than one). It is posted with the item as an *Opening Balance* stock adjustment; both are saved or neither. Needs the right to post in Inventory.
- **Opening stock posts against Opening Balance Equity**, like the other opening balances, not against *Inventory Adjustments*: stock you start with is no profit. This goes for every *Opening Balance* stock adjustment. Those already posted keep their entries until they are edited.
- **Account on a stock adjustment**: tick *Account* to post to another expense or cost of sales account than *Inventory Adjustments* (not for an opening balance).
- **Inventory locations** can be deleted while nothing was kept there (never the default one). Adding, changing and deleting one is in the activity log.
- **An invoice can be edited after a delivery note** unless that note moved stock and is not void; the same for a purchase invoice and its goods receipts. Drafts, void notes, free text and notes without *Update stock* no longer block it. The notes stay linked to the invoice's lines, and follow it to another order. The customer (supplier) can't change while a note is linked.
- **Drafts can be deleted**: bank transactions and payslips too (*More → Delete draft*). A statement line the draft was made from is free again.
- **Email** on receipts and delivery notes (to the customer) and payments (to the supplier), with their own PDF. A receipt or payment can be emailed once posted; the balance in a receipt's message is the customer's balance today. *Payment* is a new email template.
- **Activity log**: bank transactions, transfers, accounts, statements and reconciliations, employees and payslips (never the pay), delivery notes and goods receipts, opening balances, find and recode, numbering, currencies and rates, payment terms, units, email settings and templates, and VAT periods are now logged, with a link to the record.
- **The same words on both sides**: *Accept quote*, *Issue order* and *Mark as completed* for sales and purchases (a finished purchase order shows *Completed*, not *Closed*); *Void* on every document; *New credit note* / *New debit note*; *Post payslip*.
- **Backups** (*Settings → Backups*): a restore point is made every day after a change, or with *Back up now*. *Restore* puts the business back as it was, after making a backup of the present. Administrators, people given *Back up and restore*, and the platform admin (*Businesses → ⋯ → Backups*) can use it. Refused when a real e-invoice was sent since. A business with a damaged data file is closed on its own instead of stopping the server.
- **Platform admin** opens and edits the permissions of an account's team members from the account's *Team* tab, within the account's modules and features.
- **E-invoicing setup in three steps**: your details, connect (practice mode until a provider is connected), start. New *Start date*: earlier documents need no e-invoice, and those already posted from that date on are listed, never sent by themselves. Saving a customer, item, tax code, unit, bank account or business detail checks the waiting e-invoices again. The sidebar shows how many need something. An individual who is not VAT registered needs none ([Ministerial Decision 269 of 2026](https://mof.gov.ae/wp-content/uploads/2026/12/Ministerial-Decision-No.-269-of-2026-amending-MD-No.-243-of-2025-En.pdf)). *Send* and *Check again* act only on the e-invoices shown, and checking never sends.
- **E-invoices for more cases** (business schema v88; practice mode only, checked against PINT AE 1.0.5 and the UBL schema):
  - **Foreign currency**: invoices and credit notes in USD, KWD, JPY and the rest carry the exchange rate and the VAT and total in AED, as the ledger posted them.
  - **Exports**: tick *Export* on a zero-rated sales tax code (*Settings → Tax*); a sale with it is sent as an export, with the customer's address as the delivery address. New businesses start with a *Zero Rated Export* code; existing tax codes are unchanged.
  - **Customers abroad** are e-invoiced. Their *Tax number* (any format) replaces the UAE TIN on the customer form, and a Peppol ID needs its scheme.
  - **Businesses not registered for VAT**: type the TIN in *Settings → E-invoicing* step 1; their invoices go out as commercial invoices (no VAT). Registered or not is read on each document's tax date, from the registration and deregistration dates in *Settings → Tax*.
  - **A zero-rated sale to a customer abroad** waits until its tax code says whether it is an export.
  - **Part invoices of a sales order**: a later invoice names the earlier posted ones.
  - **Same tax group**: tick *Same tax group (no e-invoice)* on the customer ([Ministerial Decision 269 of 2026](https://mof.gov.ae/wp-content/uploads/2026/12/Ministerial-Decision-No.-269-of-2026-amending-MD-No.-243-of-2025-En.pdf)).
- **E-invoice delivery on a customer** has two choices: *On the UAE network* / *Not on the network*. "Deemed supply" and "Export, buyer not on Peppol" are gone; customers set to them are now *Not on the network*, and a new customer abroad starts there, unless it has a UAE TRN.
- **"Can't be made here"**: an invoice that needs an e-invoice the app cannot make is no longer listed as "Not needed". It counts under *Needs attention* and is checked again by itself; documents refused before this release are picked up after the update.
- **Invoice form**: optional *Payment method*, and one quiet line with what the e-invoice would still miss (customer, item, tax code), with links to fix it. It never blocks saving or posting.
- **E-invoice tab**: reminds to email the PDF when the customer is not on the network.
- **The same words everywhere** for e-invoices: Ready to send, Sending, Sent, Delivered, Needs details, in badges, messages, lock notices and the activity log.
- **Fixed**: a fixed discount on a document in a currency without decimals (JPY) could not be saved.
- **VAT on cash purchases**: a warning on the bill, the VAT period and the VAT data review when more than AED 100,000 was paid in cash for one purchase, or more than AED 1,000,000 in 12 months, for supplies from 1 January 2027 ([Ministerial Decision 256 of 2026](https://mof.gov.ae/wp-content/uploads/2026/12/Ministerial-Decision-No.-256-of-2026-On-the-Financial-Threshold-and-Controls-Relating-to-Disallowance-of-Input-Tax-Recovery-Where-the-Consideration-is-Paid-or-Intended-to-be-Paid-in-Cash-en.pdf)). The return itself is not changed.
- **Fixed**: editing a posted invoice kept today's tax date instead of its own; the rate of a tax code in use could be changed; a cancelling credit note carried our invoice number as the customer's PO; the cash forecast ignored debit notes and, for an earlier date, later receipts and payments; a payment's PDF named our bill number instead of the supplier's.
- **Also fixed**: a purchase order made from a quote took the quote's expiry date as its expected date; a copied bill got an invented supplier invoice number ("…-COPY") and could be posted with it, now it stays empty until you type the real one.
- **Business schema v84–v89, system schema v16–v17**: see [ARCHITECTURE.md](ARCHITECTURE.md). Existing delivery notes and goods receipts keep their stock and postings.

## 2026-12-19 (Pro formas are not linked to receipts, payments or projects; business schema v83)

- **A pro forma is just a document** (sales and supplier; owner rule 2026-12-19). No receipt or supplier payment is recorded against it: when an advance is received, issue a tax invoice for it (also for e-invoicing) and record the receipt against that invoice. Copy from and to a pro forma, and the links to its order, quote and the invoice it was copied to, stay as related information; it has no effect on the ledger, projects or reports.
- **Pro forma page**: *Record receipt* / *Record payment* are gone from the menu; the header and the *Amounts* card no longer show *Received* / *Paid* or *Still to receive* / *Still to pay*; the receipts (payments) list and the flow bar's *Payment & delivery* step are gone (the flow ends at the invoice it was copied to). The list's *Received* / *Paid* column and its CSV column are gone. Cancelling no longer mentions receipts.
- **Receipts and supplier payments** no longer show a *Pro forma invoices* card, and *Record receipt* / *Record supplier payment* no longer take a pro forma from the link.
- **Projects**: the *Advances received* summary card is gone (it counted receipts recorded against the project's pro formas). A receipt applied to a project's invoice is *Collected* as before.
- **Invoice PDF**: *Less: advance received* counts receipts allocated to the invoice and dated on or before it (no longer also any receipt that named a pro forma).
- **Business schema v83** clears the pro forma on every receipt and supplier payment that named one; nothing else about them changes (amounts, allocations, postings, ageing). Receipts and payments only: no invoice or credit note is touched, so the e-invoice locks do not apply.

## 2026-12-18 (Pro forma invoices are a document in between; business schema v80)

- **A pro forma is never locked or closed by its invoice** (sales and supplier pro formas; owner decision 2026-12-18). Statuses are *Draft*, *Sent* (*Recorded* for a supplier's) and *Cancelled*; only a cancelled one is read-only. *Mark as invoiced* and *Reopen* are gone, and so are the list's *Invoiced* filter and count.
- **Copy to invoice copies values only.** The invoice belongs to the order (or quote) as before, never to the pro forma, and it can be copied again (the rest of the order, say). The pro forma remembers the invoice it was last copied to ("copied to", the *Invoice* column and header link); copying no longer touches the order's other pro formas. Voiding the invoice or crediting it in full changes nothing on the pro forma; deleting a draft invoice just clears the link.
- **Deleting is never blocked by a pro forma**: a draft order or quote a live pro forma names is deleted and the pro forma loses the link; a pro forma with a receipt (supplier payment) is deleted and the receipt stays, untagged. A receipt or payment can be recorded against a *Sent* pro forma only.
- **Pro forma page**: the *Details* tab shows the flow bar Quote → Order → Pro forma → Invoice → Payment & delivery (goods receipt for purchases), the *Amounts* card and the receipts (payments) recorded against it; the old *Links* box is gone. *Attachments* tab added. The invoice and purchase invoice pages list, on *Details*, the pro formas copied to them.
- **Attachments of a deleted draft sales invoice or credit note** are deleted with it (as for the other documents).
- **Business schema v80** turns every *Invoiced* pro forma back to *Sent*, keeping its invoice link. Pro forma tables only: no invoice or credit note is touched, so the e-invoice locks do not apply. Pro formas are never e-invoiced; the invoice path is unchanged.

## 2026-12-17 (CI: faster checks, no repeat after merge, quick deploy)

- **Quick deploy to the test server**: *Actions → Quick deploy to the test server* (run from `main`, enter a branch) builds that branch's image, smoke-tests it and deploys it in about 5 minutes, without the source and browser tests. Same deployment as a release (backup, rehearsal, migration, health checks, restore on failure); the image is tagged `quick-<sha>` and can never be picked by a rollback. See *Quick deploy* in [DEPLOYMENT.md](DEPLOYMENT.md).
- **No second full run after a merge**: a pull request run records the Git tree it verified; the push to `main` with exactly that tree reuses it and only builds, tests, publishes and deploys the image.
- **Faster pull request checks**: unit tests run in their own job beside the static checks, the browser suite runs in 6 shards instead of 4, and `node_modules` is restored from a cache instead of `npm ci` in every job.
- **One deploy workflow**: `.github/workflows/deploy-release.yml` holds the deployment job, called by releases, rollbacks and quick deploys.

## 2026-12-16 (E-invoicing: buyer TIN and report-by dates; business schema v79)

- **Customers have a TIN and an *E-invoice delivery* choice** (*Customer → E-invoicing*). *TIN* is the customer's 10-digit tax identification number; left empty it is the first 10 digits of the TRN (a tax-group member has its own). *E-invoice delivery* is a select: *UAE e-invoicing network*, *Buyer not on UAE e-invoicing*, *Deemed supply* or *Export, buyer not on Peppol*; it replaces the *Special cases* buttons that overwrote the old *TIN No.* field. A Peppol ID of another scheme can still be entered behind its tick box (on the network only). The customer page shows the TIN, a delivery other than the network and a Peppol ID.
- **The buyer identifier on an e-invoice (IBT-046) is the customer's TIN** (scheme 0235) when the customer has no TRN, never its trade licence number (MoF E-Invoicing Guidelines V2.1, 25 Nov 2026, §18.2.1). A UAE business customer with neither a TRN nor a TIN is held as *Needs data*.
- **Report-by date**: a VAT-registered business's tax invoices and tax credit notes are due **14 calendar days** after the date of supply (Ministerial Decision 243/2025 Art. 6(4), which MD 197/2026 left in place; VAT Decree-Law Art. 67(1) and 62(2)); commercial invoices and credit notes (480 / 81) keep 14 business days.
- **Business schema v79** moves stored 9900000097/98/99 values into the delivery choice and a TIN typed as *TIN No.* into the TIN (each change in `data_migration_log`, the electronic address each e-invoice carries unchanged), and recomputes the report-by date of tax invoices and tax credit notes that are not yet accepted (sent ones included: the date is not part of what was sent; accepted ones keep theirs). E-invoices already sent keep their XML; unsent ones pick up the customer change on *Check again*, and one still carrying the trade licence number as the buyer identifier is not sent until *Check again* rebuilds it (*Send* says so, *Send all* skips it and shows why, the queue puts it back to Ready); the only exception is a document whose exact payload was already transmitted (a failed or interrupted send), which is resent unchanged because the provider may already have it. On its E-invoice tab *Check again* replaces *Send*. *Send all* reports how many were queued and how many need attention. A Peppol ID scheme must come from the list. Supplier forms are unchanged.

## 2026-12-16 (Platform admin: account setup and account features; system schema v13)

- **New account is a short form** (*Admin → New account*): owner name, email, plan, trial days, and on Custom the *Businesses* and *Users* limits (*Team members* is now *Users*). It creates the account without sending anything or setting a password and opens the account page. Status reads *Active* (password set), *Invited* (invite sent) or *Not invited*.
- **The account page holds the actions**: *Send invite* (then *Resend invite*, or *Email reset link* once a password is set), *Set password*, *Read-only*, *Suspend*, and new *Edit owner* (name and email; an email change signs the owner out and kills old invite and reset links) and *Delete account* (type the email to confirm; refused while the account owns businesses; removes team users left with no business). Tabs: *Plan and limits*, *Features*, *Businesses*, *Team*.
- **Account features** (*Features* tab, any plan): *Print fields on each document*, *Advanced PDF editor and HTML templates*, *Email documents*, *Scan bills with AI*. A feature that is off is hidden for everyone in every business of the account (administrators and the visiting platform admin too) and refused by the server; what it made is kept and prints as before. Invites and password resets are never affected. Features live in code (`src/core/permissions/account-features.ts`) and an account stores only its differences (`user.account_features_json`, **system migration v13**, which also adds `invite_sent_at`), so later ones, such as vertical features for one kind of business, need no migration. Changes are in the admin audit log.
- **E-invoicing switched off for an account** (its module): the e-invoice is still built at posting; validation and sending wait and resume when it is switched back on (status checks of documents already sent continue). Meanwhile invoices and credit notes waiting to be sent can be amended or voided; the waiting submission is cancelled in the same change.
- **Users and permissions** shows each person's rights as a table: modules in groups, tick columns *Full access*, *View*, *Create*, *Edit*, *Delete*, *Approve* (post and approve, one right) and *Export*. Stored permissions are unchanged.

## 2026-12-15 (PDF templates: one editor)

- **One template editor.** The Standard, Designer and Blocks editors are replaced by one editor over one page (*Settings → PDF templates → a template*). The page is a list of parts (Header, Customer and details, Subject, Sections, Line items, Totals, Bank details, Notes, Terms, Signature and footer) plus free blocks.
  - *Simple*: click a part on the A4 page and change it in the side panel; drag it, move it up or down or hide it. Click the empty page for the *Page* panel: main colour, font, text size, logo, letterhead, margins, signature image, page numbers and watermark. *More settings* is gone.
  - *Advanced* opens full screen (with *Undo*, *Preview PDF*, *Save template* and *Back to Simple* in its bar): drag and drop (columns, text, images, spacers, custom fields) on the same page; changes show in Simple and the reverse. Blocks move by their drag handle or *Move up* / *Move down* on their bar; parts cannot be duplicated, and the *Parts* list shows only parts not on the page (hidden when there are none).
  - **The header, the customer part and the footer hold real blocks in zones** (header: left, centre, right, below; customer: left, right, below; footer: above, left, right). In Advanced, drag the logo, your details, the title, the number and dates, the customer box, custom fields, text or signatures between zones and parts; an empty zone shows as a slim dashed strip that widens while dragging, and each part has an *Arrangement* select. In Simple, each header element has a *Position* (Left, Centre, Right, Below or None; number and dates also *With the customer*), and the arrangement pictures (header, *Beside the customer*, footer) rearrange only those elements, leaving blocks you added where they are; they read *Custom* when nothing matches. Hiding the customer part while it holds the number and dates moves them to the header's right (one undo step). The Simple panels and Advanced use one list of options, and the bank details have their own heading colour. *Break into blocks* is gone (Advanced does it directly).
  - **Starting designs** (Modern, Classic, Two boxes, Logo on top, Totals in table, Minimal, Compact) sit above the page; the chosen one stays marked until the page is edited. Each shows what a UAE tax invoice and tax credit note must show, from what is entered on the document. Older Standard and Designer templates open as a page of parts (on pre-printed paper or with the header hidden, the title, number and dates still print without the logo and your details; Standard templates keep their page numbers; images on an old "None" template print as header and footer images).
- **Letterhead done once**: *None*, *Header and footer images* (every page, or the header on the first page and the footer on the last; text kept clear of the images or running over them), *Background image* or *Pre-printed paper*. Choosing *None* keeps the uploaded images; they print again when *Header and footer images* is chosen. Fonts are embedded in the PDF, so the PDF matches the editor.
- **UAE tax invoice and credit note content** (VAT Executive Regulation Art. 59(1) and 60(1), as amended to Cabinet Decision 149 of 2026): the *Date of supply* prints beside the date when the tax date differs from the invoice date (credit notes too); the VAT column shows the rate (*Standard 5%*, *Zero rated 0%*, *Exempt*); a tax credit note (a business with a TRN) prints *Value on the tax invoice* (after credit notes on the same invoice posted before it; void ones never count), *Correct value*, *Difference* and *VAT on the difference (AED)* under its totals, all in AED on a foreign-currency note. Foreign-currency documents print the rate and the AED totals and VAT; DRAFT / VOID / SUPERSEDED and the template watermark print on every design.
- **Totals print exactly once**, wherever line items and totals are placed or hidden: inside the first line table or as a box (with the line items hidden, a box; with Totals hidden, nowhere). A second totals block (a plain one added beside the Totals part) does not print; Advanced shows it as hidden. **The number and dates are one block in one place**, so they print once; every Simple choice keeps it that way.
- Pages saved before zones (header, customer and footer as options) are converted on read and print exactly as before, with two intended differences: a header with nothing left in its columns prints nothing (it used to print an empty row), and a header whose own number and dates gave way to a block placed by hand splits its columns evenly. A block switched off (*None*, a hidden signature) stays in its zone, does not print, and keeps its options.
- **Receipts, supplier payments, payslips and statements** keep their fixed layout but follow the template's page: your address and TRN, logo position and size, tagline, footer text, signatures, customer TRN, VAT and discount columns, bank details, page numbers and the letterhead (a background-mode template no longer prints an old header image on them). Your details print on them when the template shows them in the header or in a box beside the customer. Trade documents always print as a page; the old Classic and Minimal Standard designs are removed.
- **Custom HTML**: new fields `{{dueLabel}}`, `{{subjectLabel}}`, `{{supplyDate}}`, `{{reverseChargeNote}}` and `{{#each creditNoteValues}}`; the sample prints the document's own second-date label and subject label. An empty custom HTML template prints the default page.
- **Custom HTML change:** `{{dueDate}}` is now the bare value (*21 Dec 2026*, *INV-0040 (24 Aug 2026)*) and `{{dueLabel}}` holds its label (*Due date*, *Valid until*, *Invoice*…). A template that printed `Due: {{dueDate}}` should print `{{dueLabel}}: {{dueDate}}`.
- Stored pages with unexpected values (unknown options, empty entries, deep nesting) print with the defaults instead of failing; a page is limited in size. Template changes are in the activity log with the template's name; failures go to the error log.
- **Print fields: one list of what prints.** With the page selected, the side panel switches between *Page* and *Fields*: every field the template's documents can print, grouped (header, number and dates, customer, lines, totals, body, footer, page), one tick each. A field printed in several places is one tick (your TRN in your details, your details box and next to the number; the customer's TRN in every customer box): unticking clears every place, ticking switches on the first place that prints (your details box when the template has one), so nothing prints twice. The *Show* ticks in the part panels come from the same list. Each field is offered only on the documents that can print it (delivery notes and goods receipts print unit price, amount and totals; the reverse-charge statement only on sales invoices and credit notes), from one table of what each document type prints; a logo, title, signature or custom fields inside a hidden part are not offered.
  - New switches: number, date, date of supply, due or valid until, revised date and references in *Number and dates*; address, phone, e-mail and TRN in *Your details box*; quantity, unit price, amount, line notes and line custom fields in *Line items* (hide quantity, unit price and amount for a lump-sum quote; totals still print, in the table too). Line items no longer fall back to the old template-wide VAT and discount column ticks.
  - **Each document has its own *Fields*** next to its template picker (*Fields · 2 changed* when it differs): ticks for what its type can print, saved straight away as differences from the template, *Reset to template*, and one line when the template's settings changed after the choices were made (renaming it or changing where it is used does not count). The count shows only choices that still differ from the template. A document on a custom HTML template keeps its choices for when it moves back to a page template. The paper view changes at once; the PDF, the batch download and the email attachment print the same. Read-only without edit permission on the document. Choices carry over to duplicates, revisions and re-issues, never through conversions; they are in the document's activity log (*PDF fields changed: Discount column hidden; Customer TRN hidden*). Not shown for custom HTML templates or documents without templates.
  - A field added by a later update is off on existing templates and on for new ones. The first save of a template made before this version asks once: *Saving stores this template in the current version; check the preview.*
- **Blocks in the header, customer and footer follow their zone** (*Auto* alignment, the new default): drag the logo into the right zone in Advanced and it lines up right. An explicit *Left*, *Centre* or *Right* still wins. Existing pages convert on read and print the same.
- Simple finds the logo, your details, the title and the number and dates wherever Advanced put them (a row of columns, the page itself): their *Position* reads *Custom* there, and choosing a position or an arrangement moves that block instead of adding a second one; *None* hides every copy. Blocks hidden in Simple can be shown again in Advanced (*On the page*). Receipts, supplier payments, payslips and statements read your address and TRN through the same fields, so your details box's own switches count.
- Settings search finds PDF templates by *fields*, *columns*, *show* and *hide*.
- **Bank details only where a customer pays from the document**: the *Bank details* field is offered, and the bank details print, only on sales quotes, orders, pro formas and invoices. On other documents (credit notes, delivery notes, purchase documents…) nothing prints, even when the template shows the part; the template's *Fields* list for all documents still lists it, and the editor shows a placeholder when previewing such a document.
- **Changes morph instead of reloading.** On a document page, another template or a *Fields* tick changes the paper in place with a short cross-fade (no blank page, the height eases to the new one), and the saving action brings the page back in one request instead of two. In the template editor the starting-design pictures and the Simple page update in place (an unchanged logo no longer blinks), and picking a starting design cross-fades. Reduced motion turns the fades off.
- **Fields beside the paper.** Where the screen is wide enough, *Fields* opens a panel to the right of the paper (its own scroll, sticky; it stays open for the next document until closed); on narrower screens it opens over the page as before. Its groups fold (the first group and groups with a change start open) and each heading counts the fields it hides; the template editor's *Fields* list folds the same way.

## 2026-12-15 (UI cleanup: customer and supplier tabs, settings, logs, cheques, platform admin)

- **Customer and supplier pages have tabs.** The figures stay on top (*Outstanding*, *Total invoiced*, *Total received*, *Unused credit*; a supplier also shows *Debit notes*), and each figure opens where it comes from. Below them:
  - *Overview*: the contact and trading details, custom fields, and what is owed by age (*Not yet due* to *Over 90 days*, one card per currency) with a link to the statement.
  - *Transactions*: invoices, receipts, credit notes, orders and quotes (a supplier: purchase invoices, payments, debit notes, orders, quotes), one at a time with their counts, newest first, and *Open full list* to the filtered list page. It opens on the first kind the party has.
  - *Statement*: the statement that used to be its own page (aging, period, PDF). Old statement links and the *Statement* row-menu items open this tab, keeping their period.
  - *Credit*: the party's unused credit by receipt / payment / note, with *Apply* and *Refund* (only when there is some).
  - *Projects* (customers, with the Projects module).
- **Settings page** is easier to scan: each group has its own heading, every page an icon tile, and its sections in one line under it (*Contact & address · Branding · Regional formats*).
- **Error log** entries show what happened, who, when and on which page, and a short *Reference* with a copy button. Stack traces and server file paths are no longer sent to the page; the platform admin error log keeps the full details. Searching by a reference finds the entry.
- **System health** (Settings → Error log, platform admins) shows only measured figures (server, business database, system database) and *Refresh*. The made-up "operational / 100%" status, the Sentry card, the *Trigger sample Sentry trace* button and the *Platform engine health* link are gone; platform health stays under Platform admin → System health.
- **Cheques list** works like the other lists: click anywhere on a row to open the cheque, the number is in the usual style (it was small monospace), columns read Number, Party, Cheque date, Cheque #, Received / issued, Cheque type, Bank account, Amount, Status, and an empty list shows *No cheques yet* with *Register cheque*. The *Open* total under the list is per currency (*AED 1,500.00 + USD 200.00*) instead of adding a USD cheque to AED amounts. The CSV is *cheques-<date>.csv* with *Received* / *Issued*, the drawn-on bank and readable statuses. Cheque numbers on the Overview and document numbers in Approvals use the usual style too.
- **Settings lists open on click.** Tax codes, custom fields, bank rules and the chart of accounts open their edit dialog when a row is clicked, and their actions sit in the row's *⋯* menu (tax codes: *Edit* and *Activate* / *Deactivate*; custom fields: *Edit*, *Move up*, *Move down*, *Delete*). Bank rules use the normal table size. Tax code changes are now in *Settings → Activity log* (*Tax codes*).
- Employees, payslips and payslip items show *No … yet* with their create button when there are none. Codes, document numbers and amounts in currencies, *Find and recode* and the cash-flow forecast use the usual number style instead of monospace.
- **Platform admin.** A new *Businesses* page lists every business with its owner, search and status filter, and the same suspend / reactivate / unarchive / delete actions (all in the admin audit log). The sidebar is grouped (Accounts, Businesses, Platform admins · Audit log, Error log, System health · Settings). An account's status reads the same on the list and its page (one badge: *Suspended*, *Read-only*, *Invited* or *Active*). *Add admin* sits in the page header; the account page has breadcrumbs, a *Plan and modules* tab whose *Save* / *Select all* only show when the plan is Custom, and no per-module descriptions. Empty lists show the usual empty state; the accounts page also counts businesses and users. The system health page shows database status as a badge and memory with units.

## 2026-12-14 (Pro forma invoices — business schema v77)

- **Pro forma invoices (Sales → Pro forma invoices).** Ask a customer for money before the tax invoice: the full value, a **percentage** (a 40% advance) or an **amount** (with or without VAT). The form shows what is asked for under the totals (e.g. 40% of 61,840 + VAT = 24,736 + 1,236.80 = **25,972.80**). Made from a sales order or quote (*More → New pro forma invoice*, its lines and the customer's PO number come with it) or on its own. Own number series (PF-, drafts DRAFT-PF-, in *Settings → Numbering*).
  - **Not a tax invoice and never posted**: nothing reaches the ledger or the VAT return, and it never counts towards an order's invoicing or changes an order's or quote's status. The order and quote list their pro formas for reference.
  - The PDF is titled *Pro forma invoice* with *Not a tax invoice* under the title, the customer's PO no., the order and quote numbers, and the advance under the totals (*40% advance*, VAT, *Amount due*; the amount in words is the amount due). Untick *Print the full value above it* to print only the advance. Bank details print as on invoices. It can be emailed (its own email template).
  - **Record receipt** on a pro forma opens a receipt filled in with what is still to be received; the receipt names the pro forma (an ordinary advance: the customer's credit, applied to the tax invoice later). The pro forma shows its receipts, *Received* and *Still to receive*; the list has *Amount asked*, *Received*, *Order* and *Invoice* columns.
  - **Copy to invoice** opens the same dialog as an order, starting on what the pro forma asked for. With an order, the invoice is the order's and counts towards it (after what is already invoiced); without one, it comes from the pro forma's own lines. The pro forma is then *Invoiced*; an invoice for the rest of the order (*Full* / *Remaining*) covers the order's other open pro formas too (60%, 40%, 10% pro formas, then one tax invoice for the whole amount). Voiding or deleting that invoice opens them again. *Mark as invoiced* when the tax invoice was made another way; *Reopen* undoes it. *(Changed 2026-12-18, v80: a pro forma is no longer marked invoiced; see above.)*
  - **Tax invoices print the advances received**: when receipts dated on or before the invoice (or recorded against a pro forma) are applied to it, its PDF shows *Less: advance received* and *Balance due* under the total (63,000 − 50,400 = 12,600).
- **Supplier pro formas (Purchases → Supplier pro formas)**, the same for a supplier's pro forma: recorded with their pro forma number, made from a purchase order or quote, *Record payment* (a supplier advance naming it), and *Copy to purchase invoice*, which opens the purchase invoice form filled in (the supplier's invoice number is entered there; saving marks the pro forma invoiced). Series PPF-.
- The pro forma lists hide *Valid until* by default (it can be shown under *Columns*) and total the *Amount asked*, not the full values (three pro formas on one order no longer count the order three times). A supplier's pro forma reads *Recorded* rather than *Sent*; the purchase order and quote list them as *Supplier pro formas*.
- On the pro forma form, *Amount asked for* sits under the line items with the other pricing options, below *Discount on total*: a small list (*Full amount*, *Percentage*, *Amount*) with the value beside it, and *Amount includes VAT* / *Print the full value above it* underneath. Choosing another kind clears the value, so 40% no longer turns into 40.00.
- Pro formas also appear in *Settings → Activity log* (filter and links), keep their customer on a project like other documents, and follow a change of base currency.
- Fix: a foreign-currency tax invoice made from a pro forma or a sales order (*Copy to invoice*, *Convert to invoice*) kept the pro forma's or order's own rate and was refused under UAE VAT; it now takes the CBUAE rate for the invoice's own date. Changing the base currency now also updates sales orders that were in it.
- An order (or pro forma) made from a quote with *New order from quote* now starts with an empty *Customer PO no.*, as *Convert to order* already did; the quote is linked in its own field. An invoice or bill linked to an order keeps showing that order after its customer or supplier is changed, so the refusal to move it makes sense on screen.
- **How much of each order is invoiced, on the lists and the quote.** The sales and purchase order lists have an *Invoiced* column after *Total* (posted invoices with VAT, in the order's currency, the same figure as the order's *Invoicing* section; "—" for drafts, orders awaiting approval and cancelled ones), an *Invoicing* filter (*Not invoiced*, *Partly invoiced*, *Invoiced*) and an *Invoiced* total beside the order value; the column is in the CSV export and shows for users with saved column choices too. A sales or purchase quote lists its orders (date, status, invoicing, total, invoiced) and, on a sales quote, the invoices made straight from it (*Related invoices*, as on the order); its pro formas now sit inside the document like the order's.
- **Deleting cancelled documents.** A cancelled pro forma, quote or order can now be deleted (*More → Delete*), with all its revisions, when nothing refers to it: an invoice or bill (even a void one), a delivery note, a goods receipt, a received e-invoice, or, for a quote, an order. A cancelled pro forma linked to it lets go; a live one keeps it. A pro forma with a live receipt or supplier payment recorded against it is kept (a void one lets go). Completed and closed orders are never deleted. Deleting also removes the document's custom field values and template choice; cancelling or deleting a purchase order awaiting approval withdraws its request.
- **Closing orders.** A sales order's *Close order* is now *Mark as completed* (it matched the *Completed* badge). An order completed or closed by hand can be **reopened** (*More → Reopen*), or cancelled while nothing is made from it; one its invoices cover stays completed. *Create back-to-back PO* is removed from sales orders: make the purchase order from the supplier's quote, or duplicate one.
- **Revisions and their links.**
  - A pro forma follows its order or quote to the current revision (a new revision, *Make current*, or deleting the draft revision brings it along), so the tax invoice copied from it counts towards the current order.
  - Only the current revision can be saved, issued, closed or cancelled: an older one open in another tab is refused ("replaced by a newer revision").
  - An order or invoice can link only the customer's (supplier's) own quote, its current revision, not a cancelled or rejected one; changing the customer re-checks it.
  - Deleting a draft order revision accepts its quote again, or is refused when that quote was revised meanwhile. A draft order with a live pro forma says so instead of a database error.
  - An order whose only invoice was credited in full can be revised or cancelled again. Once it is, the invoice can't come back on it (voiding or reducing the credit note, or raising the invoice, is refused: it would count twice); the same for a bill and its debit note. A quote is open again when its only order, or the invoice made straight from it, is credited in full and cancelled.
  - Delivery notes need an active or completed order. A revision's number keeps the original's (a prefix ending in "R" no longer breaks it), and a purchase order revision no longer keeps the old issue time.
  - Lists hide replaced revisions (choose *Superseded* under status to see them), as do the supplier page and the overview counts. *To receive* on items counts issued purchase orders and those closed because their bills cover them (their goods are still to come), as the *Items to receive* report does; not drafts, replaced revisions or orders closed by hand.
- **Reverse charge on purchase orders:** the *Invoicing* figures (Order, Invoiced, Remaining), the convert dialog and supplier pro formas no longer add the self-assessed VAT: a 1,000 reverse-charge order shows 1,000, not 1,050, and a 50% bill 500, not 525. The supplier doesn't charge it; nothing posted changes.
- **Project figures.** A project's *Collected*, *Outstanding* and *Paid*, and the *Clients & stakeholders* tab, now use one share per invoice (or bill): the project's lines over the invoice total. Receipts, supplier payments, credit and debit notes and the open balance are split by that share, so an invoice split over two projects counts on both (it used to show nothing on the overview and the whole receipt on each Clients tab) and the projects add up to the invoice. The Clients tab takes credit notes off *Outstanding* and shows foreign-currency invoices in the base currency. Deleting a project used on a quote, order, pro forma or debit note gives the usual message instead of a database error, and changing the primary client checks the same documents as removing a client. The project list's *Profitability report* opens the report for that project; the report has a *Project* filter.
- The *Download PDF* button on document, statement and payslip pages is now just *PDF* (the menu items keep *Download PDF*).
- **Invoices:** one way to cancel at a time. *Void* (only for an invoice the customer never received) shows while it would go through: nothing paid or credited against the invoice, no delivery notes, no e-invoice sent or queued, the invoice date and today open, and, where VAT periods are set up, the invoice's VAT in the same, unfiled period as today (a void reverses VAT today, so it never moves VAT between returns). Otherwise *Cancel with credit note*. *Create credit note* stays for part or all of an invoice. Cancelling with a credit note, and voiding that credit note, show on the invoice's own activity. A credit (debit) note for an invoice's (bill's) full amount opens its pro formas again; voiding that note marks them invoiced again.
- Purchase quotes no longer offer *Create purchase invoice*: bills go through a purchase order (*Convert to order*). Supplier pro formas have their own email template (*Settings → Email templates*).
- **Sales and purchases alike:** an order whose only invoice or bill was credited (debited) in full shows *New revision* and, closed by hand, *Cancel order* again; a quote whose direct invoice was credited in full can be revised or converted again, and goes back to *Sent* when nothing live is left on it (also after one direct invoice is credited and another voided). A sales quote accepted by hand can be converted to an order, as a purchase quote can. Closed purchase orders show *Edit* in the list. Copying a supplier pro forma to a purchase invoice is logged on the pro forma. The goods receipt edit page offers only issued or closed orders. Messages on purchases say *billed* and *Purchase invoice*. The modules overview lists purchase quotes and both kinds of pro forma.
- **Project overview cards:** six cards by default — *Income*, *Expenses*, *Profit* (with its margin), *To invoice* (what is left on the project's active sales orders, net, draft invoices held back), *Outstanding* and *Committed* (what is not billed yet on issued purchase orders). *Customize* adds *Revised profit* (profit less committed), *Quoted*, *Ordered*, *Collected*, *Advances received* (unallocated receipts on the project's pro formas), *To pay* and *Paid*; the choice is per user, for all projects. *Invoiced (net)* and *Purchased (net)* are gone (the documents are on the Sales and Purchases tabs). Sales cards need sales access and purchase cards purchase access. On the Clients tab *Invoiced* is less credit notes, so Invoiced − Collected = Outstanding, and the amounts need sales access; receipts split over projects no longer leave 0.01 open on one of them.
- **Deliveries and goods receipts, sales and purchases alike (as in Manager):** no quantity limits — more than ordered or invoiced can be delivered or received, also items not on the order (stock on hand still limits a delivery); the order's flow strip marks it *Over-delivered* / *Over-received* and lists the delivery notes or goods receipts (the purchase order's separate *Goods receipts* section is gone). One rule for what counts on an order: posted documents made from the order or its invoices (bills), by item, so a receipt made from a purchase order's bill now counts as received on the order. A received item can be removed from a purchase order. An item's *To deliver* / *To receive* (list and page alike) is open orders' remaining quantity plus invoices (bills) without an order less their own deliveries (receipts): delivering from an order and then invoicing it no longer counts the goods twice.
- The *Items to receive* and *Items to deliver* reports follow the same rule and list the lines behind those figures, so an item's rows add up to its *To receive* / *To deliver*: open orders' lines with something left (a receipt made from the order's bill counts; *Items to deliver* now lists sales orders, not only invoices) and invoices (bills) without an order, not credited in full. The first column, *Document*, links to the order or invoice.
- Not done (noted in `reports/Pro forma invoices.md`): no reminder yet to issue a tax invoice within 14 days of an advance received; the tax invoice for an advance is raised by hand (part invoicing from the order does it).
- **Business schema v77:** see [RELEASE_DATA_NOTES.md](history/RELEASE_DATA_NOTES.md#pro-forma-invoices-business-schema-v77).

## 2026-12-13 (Billing purchase orders in parts; supplier references — business schema v76)

- **A purchase order can be billed in parts**, on the same rules as a sales order. *Convert to invoice* on a purchase order asks how much (**Full** / **Remaining**, **Percentage**, **Amount** with *Amount includes VAT*) with the same overview (Order, Invoiced, In draft, Remaining, *This invoice*), then **Continue** opens the purchase invoice form filled in with that part: the supplier's invoice number and date are entered there before saving.
  - Only **posted** purchase invoices count: the order **closes** when they cover it (net of VAT) and **reopens** when they no longer do (a bill voided or deleted, cancelled by a debit note for its full amount, or more added to the order). Drafts show as *In draft*. An order closed by hand stays closed.
  - A closed order can still be billed above its amount (extra work, as in Manager) and stays linked; it can be **edited**: more work reopens it, a lower amount keeps it closed. Editing after goods were received is now allowed too: the receipt's lines stay with their items; removing a received item is refused.
  - Goods can still be received on an order closed by billing (it stays on *Items to receive*); *Receive goods* stays on it while something is left to receive.
  - The order page has an *Invoicing* section (with *Paid*, *Debited* and *Balance due*) and lists its purchase invoices with the supplier's invoice number, date, status, payment, amounts and balance; the flow strip lists them with their total. The purchase order list has an *Invoicing* column.
  - A partial debit note (a discount, a return) does not reopen the order; it shows as *Debited*.
- **A supplier's quote can lead to several purchase orders** (ordered in batches). On an accepted purchase quote, *More → New order from quote*; an accepted quote with no order yet can still be converted. The quote's flow strip lists its orders and invoices with amounts.
- **References are the supplier's numbers**: purchase quote *Supplier quote no.*, purchase order *Supplier reference* (their quotation or sales order; printed as *Your ref.*), purchase invoice *Supplier invoice no.*, goods receipt *Supplier delivery note no.* Our own numbers are links, never copied into those fields: an order from a quote takes the supplier's quote number; a bill and a goods receipt from an order leave the reference empty. Typing a PO number in a bill's reference **no longer links** it; choose the *Purchase order*. Purchase invoice PDFs print *Supplier invoice no.* and *PO no.* under the dates; goods receipts *Delivery note no.*, *PO no.* and *Invoice no.*
- A purchase invoice can be linked to an issued or closed order of the same supplier and currency (not a draft, replaced or cancelled one), and can't be moved to another supplier while linked. A paid purchase invoice can be corrected like a sales invoice (not below what was paid).
- **Invoice lists show the order:** the sales invoice and purchase invoice lists have an *Order* column (the sales or purchase order each invoice is part of, linked to it; sortable, can be hidden or moved under *Columns*, in the CSV export), and their search also finds invoices by order number.
- **Supplier payments:** each bill to allocate shows the supplier's invoice number and the order ("Supplier inv. A-778 · PO-0004"), oldest first.
- Sales and purchases: *New invoice* from an order with nothing left starts with one empty line (work above the order) instead of the whole order again, and says so. A sales order completed by invoicing can still ship its goods (*Ship goods* while something is left to deliver). Saving changes to an issued purchase order says "Changes saved".
- Fix: the purchase order edit page refused closed orders; a back-to-back purchase order put "SO-SO-…" (our sales order number) in its reference.
- **Edit columns on every list.** The *Columns* button on each list (sales, purchases, customers, suppliers, banking, inventory, accounting, payroll, projects, approvals, e-invoicing, sent emails, chart of accounts, tax codes, bank rules, users) lists every column, taken from the table itself, so new columns such as *Invoicing* on sales and purchase orders appear on their own. Show or hide any column (the number or name column always stays), reorder them by dragging or with the arrow buttons / Alt+↑↓, and *Reset* to the defaults. Choices are saved per user and business and follow you to other devices; column choices saved before keep working. *Settings → Saved preferences* shows lists with a changed column order. The line-item *Line columns* menu uses the same icon.
- **Business schema v76:** see [RELEASE_DATA_NOTES.md](history/RELEASE_DATA_NOTES.md#billing-purchase-orders-in-parts-business-schema-v76) for the data it changes.

## 2026-12-12 (Partial invoicing of sales orders; customer references — business schema v75)

- **An order can be invoiced in parts.** *Convert to invoice* on a sales order asks how much: **Full** (or **Remaining** once part is invoiced), a **Percentage** of the order, or an **Amount**, with an *Amount includes VAT* tick box (ticked by default when the order's prices include VAT). Each makes a draft invoice; convert again for the next part. Example: AED 50,000 at 50 / 40 / 10% gives three ordinary tax invoices of 25,000 + 1,250 VAT, 20,000 + 1,000 and 5,000 + 250 (UAE e-invoicing guidelines, appendix 5: the last invoice covers only the balance).
  - The order tracks **amounts**, not lines: change the draft's lines freely (one line of 20,000, two of 10,000, other items) and the order counts the invoice's total, net of VAT.
  - The suggested lines take the same share of every order line, exact to the fil: whole quantities stay whole (4 of 10 pieces; a single job at 50% is 1 × half the price, not 0.5 × the price), otherwise the unit price is scaled. Percentage discounts and VAT codes stay; fixed discounts are scaled.
  - When the earlier invoices' lines match the order's (same item, else same description), the amount goes to what is **left on each line**: after a variation is added to an invoiced order, *Remaining* is the variation's own line, not a slice of every line. If lines were renamed or changed, the amount is shared over all lines as above.
  - **Only posted invoices count as invoiced** and complete the order. Drafts show as *In draft* and are held back from *Remaining*, so the same part can't be invoiced twice. Voiding or deleting an invoice reopens the order; an order closed by hand stays closed.
  - **Invoicing overview** on the order page and in the dialog: Order, Invoiced, In draft, Remaining (and anything above the order), each as *Excl. VAT · VAT · Total*; the dialog adds *This invoice*, worked out exactly as it will be created; the order page adds *Received* and *Balance due* on the posted invoices. Each part invoice charges its own VAT, so parts that cover the order's net also cover its VAT.
  - Credit notes: one for an invoice's **full amount** (e.g. *Cancel with credit note*) takes that invoice out of the order, like a void, so the order reopens and can be invoiced again; the invoice is listed as *Credited*. A partial credit note (a discount, a return) doesn't change what is invoiced; the overview shows it as *Credited*, between *Received* and *Balance due*.
  - The order page lists its invoices with date, status, payment, amount excl. VAT, total and balance due. In the flow strip, "3 Invoices" opens a list of them with their total beside it (every document flow with several documents). The order list has an *Invoicing* column (Not invoiced / Partly invoiced / Invoiced, from posted invoices).
  - **Extra work** on an invoice linked to the order counts towards the order: put it on the final invoice (shown as invoiced above the order) or on its own invoice not linked to the order.
  - *New invoice* from an order (row menu) starts with what is left.
  - A **completed order can still be invoiced above its amount** (as in Manager): *Convert to invoice* stays on it and starts on *Amount*; the invoice stays linked and shows as invoiced above the order. An invoice can be linked to an active or completed order of the same customer and currency, never to a draft, replaced revision or cancelled order. Re-issuing keeps the order; a credit-noted original stops counting once its replacement exists.
- **A sales quote can lead to several orders** (a customer ordering in parts: separate LPOs per phase or site). The quote stays *Accepted* while any order is live and is open again when none is left. On an accepted quote, *More → New order from quote* starts another; the flow strip lists its orders and invoices with their amounts and totals. Only a cancelled quote can't take an order. (Purchase quotes still lead to one order.)
- **A completed sales order can be edited** (extra work, corrections). After saving it is decided again: open with the new amount left when its posted invoices no longer cover it, completed when they do (also after lowering the amount). An order closed by hand that is edited is open again; close it again if needed. Only cancelled orders can't be edited.
- An invoice linked to an order can't be moved to another customer while it stays on that order.
- **Receipts:** the invoices to allocate to show the customer's PO no. and the order under each number (e.g. "PO LPO-111 · SO-0001"), oldest first.
- Sales order page: the *Delivered* / *To deliver* columns only show when the order has stock items. Saving changes to an active or completed order (or a sent quote) says "Changes saved", not "issued".
- **References are the customer's numbers.** Sales quote: *Customer reference*; sales order, invoice and delivery note: *Customer PO no.* The order's PO is copied to its invoices and delivery notes; our own quote or order number is no longer put there. PDFs print *PO no.* and *Order no.* (quotes: *Your ref.*) under the dates; custom HTML designs can use `{{#each references}}`.
  - Typing an order or quote number in a sales reference **no longer links** the document (it was matched from the text before). Link with the *Sales order* / *Sales quote* field. Purchase documents are unchanged.
  - Delivery notes made from an order are linked to it (they were matched by the order number in their reference).
- **E-invoicing notices:** the orange "E-invoice data missing for this customer" box under the customer on invoice and credit note forms, and the "The e-invoice is missing information / on hold" box on the invoice and credit note pages, are gone; the E-invoice tab and its badge show it. A rejected, unsent or overdue e-invoice still shows a red notice.
- **Fix:** Duplicate (and other actions that open the new document) could flash "Something went wrong" just before opening it; the redirect is no longer shown as an error.
- **Business schema v75:** see [RELEASE_DATA_NOTES.md](history/RELEASE_DATA_NOTES.md#partial-invoicing-of-sales-orders-business-schema-v75) for the data it changes.

## 2026-12-11 (Manager-style forms and line items; "Leave this page?" fix — business schema v74)

- **Line items** on every sales and purchase document, credit and debit note:
  - Columns keep real minimum widths; when they don't fit, the grid scrolls sideways instead of squeezing or cutting off text. Picked item, account, tax code and project names wrap.
  - The description grows with its text (several lines, drag to make it taller); Enter starts a new line. Line breaks show on the document pages and the PDF.
  - Drag a column's header edge to move width between it and the next column (like section tables); remembered per browser.
  - Line descriptions can be 2,000 characters (was 300). E-invoices: the full text is the line description (IBT-154); the item name is the first line, at most 200 characters.
- **Tick-box fields (Manager.io style):** optional, less-used fields sit behind a tick box that reveals them. A filled field opens ticked; unticking clears it. Used across customers, suppliers, items, projects, bank accounts, quotes, orders, invoices, notes, receipts, payments, inventory, banking, payroll and settings forms. Required fields and the optional ones kept on purpose (e.g. receipt Reference, quote Valid until, WPS bank details) never change.
- **Settings → Document defaults → Form defaults → "Optional fields as tick boxes"** (on by default): off shows those fields directly with normal labels.
- "(optional)" tags removed everywhere; required fields keep their red ✱.
- **Settings** page lists each page's sections (Payment terms, Numbering, Lock date, Units of measure…) as direct links.
- Discount on total: the %/Amount list widens for "Amount". Tax settings: Deregistration date is a tick box below the registration date.
- **Fix:** clicking a link while a save was still running showed "Leave this page?", which stayed open over the saved record. It now closes once the save has finished.
- **Business schema v74** adds `business_accounting_settings.optional_fields_as_tick_boxes` (default on).

## 2026-12-10 (Upload bill: read a supplier's bill with AI; attachments and subject on purchase documents; per-business view choices — business schema v71–v73)

- **Upload bill** on Purchases → Purchase invoices (PDF, JPG, PNG, WEBP or HEIC, up to 10 MB, any number of pages).
  - Google Gemini reads the bill (server key `GEMINI_API_KEY`, optional `GEMINI_MODEL`; default `gemini-3.5-flash`). If Google answers "busy", the read is retried, then falls back to `gemini-2.5-flash`.
  - A new purchase invoice opens filled in, at full width. Above it, a bar for the uploaded bill shows the bill's total, *Open PDF* (a new tab, to put beside the form), *Discard*, the checks and *Add supplier*. *Show bill* folds down the PDF with the totals and other details. Nothing is saved until you save.
  - **Filled in:** supplier invoice number, dates, currency, prices with or without VAT, the purchase order (when the PO number matches), lines (quantity, unit price, line discount, VAT rate) and the whole-bill discount.
  - **Supplier:** matched by TRN, then by name (ignoring LLC, FZE and the like). For an unknown supplier, *Add supplier* opens the supplier form filled from the bill (name, TRN, address, email, phone, payment days, plus your supplier custom fields). Nothing is created until you save it.
  - **Items:** matched by code, then by name. A printed line number ("1.)") is not taken as an item code. Other lines use the default expense account.
  - **Units:** a line keeps the bill's unit when it matches one in Settings → Units of measure (pcs, nos, mtrs, kg…). A line with no unit printed gets the default unit, as every line without an item does. Purchase invoice lines now keep that unit through edits and duplicates.
  - **Terms and conditions:** filled into the invoice's terms, one section per heading.
- **Checks shown beside the form:**
  - The bill's printed subtotal, VAT and total against ours.
  - A VAT rate with no matching purchase tax code.
  - A PO number that wasn't found.
  - An unreadable date or invoice number.
  - A document that isn't an invoice.
  - More than 100 lines.
  - A currency that isn't active.
- **Other details on the bill** (delivery note, quote reference, bank details…) are listed with a copy button. Your own company's details, where the bill is addressed to you, are left out.
- **Attachments tab on every purchase invoice:**
  - The uploaded bill is listed there, and you can attach other files: PDF, photos, Word, Excel, CSV, text or email.
  - Limits: 10 MB per file and 10 files per invoice.
  - PDFs and photos open in the browser; other files download.
  - Any file, the uploaded bill included, can be removed. A deleted draft takes its files with it.
- **File names with Arabic letters, dashes or emoji** open and download correctly (project attachments too); before, they failed with a server error.
- **Clean-up:** an upload never saved as a purchase invoice is deleted after 7 days. An upload feeds one invoice only. Attachments are included in backups.
- **Off by default:** *Settings → Document defaults → Bill reading*. It can't be turned on without a server key.
- **Purchase documents match the sales side:**
  - **Subject:** purchase quotes, orders and invoices have the one-line *Subject* (optional, up to 200 characters). It carries quote → order → invoice and through revisions and duplicates. It is printed on the PDF and shown on the detail page. A supplier payment line shows the bill's subject, else its order's, as receipts do.
  - **Tax date:** the purchase invoice form no longer has a *Tax date* field. The VAT date is the invoice date, as on sales invoices. Editing a bill moves its VAT date with its invoice date.
- **Per-business view choices:** hidden Overview cards and sections, list columns and the Overview period are kept per business on this browser too. Before, the browser's copy was shared, so choices made in one business showed in every business.
- **PDF template on a document:** the template dropdown shows even when the business has only one template. Before, it was hidden until there were two.
- **v71 migration**: the `bill_scans` table and `business_accounting_settings.ai_bill_reading_enabled`. **v72**: the `document_attachments` table. **v73**: `subject` on `purchase_quotes`, `purchase_orders` and `purchase_invoices`.

## 2026-12-10 (Audit fixes — business v70, system v11–v12; PR #83, deployed 10 Dec 2026)

- **E-invoicing on PINT AE 1.0.5** (mandatory since 3 Dec 2026). Unsent e-invoices are rebuilt as 1.0.5 from their snapshot; sent ones keep their 1.0.4 XML. The image build and CI fail without the validator. Readiness follows the 1.0.5 rules (service accounting code optional, one credit-note reason, seller TRN on 480/81, `CL` dropped → `TL` by v70). Lock triggers also cover terms, subject and the document discount.
- **Accounting maths**: amounts follow the currency's decimals (3 for BHD/KWD/OMR); reverse-charge and import codes are purchase-only; a document discount's VAT is split without negative line shares; cash-basis P&L counts refunds; the overview trend shows net-negative months; opening balances refuse AR/AP control accounts; sales invoices and credit notes print the legal name.
- **Platform admin** (system v11): archived businesses count toward the limit and the owner can unarchive or delete them (/businesses → Archived); an append-only audit log of business, team and platform actions; platform-admin visits appear in the business's activity log; business suspension is per membership; SMTP passwords bound to their business; same-origin check on state-changing API routes; uniform invite replies.
- **SaaS groundwork** (system v12): plans (Trial, Solo, Business, Plus, Custom), trials that turn read-only when they end, document caps and a TRIAL watermark on trial accounts. Existing accounts are Custom with nothing changed.
- **Wording**: example placeholders, subtitles and jargon removed across ~235 files; info tips carry what the user needs.
- **Quality of life**: toasts bottom-right with no coloured edge and a gentle pop; the overview period picker only shows with the Posted sales card; draft recovery on credit/debit notes, receipts, payments and bank transactions.
- **Speed**: receipt, payment, note, delivery-note and cheque forms no longer load every invoice; no crypto polyfill on inventory lists; Sentry Session Replay removed; rich-text editors load on use.
- **Code**: receipts and supplier payments share one service, customer and supplier statements one statement service.
- **Safety**: the deep check and `db:verify-schema` report missing or changed triggers; `npm run data:copy` gives a worktree its own dev data; Find & recode no longer changes the tax code of bank transactions.
- **Verification fixes** (same branch): read-only accounts get readable refusals everywhere and can still remove members, archive or delete; e-invoice jobs keep running when read-only; conversions keep line discounts; goods receipts from foreign-currency orders cost correctly; oversize fixed discounts are refused; statements show one total per currency; system-DB triggers are in the deep check; e-invoices with an earlier send attempt are never rebuilt.
- **CI**: the browser-test shards fetch the PINT AE validator before their production build (a production build never sends an unvalidated e-invoice).
- **Owner decisions recorded** (EINVOICING_PLAN §8): D8 e-invoice jobs keep running for read-only accounts; D9 an e-invoice with any earlier send attempt is never rebuilt in a newer version. Toasts bottom-right and one Approve button (DESIGN_SYSTEM).

## 2026-12-10 (Re-issue an invoice; Duplicate copies custom fields — business schema v69)

- **Re-issue** (sales invoice → *More*), for the rare invoice a customer could not accept, for example one rejected on their procurement portal, which then refuses the same number again.
  - It asks for a reason, then **voids** the invoice (keeping the reason) and opens a **draft copy** that gets the next invoice number when posted.
  - The copy keeps the customer, lines, sections, custom fields, PDF template and the sales order and quote.
  - When the invoice can't be voided, it is **cancelled with a full credit note** instead, and the dialog says why. This happens when its period or VAT period is locked, its e-invoice was reported, or it has delivery notes.
  - Both invoices show the link: "Re-issued as INV-006 · reason" and "Replaces INV-005".
  - Everything happens in one step: if the copy can't be made, the original is left as it was.
  - Not offered for an invoice that has receipts or credit notes against it.
- **Duplicate copies custom fields** on every document type (quotes, orders, invoices, credit notes, debit notes, sales and purchase): header and line fields. Before, header fields were never copied, and invoice and note line fields were dropped.
- **Duplicate no longer links the copy to the original's sales order, quote or purchase order** through a reference that is just that order's number. That re-link made duplicating an invoice of a completed order fail. Link the order on the copy by hand if it is wanted.
- Fixed: posting a draft credit note or debit note from its page cleared its line custom fields.
- **v69 migration**: adds `sales_invoices.void_reason` and `sales_invoices.replaces_invoice_id`.

## 2026-12-10 (Bank details on PDFs come from Banking — business schema v68)

- **PDFs print bank details from a bank account in Banking → Accounts, never from a template.** Templates no longer have bank name, account name, account number, IBAN or SWIFT fields, so nobody can type other bank details onto a document.
  - The bank account used: the invoice's payment bank account, else the default payment bank account (Settings → E-invoicing), else the bank account on the main bank ledger. Nothing prints if that account has no IBAN.
  - The account name is the business's legal name; posted invoices use the name frozen when they were posted.
  - Sales invoices, quotes and orders print them. Purchase documents, credit notes and delivery notes do not.
  - The template keeps a *Show* switch and a *Payment note* (for example "Quote the invoice number").
  - Template previews show the business's real bank account.
- **Bank accounts have a SWIFT/BIC field** (optional, 8 or 11 characters), printed with the IBAN.
- **Bank details in Blocks (beta) and Designer (beta)**: a *Bank details* block, and a Designer part that is hidden until you show it.
- **v68 migration**: adds `bank_accounts.swift_bic`. A SWIFT typed on a template is kept on the bank account with the same IBAN. The typed bank details are then removed from every template.
- Customer and business details (name, address, TRN, contact) were already printed from the customer record and the business profile; templates only show or hide them.

## 2026-12-09 (Shared PDF templates — business schema v67)

Step 1 of the PDF template plan (`reports/PDF templates — restart plan and sample analysis.md`, local).

- **One list of templates for all documents** (Settings → PDF templates, *Templates* tab), modelled on Manager.io themes and Xero branding themes.
  - The built-in **Standard** template is locked; it can be cloned, not edited.
  - *New template* clones Standard or any template under a new name and opens the editor.
  - Each template has a row menu: Edit, Clone, Rename, Delete.
  - Each template is used for all documents or only the types ticked under *Used for* (for example a template only for invoices and credit notes).
- **Editing on its own page** (`/settings/document-templates/<template>`), with a *Preview and wording for* switch.
  - The look is shared by every document type the template is used for.
  - The title and column labels are set per document type inside the template.
- **Defaults tab**: one default for all documents, and optionally a different one per document type. New documents take their type's default.
- **Every document records its template when it is created**, so changing a default or a template's use later does not change existing documents. The template carries over:
  - quote → order → invoice and purchase quote → order → bill;
  - invoice → credit note and bill → debit note;
  - revisions and duplicates.
  It carries over only when the template is used for the new document's type; otherwise the new document gets its type's default.
- **On a document page** a *Template* picker sits next to the zoom controls. It appears when two or more templates can be used for that document, posted documents included. The paper view, Download PDF, the batch ZIP and email attachments all use it, and the change is recorded in the activity log. The forms have no template field.
- **Deleting a template**, or no longer using it for a type, moves its documents to their type's default.
- **Custom fields**:
  - Header fields can now be defined for quotes, sales orders, credit notes, purchase quotes, purchase orders, purchase invoices and debit notes. Before, only sales invoices, customers and suppliers had them.
  - Credit and debit notes get line fields.
  - Header fields sit in the form's header next to Reference and Subject; the sales invoice's fields moved there from a separate box.
  - All of them print on PDFs when "Show on PDF" is ticked. Before, header fields printed only on sales invoices.
- **Who can change templates**: anyone who can open Settings can create and clone templates and edit, rename or delete the ones they created. Administrators can change any template. Other people's templates can be used and cloned, not changed. The Defaults tab stays administrator-only. Templates record `created_by`; designs that existed before have none, so only administrators change them.
- **Layout (beta)**, a new layout choice next to Modern, Classic and Minimal, which stay as they are:
  - The page is built from blocks in rows of one to three columns, edited with [Puck](https://github.com/puckeditor/puck) (MIT): drag blocks from the list onto the page and set each block's options on the right.
  - Blocks: logo, our details, title, number and dates, customer/supplier box, subject, custom fields, document sections, line items, totals, terms, text, signature, space or line.
  - Options per block include heading bars and colours, label style ("Label : value"), table header colours and borders, numbered rows and the amount in words.
  - One HTML renderer draws each block in the editor, on the document page (paper view) and in the PDF, through Chromium, so all three match.
- **Designer (beta)**, a second trial editor next to Layout (beta):
  - Pick one of five designs from a gallery: Modern, Two boxes, Bordered, Totals in table and Compact. Three of them follow the sample quotes and invoice.
  - Click a part of the page (header, customer and details, subject, sections, line items, totals, terms, signature and footer) to change only that part's options. Header, parties and footer arrangements are picked from small sketches.
  - Parts move with ↑ ↓ and hide with the eye.
  - It prints through the same HTML renderer as Layout (beta).
- **Layout (beta) editor improvements**:
  - Clicking a block in the list adds it after the selected block.
  - The page is drawn in an A4 frame with Puck's own zoom, and a *Full screen* mode has its own Save button.
  - The outline names rows (Header row, Customer row, Footer row) and their columns (Left, Middle, Right).
  - Selecting a block no longer scrolls the whole settings page.
  - New block: "Your details box".
- **New template asks for a design type**: *Standard* (the Modern, Classic and Minimal settings), *Designer (beta)* or *Blocks (beta)*. Every business can make all three. *Clone* in a row's menu copies an existing template as before. "Layout (beta)" is now called "Blocks (beta)".
- **Designer (beta)**:
  - *Undo* and *Redo* buttons, plus Ctrl+Z and Ctrl+Shift+Z. Each click is one step, and typing in one box counts as one step.
  - A *Note* part holds free text. It is hidden until you show it, moves like any other part, and can be bold or boxed. Designs saved before keep it hidden.
  - *Edit as blocks* opens the same page in Blocks (beta) for free editing. The design is kept, so switching the design type back restores it.
- **Blocks (beta)**: *Presets* starts the page from any of the five Designer designs, or from the starting layout. Text blocks can have a box around them.
- **Totals inside the line items table**, under the amounts (tax invoice style). Available in Designer (beta) and as a Line items option.
- The template toolbar stays visible under the app header while scrolling.
- **Editor toolbar**: *Used for*, *Preview as*, *Presets* (the starting points and *Reset to the built-in design*) and *Save template* sit in one toolbar row.
- **Faster PDFs**: the image installs Debian's `chromium-headless-shell` instead of the full `chromium` and launches it in `"shell"` mode. In a 1-CPU, 3 GB container a one-page invoice took about 195 ms instead of 520 ms, and idle memory was 189 MB instead of 356 MB.
- **Schema v67**:
  - `document_templates` is rebuilt as id, name, `is_builtin`, `document_types` (JSON, `[]` = all), settings and dates. The built-in row has id `standard` and is protected by a trigger.
  - New `document_template_defaults` (`*` or a document type → template) and `document_template_choices` (document → template).
  - Existing designs keep their look:
    - The shared sales invoice design becomes *My design*, used for all documents and the default.
    - A type's own design becomes *<Type> design*, limited to that type and its default.
    - Titles and labels move into that type's wording.

## 2026-12-09 (Settings consolidation — system schema v10)

- **Settings hub**: one card per settings page (14, was 28). Tabs inside a page (Business profile → Details / Contact & address / Branding / Regional formats; Email → Connection / Style & signature / Templates, …) are no longer separate hub cards. Four groups: Business · Accounting & tax · Documents & email · Account & system. No card subtitles, group descriptions or page subtitles; the search box just says "Search settings".
- **Search** still reaches every tab: results show "Page › Tab" and open that tab (also in the Ctrl+K command palette). Multi-word queries match each word.
- **Document numbering** is now a tab of Document defaults (`/settings/numbering` redirects).
- **Removed** the "Jump to setting" dropdown on settings pages (the hub search and Ctrl+K cover it).
- Page titles match their hub cards (Customize menu, Bank rules, Activity log, System health).
- **Appearance follows the account (system v10)**: colour theme and table density are saved to the user's account alongside font and text size, so a new browser or computer looks the same. Previously theme and density lived only in the browser, and a stale font/size cookie on a second computer overrode the saved choice. Existing users' current browser choice is adopted on first load.
- **Error log** (Settings, administrators): errors in this business in plain words — what failed, the likely cause, who hit it, on which page — with technical details behind a click; filter by person, level and text. System health (memory, databases, Sentry) is a tab for platform admins only; `/settings/system-health` redirects. Platform admin → Error log shows every business, searchable by person or business.
- **Logging everywhere**: unhandled page/route errors now record the signed-in user; server action failures that showed a generic message are logged with user, business and page (they were silent before); browser-side crashes are reported to `/api/client-errors`. Log lines older than 90 days are pruned daily.
- **Document defaults**: per-document form defaults show only what that document uses — amounts include tax, tax code, sales/expense account, payment term (chosen from Payment terms, end-of-month aware), or notes. Removed four switches no form read (discount/line number/description/tax code columns).
- **One settings list editor** (`SettingsListManager`): Payment terms, Terms & conditions and Units of measure share Add button → dialog, Default/Inactive badges and a row menu (Edit, Make default, Move, Activate/Deactivate, Delete).
- Header account name shows up to 12rem before truncating (full name on hover).

## 2026-12-09 (Business schema v66 — environment parity)

- A schema comparison of production against a freshly created business database found three currency-guard triggers missing on all production businesses (lost in an earlier table rebuild). v66 re-creates them where missing; the baseline is regenerated at v66. Local dev databases with an outdated `post_dated_cheques` definition were rebuilt to the current one, so local and production schemas are identical.

## 2026-12-09 (Business migrations squashed to the v65 baseline)

- Business schema versions 0–65 are now one generated baseline (`src/core/db/business-baseline.generated.ts`, `scripts/generate-business-baseline.ts`), about 5,000 lines of step-by-step migration code removed. New business databases are created in one transaction. Verified: the baseline database has the same 402 schema objects as a step-by-step migrated one and the same seed rows (apart from generated ids and timestamps); `check:schema` in sync.
- Databases and backups older than v65 are refused with a clear message (restore them with an earlier release first). Tests that exercised individual historical migration steps were retired with those steps.

## 2026-12-09 (UI consistency audit — business schema v65)

The full audit, rounds and verification are in `reports/Deep audit 2026-12-08.md` (local).

- **Shared, animated controls**:
  - `SegmentedControl` replaces every hand-rolled toggle/filter pill group.
  - `ChoiceCard`, `Switch`, `PasswordInput` and `CheckboxField` replace hand-built option cards, switches, password toggles and checkbox rows.
  - Date fields open their picker on a click in the empty part of the field.
- **One UI per document family**:
  - Sales/purchase quotes and orders, receipts/supplier payments, credit/debit notes, invoice lists and customer/supplier lists render shared form, table and action components from small per-module configs.
  - `PageHeader` gains `badges`, `meta`, `eyebrow` and `stacked` and now heads every detail page.
- **Settings**:
  - Settings forms use `SaveBar` (dirty tracking, Discard).
  - Business profile is split into Details · Contact & address · Branding · Regional formats.
  - Activity log has Log · Retention tabs.
  - Bank rules and units of measure use row menus.
- **Wording**: sentence case for titles, sidebar, buttons, labels, menus and toasts (CSV headers and printed PDF/email text unchanged). Thrown technical errors (network, JSON, database) show a plain sentence instead.
- **Code**:
  - One `ActionResult` shape and `actionErrorMessage` for server actions.
  - Shared date/money/IP helpers, Zod at action boundaries, consistent admin guards, shared revalidation helpers.
  - All list tables on the TanStack v9 API.
  - knip clean (dead code removed).
  - Unused dependencies dropped; missing ones declared.
- **Fixes**:
  - The SaveBar Discard button no longer submits its form.
  - Debit-note list sorting by Total/Status works.
  - Invoice-form due dates no longer shift a day in UTC-west time zones.
  - Parallel processes migrating a fresh database no longer collide (`schema_migrations` race during builds).
  - Business v65 drops the unused `document_templates.template_json` column.
- **Docs**:
  - README command and environment tables.
  - ARCHITECTURE/DEPLOYMENT schema history up to system v9 / business v65.
  - DESIGN_SYSTEM primitives and the page-or-dialog rule.
  - The completed UX plan moved to `docs/history/`.

## 2026-12-08 (Accounts, platform admin, users & permissions — system schema v8–v9)

- **Account boundaries**: only account owners (and platform admins) create or import businesses; team members can't spin up their own. Suspending an account locks its whole team out of its businesses (pages, API, direct database access). A suspended business refuses rename, archive, delete and team changes. Only the owner archives; only a platform admin restores; archived businesses don't count against the limit.
- **Module limits per account (system v8)**: the platform admin chooses which modules an account's businesses may use (e.g. no HR & Payroll). Applies to everyone in those businesses, admins included; Settings is always on.
- **Account creation by invite**: *New account* emails a set-your-password link by default (or set a password directly). Invite links work once and are cancelled whenever the password is set another way or access changes.
- **Platform email (system v9)**: Platform admin → Settings holds the platform's own mailbox (provider, sender, password stored encrypted, test send). Used for account invites and resets, and by businesses without their own email. Changing the server requires re-entering the password.
- **Platform admin area**: sidebar layout like the app; Accounts (tabs: Permissions, Businesses, Team), Platform admins (add, resend invite, remove; never the last one), Audit log (who and which business), System health (simplified), Settings. A bar shows when a platform admin views someone's business.
- **Users & permissions** (business settings): users table with a page per user (Permissions / Approvals tabs), ready-made roles (Sales, Purchasing, Accountant, HR & Payroll, Inventory, View only), copy permissions from another user, give a new user several businesses of the account at once, and switching to Administrator keeps their Standard permissions for later.
- **Security fixes**: sign-in links for account owners and admins are email-only; old invite links can't open a promoted admin; login redirect accepts same-site paths only; admin pages re-check admin access on every load.
- **Other**: standalone *My account* page for people without a business; My Businesses shows the account's usage against its limits.

## 2026-12-07 (Fixes from the production QA run — schema v64)

Found by testing end to end on the production test server (sales, purchases, cheques, settings changed after data exists); details in `reports/QA findings 2026-12-07 (production test server).md`.

- **P&L includes operating expenses**: the report filtered on a subtype accounts never use (`operating` instead of `operating_expense`), so expenses were missing and net profit was overstated. Every income/expense account now lands in exactly one group.
- **Seller details frozen as issued**: a posted invoice or credit note prints the seller name, address and TRN it was posted with, including "no TRN". Before, an empty TRN fell back to the current profile, so a TRN added later appeared on old invoices. Drafts print the current details.
- **Tax Invoice title**: invoices and credit notes from a seller with a TRN are titled *TAX INVOICE* / *TAX CREDIT NOTE*.
- **Credit and debit notes** print the invoice or bill they correct (with its date) and the reason.
- **VAT total kept when the VAT column is hidden** in the PDF design.
- **VAT warning on invoices**: the invoice page warns when VAT is charged while the business is not VAT-registered, or before its registration date.
- **Payment terms**: a customer on *Immediate* (0 days) gets a same-day due date; the *Default* term in Settings → Payment terms is used when the customer and form defaults have none (end-of-month terms count from month end); a form default of 0 means immediate.
- **Supplier balances**: the supplier list's Outstanding and the supplier page include debit notes and refunds (the list subtracted refunds and ignored debit notes); the supplier page shows *Debit Notes* and paid net of refunds.
- **Statements**: on the same date, documents come before what settles them (credit notes, receipts, refunds), so the running balance no longer dips negative; supplier statements show the supplier's invoice number as reference.
- **Receipt / payment paper** lists refunds made from it and the credit actually left.
- **Status**: a credit or debit note alone no longer marks an invoice or bill *Partially Paid* (only receipts/payments do).
- **Buttons**: a quote invoiced directly links to its invoice; *View Linked Order/Invoice/Bill* is shown only when a linked document exists.
- **PO → bill**: *Create Invoice* opens the bill form prefilled from the order; the supplier's invoice number must be typed in (no generated `INV-PO-…`).
- **Bank names**: bank/cash pickers, receipt/payment lists and refunds show the bank account's own name ("QA Bank"), not the ledger account's.
- **Cheques**: a receipt/payment created by clearing a cheque links back to it; the cheque page warns when its invoice now owes less than the cheque (the rest becomes credit); a "post-dated" cheque dated on or before the day it was received is saved as current; the overview shows *Cheques to Receive / to Pay*.
- **Projects**: Quoted/Ordered labelled net; the clients table's *Invoiced* is gross like Collected/Outstanding; budgets show *Remaining*.
- **Settings**: terms & conditions sections can be deleted (settings has no `delete` permission; it uses `edit`); internal codes such as `PERMISSION_DENIED:` are no longer shown; clearing the emirate in Business profile or Tax settings clears the other.
- **Email templates (v64)**: the templates seeded into every business said `{{total_amount}} {{currency}}`, so emails read "AED 1,050.00 AED"; saved templates are corrected.
- **Smaller**: UAE dates (not UTC) for un-applied credit rows and customer/supplier "Added" dates; plain business/team limit messages; lock-date message with a readable date; email preview numbers per document type; project notes ask before deleting; receipt form back link; overview *Bank and cash balance*.

## 2026-12-06 (Cheques, document subject, simpler projects page, sliding tabs — schema v62–v63)

- **Cheque register (v62)**: post-dated and current cheques, received or issued. *Held → Deposit → Clear or Bounce*; Clear and Bounce appear only after Deposit, and each step asks for its date (a cheque cannot clear before its cheque date or deposit date, or in the future). Nothing posts until clearing, which creates the receipt / supplier payment on the clearing date, settles the linked invoice (capped at what it owes; the rest is credit) and links the cheque to it. Reversing that receipt or payment puts the cheque back to deposited. Register and edit on their own pages, a detail page per cheque, edit/delete while held (cheques booked to the ledger when received, before Nov 2026, can only be cancelled). Totals sum base-currency cheques; 3-decimal currencies work. v62 rebuilds `post_dated_cheques` (adds `cheque_type`, `receipt_id`, `supplier_payment_id`) and links already-cleared cheques to their receipts.
- **Subject (v63)** on sales quotes, orders and invoices: carried quote → order → invoice (convert, duplicate, revisions), printed under the customer details on every PDF design and the paper view, shown on the detail pages; receipt lines show the invoice's subject (or its order's / quote's) under "Settlement toward Invoice …". `{{subject}}` and `{{this.note}}` for custom HTML designs.
- **Titles**: receipt and supplier payment PDFs are titled *RECEIPT* / *PAYMENT*; the receipt email subject is "Receipt …" (v63 renames default templates only).
- **Projects**: the detail page is in tabs (Overview, Clients & Stakeholders, Sales, Purchases, Activity, Files); sales and purchase quotes and sales orders are listed (current revisions only, purchase orders too); *Quoted* and *Ordered* figures; Sales/Purchases tabs only for people who may view those modules; extra copy, pills, contact column and new-document shortcuts removed.
- **Required fields** show a red asterisk across forms (`Label` / `FormField` `required`).
- **Sliding tabs**: every horizontal tab bar (pill and underline) shares one animated indicator; tab buttons have no focus ring (the pill marks the focused, active tab).
- **Borders** stay one neutral colour app-wide (the global rule deliberately overrides border-colour utilities).

## 2026-12-05 (Customer and supplier credit: refunds, un-apply, balance sheet — schema v61)

- **Overpayments stay as credit on the receipt**: money received beyond the invoices it settles is customer credit, held on that receipt (no credit note: the sale and its VAT are unchanged). Supplier payments work the same way.
- **Refund from a receipt or payment (v61)**: unallocated receipt credit can be paid back (Dr Accounts Receivable / Cr Bank), and supplier payment credit received back, like credit-note credit. A receipt or payment with a posted refund cannot be reversed until the refund is voided.
- **Remove an allocation**: on a receipt, supplier payment, credit note or debit note, *Remove* takes it off an invoice: the invoice opens again and the amount returns to the credit. Any realized FX the allocation booked is undone on the allocation date, and removals are listed on the source document. This is how to void one invoice that a multi-invoice receipt paid. A note cannot be removed from its own invoice.
- **Credit from a locked period** can be applied to an invoice in an open period (the lock is checked on the date the credit is applied, not the receipt's date).
- **Reversing a receipt or payment** lists the invoices that open again.
- **Customer and supplier pages** show *Customer credit* / *Supplier credit*: one row per receipt, payment or note with credit left (amount, used, refunded, available) with *Apply* and *Refund*; the rows add up to the total.
- **One credit banner on invoices and bills** offers receipt/payment credit and note credit together.
- **Balance sheet**: customers with a credit balance show as *Customer credits* under liabilities and suppliers with a debit balance as *Supplier advances* under assets; Accounts Receivable / Payable are shown gross.
- **Aging and FX revaluation** subtract refunds from receipt, payment and note credit; payables aging uses debit-note allocations, and note credit applied at a different rate is counted at its own rate.
- **Wording**: "advance retainer", "credit pool" and "vendor prepayment deposit" are now "customer credit" / "supplier credit".
- **Supplier realized FX fixed**: applying supplier payment or debit-note credit to a bill at a different rate booked the FX gain/loss the wrong way round (AP drifted from the supplier ledger by twice the difference). It now ties out.
- **Foreign credit is used up exactly**: credit from a receipt/payment is consumed in proportion to its remaining base value, so a fully used foreign credit no longer leaves a fils behind after a refund or a removed allocation.
- **Refunds through foreign-currency bank accounts**: credit can be refunded from a bank account held in its own currency (the refund dialog only offers base-currency accounts and accounts in the credit's currency).
- **Applying a receipt again to an invoice it already pays** is no longer offered and explains what to do (remove the allocation and apply the full amount) instead of a database error.
- **Journal links**: refund, credit-application and allocation-removal journals have names and open their receipt, payment or note.
- **Foreign-currency debit notes**: a debit note against a bill now reverses its cost and VAT at the bill's exchange rate (as credit notes already do against their invoice) and releases exactly what the bill still carries in AP; any difference goes to realized FX gain/loss. Before, a note at a different rate left AP out of line with the bills by the full exchange difference, and several small notes could leave a fils on a settled bill. Re-saving a posted note reposts it when what it settles has changed.
- **Receipts and payments dated before their invoice**: when a receipt (or supplier payment) is allocated to an invoice dated after it, the money is customer credit until the invoice date and the allocation's realized FX is booked on the invoice date (like applying credit later). Before, the FX was booked on the receipt date, so the aging report and the ledger disagreed for the days in between. Applies to receipts posted after approval too.

## 2026-12-05 (Bullet styles, total in words, email attachments, leaner invoice forms)

- **Bullet styles**: formatted text in custom sections and terms & conditions (on every document and in Settings) can use round, arrow (➢), square (▪) or dash (–) bullets, from the arrow next to the bullet button. They print on all PDF designs (the arrow and square are drawn, so they don't depend on the font) and the on-screen document. Pasting from Word keeps arrow and square bullets.
- **Total in words** under the totals on PDFs and the document view, in a light band (e.g. "AED Two Thousand Seven Hundred Fifty-Six and Seventy-Nine Fils Only"); `{{totalInWords}}` for custom HTML designs. Not on delivery notes or goods receipts.
- **Email attachments**: the email window lists the PDF with its size and takes more files (drop them or browse), each with its size and a running total against the limit. The limit comes from the business's mail server (what it announces when connecting, less the growth of encoding), capped at the provider's published limit (Gmail 25 MB, Microsoft 20 MB), or 20 MB when unknown. Files that don't fit, and programs/scripts that providers block, are refused with a reason. Added files go to the mail server only; Sent Emails keeps their names and total size, not the files.
- **Zip files are checked** before sending: one containing a program or script, or a password-protected one, is refused (Gmail and Microsoft block them and the email would fail). Gmail's "552-5.7.0 … security issue" and size-limit replies are explained in plain words on a failed send.
- **Sent Emails**: the list shows the first attachment and "+N more" (all names on hover) with the total size; the email's page lists the attachments under the body.
- **Faster checks**: in CI the ARM64 image is built and tested at the same time as the source and browser checks instead of after them (a release tag is still only given after every check passes, by re-tagging the tested candidate image), so a pull request takes about half as long. `npm run test:e2e:parallel` runs the browser suite as parallel shards locally.
- **One dropdown style everywhere**: every "pick a value" field (about 90 across settings, reports, lists, documents, banking, inventory, payroll and e-invoicing — e.g. Default tax, Discount type, report filters, status filters, rows per page) now uses the app's own dropdown (`Select` / `FormSelect`, built on the Combobox popover) instead of the browser's native list. A search box appears only on lists of more than 10 options (or where typing can create an entry); short lists like %/Amount or Calculation type have none. The old native-select component is removed and ESLint rejects new `<select>` elements; the rule is in docs/DESIGN_SYSTEM.md → Dropdowns.
- **Currency** moved from the top of quote, order and invoice forms (sales and purchase) into the box under the line items, above *Default tax*.
- **Invoice and credit note forms**: *VAT tax date*, *Supply emirate*, *Payment method* and *Pay into* are removed from the sales invoice form, and *VAT tax date* and *Supply emirate* from the sales credit note form. The VAT date is the document's date. The supply emirate is the business default from VAT settings (a credit note takes its invoice's), which is where the VAT return reports it. E-invoices take the payment method and bank account from Settings → E-invoicing.
- **Links on converted invoices**: an invoice made from a sales order now also links the order's quote (on creating, editing and converting), so *Sales quote* is filled in on the invoice and the quote lists the invoice; an invoice started from a quote links it too.

## 2026-12-04 (Revision dates on quotes and orders)

- **Revised date**: a revision (R1 and later) of a sales or purchase quote or order prints the original document's date as *Date* and its own date as *Revised* (on the page and all PDF designs; `{{revisedDate}}` in custom HTML designs). Intermediate revisions' dates are not listed; the revision number and the revision history show them.
- **New revisions are dated today** (never earlier than the revision they replace) instead of copying the old date; a quote keeps its validity period (the *Valid until* date moves with it).

## 2026-12-04 (Form clean-up and sections on every document — schema v60)

- **Form actions**: every form ends with Cancel and one save button in the page (as on the customer form); the sticky footer bar with the repeated total and status is gone (document forms, payslips, projects, receipts/payments, bank and cash accounts, transfers, bank transactions, inventory items, locations, delivery notes, goods receipts, stock adjustments). Document forms have one button: **Save draft** (or **Save changes** on an issued or posted document). Issuing, posting and submitting for approval are done from the document page; the "Save & Issue / Create & Post" split buttons and their "& New / & Email" options are removed. Credit and debit notes get a **Post** button on their page. Receipts and payments keep one Record/Post button (no dropdown).
- **Line items**: *Line columns* moved to the Line items header; *Default tax* moved down into the box with *Amounts are tax inclusive* and *Discount on total*, as a compact dropdown.
- **No "# auto-allocated on save" badge** on quote, order, invoice and bill forms.
- **Invoices and bills**: the "apply advance credit / prepayment upon posting" option is gone from the form (posting now happens on the page, where *Apply credit* / *Apply prepayment* already works on the posted document).
- **Sections and terms on every document (v60)**: sales orders, invoices and credit notes, and purchase quotes, orders, invoices and debit notes get the quote's custom sections (tables and text above/below the lines) and Terms & conditions sections, replacing the old Notes / Terms boxes. They carry over on conversion (quote → order → invoice, purchase quote → order → bill) and duplication; new sales quotes, orders and invoices start with the sections marked *Include on new sales documents* in Settings. Existing notes and terms moved into "Notes" / "Terms & Conditions" sections; the terms text is still stored for e-invoices, emails and custom templates. Settings → Form defaults no longer shows Default notes/terms for these documents.

## 2026-12-04 (Discount on total, document flow fixes — schema v59)

- **Discount on total (v59)**: sales and purchase quotes, orders, invoices, credit notes and debit notes can carry a discount on the whole document, as a percentage or an amount ("Discount on total" below "Amounts are tax inclusive"). It comes off before VAT (UAE: VAT is due on the price after discount) and after any line discounts. It is split over the lines pro rata to their amounts, with leftover fils going by largest remainder, so each VAT rate's taxable amount drops in proportion and the split always adds up exactly. In tax-inclusive mode an amount is gross, so the total drops by exactly that amount. Totals show Subtotal → Discount → Taxable amount → VAT → Total on the form, the document view and all PDF designs; line rows keep their own amounts. Revenue (or cost) and VAT post net of the discount on each line's own account. E-invoices carry it as one document-level allowance per VAT category (reason 95), validated against the official PINT AE Schematron. It carries over on conversion, duplication and revisions. Bulk tax-code recode is refused on a discounted document (edit the document instead).
- **Purchase invoices** now store "Amounts are tax inclusive" (the lines were priced with it, but the flag was not saved, so re-opening a tax-inclusive bill showed it as exclusive).
- **Document flow strip**: an order with no stock lines (or with inventory off) shows Fulfillment / Goods Receipt as not required instead of "Delivered / Complete"; sales order delivered quantities now come from posted delivery notes; steps count as done only for issued or posted documents (drafts show as pending); void invoices no longer block re-invoicing an order; quotes show their invoices; invoice and order references resolve to the current revision and never to a draft, cancelled or superseded document; a draft order can no longer be moved onto a quote another order already accepted.

## 2026-12-03 (Quotes: draft numbering, revisions, custom sections and terms — schema v56–v58)

- **Parties and lines (v56)**: customers and suppliers have one name (no separate legal name); quote and order lines no longer carry a ledger account (only invoices post, and an invoice made from a quote or order starts on the default account); a party's currency follows its latest document. Banking "Accounts" reworked; Issuing authority uses the app's combobox with free text; the e-invoicing section on parties starts collapsed; prices are tax-inclusive by default (Form defaults setting).
- **Draft numbering (v57)**: draft quotes, orders, purchase quotes and purchase orders carry a `DRAFT-…` reference and get their number when issued (or when a purchase order is approved), so deleted drafts leave no gaps. Draft series in Settings → Numbering. PDFs of drafts show a DRAFT watermark.
- **Revisions (v57)**: *Make current* restores an earlier revision with its real status; numbering continues forward (R1 → R2 → back to R1 → R3). Deleting a draft revision restores the one it replaced. *New Revision* is not offered on drafts, older revisions, or documents with a live order or invoice. Cancelling an order frees its quote. The older-revision banner links to the current revision.
- **Print buttons removed** everywhere; *Download PDF* remains (Ctrl+P still prints the page).
- **Quote custom sections (v58)**: tables (named columns, add row/column, paste from Excel or Word, drag column widths, numbered rows, total row) and formatted text blocks (optionally printed as a table with a numbered row), placed above or below the line items.
- **Terms & conditions (v58)**: named sections kept in Settings → Document defaults → Terms & conditions (Payment, Delivery, Warranty, Completion, Proposal Validity, General Notes, Exclusions, Force Majeure, plus your own), added to a quote from one dropdown or as a one-off "Other", and edited per quote. The quote's Notes box is replaced; existing quote notes and terms were moved into sections. On orders and invoices made from a quote the terms carry over as text.
- **PDF**: sections print on all three designs and the on-screen document; Inter Bold added so bold text prints bold; the Modern title no longer overlaps the document number.

## 2026-12-02 (Subtle motion and clearer toasts)

- **Toasts**: shown as a readable list instead of a collapsed stack, on the app's own surface with a coloured icon and a thin status accent; placed above the sticky footer and bulk-action bar. Errors stay 10 s, identical messages replace each other, a bulk action reports once (failures listed underneath), batch ZIP downloads show one toast from "Generating…" to "Download started", and a saved notice no longer reappears on reload.
- **Line items**: lines slide to their new place when moved up or down, duplicated or deleted; the moved line flashes briefly; new lines fade in.
- **Buttons and popups**: main action buttons (Create, Save, Post, Cancel, Edit, Convert, Record payment…) press in slightly when clicked; filters, column pickers, menus and icon buttons do not. Buttons keep their width while loading; dialogs and sheets fade out instead of vanishing (menus and dropdowns still close instantly, which keeps keyboard use reliable); tooltips fade in; field errors fade in.
- New dependency: `motion` (line-item animation only).

## 2026-12-02 (Sidebar names and not-found page)

- Sidebar names match the page they open: "Sales Credit Notes", "Inventory Items", "Inventory Locations"; page titles "Post-Dated Cheques", "EOSB Calculator", "UAE VAT Return".
- A missing record inside a business shows "We couldn't find that" within the business shell, with *Go to Overview*.

## 2026-12-02 (UX improvements, phases 0–7 — schema v55)

Plan, decisions and follow-ups: [UX_IMPROVEMENT_PLAN.md](history/UX_IMPROVEMENT_PLAN.md). New shared pieces are listed in [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md).

- **Email setup**: a 4-step wizard (provider, account, sender, test) with plain-language errors for each test step, then a summary page with *Test connection*, *Change settings* and *Turn off*.
- **Email compose**: a rich editor instead of HTML source, preview, Cc/Bcc, "Send me a copy", and background sending with a success or failure toast that names the reason. Business and personal signatures with resizable images; a plain Gmail-like email style by default, with the branded one still available. Images travel as inline attachments. Schema v54 (signatures, Bcc) and v55 (email style).
- **Settings**: 25 pages grouped into 14 tabbed pages; old links redirect to the right tab.
- **Helper text**: long hints moved behind small info icons; page descriptions rewritten in plain words.
- **PDF templates**: safer colour and image inputs, margins, an unsaved-changes bar, "Use shared design" and "Apply invoice design to all".
- **Setup checklist**: an optional floating panel in the top bar for new businesses (skip, or remind later); address and VAT can be entered when creating a business.
- **Polish**: error screens name what failed, status badges, empty states, consistent button wording, and theme colours instead of hard-coded ones (dark mode).
- **Speed**: pages preload when the pointer rests on a link, so most clicks open an already-loaded page; no loading screens. Cache Components was assessed and not adopted (reasons in the plan).
- **Fixes**: bold text now renders (variable Inter font); the setup button no longer reloads the page on every navigation.

## 2026-11-30 (E-invoicing Phase 1: e-invoice tab and simpler screens — released)

Released to production 2026-11-30 together with the Phase 1 core below, after the owner's dev-server test; no schema change beyond v53. Details: [EINVOICING_PLAN.md](EINVOICING_PLAN.md) section 6.6, *UI rework*.

- **E-invoice tab** on sales invoices and credit notes, next to *Document View* and *Operational & Ledger*, instead of a panel above the document. The header shows a small "E-invoice: <status>" badge that opens it, and a one-line notice only when something needs the user. The tab leads with a plain-language status, the next action and a Prepare → Check → Send → Result tracker; missing data is grouped by record with one Edit button each; rule ids, the UUID and the **XML download** moved to a collapsed *Technical details* section.
- **Tabs stay in the URL** (`?tab=einvoice`, `?tab=operations`) on every document page that uses the shared document view, so links and reloads open the right tab; on phones the tab labels shorten and the bar scrolls.
- **Lists**: an E-invoice column on sales invoices and credit notes once e-invoicing is in use; the list's Edit action is hidden while an e-invoice locks the document.
- **Register**: seven grouped filters (Needs attention, Ready to send, In progress, …) instead of twelve, a clearer test-mode banner and "in N days" deadlines.
- **Fix**: an e-invoice rejected after transmission (buyer side or FTA reporting) can no longer be sent again; the tab explains the correction and offers *Create credit note*. A "Check again" that still finds missing data shows a warning, not a success message.
- **Amended invoices** (sales and purchase): an "Amended N×" badge replaces the line of journal numbers in the header; the earlier postings are listed in a *Posting history* table on the ledger tab.
- **Tests**: grouped register filters and list statuses, a resend-after-reporting-rejection check, a user-mistakes test (double send, cancel and resend, actions in the wrong state, send-all skipping incomplete documents, consumer switch, drafts, switched-off e-invoicing, XML without permission; Phase 1 suite now 25), unit tests for the tab's deadline/attention helpers and a check that the list's lock rule matches the server guard, and a three-scenario browser test through the tab (bad `?tab=` links, a real amendment and its posting history, phone width, a Sales-view-only user who sees no e-invoice data, no XML and no register) that can save screenshots of every state.

**Consistency and fixes across the app (same release):**
- **Payroll WPS export** opened on the previous month between midnight and 04:00 UAE time on the 1st (it used the UTC date); it now uses the business date. The Manager.io import's fallback date for undated records uses the business date too.
- **One notice style**: a shared `Callout` (`src/components/ui/callout.tsx`) replaces 16 hand-styled info/warning/error boxes (VAT, tax settings, currency and localization settings, approvals, gratuity, bank transactions and rules, WPS export, report drill-down, e-invoicing).
- **Live refresh** on the credit-note, debit-note, delivery-note, goods-receipt and e-invoicing lists, like the other document lists, so changes from another tab or a background job appear without a manual reload.
- Unused imports removed (lint is clean).

## 2026-11-29 (E-invoicing Phase 1: e-invoice core with the mock provider — schema v53)

Released to production 2026-11-30 with the UI rework above. Plan record and checklist: [EINVOICING_PLAN.md](EINVOICING_PLAN.md) sections 6.6–6.7.

- **E-invoice at posting**: when e-invoicing is enabled, posting (or amending, recoding the tax of, or voiding) a sales invoice or credit note freezes a structured snapshot of the document, the business and the customer, decides the status (Ready, Needs data with the reasons, or Not applicable) and builds PINT AE 1.0.4 UBL XML. It never makes posting fail. Type codes 380/381, and 480/81 for documents with only exempt or out-of-scope lines. Supported now: AED documents, VAT categories S/Z/E/O, line discounts, tax-inclusive prices, buyers on Peppol (TRN) or not on UAE e-invoicing (9900000098); consumers are excluded; foreign currency, special transaction types, reverse charge and exports are listed as "Not supported yet".
- **Official validation**: every payload is checked against the OpenPeppol PINT AE 1.0.4 Schematron in a worker thread right after posting; failures show as Needs data with the rule ids. Generated XML also validates against the OASIS UBL 2.1 schema.
- **Submission outbox**: Submit queues a document; a background job sends it to the provider with an idempotency key, records every attempt, retries transport errors with backoff and polls for delayed results. A crash mid-send neither loses nor double-sends a document. Submission is manual by default (D2) or automatic on posting.
- **Mock provider** with selectable outcomes: accepted, delayed acceptance, rejected by the provider / in exchange / by FTA reporting, transport error, and a lost-response case.
- **Locking**: a queued, sent, accepted or failed-and-retrying e-invoice locks its document against edits, voids and tax recodes (service guard plus new database triggers on invoices, credit notes and their lines); account and project recodes stay possible; the correction is a credit note. A rejection before transmission leaves the document editable.
- **Screens**: Settings › E-invoicing (enable, environment, submission mode, mock outcome, registration type/authority, default payment method and bank, endpoint override, seller readiness); **E-Invoicing** register in the Sales menu (status filters with counts, 14-business-day reporting deadline and overdue flag, search, bulk submit and re-check); e-invoice panel on invoice and credit-note pages (status, what to fix with links, validation result, attempts, XML download, Submit / Retry / Cancel / Check status / Re-check / Release); live readiness on the customer and item forms, a customer warning on the invoice form, and an exemption-reason warning on tax codes.
- **Items** get a **service accounting code** (SAC), required on e-invoices for services (rules ibr-185/186-ae).
- **Environments**: leaving the mock environment resets its sent documents to Ready (attempt log kept); a production acceptance can never be reset. Documents held in a restored backup are released by a user with E-Invoicing "Configure".
- **Platform**: background runner state is shared across Next.js bundles (jobs queued by a server action now reach the runner) and server actions start queued work immediately; PINT AE artefacts are fetched (hash-verified) during the Docker build and in CI (`ERP_PINT_ARTEFACTS_DIR`).
- **Migration v53**: `report_due_date` and `rejection_stage` on e-invoice documents, idempotency key and payload hash per attempt, `asp_config_json` setting, `inventory_items.service_accounting_code`, `einvoice_mock_transmissions`, and the lock triggers.
- **Tests**: Phase 1 integration suite (23), random-document property test, domain unit tests with a golden XML file, browser test for the readiness → submit → accepted flow (657 Node tests; all 99 browser tests pass).

## 2026-11-29 (Fixes from the production-copy release check — schema v52)

Found by running the Phase 0 verification checklist against the production image on a copy of production data.

- **Receipt and supplier-payment journals** (bug since PR #48): they were posted as "Customer Receipt undefined" / "Supplier Payment undefined", without a line reference and without the customer or supplier on the AR/AP line. Settlement posting now passes a typed payload, so a field-name mismatch no longer compiles. Migration **v51** repairs existing entries and their void reversals (number in the entry and line descriptions and references, party on the control line); amounts and accounts are unchanged, and each repaired entry is logged in `data_migration_log`.
- **Delivery-note prefix**: debit notes and delivery notes both defaulted to `DN-`. Migration **v52** moves delivery notes to `DEL-` where the two were equal (issued numbers are kept); Settings › Numbering now refuses two document types with the same prefix.
- **Find & Recode** on sales and purchase invoices keeps the old journal as a superseded version, reverses it and posts the recoded version, like any edit of a posted invoice (bank transactions and manual journals are still recoded in place).
- **PDF titles**: documents without their own template borrow the sales-invoice template's branding only, not its title and column labels (a quote no longer prints "COMMERCIAL INVOICE").
- **Business profile** rejects a malformed TRN even when the business is not VAT-registered (same rule as Tax settings).
- **Units of measure**: a unit used on any document line (quotes, orders, purchase invoices, debit notes, delivery notes, goods receipts) can no longer be deleted.
- **Restored businesses** show their activity history from before the backup.
- **Display**: bank account details show the IBAN; supplier details show the legal name and electronic address; statements, PDFs and party pages label a foreign tax identifier "Tax ID" instead of "TRN"; exemption reason DL8.46.1 reads "Certain financial services" (typo in the official code list; codes are unchanged).
- **New document dates**: new sales invoices, purchase invoices and debit notes default to the business's UAE date; between 00:00 and 04:00 UAE time they were dated the previous day (the UTC date), and a foreign-currency invoice then failed to find that day's CBUAE rate.
- **Tests**: demo data is dated from the business's UAE date, and the document-engine characterization records dates near today as offsets, so it no longer fails depending on the day or hour.

## 2026-11-28 (Phase 0 quality changes applied across all modules — schema v50)

- **Numbering at posting for every ledger document with drafts**: purchase invoices (`DRAFT-PI-`), debit notes (`DRAFT-DN-`), receipts (`DRAFT-RCT-`) and supplier payments (`DRAFT-PAY-`) now carry a draft reference while draft or awaiting approval; the real number is allocated when posted and the draft reference is kept. Each series is in Settings › Numbering, and no fiscal next number can be set at or below an issued one. Quotes, orders, delivery notes and goods receipts keep numbering at creation (they are sent under their number while still open).
- **Debit-note amendments** supersede and reverse the old journal and VAT rows like invoices and credit notes.
- **Purchase invoices**: changing the total or VAT of a posted bill follows the approval policy; batch void no longer deletes drafts.
- **Line units everywhere**: quotes, orders, purchase invoices, debit notes, delivery notes and goods receipts store each line's unit (the item's, else the default unit); PDFs, the preview and custom templates (`{{this.unit}}`) show it after the quantity.
- **VAT preview of older documents**: editing a document posted before category-level VAT previews the per-line method it was calculated with, so the form matches what is saved.

## 2026-11-28 (E-invoicing Phase 0 foundations — schema v44–v49)

Plan, decisions and research: [EINVOICING_PLAN.md](EINVOICING_PLAN.md) (section 5.8 records what was built). Target spec: PINT AE 1.0.4 (no 1.0.5 is published).

- **One owner per identity fact (v44)**: customers and suppliers keep one `trn` column (the `tax_reference` mirror is gone) and structured addresses (`address_line_1/2`, `city`, emirate, `postal_code`, `country_code`) instead of free-text `billing_address` / `address` / `registered_address`; the business TRN lives only in tax settings. Values the migration had to discard are kept in `data_migration_log`. Customer and supplier forms get address and e-invoicing sections; the business profile gets country and emirate pickers. A posted invoice switched to another customer now takes that customer's snapshot. `scripts/einvoicing/migration-report.ts` prints a before/after report for a copy of any business database.
- **Code lists and master data (v45)**: PINT AE code lists generated from the official `resources.zip` (`scripts/einvoicing/generate-codelists.mjs`); units carry a UN/ECE code and one unit is the default for free-text lines; items reference a unit (`unit_id` replaces free-text `unit_name`) and carry item type and HS code; exempt tax codes carry an exemption reason; sales invoice and credit-note lines store their unit; the unused `unit_of_measure` line columns were dropped.
- **Payment and credit data (v46)**: bank accounts take a validated IBAN; invoices take a payment method and the bank account to pay into; credit notes take an e-invoice reason code.
- **Numbering at posting (D1, v47)**: drafts get `DRAFT-INV-…` / `DRAFT-CN-…` references; the invoice or credit-note number is allocated when posting, so deleted drafts leave no gaps. The draft reference is kept. A fiscal next number cannot be set at or below an issued number. Existing drafts keep their numbers.
- **Category-level VAT (D3, v49)**: new documents compute VAT once per VAT category and rate and allocate it to lines (calculation version 2); documents created before keep per-line rounding when amended. Form previews use the same rule. Required by the PINT AE rule aligned-ibrp-s-09, which per-line rounding failed on 11 of 250 generated invoices.
- **Lifecycle hardening**: `assertSourceMutable()` guards every writer of posted invoices and credit notes (enforced in CI by `scripts/check-source-mutability.mjs`); **Cancel with credit note** on posted invoices; amended credit notes supersede and reverse their journal like invoices; changing the total or VAT of a posted invoice follows the approval policy (D6); batch void no longer deletes drafts; Find & Recode converts base totals at the document rate, keeps tax-inclusive gross, refuses totals below the allocated amount and skips reverse-charge/import codes.
- **Infrastructure (v48)**: `einvoice_documents` rebuilt with the Phase 1 status set and DB triggers that make submitted documents and submission attempts immutable; `background_jobs` and a leased, retrying job runner started at boot (`ERP_BACKGROUND_JOBS=off` disables it); a restored backup has e-invoicing disabled, credentials removed and unsent documents held; permission module `einvoicing` (view, submit, configure); PINT AE 1.0.4 validator on `saxon-js` (artefacts fetched by `scripts/einvoicing/fetch-pint-artefacts.mjs`, not committed).
- **Tests**: identity and unit migrations, lifecycle, numbering, category VAT (with server/form parity), job queue, triggers, restore and validator suites (606 Node tests; all 98 browser tests pass).

## 2026-11-27 (One Playwright config; every browser spec runs in CI)

- **One config**: `playwright.config.ts` replaces the five per-suite configs. One production server on disposable data (one merged fixture, `scripts/prepare-browser-fixture.ts` + `prepare-acceptance-fixture.ts`) serves two projects: `gate` (acceptance, pillars, hardening, Sprint 2/3) and `workflows` (the 24 module specs CI never ran). `npm run test:e2e` runs all 98 tests; `npm run test:e2e:gate` runs the gate only. CI runs the suite as 4 parallel shards.
- **Revived specs**: open the demo business by id through the shared login helper instead of a removed `auth.setup.ts` storage state and "first business in the list"; updated for the payment side sheet, confirm dialogs, submit-time form validation, `Export Page (n)` labels and signed-in API requests. Fixed a race where the bank transfer check read the database before the transfer was saved.
- **Login rate limit**: cached role sessions persist in the run's data directory, so a worker restart after a failed test no longer cascades into "Too many requests".

## 2026-11-27 (Accounting gaps and architecture — schema v40–v43)

- **Amending posted invoices**: edits reverse the original journal and VAT rows and repost (superseded/amendment entries), with before/after totals and line changes in the activity log; refused below the settled amount or in a locked period.
- **Crediting paid documents and refunds**: credit/debit notes up to the document total; excess becomes party credit that can be applied to another invoice/bill or refunded (customer/supplier refunds, voidable). Debit notes settle bills via `debit_note_allocations`, which also fixes overpaying a bill already reduced by a debit note.
- **Gratuity accrual**: monthly EOSB provision per employee (`Payroll → Gratuity Accruals`), idempotent per month, reversible, drawn down by gratuity payslip lines.
- **Import VAT**: self-assessed (VAT201 Box 6 output, Box 10 input); supplier owed the net only. VAT201 box view on the VAT period page. Import invoices posted before this keep their old journals.
- **Aging**: AR/AP aging as of a date with a tie-out against the GL control account.
- **Foreign-currency bank accounts** and **unrealized FX revaluation** (`Accounting → FX Revaluation`, auto-reversing next day).
- **Reversal dates**: a void never predates the original entry (voiding a future-dated document stays in its period).
- **Architecture**: worker threads for Manager.io import, backup checks and batch PDFs; shared document engine for quotes, orders, delivery notes and goods receipts (characterization-tested); `server-only` on `src/core/db`; `drizzle-kit` and `drizzle/` removed; `(document_status, date)` indexes; `npm run check:schema` (tables, columns, indexes, UNIQUE) in CI; puppeteer-core preloaded after startup; literal cgroup paths so the standalone build no longer traces the whole project.
- **Tests**: `phase-6` and `phase-9` now run all their tests (a top-level `await` after the first `test()` had cut them short); new tie-out, gratuity, import VAT, aging, FX banking/revaluation, worker offload and schema-sync suites (581 tests).

## 2026-11-26 (Platform, CI and security hardening — #40 to #46)

- **Node 24 LTS and strict dependencies** (#42): Node `24.x` in `engines`, `.nvmrc`, CI and the `node:24-bookworm-slim` image (pinned by digest); `.npmrc` `legacy-peer-deps` removed. `puppeteer` replaced by `puppeteer-core` with Debian's `/usr/bin/chromium` (no browser download at install); `resolveBrowserExecutablePath()` fails with a clear error when no Chromium is found. Image size 1.74 → 1.54 GB (`COPY --chown` instead of a recursive `chown` layer; `APP_REVISION` declared after `npm ci` so the dependency layer stays cached).
- **CI and deployment** (#41): the required check now aggregates two parallel jobs (static checks/unit tests and browser tests); Actions pinned by SHA; the image build uses a GitHub Actions layer cache written only from `main`; `workflow_dispatch` input `rollback_revision` redeploys an earlier verified `main` image by digest without rebuilding. `scripts/deploy.sh` prunes the host after a verified release (3 rollback tags, the running digest, 10 backups, 10 release folders). Caddy writes a rotated access log.
- **Memory limits** (#43, #46): `/tmp` is a 256 MB tmpfs; backup exports and Manager.io imports use `<ERP_DATA_DIR>/.scratch` on disk, excluded from backups and cleaned at startup. A memory monitor reads the cgroup limit and warns (log + Sentry) above 75%. `/api/health` includes a memory snapshot only for requests from inside the container (Next.js sets `X-Forwarded-For` itself, so loopback-only values count as direct).
- **Security** (#45): pages use a per-request CSP nonce with `'strict-dynamic'` (no `'unsafe-inline'` scripts); API responses keep a nonce-less policy. SMTP passwords are encrypted at rest (AES-256-GCM, key derived from `BETTER_AUTH_SECRET`; legacy plaintext upgraded on read). Invitation and password-reset tokens are stored as SHA-256 hashes. Chromium keeps `--no-sandbox` (documented in `browser-pool.ts` and `DEPLOYMENT.md`).
- **Table widths** (#44): 140 hard-coded pixel widths across 93 files replaced by `min-w-table-sm|md|lg|xl|2xl` tokens; a unit test rejects new arbitrary pixel widths.
- **App icon**: `src/app/icon.svg` (the logo) so browsers stop requesting a missing `/favicon.ico`.
- **Tests and dependencies** (#40): test runs use a per-process temp root that is removed on exit, and Playwright runs remove their data folder in a global teardown. Better Auth upgraded to 1.7.28 (GHSA-fvxx-76fc-893x).

## 2026-11-25 (UX — payment side sheet, reconciliation workspace, batch actions, accessibility — #39)

- **Record Receipt/Payment side sheet** on invoice and bill pages and list rows, defaulting to the open balance and default bank, with the FX rate filled in.
- **Reconciliation workspace**: statement lines and book entries side by side, multi-select split matching with a running remaining amount, and unmatch. Business schema **v39** adds `bank_statement_match_items` (backfilled) as the single source of truth for matched book entries.
- **Batch actions** for receipts, supplier payments, payslips, customers and suppliers, sharing one batch runner.
- **Overview**: bills due in 7 days, next VAT return, unreconciled bank lines and approvals cards; one Customize menu shows or hides every card.
- **Accessibility**: `--input` border token (≥3:1), darker muted text (≥4.5:1), visible focus ring; field errors linked with `aria-describedby`/`aria-invalid` and focus moved to the first invalid field.
- **Dates**: "today" and due dates use the UAE business day instead of the UTC date.

## 2026-11-25 (Security — user access, backup import, SMTP, privacy — #37)

- Administrators get copyable reset/invite links only for accounts whose every business they also administer; others receive links by email only.
- Backup import enforces the business quota and caps entry count and inflated size (streaming limits, CRC checks); foreign triggers/views are rejected and tampered app triggers restored.
- Business SMTP hosts must resolve to a public address (pinned for the connection). Public password-reset requests are rate-limited per IP and per email.
- Permanent business deletion is owner/super-admin only. Sentry sends no local variables or default PII; replays mask all text and inputs.
- The private Manager.io fixture is no longer tracked (it remains in Git history; see the deferred items in `DEPLOYMENT.md`).

## 2026-11-25 (Accounting correctness — GL ↔ subledger ↔ VAT tie-out)

- **Reverse-charge VAT on tax-inclusive documents** (`document-line-calculator.ts`, `document-calculations.ts`): the entered price is the net and 5% VAT is self-assessed on it (VAT201 output and recoverable input). Previously it was set to 0 on both the server and the client preview.
- **Realized FX when applying a credit** (`settlement-service.ts`): applying an unallocated receipt or supplier payment to a foreign-currency document now posts the FX difference between the AR/AP control account and FX gain/loss (`*_credit_allocation` journals, reversed when the payment is voided). A pending receipt or payment recomputes its carrying release when it is posted, so a stale value from creation time is not used.
- **Post-dated cheques** (`pdc-service.ts`): new cheques stay off-ledger while held. Clearing records a real receipt or payment allocated to the linked invoice, so the invoice is settled exactly once. Bouncing or cancelling a held cheque only changes its status. Cheques registered before this change keep their original journals.
- **Goods receipts against a Purchase Invoice** (`goods-receipt-service.ts`): stock is valued at the invoice line's base-currency net plus any non-recoverable VAT, the same amount the invoice debits to Inventory. Foreign currency and discounts no longer make COGS drift from the GL.
- **Opening balances** (`opening-balances-service.ts`): each line is validated (non-negative, one side). Any difference goes to a dedicated **Opening Balance Equity** account instead of whichever equity account sorts first.
- **Credit notes** (`credit-note-posting-service.ts`): a carrying-value difference posts to realized FX gain/loss instead of the first sales line.
- **Payroll** (`payroll-service.ts`, `wps-service.ts`): Payroll Payable is never replaced by an arbitrary liability account; the account is created if missing. A WPS SIF takes its salary month from the filter or the payslips, rejects mixed months and duplicate employees, and records creation time in Gulf Standard Time.
- **Void and reversal dates** (`getBusinessTodayIso()`): GL and VAT reversals use the UAE business day and are both dated on the void date, so they fall in the same period.
- **Control tests** (`tests/accounting/gl-subledger-tieout.test.ts`): AR GL ↔ subledger tie-out across credit application and PDC clearing, reverse-charge VAT, goods-receipt valuation, opening balances, and business-day dates. All six fail on the previous code.

## 2026-11-25 (Production OOM fix — SQLite statement memory)

- **Root cause**: production `next-server` was killed by the 3 GB cgroup limit 14 times between 2 and 24 November. Drizzle and raw SQL call `better-sqlite3` `prepare()` on every query, and each statement's native memory (~3 KB) is retained until its connection closes, even after GC. The system connection never closes, so memory grew without bound. Reproduced locally: 300k queries grew RSS to 1,976 MB before this fix and stayed flat at 136 MB after.
- **Statement cache (`src/core/db/statement-cache.ts`)**: per-connection LRU (2,000 entries) keyed by SQL text, installed on the system and every business connection. Cached statements are reset to object mode (`raw/pluck/expand(false)`) on handout, and a statement busy in `iterate()` is never reused.
- **Churn recycling (`src/core/db/connection-limits.ts`, `system.ts`, `business.ts`)**: a connection that has created more than 20,000 statements (`ERP_SQLITE_RECYCLE_AFTER_STATEMENTS`) is replaced, and the retired handle closes after 60 s so in-flight requests finish. Business connection soft cap lowered from 50 to 12.
- **Readiness (`src/core/health.ts`)**: the per-tenant schema check runs on the first probe and then every 10 minutes instead of every 15 s probe; the system DB round-trip still runs on every probe.
- **Container (`docker-compose.yml`)**: `HTML_PDF_CONCURRENCY=2` on the 1-OCPU host.

## 2026-11-14 (Sprint 4 — Test Organization, Build Isolation, Production CSP & Docs Consolidation)

- **Domain-Organized Test Architecture & Glob Discovery (`package.json`, `tests/`)**:
  - Reorganized all `57` existing Node `.test.ts` suites cleanly under domain directories (`tests/unit/`, `tests/accounting/`, `tests/platform/`, `tests/integration/`) and added `tests/unit/sprint-4-config.test.ts` (`58` total Node test files).
  - Relocated all `29` Playwright E2E specs (`*.spec.ts`, `auth.setup.ts`) and helpers from root `e2e/` into `tests/e2e/`, updating `playwright.hardening.config.ts`, `playwright.sprint2.config.ts`, and `playwright.sprint3.config.ts` `testDir` and relative imports.
  - Replaced the monolithic CLI file list in `package.json` `"test"` with native recursive glob discovery (`"tests/{unit,accounting,platform,integration}/**/*.test.ts"`) and added focused scripts `test:unit`, `test:accounting`, `test:platform`, and `test:integration`.
- **Scoped `tsconfig.json` & Isolated `.next-validate` Typechecking (`tsconfig.json`, `tsconfig.validate.json`, `next.config.ts`)**:
  - Replaced catch-all `**/*.ts` / `**/*.tsx` and `.next-validate` globs in base `tsconfig.json` with explicit active trees (`src/`, `tests/`, `scripts/`, root configs, `.next/`).
  - Added `tsconfig.validate.json` extending `./tsconfig.json` for `.next-validate` builds and added `npm run typecheck:validate`.
  - Updated `next.config.ts` to set `typescript.tsconfigPath = "tsconfig.validate.json"` whenever `NEXT_DIST_DIR === ".next-validate"`, preventing validation builds from mutating base `tsconfig.json`.
- **Production CSP Hardening (`next.config.ts`, `src/core/theme/theme-provider.tsx`)**:
  - Guarded `'unsafe-eval'` in `Content-Security-Policy` `script-src` behind `process.env.NODE_ENV !== "production"`, omitting `'unsafe-eval'` in production builds/runtime while keeping it in development mode, and configured `z.config({ jitless: true })` in client `ThemeProvider` so Zod v4 schema parsing never triggers `new Function()` (`script-src` `eval`) CSP violations under strict production headers.
  - Added `"object-src 'self' blob:"` alongside `"frame-src 'self' blob: data:"` so Template Studio's `<object type="application/pdf" data="blob:...">` live preview renders without violating `default-src 'self'`.
- **Ops / Container Verification & UI Polish (`scripts/verify-html-pdf.ts`, `.ops/`, `src/`)**:
  - Updated `scripts/verify-html-pdf.ts` to close the singleton HTML-to-PDF Chromium pool via `closeHtmlPdfBrowser()` in `finally` (preventing 60s idle hangs inside `scripts/ci-image-smoke.sh`) and rebuilt `.ops/ops.cjs` and `.ops/verify-html-pdf.cjs`.
  - Opted `DocumentGrid` and `Combobox` out of React Compiler memoization (`"use no memo"` with documented `react-hooks/incompatible-library` suppressions around TanStack `useVirtualizer`), consolidated duplicate scroll-reset effects in `Combobox`, and anchored `<span className="sr-only">Actions</span>` inside a `relative` wrapper (`document-grid.tsx`, `document-line-table.tsx`) to eliminate mobile `390px` horizontal overflow on `/sales/invoices/new`.
  - Added a `useSyncExternalStore` hydration guard around `useTheme()` in `AppearanceForm` and `ThemeMenu` to prevent SSR `#418` mismatches on theme reload, and removed unused `initialTab` / `tab` plumbing in `SettingsPage` / `SettingsHubClient`.
  - Hardened `Combobox` `Tab`/`Shift+Tab` grid focus advancement across row boundaries and Portal exit (`onCloseAutoFocus` / `onEscapeKeyDown` + synchronous trigger focus and virtualized `CommandList` overflow cleanup), replaced default `cmdk` group-reordering/fuzzy scoring in `CommandPalette` with deterministic `scoreCommandItem()` ranking (`shouldFilter={false}`), added grid `onKeyDown` navigation to line custom-field checkboxes (`document-line-table.tsx`), removed overly strict business-`settings:edit` `permission={"save"}` gating on the personal `AppearanceForm` submit button, pointed Trial Balance / Profit & Loss / Balance Sheet account drill-down links to `/reports/general-ledger?accountId=...` (eliminating prefetch/navigation 404s to nonexistent `/accounting/chart-of-accounts/[id]`), and aligned `DESIGN_SYSTEM.md` / `CHANGELOG.md` virtualization thresholds (`DocumentGrid > 25`, `Combobox > 40`).
- **5-Document Hierarchy Consolidation (`README.md`, `docs/`)**:
  - Consolidated living documentation into [README.md](../README.md), [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md), [DEPLOYMENT.md](DEPLOYMENT.md), and [CHANGELOG.md](CHANGELOG.md).
  - Archived superseded active specs (`SYSTEM_DOSSIER.md`, `CURRENT_STATE.md`, `CONTEXT.md`, `NEXT_STEPS.md`, `THEME.md`, `IMPROVEMENT_ROADMAP.md`) under [docs/history/](history/README.md).

## 2026-11-14 (Sprint 3 — UI/UX Modernization, Radix Primitives, `cmdk` & Unified Workspaces)

- **Accessible UI Primitives & Virtualized Combobox (`src/components/ui/`)**:
  - Added Radix UI wrappers (`Checkbox`, `Popover`, `Tabs`, `Tooltip`) and upgraded semantic `Badge` tones.
  - Built searchable `Combobox` (`src/components/ui/combobox.tsx`) backed by Radix `Popover`, `cmdk`, and `@tanstack/react-virtual` (auto-virtualizing lists `> 40` options, with `Tab`/`Shift+Tab` grid cell focus advance).
- **App Shell & Global `Ctrl/Cmd+K` Command Palette (`src/components/app-shell/app-shell.tsx`, `src/components/command-palette.tsx`)**:
  - Added `cmdk` global Command Palette (`Ctrl/Cmd+K`) grouped cleanly across `Create`, `Navigation`, `Settings`, and `Switch Business` actions filtered by active permissions.
  - Added collapsible desktop sidebar persistence (`localStorage` + cookie) and `Popover`-based `BusinessSwitcher`.
- **Settings Information Architecture & Scope Clarity (`src/app/b/[businessId]/settings/layout.tsx`, `src/components/settings-sidebar-nav.tsx`, `src/components/settings-shell.tsx`)**:
  - Introduced persistent Settings sidebar navigation and responsive mobile pill bar with explicit `Personal` vs `Business` scope badges separating user profile/theme settings from workspace-wide business settings.
- **Document Z-Pattern Workspace & FIFO Settlement Allocation (`src/components/documents/`, `src/components/document-form-footer.tsx`)**:
  - Unified multi-section document entry with `DocumentWorkspaceLayout` and simplified sticky `DocumentFormFooter` to a compact Net Due / Total pill with explicit `Save Draft Quote` / `Save & Issue` / `Save & Post` / `Submit for Approval` actions.
  - Unified Customer Receipts and Supplier Payments on `SettlementAllocationForm` and deterministic `allocateFifo()` (`dueDate ASC -> invoiceDate ASC -> documentNumber ASC`) in `settlement-allocation-math.ts`.
- **Verification**: Added unit tests (`tests/unit/sprint-3-ui.test.ts`), browser verification (`tests/e2e/sprint-3-modernization.spec.ts`, `playwright.sprint3.config.ts`), and fixture helper (`scripts/prepare-sprint3-fixture.ts`).

## 2026-11-14 (Sprint 2 — Query Performance, Streaming ZIP Backups, Browser Pooling & Multi-Tenant Hardening)

- **Server-Paginated & URL-Synced List Tables (`src/lib/list-query-params.ts`, `src/modules/shared/`)**:
  - Added typed `nuqs/server` loaders and shared SQLite list query builders (`list-query-helpers.ts` with `DEFAULT_LIST_PAGE_SIZE = 50`, `MAX_LIST_PAGE_SIZE = 200`, `LIKE ... ESCAPE '\'` escaping, and normalized invoice status filter tokens).
  - Migrated Customers, Suppliers, Sales Invoices, Purchase Invoices, Receipts, and Supplier Payments (`CashDocumentTable`) to server-driven search/filter/sort/pagination while keeping toolbars mounted when 0 rows match.
  - Shipped Business migration **v38** (`38_settlement_date_indexes`) indexing `receipts`, `supplier_payments`, and `sales_credit_notes` date/status columns.
- **Overview Tab SSR Deferral (`src/app/b/[businessId]/overview/`)**:
  - Split Overview into Financial vs. Chart views (`OverviewTabsLayout` with Radix `Tabs`), skipping off-tab chart/forecast queries on initial Financial loads and skipping KPI/recent list queries on Chart loads.
- **True Streaming ZIP Exports & Backups (`src/lib/streaming-zip.ts`, `src/core/businesses/backup-service.ts`, `batch-pdf/route.ts`)**:
  - Implemented `createStreamingZipStream()` using `yazl` streaming into Web `ReadableStream<Uint8Array>` with backpressure control, filename deduplication, `AbortSignal` early cancellation, and once-only cleanup for SQLite `.backup()` exports and batch PDF archives.
- **Pooled Headless Chrome HTML-to-PDF Rendering (`src/modules/document-templates/html-templates/`)**:
  - Added singleton Puppeteer browser pool (`browser-pool.ts`: max `4` concurrent renders, `60_000ms` idle close, recycle after `100` renders) with offline incognito contexts, client JS disabled, and external network request interception (`render.ts`).
- **Multi-Tenant & Currency Fallback Hardening**:
  - Added `resolveBaseCurrencyCode()` fallback helper (`src/modules/reports/currency-fallback.ts`) and strengthened tenant lockout, admin quota (`tenant-service.ts`), and verification coverage (`tests/platform/sprint-2-hardening.test.ts`, `tests/e2e/sprint-2-hardening.spec.ts`, `playwright.sprint2.config.ts`).

## 2026-11-14 (Sprint 1) — Reliability, Keyboard Ergonomics & SQLite / RSC Performance Fixes (Schema v38)

- **Statement Aging & Modules Directory Fixes**:
  - Replaced invalid `SELECT currency FROM business_settings LIMIT 1` queries in `src/modules/reports/customer-statement-service.ts` and `src/modules/reports/supplier-statement-service.ts` with shared `resolveBaseCurrencyCode` (`src/modules/reports/currency-fallback.ts`) using business currency and `currencies.is_base = 1`.
  - Fixed three broken 404 routes in `src/app/b/[businessId]/modules/page.tsx` (`purchases/goods-receipts`, `sales/delivery-notes`, `sales/receipts`) and filtered directory cards against `getBusinessAccess` module permissions.
- **CSS Tokens, Root Scaling, Grid HCI & Dirty-State Tracking**:
  - Aliased `--color-destructive` and `--color-destructive-foreground` in `src/app/globals.css`, moved `--text-scale` calculation to `html` so Tailwind `rem` classes scale uniformly, and added `aria-invalid` attributes on `DocumentLineTable` inputs/selects while removing `fields` from the `columns` `useMemo` dependencies.
  - Updated `DocumentGrid` (`src/components/documents/grid/document-grid.tsx`) so `Tab` on the final cell of the last row exits cleanly out of the grid while `Enter` continues to append a line; updated `SearchableItemSelect` (`src/components/documents/searchable-item-select.tsx`) with `Enter`-to-open and proper trigger focus restoration + grid-coordinate forwarding on `Tab`.
  - Added `{ shouldDirty: true, shouldTouch: true }` on `updateGlobalTax` / `selectItem` across commercial and inventory forms, extracted shared custom-field baseline/comparison helpers (`buildInitialCustomFieldValues`, `haveCustomFieldValuesChanged` in `src/modules/custom-fields/custom-field-display.ts`), and tracked custom field + RHF unsaved changes in `invoice-form.tsx`, `customer-form.tsx`, `supplier-form.tsx`, `goods-receipt-form.tsx`, and `delivery-note-form.tsx`.
- **SQLite PRAGMAs, Business Schema v38, Request Memoization & LiveRefresh**:
  - Centralized SQLite PRAGMAs in `src/core/db/pragmas.ts` (`synchronous = NORMAL` under WAL with `ERP_SQLITE_SYNCHRONOUS=FULL` override, `temp_store = MEMORY`, `cache_size = -16000`, `mmap_size = 67108864`, `wal_autocheckpoint = 1000`, and idle `optimize` + `wal_checkpoint(TRUNCATE)` cleanup) across `system.ts`, `business.ts`, and `manager-importer.ts`; updated `system-health-client.tsx` to display both `NORMAL` and `FULL` cleanly.
  - Wrapped `getCurrentSession`, `requireUser`, and `resolveBusinessDbAccess` in `React.cache()`, and cached the Drizzle wrapper singleton in `src/core/db/system.ts`.
  - Disabled the 6-second polling loop in `useLiveRefresh` / `LiveRefresh` (`intervalMs = 0`) and gated passive focus/visibility/pageshow triggers behind `minStaleMs = 60_000` while keeping `BroadcastChannel` and `popstate` immediate.
  - Added Business Schema `v38` (`38_settlement_date_indexes`) indexing `(date)` and `(document_status, date)` on `receipts`, `supplier_payments`, and `sales_credit_notes`.
  - Persisted the 4-sprint blueprint in [docs/history/IMPROVEMENT_ROADMAP.md](history/IMPROVEMENT_ROADMAP.md) and added `tests/integration/sprint-1-fixes.test.ts`.
- **Verification**: Passed `npm run lint`, `npm run typecheck`, `npm run check:permissions` (`159` guarded commands), `npm run db:migrate && npm run db:check && npx tsx scripts/verify-schema-sync.ts` (System schema `7`, local business schemas `38`), and `npm test` (`415` tests across `55` files, `0` failures).

## Core Commercial Flow Verification, Deep Accounting Audit & Hardening (improvements-settings-v1)

- **Comprehensive End-to-End Deep Audit Verification Suite (`tests/deep-audit-verification.test.ts`)**:
  - Implemented exhaustive 9-stage verification test covering core mathematical invariants, multi-tenant isolation, concurrency numbering sequences, commercial pipelines (Quotes → Revisions → Orders → Delivery/Goods Receipts → Invoices → Payments/Receipts), double-entry balance equilibrium ($\sum \text{Debits} \equiv \sum \text{Credits}$), and lifecycle guards.
  - Successfully added to root `npm test` script; all 176 automated regression tests passing with 0 failures.

- **Sales Order Lifecycle Guard & Error Message Accuracy**:
  - Corrected copy-paste error messages in `sales-order-service.ts` where `closeSalesOrder` and `cancelSalesOrder` erroneously referenced "Purchase order".
  - Strictly enforce proper lifecycle transitions: only active sales orders can be closed, and completed orders cannot be cancelled.

- **Sales Invoice Voiding Delivery Note Guard**:
  - Hardened `voidInvoice` in `invoice-service.ts` to actively query and block voiding if any active (non-void) delivery notes exist.
  - Guarantees inventory COGS and stock movement integrity by preventing orphaned delivery notes.

- **Purchase Invoice Lifecycle Hardening & Accurate Settled Math**:
  - Updated `paidForPurchaseInvoice` in `purchase-invoice-service.ts` to include linked posted debit notes alongside supplier payment allocations, ensuring invoice balance properly reflects debit adjustments.
  - Hardened `voidPurchaseInvoice` to reject voiding if active goods receipts or debit notes are attached to the bill.

- **Debit Note Multi-Currency & Minor Unit Precision**:
  - Replaced manual unscaled calculation `Math.round(amounts.totalMinor * parseFloat(...))` in `debit-note-service.ts` with `base.baseTotalMinor` evaluated through `convertDocumentLinesToBase`.
  - Ensures accurate multi-currency carrying amounts and eliminates rounding discrepancies across currencies with different minor units (e.g. 0-decimal JPY vs 3-decimal BHD).

- **Multi-Currency Dynamic Minor Unit Input Formatting**:
  - Updated `minorToInput` in `money.ts` to accept configurable `minorUnit` (0 to 6, default 2) for precision formatting across all world currencies.

## Find & Recode, Liquidity & Cash Flow Forecast Engine, and Inline Customer Credit / Supplier Prepayment Drawdown (improvements-settings-v1)

- **Option 4: Inline Customer Advance Credit & Supplier Prepayment Drawdown**:
  - **Inline Retainer & Prepayment Detection**: Proactive detection of customer and supplier unallocated credit pool balances when drafting or viewing sales invoices and purchase bills.
  - **Contextual Alert Banner & Instant Post Toggle**: Displays a contextual notice (`✨ Customer has $X.XX available in unallocated advance credit`) and a toggle `[x] Apply customer credit automatically upon posting` (defaulted to active).
  - **Live Dynamic Math in Document Footer**: `DocumentFormFooter` dynamically displays subtotal, tax, gross total, less credit applied, and net balance due before submission.
  - **Automatic FIFO Settlement upon Posting**: `applyAvailableCredit` and `applyAvailablePrepayment` automatically settle new invoices and bills against credit pools on post, reducing balance due and recording settlement audit history.
  - **Regression Verification**: 100% passing tests in `tests/inline-credit-and-prepayment.test.ts`.

- **Option 3: 30/60/90-Day Cash Flow & Liquidity Forecast Engine & Dashboard**:
  - **Treasury Forecasting Engine (`cash-flow-forecast-service.ts`)**:
    - Aggregates liquid starting balances across all GL-mapped Bank and Cash accounts.
    - Projects scheduled receivables inflows from posted unpaid sales invoices according to due dates and customer payment terms.
    - Projects scheduled payables outflows from posted unpaid purchase invoices/bills according to due dates and supplier payment terms.
    - Computes day-by-day cash trajectory over configurable horizons (30, 60, or 90 days), calculating daily net change, cumulative closing balance, minimum cash trough date/amount, and deficit days count.
    - Groups projected flows into standard liquidity buckets: 1–7 days (Immediate), 8–14 days, 15–30 days, 31–60 days, and 61–90 days, flagging past-due receivables and payables.
  - **Interactive Treasury Dashboard (`/reports/cash-flow-forecast`)**:
    - Horizon switcher (30d / 60d / 90d) with instant calculation reactivity.
    - Top KPI cards: Starting Cash, Projected Inflows, Projected Outflows, Net Cash Change, Ending Projected Cash, and Lowest Balance Trough (with deficit warning).
    - Visual daily liquidity trajectory bar chart with interactive day tooltips and baseline zero axis.
    - Horizon bucket matrix and tabbed detail ledgers: Daily Runway Ledger, Inflows, Outflows, and Liquid Accounts breakdown.
    - Client-side CSV export of daily runway ledger with OWASP formula injection protection.
  - **Integrated Navigation**: Added to Financial Statements report index under `/reports` and quick action on Bank Accounts (`/banking/accounts`).
  - **Regression Verification**: 100% passing tests in `tests/cash-flow-forecast.test.ts`.

- **Option 2: Find & Recode / Bulk Transaction Editor (Manager.io & Xero Parity)**:
  - **Universal Multi-Document Line Search (`find-and-recode-service.ts`)**:
    - Searches lines across Sales Invoices, Purchase Invoices, Bank Transactions, and Manual Journals.
    - Multi-dimensional filtering by source document type, GL account, tax code, project tag, date range, and free-text search across descriptions and party names.
  - **Atomic Batch Reclassification Engine**:
    - Reclassifies GL Account, Project Tag, or Tax Code across any selection of transaction lines.
    - Updates underlying document line rows and atomically re-posts double-entry ledger journals with `replace = true` (zero orphaned journal lines).
    - When reclassifying tax codes, dynamically recalculates line tax minor, adjusts document gross/tax amounts, and replaces tax entries via `replaceTaxEntries`.
    - Strictly enforces financial period locks (`assertFinancialLock`) and VAT lock dates (`assertVatDateUnlocked`).
  - **Interactive Client View (`/accounting/find-and-recode`)**:
    - Filter panel with live count badges, row checkboxes, and "Select All" toggle.
    - Floating sticky batch action bar displaying selected lines count, net amount total, and action triggers: *Recode Account*, *Recode Project*, and *Recode Tax Code*.
    - Radix modal dialogs with safety confirmation, destination selection, and atomic execution via server action `recodeLinesAction`.
  - **Integrated Navigation**: Added to sidebar under Accounting and header shortcut button on Journal Entries (`/accounting/journal`).
  - **Regression Verification**: 100% passing tests in `tests/find-and-recode.test.ts`.

## Bank Rules & Auto-Categorization Engine + Settings Hub Compact Overhaul (improvements-settings-v1)

- **Main Settings Hub Compact Overhaul & Sub-Settings Layout Alignment**:
  - **Compact, Balanced 3-Column Card Layout**: Refactored `SettingsHubClient` from bulky 2-column cards to a crisp, high-density `grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3` layout. Reduced card padding to `p-3`, resized icon badges to `size-8` with `size-4` icons, refined typography to `text-xs font-semibold` and `text-[11px] leading-relaxed`, and added subtle border hover interactions.
  - **Streamlined Top Snapshot Banner**: Compacted organization profile banner with `p-4` padding, `size-9` initials badge, and crisp badge chips for Base Currency, VAT registration / TRN, and Date format.
  - **Category Counts**: Added option count badges (e.g. "6 options") to category headers with clean bottom dividers.
  - **Sub-Settings Width Constraints Fixed (`SettingsShell`)**: Updated `SettingsShell` to accept configurable `maxWidth` (defaulting to a comfortable `max-w-4xl` instead of rigid `max-w-3xl`) and optional `actions` slot. Standardized back navigation across all sub-settings using `<BackLink href="...">Settings</BackLink>`.
  - **Document Templates Workspace Expansion**: Set `maxWidth="max-w-7xl"` in `document-templates/page.tsx` giving the side-by-side template code editor and live PDF preview ample horizontal space.

- **Option A: Bank Rules & Auto-Categorization Engine (Inspired by Manager.io "Bank Rules")**:
  - **Database Migration 30 (`bank_rules`)**: Added table `bank_rules` in `business-schema.ts` and `business-migrations.ts` with columns: `id`, `name`, `rule_order`, `direction` (`money_in`, `money_out`, `both`), `match_field` (`description`, `reference`, `any`), `match_type` (`contains`, `exact`, `starts_with`), `match_text`, `bank_account_id` (nullable for all banks), `target_account_id` (GL account to debit/credit), `target_tax_code_id`, `auto_description`, and `is_active`. Indexed by `(is_active, rule_order)` and `bank_account_id`.
  - **Bank Rule Service (`bank-rule-service.ts`)**:
    - Complete CRUD operations: `createBankRule`, `updateBankRule`, `deleteBankRule`, `listBankRules`, `getBankRule`, `toggleBankRuleActive`, `reorderBankRules`.
    - Pattern matching engine: `matchRuleAgainstLine` and `findMatchingBankRule` supporting case-insensitive text matching against description and reference, direction filtering, and bank account scoping.
    - Single-line application (`applyBankRule`): Automatically creates and posts a Bank Transaction via `saveBankTransaction`, linking and reconciling the statement line (`match_status = 'created'`), creating posted GL journal lines, and honoring tax codes with zero-tax fallback.
    - Batch auto-categorization (`batchApplyBankRules`): Scans all unmatched statement lines for a bank account, evaluates active rules, and atomically categorizes and posts matching transactions.
    - Match diagnostics (`getRuleMatchesCount`): Computes live counts and matched IDs for imported statement lines.
  - **Bank Rules Management UI (`/settings/bank-rules`)**:
    - Created dedicated settings page and interactive client component (`bank-rules-manager.tsx`) with search, active status toggle, edit modal with `SelectNative` and `DialogRoot`, and "+ New Bank Rule" flow.
    - Added "Bank Rules & Categorization" card to the main Settings Hub under "Accounting & Tax".
  - **Statement Reconciliation Integration**:
    - Added `BatchAutoCategorizeButton` in `bank-account-view-page`: When viewing imported statement lines, displays a highlighted action banner: `✨ N unmatched statement lines match your bank rules` with a 1-click `Auto-Categorize All (N)` button.
    - Added 1-click `✨ Apply Rule: [Rule Name]` button directly inside `StatementLineActions` for any line matching an active rule.
    - Added quick shortcut: `Create Rule` pre-populating pattern text and direction directly from an unmatched statement line.
  - **Automated Verification**:
    - Comprehensive test suite `tests/bank-rules.test.ts` covering CRUD, pattern matching, single-line posting, batch execution, and void reversal symmetry.
    - 153/153 automated tests passing, 0 TypeScript errors, 0 ESLint warnings, clean Next.js build.

## Statement Date-Range & Aging Period Filter (Customer & Supplier) (improvements-settings-v1)

- **Statement Date-Range Filtering with "Balance Brought Forward"**:
  - Implemented `StatementOptions` (`fromDate`, `toDate`, `currencyCode`) in both `customer-statement-service.ts` and `supplier-statement-service.ts`.
  - When `fromDate` is specified, all historical movements prior to `fromDate` are summed into an opening balance:
    - Customer: $\text{openingBalanceMinor} = \sum (\text{debit\_minor} - \text{credit\_minor})$ for movements prior to `fromDate`.
    - Supplier: $\text{openingBalanceMinor} = \sum (\text{credit\_minor} - \text{debit\_minor})$ for movements prior to `fromDate`.
    - Prepend an opening balance row (`entry_number: "OPENING"`, `source_type: "opening_balance"`, `description: "Balance Brought Forward"`).
    - Period movements accumulate running balances starting from the opening balance.
  - Full backward compatibility maintained for string currency arguments and unbounded statements.

- **Aged Receivables & Aged Payables Analysis Engine (`getCustomerAging`, `getSupplierAging`)**:
  - Automatically categorizes unpaid posted invoices and bills by overdue days against `asOfDate` (or statement end date):
    - Current (not yet due)
    - 1 – 30 days overdue
    - 31 – 60 days overdue
    - 61 – 90 days overdue
    - 90+ days overdue
  - Nets unallocated customer receipts, credit notes, vendor prepayments, and debit notes against the aging buckets.
  - Strict accounting invariant: $\sum \text{buckets} \equiv \text{totalMinor}$ (always matches total statement outstanding/payable).

- **Interactive Statement UI/UX**:
  - **Statement Date Presets (`STATEMENT_DATE_PRESETS`)**: Added quick period presets ("This Month", "Last Month", "This Quarter", "This Year", and "All Time" via Clear) to `ListDateFilter`.
  - **Aging Analysis Summary Bar (`statement-aging-bar.tsx`)**: Created responsive visual summary strip at the top of statement pages with color-coded buckets and total outstanding balance.
  - **Table Period Totals Footer**: Added summary footer row to statement tables displaying Period Total Debits, Total Credits, and Period Closing Balance.
  - **Dynamic PDF Export**: Export PDF button now passes active date range and currency query parameters.

- **PDF Statement Template (`statement-template.tsx`) & API Routes**:
  - Added period metadata label in the boxed header and an Aging Analysis grid table at the bottom of the statement.
  - Statement PDF API routes (`/customers/[customerId]/statement/pdf` and `/suppliers/[supplierId]/statement/pdf`) extract date parameters and render matching PDF statements.

- **Automated Verification**:
  - Enhanced `tests/statements-and-pdf-preview.test.ts` to verify date-range filtering, opening balance brought forward, aging calculations, and PDF generation with aging. All 147 tests pass.

## Table Kebab (3-Dot) Menus Audit, Void Document Clarity & Command Palette Expansion (improvements-settings-v1)

- **Cross-Module Table Kebab (3-Dot) Menus & Row Actions Audit**:
  - Audited all table surfaces across modules to ensure complete consistency, working contextual actions, and lifecycle status guards:
    - **Suppliers List**: Added missing "Statement" action in the 3-dot dropdown menu linking to `/suppliers/[supplierId]/statement`.
    - **Projects List**: Added quick operational actions: "New Invoice" (prefilled with project ID), "New Bill" (prefilled with project ID), and "Profitability Report" (`/reports/project-profitability?projectId=${prj.id}`).
    - **Receipts List**: Created dedicated `ReceiptRowActions` component with 3-dot kebab menu: "View Receipt", "Customer Profile", and "Customer Statement".
    - **Supplier Payments List**: Created dedicated `SupplierPaymentRowActions` component with 3-dot kebab menu: "View Payment", "Supplier Profile", and "Supplier Statement".
    - **Bank Accounts List**: Created dedicated `BankAccountRowActions` component with 3-dot kebab menu: "View Transactions", "Edit Account", "Reconcile" (if not cash), "Import Statement" (if not cash), and "New Transaction".
    - **Inventory Items List**: Created dedicated `InventoryItemRowActions` component with 3-dot kebab menu: "View Item Details", "Edit Item", "Adjust Stock", and "Stock Movement Report".
    - **Delivery Notes List**: Created dedicated `DeliveryNoteRowActions` component with 3-dot kebab menu: "View Details", "Edit Note" (guarded for draft status), and "Download PDF".
    - **Goods Receipts List**: Created dedicated `GoodsReceiptRowActions` component with 3-dot kebab menu: "View Details", "Edit Receipt" (guarded for draft status), and "Download PDF".
    - **Inventory Locations List**: Created dedicated `InventoryLocationRowActions` component with 3-dot kebab menu: "View Details" and "Edit Location".
    - **Chart of Accounts**: Added 1-click "General Ledger" shortcut directly to each account's kebab menu (`/reports/general-ledger?accountId=${account.id}`).
    - **General Journal**: Added quick hover chevron navigation link to view journal entry details.
- **Void Document Balance vs. Total Amount Clarity**:
  - In `sales/invoices/[invoiceId]` and `purchases/invoices/[invoiceId]`:
    - Added strike-through styling to the historical total amount (`line-through text-muted-foreground`).
    - Added explicit callout badge: `Voided · 0.00 Balance (GL Reversal Posted)`.
    - In bottom totals breakdown: rendered strike-through total with explicit `Voided Balance: 0.00` line item.
- **Command Palette (`Ctrl+K`) Shortcuts**:
  - In `AppShell`, expanded quick action palette:
    - "Record Receipt" (`/sales/receipts/new`)
    - "Record Supplier Payment" (`/purchases/payments/new`)
    - "New Sales Quote" (`/sales/quotes/new`)
    - "New Sales Order" (`/sales/orders/new`)
    - "New Purchase Order" (`/purchases/orders/new`)
    - "New Bank Account" (`/banking/accounts/new`)

## PDF Live Preview Fix, Full Supplier Statements & Bank Reconciliation 1-Click Actions (improvements-settings-v1)

- **Template Studio Live PDF Preview ("localhost failed to connect" fix)**:
  - Diagnosed and resolved Chromium browser security boundary where raw `<iframe>` pointing to localhost PDF endpoints triggered extension sandbox framing blocks or blank canvases.
  - Replaced direct iframe embed with client-side blob streaming via `fetch(previewUrl)` and in-memory `URL.createObjectURL(blob)`, providing instant same-origin rendering via `<object>` with an iframe fallback.
  - Added compilation-time loading spinner overlay ("Compiling PDF preview...") and dedicated error boundary with "Retry" and "Open in New Tab" actions.
  - Set `X-Frame-Options: SAMEORIGIN` on preview PDF API endpoint.

- **Full Supplier Statements & Customer Statement Accounting Parity**:
  - **Supplier Statements Subroute (`/suppliers/[supplierId]/statement`)**: Created dedicated statement view for vendors with date, source type, reference, description, debit, credit, and running payable balance.
  - **Supplier Statement PDF Export (`/api/.../suppliers/[supplierId]/statement/pdf`)**: Created PDF export endpoint backed by `@react-pdf/renderer`.
  - **Generalized Statement Template (`statement-template.tsx`)**: Upgraded `ClassicStatementDocument` to support both Customer and Supplier statements with customizable `partyLabel` ("Customer" vs "Supplier"), `title` ("STATEMENT OF ACCOUNT" vs "SUPPLIER STATEMENT OF ACCOUNT"), and `balanceLabel` ("Total Due:" vs "Payable Balance:").
  - **Supplier Statement Service Defect Fix (`supplier-statement-service.ts`)**:
    - Replaced `INNER JOIN supplier_payment_allocations` with full `supplier_payments` query (`sp.amount_minor`), ensuring pure vendor prepayments and surplus credits appear on vendor statements.
    - Added `debit_notes` to supplier statement movements as debits against Accounts Payable.
    - Updated `getSupplierAccountingSummary` to compute:
      $$\text{outstandingMinor} = \text{totalPurchasedMinor} - \text{totalPaidMinor} - \text{totalDebitedMinor}$$
  - **Customer Statement Service Defect Fix (`customer-statement-service.ts`)**:
    - Replaced `INNER JOIN receipt_allocations` and `sales_credit_note_allocations` with full `receipts` and `sales_credit_notes`, ensuring customer advance retainer deposits and unallocated credits appear on customer statements and running balances.
    - Updated `getCustomerAccountingSummary` to compute:
      $$\text{outstandingMinor} = \text{totalInvoicedMinor} - \text{totalReceivedMinor} - \text{totalCreditedMinor}$$
  - **Supplier Detail Link Parity**: Updated Statement button on `/suppliers/[supplierId]` from broken reports URL to dedicated `/suppliers/[supplierId]/statement` route.

- **Bank Statement Reconciliation 1-Click Settlement Shortcuts (`statement-line-actions.tsx`)**:
  - Upgraded unmatched statement line actions to inspect transaction direction:
    - **Money In (+)**: Surfaces 1-click **Record Receipt** shortcut pre-filling the selected bank account, transaction amount, date, and reference.
    - **Money Out (−)**: Surfaces 1-click **Record Payment** shortcut pre-filling the selected bank account, withdrawal amount, date, and reference.
    - Non-AR/AP bank transactions remain accessible via "Bank Transaction" button.
  - Enhanced `NewReceiptPage` and `NewSupplierPaymentPage` to accept and prefill `bankAccountId`, `amount`, `date`, `reference`, and `description` from query parameters.

- **Automated Verification Suite (`tests/statements-and-pdf-preview.test.ts`)**:
  - Full automated integration suite covering Customer Statements (invoices + pure advance retainers + credit notes), Supplier Statements (bills + pure vendor prepayments + debit notes), and PDF generation across both statement types and Template Studio document types.
  - Added test suite to `package.json` test script. All 147 unit and integration tests passing (`npm test`).

## Multi-Invoice Supplier Payments, Vendor Prepayment Pool & 1-Click Bill Drawdown (improvements-settings-v1)

- **Multi-Invoice Supplier Settlement Engine (`settlement-service.ts`)**:
  - Upgraded `createSettlement` for supplier payments (`partyType === "supplier"`) to accept multi-bill `allocations` arrays, settling multiple purchase invoices in a single transaction with atomic ledger posting.
  - Added support for vendor prepayment surplus: unallocated payment amounts are cleanly held as unallocated advance credit in the vendor's Accounts Payable subledger.
  - Implemented `applySettlementCredit`: enables subsequent purchase bills to absorb unallocated vendor prepayments via 1 click without creating duplicate cash-out transactions.
  - Double-Entry Reversal Symmetry: voiding a multi-invoice supplier payment atomically restores open balances across all allocated purchase invoices and reverses vendor prepayments.
  - Exact error message compatibility maintained with legacy regression suites (`Payment amount exceeds the selected payable`).

- **Supplier Payment Input & Services (`supplier-payment-input.ts`, `supplier-payment-service.ts`, `actions.ts`)**:
  - Implemented `supplierPaymentAllocationInputSchema` and `applySupplierPaymentCreditInputSchema`.
  - Preserved 100% backward compatibility for single-invoice payment callers (`purchaseInvoiceId` / `invoiceId`).
  - Added `getSupplierUnallocatedCredit` discovering all unallocated prepayments and surplus credits on account for any vendor.
  - Upgraded `getSupplierPayment` and `listSupplierPayments` (handling pure prepayments with `COALESCE(pi.invoice_number, 'Unallocated Prepayment')`).

- **Interactive UI/UX Across Supplier Payments & Purchase Invoices**:
  - **Multi-Bill Allocation Register (`supplier-payment-form.tsx`)**: Replaced single-invoice selector with an interactive open bills table showing Bill #, Supplier Reference, Bill Date, Due Date (with overdue badges), Bill Total, Open Balance, and Allocation Amount.
  - **1-Click Auto-Allocate FIFO (Oldest First)**: Automatically distributes supplier payment funds chronologically starting from the oldest open bill until the payment amount is exhausted.
  - **1-Click Pay All Open Bills**: Calculates total open balance, populates 100% allocation across all bills, and auto-fills payment amount.
  - **Live Financial Summary**: Displays Total Paid, Total Allocated to Bills, and Unallocated Vendor Prepayment Surplus.
  - **Pure Vendor Prepayment Empty State**: Dedicated informative prompt for recording advance deposits to suppliers prior to receiving bills.
  - **Purchase Invoice 1-Click Prepayment Banner & Modal (`apply-prepayment-modal.tsx`, `invoices/[invoiceId]/page.tsx`)**: When viewing an unpaid bill for a supplier who holds unallocated prepayments, an alert banner opens an interactive modal to draw down credit directly.
  - **Supplier Payment View Page (`payments/[paymentId]/page.tsx`)**: Added unallocated prepayment notice and multi-bill allocation breakdown table.

- **Automated Regression Suite (`tests/multi-invoice-supplier-payments.test.ts`)**:
  - 6-stage end-to-end integration test suite verifying 3-bill lump-sum settlement (90k AED settling 25k, 35k, 30k), partial bill settlement with unallocated vendor prepayment surplus, pure vendor prepayment deposit (0 bills), 1-click credit application, and void symmetry. All 6 tests pass.

## Multi-Invoice Lump-Sum Receipts, Advance Retainer Credit Pool & 1-Click Settlement (improvements-settings-v1)

- **Multi-Invoice Lump-Sum Settlement Engine (`settlement-service.ts`)**:
  - Refactored `createSettlement` to accept an `allocations` array, allowing a single lump-sum receipt or supplier payment to settle multiple open invoices simultaneously with atomic ledger posting.
  - Added native support for advance surplus deposits: any receipt amount exceeding invoice allocations is cleanly held as unallocated advance credit in the customer's Accounts Receivable subledger.
  - Implemented `applySettlementCredit`: enables subsequent invoices to absorb available customer advance credit via 1 click without requiring new bank transaction entries.
  - Double-Entry Reversal Symmetry: voiding a multi-invoice receipt atomically restores open balances across all allocated invoices and frees or voids unallocated advance credits.

- **Receipt Input & Services (`receipt-input.ts`, `receipt-service.ts`, `actions.ts`)**:
  - Implemented `receiptAllocationInputSchema` and `applyReceiptCreditInputSchema`.
  - Full backward compatibility for single-invoice receipt callers and legacy test suites.
  - Implemented `getCustomerUnallocatedCredit` discovering all available advance deposits on account for any customer.
  - Upgraded `getReceipt` and `listReceiptsForCustomer` to report total allocated amount and remaining unallocated advance credit.

- **Interactive UI/UX Across Receipts & Invoices**:
  - **Multi-Invoice Allocation Register (`receipt-form.tsx`)**: Replaced single-invoice dropdown with an interactive table showing Invoice #, Issue Date, Due Date (with overdue badges), Invoice Total, Open Balance, and Allocation Amount.
  - **1-Click Auto-Allocate FIFO (Oldest First)**: Automatically distributes received payments across open invoices starting from the oldest invoice until the payment amount is exhausted.
  - **1-Click Pay All Open Invoices**: Calculates total open balance, populates 100% allocation across all invoices, and sets the receipt amount to match.
  - **Live Financial Summary**: Displays Total Received, Total Allocated to Invoices, and Advance Deposit Surplus (Customer Credit Pool).
  - **Pure Advance Retainer Empty State**: Clear informational prompt for recording unallocated retainer deposits when a customer has no open invoices.
  - **Invoice View 1-Click Credit Banner & Modal (`apply-credit-modal.tsx`, `invoices/[invoiceId]/page.tsx`)**: When viewing an unpaid invoice for a customer who holds advance credit, a prominent banner alerts the user and opens an interactive modal to apply credit directly.

- **Automated Regression Suite (`tests/multi-invoice-receipts.test.ts`)**:
  - 6-stage end-to-end integration test suite verifying 3-invoice lump-sum settlement (100k AED settling 30k, 40k, 30k), partial invoice settlement with advance deposit surplus, pure customer advance retainer deposit (0 invoices), 1-click credit application, and void symmetry. All 6 tests pass.

## Multi-Customer Projects & Enterprise Stakeholder Collaboration (improvements-settings-v1)

- **Migration 29 (`project_customers_multi_client`)**:
  - Installed `project_customers` junction table (`id`, `project_id`, `customer_id`, `role`, `billing_percentage`, `is_primary`, `notes`, `created_at`, `updated_at`, unique index on `(project_id, customer_id)`).
  - Automatically backfilled all existing projects into `project_customers` with `role = 'primary_client'` and `is_primary = 1`, ensuring zero data loss and total backwards compatibility.

- **Multi-Stakeholder Enterprise Roles**:
  - Implemented 7 industry-standard stakeholder roles: `primary_client`, `co_client`, `joint_venture`, `tenant`, `bill_to`, `sponsor`, `consultant` in `project-input.ts`.

- **Commercial Reference Validation & Flow Hardening (`project-validation.ts`)**:
  - Updated `validateProjectReferences` to allow billing any customer associated with the project, while strictly rejecting unassociated third parties with clear domain errors.

- **Financial Ledger Segregation vs Unified Project P&L (`project-service.ts`, `project-view-service.ts`)**:
  - `listProjectCustomers` calculates granular financial metrics per stakeholder (`invoicedMinor`, `collectedMinor`, `outstandingMinor`), using gross billing to match customer AR statements and receipts.
  - Project operational view and profitability reports aggregate unified revenue, costs, and margins across all stakeholders on the project.
  - Added relational deletion guards to `removeProjectCustomer` preventing removal of stakeholders with active billed transactions under the project.

- **Interactive UI/UX Across Projects Module**:
  - **Project Detail Page**: Added dedicated **"Clients & Stakeholders"** card (`src/modules/projects/project-stakeholders.tsx`) displaying stakeholder table, role badges, split %, financial breakdown, "Bill Invoice" shortcut per customer, and "Add Client / Stakeholder" modal dialog.
  - **Project Header & Quick Actions**: Multi-stakeholder badge in header, direct links to co-client profiles, and smart "New Invoice" dropdown prompt allowing selection of which customer to bill when multiple exist.
  - **Project List Table**: Primary customer name supplemented by an interactive `+X co-clients` pill with full hover tooltip.
  - **Customer Profile Integration**: Customer's linked projects table displays their specific role badge (e.g. `Joint Venture (40%)`, `Tenant`, `Co-Client`).
  - **Document Creation Forms**: Project selector dynamically filters to projects where the selected customer is either primary or an associated co-client.

- **Automated Regression Suite (`tests/multi-customer-projects.test.ts`)**:
  - 8-stage comprehensive test suite covering JV partner creation, split %, multi-customer invoice issuance on the same project, unrelated customer rejection, receipt allocation, co-client project filtering, deletion guards, and General Ledger equilibrium. All 9 assertions pass.

## System Flow Hardening, Relational Linkage Preservation, Void/Delete Symmetry & Interactive Testing Guides (improvements-settings-v1)

- **Party Phone Number Validation (`party-schemas.ts`)**:
  - Added robust validation across `customerInputSchema`, `supplierInputSchema`, and `businessProfileInputSchema` supporting international E.164 and localized phone formats while rejecting gibberish.

- **Sales & Purchase Lifecycle Relational Linkage Preservation**:
  - Editing Quotes, Orders, Invoices, or Debit Notes preserves upstream reference foreign keys (`salesQuoteId`, `salesOrderId`, `purchaseQuoteId`, `purchaseOrderId`), keeping status pills and conversion steppers visible throughout the entire document lifecycle.

- **Void / Delete Double-Entry Ledger Symmetry**:
  - Deleting or voiding an invoice, debit note, or credit note completely reverses associated journal lines, accounts receivable / accounts payable carrying values, and VAT liability without leaving orphaned balances in Trial Balance or General Ledger.

- **Lifecycle Stage Guards & Edit Restrictions**:
  - Enforced strict transition guards: completed/cancelled sales orders cannot be modified; sales invoices with issued delivery notes or credit notes cannot be modified; purchase invoices with goods receipts or debit notes cannot be modified.

- **Interactive Module Flow Guide (`src/components/module-flow-guide.tsx`)**:
  - Non-intrusive interactive info button (`<ModuleFlowGuide />`) embedded in page headers across all modules (Invoices, Quotes, Orders, Credit Notes, Debit Notes, Receipts, Payments, Inventory, Banking, Projects, Settings).
  - Displays expected lifecycle steps, business rules, status transitions, downstream linkages, and double-entry accounting effects for manual and QA testing.

- **Table Totals Bar Aggregations (`src/components/table-totals-bar.tsx`)**:
  - Multi-currency live aggregations dock across commercial registers displaying row counts, net subtotal, tax amount, and gross totals.

- **Automated Flow Hardening Suite (`tests/flow-verification-and-hardening.test.ts`)**:
  - Comprehensive end-to-end integration test suite verifying phone validation, linkage preservation, lifecycle stage guards, double-entry void symmetry, and multi-currency reporting.

## System Audit, Security & Business Logic Correctness Remediation (improvements-settings-v1)

- **Database Concurrency & Busy Timeout (`system.ts`, `business.ts`)**:
  - Configured `{ timeout: 5000 }` and `PRAGMA busy_timeout = 5000` on both system and business SQLite connections, eliminating transient lock errors during concurrent write transactions.

- **Authentication & Rate Limiting Hardening (`actions.ts`)**:
  - Neutralized `reportFailedLogin()` and `clearLoginAttempts()` to safe no-ops, ensuring brute-force rate limit tracking is strictly server-authoritative via Better-Auth hooks on `/sign-in/email`.
  - Standardized client IP resolution to extract the rightmost entry of `x-forwarded-for` (consistent with `auth.ts`), closing header spoofing vectors.

- **Document Emailing Object-Level Authorization (`email/actions.ts`)**:
  - Added module resolution via `getDocumentPdfModule(documentType)` in `sendDocumentEmailAction`.
  - Enforced `requireApiAuth` module checks, preventing unauthorized cross-module document email dispatch.

- **Debit Notes Module Alignment & Broken Routing (`debit-notes/actions.ts`, `document-pdf-access.ts`)**:
  - Corrected `requireModule` calls from `"sales"` to `"purchases"` across all debit note server actions.
  - Fixed redirect and revalidation routes from non-existent `/sales/debit-notes` to `/purchases/debit-notes`.
  - Added `"debit-note": "purchases"` to `documentModules` mapping, enabling debit note PDF generation.
  - Standardized PDF API route to return `authError` directly.

- **Cash-Basis Multi-Currency P&L Integrity (`report-service.ts`)**:
  - Updated cash-basis revenue and expense queries to multiply line proportions by `COALESCE(ra.base_carrying_amount_released, ra.amount_minor)` and `COALESCE(spa.base_carrying_amount_released, spa.amount_minor)` rather than nominal invoice currency, ensuring accurate base-currency reporting.

- **Settlement Bank Reconciliation Guard (`settlement-service.ts`)**:
  - Fixed party type ternary check in `voidSettlement` from `"supplierPayment"` to snake_case `"supplier_payment"`.
  - Prevents voiding of supplier payments reconciled in completed bank reconciliations.

- **Zero-Price / 100% Discount Tax-Inclusive Line Resilience (`money.ts`)**:
  - Allowed `grossMinor === 0` in `splitTaxInclusive()`, returning `{ netMinor: 0, taxMinor: 0 }` without error.

- **Automated Regression Suite (`tests/remediation-verification.test.ts`)**:
  - Added comprehensive test suite verifying busy timeout pragma, zero tax-inclusive splitting, debit note PDF access & generation, supplier payment bank reconciliation void guard, and cash-basis multi-currency reporting. All 100 tests pass.

## Manager.io & Modern ERP Feature Suite (improvements-settings-v1)

- **Migration 27 (`manager_features_lock_uom_terms_email`)**:
  - Added `financial_lock_date` and `opening_balances_date` to `business_accounting_settings`.
  - Created `units_of_measure` table (pre-seeded with `pcs`, `hrs`, `days`, `kg`, `m`, `box`, `set`, `ltr`, `ton`, `sqm`).
  - Added `unit_of_measure` to `inventory_items` and commercial line tables (`sales_invoice_lines`, `purchase_invoice_lines`, `sales_quote_lines`, `sales_order_lines`, `purchase_quote_lines`, `purchase_order_lines`, `delivery_note_lines`, `goods_receipt_lines`).
  - Created `payment_terms` table (pre-seeded with `Due on Receipt`, `Net 15`, `Net 30`, `Net 45`, `Net 60`, `End of Month`) and foreign key column `payment_terms_id` on `customers` and `suppliers`.
  - Created `email_templates` table (pre-seeded with standard templates for 7 document types).

- **Global Financial Lock Date (Period Closing) (`/settings/lock-date`)**:
  - Created `financial-lock-service.ts` with `getFinancialLockDate`, `setFinancialLockDate`, and `assertFinancialLock`.
  - Enforced in `posting-service.ts` (`postTransaction`): blocks posting, editing, or voiding transactions dated on or prior to the financial lock date.
  - Dedicated settings page with quick preset buttons (End of Last Month, End of Last Quarter, End of Last Fiscal Year).

- **Universal Clickable Balance Drill-Down**:
  - Upgraded `listAccountsWithBalances` in `account-service.ts`.
  - Made account balances interactive links across the Chart of Accounts (`/accounting/chart-of-accounts`), Trial Balance (`/reports/trial-balance`), Balance Sheet (`/reports/balance-sheet`), and Profit & Loss (`/reports/profit-loss`).
  - Clicking any balance navigates directly to the General Ledger (`/accounting/general-ledger?accountId=...`), preserving date ranges.

- **Cash Basis vs. Accrual Basis Toggle in Profit & Loss (`/reports/profit-loss`)**:
  - Enhanced `getProfitAndLoss` in `report-service.ts` supporting `basis: "accrual" | "cash"`.
  - Accrual basis: calculates revenue and expenses from posted sales and purchase invoices.
  - Cash basis: recognizes revenue and expenses strictly upon realized cash receipts and supplier payments, apportioning receipts/payments proportionally across invoice line accounts.
  - Added an interactive basis switcher toggle to the report UI.

- **Guided Opening Balances Onboarding Engine (`/settings/opening-balances`)**:
  - Implemented `opening-balances-service.ts` with `getOpeningBalances` and `saveOpeningBalances`.
  - UI groups accounts by type (Assets, Liabilities, Equity, Historical Income, Historical Expenses).
  - Live debit/credit summary banner: automatically creates an opening balance journal entry, offsetting any imbalance to Retained Earnings / Equity.

- **Units of Measure (UOM) Standard (`/settings/units-of-measure`)**:
  - Created `uom-service.ts` and interactive UOM management interface.
  - Standardized measurement units across inventory items, line items, and document forms.

- **Multi-Select Batch Operations Bar (`src/components/batch-action-bar.tsx`)**:
  - Floating bottom action dock appearing whenever rows are selected in registers.
  - Integrated into Sales Invoices (`/sales-invoices`), Purchase Invoices (`/purchase-invoices`), and Sales Quotes (`/sales-quotes`).
  - Supports multi-select, select-all, batch CSV export, and batch print triggers.

- **Sticky Action Dock on Long Forms (`src/components/document-form-footer.tsx`)**:
  - Modernized document form footer with sticky bottom positioning, frosted glass backdrop blur, and responsive layout.
  - Displays document status badge, live running subtotal, tax amount, and formatted total always in view.
  - Integrated across Sales Invoices, Purchase Invoices, and Sales Quotes.

- **Payment Terms Presets & Auto Due Dates (`/settings/payment-terms`)**:
  - Implemented `payment-terms-service.ts` with flexible calculation (`calculateDueDate`) supporting fixed days (`Net 15`, `Net 30`, `Net 45`, `Net 60`) and End of Month (`EOM`, `EOM + X days`).
  - Selecting a customer or supplier with default payment terms automatically computes and populates invoice due dates based on issue date.

- **Email Templates with Dynamic Variables (`/settings/email-templates`)**:
  - Implemented `email-template-service.ts` with variable placeholder interpolation (`{{customer_name}}`, `{{document_number}}`, `{{total_amount}}`, `{{balance_due}}`, `{{due_date}}`, `{{business_name}}`).
  - Studio UI with quick variable insertion chips, live sample preview, and per-document-type configuration.

- **Settings Hub Centralization**:
  - Integrated all new configuration views into `SettingsHubClient` with quick search indexing and badges.

- **Automated Verification Suite (`tests/manager-erp-features.test.ts`)**:
  - Comprehensive automated tests covering all new features, expanding the test suite to 83 passing tests (0 failures, 0 TypeScript errors).

- **Playwright End-to-End Real Browser Suite (`e2e/manager-features-browser.spec.ts`)**:
  - Validated all 10 interactive flows and scenarios across the application in Chromium:
    1. Settings Hub live search filtering and module navigation.
    2. Payment Terms Presets Manager CRUD and dynamic due date calculation.
    3. Units of Measure (UOM) Catalog CRUD and active toggle.
    4. Email Templates Studio dynamic token insertion, live interpolated preview card, and save action.
    5. Guided Opening Balances Onboarding Engine debit/credit self-balancing.
    6. Global Financial Lock Date period closing controls and period unlock.
    7. Chart of Accounts universal clickable balance drill-down into General Ledger.
    8. Profit & Loss reports drill-down, CSV export, and Cash vs Accrual basis toggle.
    9. Commercial register multi-select batch operations floating dock.
    10. Sticky Action Dock on commercial forms with running subtotal, tax, and total.
  - All 19 Playwright tests (10 new flows + 9 settings tests) passing cleanly.

- **Next.js RSC Boundary & Client Bundle Hardening**:
  - Refactored `ExportCsvButton` and `exportCsv` to support serialized `accessorKey` properties across React Server Component (RSC) boundaries without function serialization errors.
  - Extracted `src/modules/email/email-template-types.ts` to separate pure client-side types and string interpolation helpers from server-side database code (`better-sqlite3`, `node:crypto`).

- **Security & Data Integrity Hardening Overhaul**:
  - Edge Proxy Auth Protection (`src/proxy.ts`): Intercepts unauthenticated requests to protected business paths (`/b/*`, `/businesses/*`) at the Next.js proxy boundary, redirecting to `/login` before server execution.
  - Numbering Allocation Concurrency Lock (`numbering-service.ts`): Implemented atomic write lock upgrade prior to sequence queries, preventing duplicate document numbers during concurrent requests.
  - Exact Basis-Point Decimal Discount Parsing (`money.ts`): Eliminated `parseFloat` in `calculateDiscount`, standardizing on exact integer BigInt basis points (`parseScaledDecimal`).
  - Atomic Account Deletion (`account-service.ts`): Wrapped multi-table dependency checks and account removal inside an immediate transaction (`transaction.immediate()`).
  - Strict SQL Whitelisting & Parameterization (`revision-engine.ts`): Enforced header/line table whitelisting, column name sanitization (`/^[a-zA-Z0-9_]+$/`), and parameterized SQL values.
  - Draft Revision Status Collision Guard (`revision-engine.ts`): Fixed aliased `as status` lookup in draft detection query to prevent concurrent duplicate draft revisions.
  - Database WAL Checkpointing (`business.ts`): Added passive WAL checkpointing before closing SQLite connections to ensure clean state and avoid uncheckpointed WAL frames.
  - Financial Lock Error Boundary (`financial-lock-service.ts`): Refined catch block to only tolerate missing schema columns during baseline migrations, rethrowing real SQLite database exceptions.

- **Comprehensive Edge-Case & Stress Invariants Test Suite (`tests/comprehensive-edge-cases.test.ts`)**:
  - Expanded test coverage across 11 edge case categories:
    1. Precision money & discount boundary conditions ($0\%$, $100\%$, $0.01\%$, $19.99\%$, negative discount throws, fixed discounts capped at line totals, fractional micro quantities, zero quantity guards).
    2. Multi-currency split tax conversions with zero rounding drift ($baseTotalMinor \equiv baseSubtotalMinor + baseTaxMinor$).
    3. Payment terms due date leap year (Feb 29), month-end transitions, year roll-overs, and Net 30 calculations.
    4. SQL injection attack immunity with strict table/column whitelisting rejection.
    5. Unicode & Arabic string preservation and script tag safety in email token interpolation.
    6. Financial lock date boundary enforcement (strict rejection on or before lock date, clearance restoration).
    7. Account relational integrity enforcement guarding non-system configured accounts and system accounts from deletion.
    8. Document numbering auto-collision recovery detecting sequence gaps and advancing cleanly past existing rows.
    9. Multi-line mixed document double-entry general ledger balancing invariant down to the penny.
    10. Guided opening balances self-balancing equity offset integrity.
    11. Document revision lifecycle, active draft duplication guard, and clean rollback upon draft deletion.
  - Test suite status: 95/95 unit/integration assertions passing across 16 test suites; 58/58 Playwright end-to-end browser tests passing in Chromium. Zero TypeScript errors.

## Settings Hub, Business Profile, Localization & Numbering Overhaul (improvements-settings-v1)
- **Centralized Settings Hub (`/settings`)**:
  - Replaced flat unorganized settings grid with a categorized 4-section architecture:
    1. *Organization & Branding*: Business Profile, Organization Branding, Document Templates.
    2. *Financial & Accounting*: Chart of Accounts, Accounting Mappings, Tax Codes, UAE VAT Registration, Currency Rates, Realized FX.
    3. *Document Flow & Defaults*: Document Numbering Sequences, Form Defaults, Payment Terms.
    4. *System & Preferences*: Appearance & Theming, Electronic Invoicing (PINT-AE), Audit Log, Backup & Export.
  - Interactive live search bar to filter settings cards in real-time by name, tag, or description.
  - Company quick summary banner displaying Legal Name, Base Currency badge, VAT TRN badge, and Date Format.
- **Dedicated Business Profile & Branding (`/settings/business-profile`)**:
  - Created `businessProfile` table in database schema and Migration 25 (`business_profile_and_localization`).
  - Stores Legal Business Name, Trading Name, Company Registration Number, Tax ID / TRN, Contact Email, Phone, Website, Full Street Address, City, State/Emirate, Country, Postal Code, and Brand Logo URL.
  - Instant synchronization with core system business name (`businesses.name`), UAE VAT settings (`business_tax_settings.trn`), and electronic invoice settings (`business_einvoice_settings`).
  - Interactive live company letterhead preview card rendering the logo and formatted address in real time.
- **Regional & Localization Controls (`/settings/localization`)**:
  - Full control over date formatting: `DD/MM/YYYY`, `YYYY-MM-DD`, `MM/DD/YYYY`, and `DD MMM YYYY`.
  - Time formatting (12-hour AM/PM vs 24-hour military).
  - Financial Year Start Month configuration (January through December).
  - Extended core formatting engine (`src/core/format.ts`) to honor localized date formats across the ERP.
- **Complete 16-Sequence Document Numbering & Debit Note Fix (`/settings/numbering`)**:
  - Added full prefix, next number, and atomic padding configuration for all 16 document types in the ERP:
    - Sales: Sales Quotes, Sales Orders, Sales Invoices, Credit Notes, Delivery Notes, Customer Receipts.
    - Purchases: Purchase Quotes, Purchase Orders, Purchase Invoices, Debit Notes, Goods Receipts, Supplier Payments.
    - Inventory & Banking: Stock Adjustments, Bank Transfers, Bank Transactions, Manual Journals.
  - Fixed `debitNote` sequence allocation in `numbering-service.ts` so Debit Notes generate distinct `DN-XXXX` identifiers instead of sharing `purchaseInvoice` sequences.
  - Upgraded UI into 4 accordion category groups with real-time sequence preview badges (e.g. `INV-000042`).
- **Expanded Form Defaults & Manager.io Options (`/settings/form-defaults`)**:
  - Added form default support for Delivery Notes, Goods Receipts, and Stock Adjustments.
  - Added default payment terms days (`defaultPaymentTermsDays`) and Tax Code column toggle (`showTaxCode`).
  - Reorganized list page into categorized document groups.
- **Appearance & Modern Theme Studio (`/settings/appearance`)**:
  - Integrated theme switcher: Light, Dark, and System (auto-detect OS preference) using `next-themes`.
  - Table grid density settings (Compact, Default, Comfortable) hooked into table styling.
  - Interactive live preview card simulating invoices, status pills, and buttons.
- **PDF Template Integration & Customization Studio (`/settings/document-templates`)**:
  - Transformed the template editor into a responsive side-by-side Live Studio:
    - Left column: 5 categorized configuration tabs (*Style & Engine*, *Logo & Branding*, *Content & Details*, *Columns*, *HTML Source*).
    - Right column: Sticky Live Document Preview with real-time embedded PDF viewer, full-tab preview, and direct sample PDF download.
  - **New Minimal / Swiss Typography Template Engine (`minimal`)**:
    - Introduced an ultra-clean editorial layout featuring Swiss typography, subtle hairline rules, generous white space, and compact totals.
  - **Color Palette & Typography Controls**:
    - 7 curated one-click color palette presets (*Executive Navy*, *Modern Indigo*, *Corporate Slate*, *Emerald Green*, *Crimson Wine*, *Sleek Charcoal*, *Sky Blue*) + custom hex picker.
    - Font family selection (*Inter*, *Roboto*, *Open Sans*, *Lato*) and document density scaling (*Small/Compact*, *Normal*, *Large/Spacious*).
  - **Advanced Branding & Layout Controls**:
    - Logo positioning (*Left*, *Center*, *Right*) and sizing (*Small*, *Medium*, *Large*) with live upload/clear.
    - Full-width header and footer graphic banner support for official corporate stationery.
    - Remittance bank instructions & payment details editor (Bank Name, IBAN, SWIFT, Account Number) rendered cleanly on PDFs.
    - Authorized Signature & Company Stamp block with custom signature label and scanned signature/stamp image upload.
    - Document Watermark support (preset or custom text: *None*, *DRAFT*, *PAID*, *COPY*, *ORIGINAL*, *CONFIDENTIAL*).
    - Notes & Remarks and Terms & Conditions dynamically extracted from documents and formatted on PDFs.
    - Dynamic Page Numbering (`Page X of Y`) on multi-page PDF output.
    - Granular table column toggles: Tax/VAT, Discount, Project, Client TRN, Company address, Company TRN, Custom fields.
  - **Brand Inheritance Fallback (`template-service.ts`)**:
    - Unconfigured document types automatically inherit company logo, font family, color scheme, watermark, and footer notes from the primary sales-invoice template while allowing custom layout overrides.
- **Migration 26 & Debit Note Parity (`align_debit_note_lines_expense_account`)**:
  - Added Migration 26 to reconcile `debit_note_lines` column naming (`purchase_account_id` -> `expense_account_id`), ensuring complete alignment with purchase invoices and general ledger expense accounts.
  - Fixed `s.default_currency_code` resolution in `getDebitNote` to prevent SQLite runtime lookup errors.
- **Complete System Code Audit & Verification Suite (`tests/complete-system-audit.test.ts`)**:
  - Implemented end-to-end audit test suite covering:
    1. *Mathematical & Precision Invariants*: Currency minor unit conversions, 4-decimal quantity micros (`10_000` scale), line discounts, and UAE 5% VAT calculations.
    2. *Universal Double-Entry Bookkeeping Audit*: Asserts that every posted journal entry in the database has debits equal to credits with 0 imbalance, and trial balance matches.
    3. *Complete Sales Cycle*: Revision lifecycle (Rev 0 -> Rev 1 -> Rev 2), conversion to Sales Order, transformation to Sales Invoice, partial receipt allocation, and credit note issuance.
    4. *Complete Purchases Cycle*: RFQ -> Purchase Order -> Purchase Invoice -> Debit Note -> Supplier Payment settlement.
    5. *UAE FTA VAT Form 201 Return*: Multi-emirate reporting across 7 UAE Emirates with working papers reconciliation.
    6. *Multi-Format PDF Engine*: Buffer generation validation for Modern, Classic, and Minimal Swiss layouts.
  - Full suite expanded to 13 test suites (72 passing tests) alongside 27 passing Playwright browser E2E tests.
    - Unconfigured document types (Quotes, Orders, Delivery Notes, etc.) automatically inherit company branding from the primary invoice template, eliminating unbranded documents across the ERP.
  - **Rich Document Context in `pdf-service.ts`**:
    - All 10 supported document types now extract and supply full party address, TRN, contact email, phone, notes, terms, discounts, taxes, and status to the PDF generator.

## Commercial Document Entry, Table Layout, Versioning & Manager.io Options Sprint
- **Line Item Entry Horizontal Scroll Resolution**:
  - Eliminated the horizontal scrollbar bug in `DocumentLineTable` by removing rigid `min-w-max` (`min-width: max-content`) that expanded beyond the viewport.
  - Refined table column sizing to fluid proportional layout (`w-full`) with compact minimums (`Item`: `w-[18%] min-w-[130px]`, `Description`: `min-w-[140px]`, `Qty`: `w-20 min-w-[68px]`, `Rate`: `w-24 min-w-[80px]`, `Discount`: `w-32 min-w-[105px]`, `Account`: `w-[16%] min-w-[125px]`, `VAT`: `w-[12%] min-w-[95px]`, `Project`: `w-[14%] min-w-[105px]`).
  - Added `min-w-0` to table inputs, selects, and description cells so typing long descriptions never causes the table to horizontally overflow.
  - Streamlined `.line-item-table` CSS cell padding (`7px 8px`), row spacing (`0 6px`), and table styling in `src/app/globals.css`.
  - Replaced narrow `max-w-4xl` containers with `max-w-none` on `invoice-form.tsx`, `delivery-note-form.tsx`, `goods-receipt-form.tsx`, and `stock-adjustment-form.tsx`.
- **Manager.io-Inspired Document Options & Column Toggles**:
  - Redesigned `DocumentColumnToggles` into a modern options panel with `SlidersHorizontal` header and structured 2-column grid.
  - Added full support for toggling `Column · Tax code` (VAT) across all 8 commercial documents (`quote-form`, `sales-order-form`, `invoice-form`, `credit-note-form`, `purchase-quote-form`, `purchase-order-form`, `purchase-invoice-form`, `debit-note-form`).
  - When line tax codes are unticked, the VAT column is neatly hidden and default/global tax is applied via a hidden input, keeping tables uncluttered. When ticked, per-line tax code dropdowns are rendered.
  - Added user-facing `notes` and `terms` (Terms & Conditions) input fields to `invoice-form`, `quote-form`, `sales-order-form`, `purchase-quote-form`, `purchase-order-form`, and `purchase-invoice-form`.
- **Document Versioning & Revision Engine Fixes**:
  - Fixed SQLite column error in `deleteDraftRevision` (`src/core/versioning/revision-engine.ts`) where `document_status` was hardcoded; updated to use dynamic `statusCol` so deleting draft revisions on purchase orders (which use `status`) executes cleanly.
  - Fixed multi-currency unit price conversion across all 4 conversion actions (`sales-quotes/actions.ts`, `sales-orders/actions.ts`, `purchase-quotes/actions.ts`, `purchase-orders/actions.ts`): replaced hardcoded `/ 100` division with new `minorToDecimalString(unitPriceMinor, currencyCode, minorUnit)` helper in `src/core/format.ts` supporting 0-minor (JPY), 2-minor (AED, USD, EUR), and 3-minor (KWD, BHD, OMR) currencies.
- **Automated 1-Click Conversion Pipeline**:
  - Full end-to-end verification of Quotes -> Orders -> Invoices pipelines for both Sales and Purchases, including automatic status transitions (quotes marked accepted, orders marked completed/closed).
- **Comprehensive Quality Verification**:
  - TypeScript compilation: 0 errors (`npx tsc --noEmit`).
  - Unit & invariant tests: 57/57 passed (`npm test`).
  - Playwright E2E suites: 14/14 passed (`sales.spec.ts`, `purchases.spec.ts`, `purchases-workflow.spec.ts`, `eval-tax-vat.spec.ts`, `deep-workflow.spec.ts`).

## Table & Filter Bar Modernization Sprint (Verified & Standardized)
- **Visual Border & Grid Cleanliness**:
  - Removed arbitrary `box-shadow: inset -1px 0 0` on `.data-table th.sticky-col` and `td.sticky-col` in `globals.css` that was drawing harsh vertical hairline dividers down column 1 in half the app.
  - Standardized all 11 list tables to use clean borderless columns with subtle horizontal row dividers (`border-b border-border/40`) and smooth row hover transitions (`hover:bg-muted/40`).
- **Standardized Filter Toolbar (`src/components/list-toolbar.tsx`)**:
  - **`SearchInput`**: Replaced greedy `flex-1 min-w-[220px]` layout with dedicated responsive widths (`w-56 sm:w-64 md:w-72`) and added an instant `✕` clear button when search text is entered.
  - **`ToolbarSelect`**: Standardized to `h-9` height, consistent compact widths (`min-w-36 max-w-52`), and subtle active state highlighting (`border-primary/50 bg-primary/5 text-primary`) when a filter value is selected.
  - **`DateRangeFilter`**: Created unified, modern inline date range pill with `Calendar` icon, `From:` input, separator `—`, `To:` input, and an instant clear `✕` button, replacing disjointed raw `<input type="date">` boxes that broke onto 2 lines.
  - **`StatusFilterSelect`**: Standardized native select supporting both flat status lists and optgroup hierarchies (e.g. Document vs Payment).
  - **`ActiveFiltersRow`**: Standardized active filters chip row with `Active filters:` label, dismissible tags, and a `Reset all` button with rotate icon.
- **DataTable Polish (`src/components/ui/data-table.tsx`)**:
  - Upgraded empty state with a centered search icon, clear title, subtext, and a prominent "Clear filters" action button.
  - Enhanced column header sorting indicators with subtle hover transitions and active sort highlights.
- **11 Modules Fully Standardized**:
  - Standardized toolbar layout, active filters row, clearFilters, and borderless tables across Sales Quotes, Sales Orders, Sales Invoices, Sales Credit Notes, Purchase Quotes, Purchase Orders, Purchase Invoices, Debit Notes, Customers, Suppliers, and Projects without duplicate code.
- **Comprehensive Verification**:
  - Verified 100% type safety (`npx tsc --noEmit` = 0 errors).
  - Verified all 57 backend and invariant unit tests pass (`npm test`).
  - Verified all Playwright test suites pass (`sales.spec.ts`, `purchases.spec.ts`, `purchases-workflow.spec.ts`, `eval-ar-financial.spec.ts`, `eval-document-lifecycle.spec.ts`, `deep-workflow.spec.ts`, `deep-ui.spec.ts`).

## UX & Quality Polish Sprint (Verified & Standardized)
- **Financial Reports**:
  - Added dedicated `/reports/profit-loss` statement with categorized sales, other income, cost of sales, and operating expenses.
  - Added dedicated `/reports/balance-sheet` statement with Assets, Liabilities, and Equity (including automated Current Period Retained Earnings).
  - Extended `getTrialBalance` with `subtype` property and full TypeScript safety.
- **Enterprise CSV Export Engine**:
  - Added reusable `exportCsv` utility (`src/lib/export-csv.ts`) and `<ExportCsvButton>` component.
  - Hardened against CSV formula injection (OWASP recommendation: escaping `=+\-@\t\r` prefixes).
  - Deployed native CSV export to Bank Transactions, Profit & Loss, and Balance Sheet reports.
- **Interactive Overview KPI Drill-downs**:
  - All Overview KPI cards (`Posted Sales`, `Outstanding Receivables`, `Overdue`, `Bank & Cash`) now feature direct interactive drill-down links to filtered lists.
  - Added server-side status filtering (`overdue`, `unpaid`, `paid`, `draft`, `void`) to `listInvoicesPaginated` with allocation subqueries.
- **Customer Payment Terms & Auto Due Dates**:
  - Added `paymentTermsDays` and `creditLimitMinor` to `customers` and `suppliers` schema.
  - Added migration v23 (`add_customer_terms`) and migration v24 (`add_supplier_terms`) with safe PRAGMA column checks.
  - Customer Edit and View pages now fully preserve and display Payment Terms and Credit Limit.
  - Invoice Form automatically recalculates and sets the `dueDate` whenever the Customer or `invoiceDate` changes.
- **Chart of Accounts Code Deprecation Standardization**:
  - Completely purged all residual `code` queries across services (`exchange-rate.ts`, `currency-settings-form.tsx`, `bank-account-service.ts`, `purchase-invoice-service.ts`, `purchase-order-service.ts`, `purchase-quote-service.ts`, `sales-credit-notes/credit-note-service.ts`, `sales-invoices/invoice-service.ts`, `sales-orders/sales-order-service.ts`, `sales-quotes/quote-service.ts`, and test fixtures).
  - Standardized accounts ordering to `ORDER BY name`.
- **Bank Transactions Pagination**:
  - Implemented 100-rows-per-page pagination with URL search params persistence on `/reports/bank-transactions`.

## v2.4.1 - Universal Document Email System

### Email Capabilities Extended
- **Universal Email Action (`sendDocumentEmailAction`)**: Created a generic server action capable of handling emails for any commercial document (Sales Quotes, Sales Orders, Purchase Quotes, Purchase Orders, Sales Invoices).
- **PDF Generation Extracted**: Refactored the monolithic API-route PDF generation logic into a versatile `pdf-service.ts` (`generateDocumentPdf`), allowing server actions to effortlessly generate and attach high-fidelity PDFs.
- **Universal Composer Dialog**: Transformed `InvoiceEmailDialog` into `DocumentEmailDialog`, allowing Quotes and Orders to present a rich Email Compose modal with pre-filled default context (Subject, Client Email, Due Dates) without reinventing the UI.
- **View Action Wiring**: Injected the "Email" dropdown button dynamically across `SalesQuoteViewActions`, `SalesOrderViewActions`, `PurchaseQuoteViewActions`, and `PurchaseOrderViewActions`.
- **Database Schema Upgrades**: Appended `purchase_quote` and missing documents to the `sentEmailRelatedEntityTypes` schema Enum to correctly route Audit Logs and allow users to view sent email records per entity.

### Universal Revision Engine
- **Centralized Engine (`src/core/versioning/revision-engine.ts`)**: Extracted custom revision logic into a highly robust, database-transactional engine that supports any document with headers and lines.
- **Support for Orders**: Extended the `-R1`, `-R2` sequential revision numbering system to Sales Orders and Purchase Orders (e.g., `SO-XXXX-R1`, `PO-XXXX-R1`).
- **Draft Concurrency Locks**: Engine safely rejects simultaneous draft branching (locking a document from revisions if an unfinalized draft already exists).
- **Line & Custom Field Cloning**: Automatically carries forward all document lines, item foreign keys, descriptions, and dynamic `custom_field_values` seamlessly using schema-agnostic extraction.
- **Superseding State Verification**: When an order revision transitions out of `draft`, previous active orders automatically degrade to a `superseded` state, releasing the `is_latest_revision` flag securely.
- **Database Migrations (`order_revisions` Phase 21)**: Retroactively patched legacy `CHECK` constraints on `sales_orders.document_status` and `purchase_orders.status` to safely accept the `'superseded'` lifecycle stage.

### UI Reusability
- **Order Revision Switchers**: Built `OrderRevisionSwitcher` components for both Sales and Purchase orders mimicking the exact visual functionality of the Quote Revision Switchers (dropdown histories, superseded banners, etc).
- **Bug Fixes**: Removed deprecated `headers()` context usage in backend standalone testing and Next.js middleware deprecations.

## v2.3.0 — Purchase Quotes (RFQ) Module & Full Procurement Parity

### Purchase Quotes (Supplier Quotes / RFQ)
- **Full Procurement Parity**: Complete supplier quote lifecycle mirroring sales quotes: Purchase Quote (RFQ) $\rightarrow$ Purchase Order (PO) $\rightarrow$ Purchase Invoice (PI) $\rightarrow$ Supplier Payment / Debit Note.
- **Sequential Revision Numbering & Versioning**: Quotes allocate `PQ-XXXX` (`Rev 0`) and increment cleanly to `PQ-XXXX-R1`, `PQ-XXXX-R2`, etc.
- **Interactive Revision Switcher**: Built `PurchaseQuoteRevisionSwitcher` dropdown component displaying full family version history with statuses, dates, and amounts.
- **Superseded Alert Banner**: Automatic transition of prior issued quote versions to `superseded` when a new revision is created, with an alert banner and 1-click switcher.
- **One-Click Conversion (PQ $\rightarrow$ PO)**: "Convert to Order" action duplicates line items, carrying forward unit prices, fixed/percentage discounts, expense accounts, and tax codes into draft Purchase Orders, and auto-marks the quote as `accepted`.
- **Manager.io-Style Form Controls**: Full-width quote editor with bottom-left toggle controls (`amountsIncludeTax`, `showDiscounts`, `showLineNumber`, `showDescription`, `showLineProjects`).
- **Database Migration 19 (`purchase_quotes`)**: Added `purchase_quotes` and `purchase_quote_lines` tables, `purchase_quote_id` foreign key on `purchase_orders`, and `purchase_quote_prefix`/`next_number` in settings.
- **Sidebar & Settings Integration**: Added Purchase Quotes to the primary sidebar navigation (`/purchases/quotes`), Form Defaults settings (`/settings/form-defaults/purchase-quote`), PDF generation endpoint, and "New Purchase Quote" button on supplier details.

## v2.2.0 — Sales Quote Revisions, One-Click Conversions & Clean Architecture

### Sales Quote Revisions & Versioning
- **Sequential Revision Numbering**: Quotes start as `SQ-XXXX` (`Rev 0`) and increment cleanly to `SQ-XXXX-R1`, `SQ-XXXX-R2`, etc. when revised.
- **Quote Family State Management**: Creating a new revision automatically marks older active family versions as `superseded` (`is_latest_revision = false`) and opens the new revision in `draft` (`is_latest_revision = true`).
- **Interactive Revision Switcher**: Added `QuoteRevisionSwitcher` dropdown in document view headers to review version history, dates, and amounts with 1-click navigation.
- **Superseded Warning Banner**: Displays an alert banner on historical versions with a direct link to jump to the latest revision.
- **Quote List Badging**: Renders `Rev {n}` pill badges on multi-revision quotes in `/sales/quotes`.
- **Database Migration 18 (`sales_quote_revisions`)**: Added `base_quote_number`, `root_quote_id`, `revision_number`, `is_latest_revision` columns to `sales_quotes` and `"superseded"` status.

### One-Click Document Conversions & Status Automations
- **Sales Quote to Sales Order**: "Convert to Order" action duplicates line items, preserving discounts and tax configurations, updates quote status to `accepted`, and creates draft Sales Order.
- **Sales Order to Sales Invoice**: "Convert to Invoice" action maps orders into draft Sales Invoices with linked reference and marks order `completed`.
- **Purchase Order to Purchase Invoice**: "Convert to Invoice" action maps POs into draft Purchase Invoices and closes the purchase order.
- **Document Linking**: Linked `salesOrderId` and `salesQuoteId` through Drizzle schema, Zod validation, and SQL queries.

### Navigation & Architecture Streamlining
- **E-Invoicing Removal**: Removed outbound/inbound e-invoicing modules, routes, and `saxon-js` dependency.
- **Sidebar Restoration**: Restored missing navigation links for Receipts, Supplier Payments, Delivery Notes, Goods Receipts, and Debit Notes.
- **Form Defaults Sub-Pages**: Added `/settings/form-defaults/[formId]` page with toggle controls for amountsIncludeTax, showDiscounts, showLineNumber, and showDescription.
- **Mathematical Accuracy**: Ensured accurate decimal and micro scaling (`quantityMicrosToInput`, minor currency conversion) across document generation.

## v2.1.1

### Observability & Infrastructure
* **Sentry SDK Integration**: Successfully instrumented @sentry/nextjs across the application boundaries (Edge, Node server, and Client). Added global-error.tsx boundary and withSentryConfig to track unhandled server and client exceptions to the cloud dashboard.
 — Deployment & sandbox-boot fixes (current release)

Fixes "there was a problem deploying the code" / blank sandbox preview, all verified with a full production-build simulation:

- **`"use client"` directive repaired** in `src/modules/currency/currency-settings-form.tsx` — it sat on line 2 after an import (inert), so `next build` failed with "importing a module that depends on `useState` into a React Server Component" while dev mode masked the error. The file now leads with the directive.
- **Build no longer requires `BETTER_AUTH_SECRET`**: `resolveBetterAuthSecret` now tolerates the `next build` phase (`NEXT_PHASE=phase-production-build`) with a warning; the value is re-resolved at every server boot, so nothing is baked into the deployed bundle. Real production boot still throws without a secret (unchanged guard).
- **`next.config.ts`**: added `output: "standalone"` (container deployment entry `server.js`) and an optional `NEXT_DIST_DIR` override used to validate builds without touching the running dev server's `.next`.
- **`db:push` npm script restored** (aliases the explicit migration runner) — the sandbox boot/deploy scripts run it before starting anything; when it was missing, both the live preview and the publish pipeline aborted.
- **`db:bootstrap` npm script added** (migrate + seed in one shot) for clean checkouts.
- **`.env`** now carries a generated `BETTER_AUTH_SECRET` (plus `BETTER_AUTH_URL`) so builds and local runs sign sessions with a real key; `.env.example` documents both.
- Verified end-to-end: `next build` compiles clean (exit 0), the standalone `server.js` boots with the packaged `data/` directory, `/login` returns 200 with the download affordance, and `POST /api/auth/sign-in/email` authenticates `admin@demo.local` against the bundled database.

## v2.1.0 — Packaging & Documentation

- Version bumped to `2.1.0` in `package.json`.
- Added this changelog and a source-archive download affordance (see "Applying this archive" below).
- `README.md` and `docs/CURRENT_STATE.md` refreshed to match the shipped code.

## Wave 1 — Port & Hardening (Phases A–B)

- **Runtime port**: the app runs on bun as package manager with Node 24 executing scripts (single Next.js 16 app, no Docker/Compose).
- **P0 crash fix — FormError infinite recursion**: the shared error banner rendered itself recursively, crashing every server-action error path including failed login. Rewritten as a simple conditional paragraph.
- **Server-side rate limiting wired into better-auth**: `before`/`after` hooks enforce a per-IP failed-attempt limiter on `/sign-in/email`; built-in `rateLimit` covers all auth endpoints (10 sign-in attempts / 15 min, 100 requests / min elsewhere). The unauthenticated `preLoginCheck`/`clearLoginAttempts` actions were removed; client IPs resolve from the least-spoofable (rightmost) `x-forwarded-for` entry.
- **Custom-HTML template hardening**: Administrator-only; Puppeteer lazily imported; page requests intercepted so templates render fully offline.
- **Appearance settings validation** moved to a Zod enum (no trusting client-provided values).
- **Broken `compose.prod.yaml` removed** (dev-secret fallback risk).
- **Portable structural tests**: `middleware-exists` guards rewritten from Windows `findstr`/`where` to Node `fs` checks.
- **Connection-pool eviction safety**: 32-handle cap, 5-minute idle close, LRU eviction only for handles idle ≥ 10 s.

## Wave 2 — Code Health & Deduplication (Phase C)

- **Single shared document schema**: `src/core/validation/document-schemas.ts` is the one source of money/quantity Zod schemas, wired into all six document input files.
- **Dead code removed**: 12 unused imports in receipt/supplier-payment services, 4 unused `next/link` imports, dead `validateCurrency`, dead template-editor loading state, unused `allowPublic` API-auth option.
- **Shared UI primitives adopted across ~26 files**: `StatusBadge`/`statusLabel` (replaced 13 inline tone maps), `EmptyState` (replaced 16 hand-rolled blocks), `ListToolbar`/`SearchInput`/`ToolbarSelect`.
- **Multi-currency `/100` bug fixed**: line editors and live previews use each currency's configured minor-unit exponent; all form preview calculators share the server's exact money engine, so previews equal posted journal amounts for 3-decimal currencies (KWD) too.

## Wave 3 — Honest UX (Phase D)

- **Real Ctrl/Cmd+K command palette**: 16 module-filtered navigation commands + 5 create actions; keyboard navigation, filtering, Escape/close behavior.
- **Real Help dialog** replacing the disabled placeholder.
- **Honest overview**: fake "Recent Activity" panel and misleading invoice "Created by" block removed; archive actions confirm before destructive changes.

## Wave 4 — Customizability (Phase E)

- **Custom Fields engine** (business migration 13): per-business definitions (text/number/date/select/checkbox; required + show-in-list flags) managed under Settings → Custom Fields, with atomic saves inside entity transactions.
- **Custom Fields on customers & suppliers**: forms, list columns, view pages.
- **Custom Fields on sales invoices**: form section, list columns (visible in the Columns menu), view page card.
- **Custom Fields on PDFs**: per-template settings toggle; values render in both Modern and Classic react-pdf layouts.
- **Persisted column visibility** via a hydration-safe `useColumnVisibility` hook.
- **Configurable overview**: URL-driven date range with presets, per-card show/hide toggles, honest "as of today" captions.

## Wave 5 — Test & Docs wiring (Phase F)

- `tests/custom-fields.test.ts` wired into `bun run test`; `--test-force-exit` prevents hangs after the suite completes.
- Final full QA pass (browser-verified end-to-end flows, mobile 390×844 spot checks).

## Review rounds 1–7 (scheduled QA + feature rounds)

### review-1
- Mobile palette trigger button in the app header; Custom Fields extended to sales invoices; KPI card styling polish (tinted icon badges, tooltips, sticky table headers, tap feedback).

### review-2 / review-3
- Turbopack parse-error fix on the invoice form page.
- Custom Fields rendered on Sales Invoice **PDFs** (template-settings toggle, Modern + Classic layouts) — verified end-to-end through the PDF viewer.
- Custom Fields card styling normalized across invoice/customer/supplier view pages.

### review-4
- **Per-account server-side preferences** end-to-end: system DB migration v3 (`user_preferences`), GET/PUT/DELETE API (`/api/businesses/[businessId]/preferences`), server action, Settings → Preferences page with reset-to-defaults, debounced PUT hook with localStorage fallback.
- **Server-side pagination** on the sales-invoices list: `listInvoicesPaginated` + count helper, LIMIT/OFFSET, URL-driven `?page`, shared `<ListPagination>` component.

### review-5
- Pagination extended to purchase invoices, receipts, and supplier payments; **page-size selector** (25/50/100/200) in `<ListPagination>`.
- **`<ListDateFilter>`** reusable component (calendar inputs, 4 presets, Clear, URL-driven `?from`/`?to`, debounced commit) wired into all four paginated lists.
- Server-side preferences extended to the suppliers list and purchase-invoices table (Columns dropdown, inactive-row dimming, Clear filters).

### review-6
- **Email delivery end-to-end** (business migration 14, `sent_emails` table): service + pluggable driver interface (log driver default, SMTP-ready) + invoice email template (HTML + text) + `sendInvoiceEmailAction` with generated PDF attachment + compose modal on invoice view + Sent Emails list/view pages + nav entry + overview "Recent Emails" widget.

### review-7
- **Server-side pagination on customers + suppliers** (Drizzle `.limit().offset()` + count helpers) — every major list table is now URL-paginated.
- **Responsive command palette**: mobile bottom-sheet dialog + floating action button (safe-area aware, 44 px touch targets); desktop top-centered card.
- **Overview date-range server preference**: server snapshot seeds the URL on fresh navigation; changes PUT to the preferences API (debounced 600 ms) with localStorage as fast-cache mirror.
- Styling polish: Filter-button consistency, double-border removal in customer/supplier tables, normalized in-table empty states.

## Manager.io Architecture Refactor

- **Global Math Engine Refactor**: Updated line-level calculations to support Manager.io-style mechanics (dynamic Discount subtractions as percentage/fixed, and complex tax inclusivity splitting via mountsIncludeTax).
- **Core Form UI Remodel**: Overhauled Sales Invoices, Credit Notes, Purchase Orders, and Purchase Invoices forms to a full-width tabular experience mimicking Manager.io. Added a global Default Tax selector, bottom-left line toggles (showDescription, showLineNumber, showDiscounts), and dynamic amount/tax columns driven by the mountsIncludeTax state.
- **New Modules (Sales Quotes & Orders)**: Cloned and fully spun up Sales Quotes and Sales Orders modules, including DB schemas, tracking preferences in usinessSettings, NumberKind registrations, and full TS integration.
- **Enhanced PDF Generation Engine**: Added support for configuring full-width headerImageUrl and ooterImageUrl banners in Template Settings. Modern and Classic PDF layouts now dynamically render Discount and Tax columns if they are utilized on the specific form. Added Sales Quotes and Sales Orders to the PDF service.
- **Strict Type Safety**: Deep codebase scrub enforcing documentStatus typing (draft | sent | accepted | rejected | cancelled vs issued | closed) and SQL schema exactness across all clones, achieving 0 errors on un run typecheck.

## Applying this archive to a new branch

1. Unzip into your repository worktree on a new branch.
2. Install dependencies: `bun install`.
3. Copy `.env.example` → `.env`, set `BETTER_AUTH_SECRET` (any long random value; required whenever `NODE_ENV` is not `development`), and optionally `ERP_DATA_DIR` (defaults to `./data`).
4. Initialize databases: `bun run db:migrate && bun run db:seed` (or `bun run db:bootstrap` for both).
5. Run the dev server: `bun run dev` → http://localhost:3000.
6. Verify: `bun run typecheck`, `bun run lint`, `bun run test`, `bun run db:check`.

Seeded demo accounts: `admin@demo.local / demo12345` (all modules) and `standard@demo.local / demo12345` (Sales + Projects only).

Runtime data (SQLite databases, attachments) lives under `data/` and is created by the migrate/seed scripts; it is intentionally absent from this archive. The `public/downloads/` folder is a delivery artifact for the hosted preview and can be deleted safely — the login page download link auto-hides when the archive file is not present.

## Modern Chart of Accounts & Dashboard Overhaul (2026-09-30)

### Remove Account Codes — Full Stack Elimination
Following the modern accounting software industry standard (e.g., Xero, FreeAgent), account codes have been fully removed from the system. They were replaced with name-based sorting and display.

- **Database Schema** (`business-schema.ts`): Dropped `code: text("code").notNull()` field and `uniqueIndex("account_code_idx")` from the `accounts` table.
- **DB Migration v22** (`business-migrations.ts`): Safe idempotent migration using `PRAGMA table_info(accounts)` guard before executing `ALTER TABLE accounts DROP COLUMN code`. Runs automatically on next server start for all existing business databases.
- **Account Validation** (`account-input.ts`): Removed `code` field from `accountInputSchema` Zod schema entirely. Accounts are now validated only by name, type, subtype, and isActive.
- **Account Service** (`account-service.ts`): Changed `ORDER BY code` to `ORDER BY name`; removed all code insert/update/UNIQUE-conflict handling.
- **Chart of Accounts UI** (`account-manager.tsx`): Removed "Code" column from the accounts table, removed Code input field from the create/edit dialog.
- **All Form Pages** (20+ files across sales, purchases, banking, settings): Fixed `AccountOption` type definitions from `{ id, code, name }` to `{ id, name }`. Removed all account code JSX interpolation and SQL references.
- **Banking Service** (`bank-account-service.ts`): Removed `ledger_code` from `BankAccountRow` type; removed `ba.account_code` from SELECT queries; fixed `listBankLedgerOptions` return type.
- **Banking Detail Views**: Replaced `account.ledger_code` references with `account.ledger_name`.
- **Document Detail Views** (invoices, orders, quotes, credit notes): Replaced code-prefixed account display with name-only.
- **Tax Codes Manager**: Removed `code: string` from account prop types; removed code prefixes from account display.

### Dashboard Overview Modernized
- Replaced the `ManagerSummary` module-directory grid on the Overview page with the `FinancialSummary` component (Balance Sheet + P&L at-a-glance).
- Overview page now shows: KPI cards -> Financial Summary (Balance Sheet / P&L) -> Recent Invoices -> Recent Emails.
- Removed `getDashboardCounts` import from overview page (no longer needed there).

## 2026-10-26 — Verified release, operational access and current documentation

- Application release `32df273e5eeecec3db15f95bd8ba8d0f1cc1cd93` merged/deployed through the protected PR and native ARM64 image pipeline. Source/browser/image gates, immutable digest promotion, serialized snapshot/migration/recovery and public revision verification are active.
- Deployed shared mutation permissions and restricted financial reads, configured production origins, payroll lifecycle and financial calculation/reconciliation fixes, private runtime secrets, non-root image controls and real Chromium/WAL recovery checks. See [implementation evidence](history/HARDENING_OUTCOME_2026-10-26.md).
- Historical release validation passed 345 unit/integration tests, five isolated browser scenarios and eight deployment recovery scenarios. These were not rerun for the documentation-only follow-up.
- Owner-approved OCI API-only user/read-only policy and local profile ERP_OPERATIONS passed 13 read-only checks with zero failures. Read-only Sentry access verified the project, historical events and existing monitors/workflow. Keys/tokens remain outside Git and production.
- Updated README/current state/product context to Node 22/npm and the small closed rollout. Consolidated the dossier at the repository root; the docs copy is a compatibility link. Updated runbook/skill, evidence status and [next steps](history/NEXT_STEPS.md).
- Repository remains public; tracked real-data backup cleanup and additional hardening/backlog remain owner-deferred. Remaining verification includes settled OCI entitlement and current-release Sentry ingestion/source maps/delivery. No reboot, new monitoring automation or deployment was performed by this documentation follow-up.

## 2026-10-26 — Isolated acceptance testing and repository organization

- Passed 341 synthetic service/regression checks and eleven production-build browser scenarios covering access/action denial, sales/purchase settlement, payroll and keyboard/mobile/PDF behavior. Real Manager import fixtures were excluded from this round.
- Added per-process service isolation, an isolated default browser suite, shared role-session reuse and current workflow selectors. The local CI change runs the expanded browser suite and collects its failure evidence.
- Moved historical records to docs/history, old generated screenshots to ignored test output, and unused ZIP/Bun lock/inactive caches to ignored local archive. Existing business data and real Manager backups remain intact; quarantine does not reclaim disk space.
- Updated [flow verification and cleanup evidence](history/FLOW_VERIFICATION_AND_CLEANUP_2026-10-26.md). Changes remain local and undeployed; optional hardening remains deferred.

## 2026-11-11 — Production Audit, Commercial Grid & Form Standardization, and Documentation Alignment

- **Verified Live Production Release (`797b679e476c90a1b7d60bef387fedc85004a587`)**:
  - Confirmed public health endpoint (`https://erp-portal.rapidtss.com/api/health`), container digest (`sha256:65128f19e2ae8327e92d50ce5f4c27fa09b7eeb1476715be959d28aa1a4240e5`), system schema `6`, and business schema `36` (`36_legal_entity_snapshotting`) across all 6 production business databases, with 14/14 read-only OCI checks passing and active kernel `7.0.0-1013-oracle` (`REBOOT_REQUIRED=no`).
- **Component Deduplication & Standardization**:
  - Consolidated 4 duplicated revision switcher components into shared `DocumentRevisionSwitcher` (`src/components/documents/document-revision-switcher.tsx`).
  - Consolidated customer advance credit and supplier prepayment modals into shared `ApplyAdvanceCreditDialog` (`src/components/documents/apply-advance-credit-dialog.tsx`) with standardized `0.01` currency input step/min precision.
  - Standardized clipboard operations across Admin, System Health, and Template Studio onto `@/lib/clipboard`, and removed dead re-export shims (`src/app/admin/clipboard.ts`, `src/app/super-admin/actions.ts`, `src/app/super-admin/business-table.tsx`) and leftover Sentry/scratch debug files (`src/app/sentry-example-page/page.tsx`, `scripts/test-sentry.ts`, `scripts/test-fonts.ts`, `scratch/check-gl.ts`).
- **Commercial Document Forms, Grid & Permission Fixes**:
  - Fixed TSV spreadsheet paste in `DocumentLineTable` (`defaultPasteTSV` / `resolvePastedTSVRow`) so purchase documents resolve `purchasePriceMinor` and `inventoryAssetAccountId`, SKU-only rows resolve the catalog item name, and pasting custom descriptions/prices into existing rows is not overwritten by `onItemSelect`.
  - Fixed `DocumentGrid` "+ Add line" button so React `MouseEvent` is not passed as initial line state into `onAppend`, and fixed `ApplyAdvanceCreditDialog` state resynchronization after partial credit application / dialog reopen.
  - Wired `getFormDefaults` across all remaining configurable document creation pages (`sales-credit-note`, `debit-note`, `delivery-note`, `goods-receipt`, `stock-adjustment`) and aligned `listPurchaseInvoices` `PAID_MINOR_FRAGMENT` with `purchaseSettlementSql("pi").foreign` so Debit Note settlements are reflected on Purchase Bill list balances and Debit Note pickers.
  - Fixed Reverse Charge footer total display in `PurchaseInvoiceForm` and `SalesQuoteForm` to use `totalMinor` (`billTotalMinor`) instead of `subtotalMinor + taxMinor`.
  - Fixed copy-pasted Credit Note labels in `DebitNoteForm` to use Debit Note / Purchase Bill / Expense / Accounts Payable terminology, and passed `status` and `totals` consistently to `DocumentFormFooter` across all commercial document forms.
  - Added `"active"` status handling to `DocumentWorkflowPermissions` and `permission={"approve"}` to `Activate Order` in `SalesOrderViewActions`; removed duplicate Email buttons in `CreditNoteViewActions` and enabled `pdfAvailable` in `DebitNoteViewActions`.
  - Aligned `terms` max length to `10,000` characters in `purchaseQuoteInputSchema` and `creditNoteInputSchema` to match Form Defaults.

## 2026-11-14 — Financial Analytics, UAE Regulatory Workflows & Maker-Checker Approvals (Schema v7 / v37)

- **Pillar 1 — Report Drill-Downs, Comparative Views & Line-Level Custom Fields**:
  - Added interactive ledger/tax drill-down modals (`src/modules/reports/drilldown-service.ts`, `ReportDrilldownButton`, `/api/businesses/[businessId]/reports/drilldown`) across Profit & Loss, Balance Sheet, Trial Balance, and UAE VAT 201 working papers, plus direct document and statement links on Accounts Receivable / Accounts Payable aging views and `journalSourceHref` linking on VAT Transaction Detail.
  - Added multi-period comparative columns (`prior_period`, `prior_year`, `custom` dates with live client-side toggle and variance amount/percent) to Profit & Loss and Balance Sheet, and persisted custom report configurations in `saved_reports` (`src/modules/reports/saved-report-service.ts`).
  - Extended custom field definitions (`show_on_pdf` column, `*_line` scopes) to render inline inside `DocumentGrid`, persist across document revisions (`src/core/versioning/revision-engine.ts`), and filter printed PDFs/previews via `showOnPdf`.
- **Pillar 2 — UAE WPS `.SIF`, Post-Dated Cheques (PDC) & FTA Audit File (`FAF`)**:
  - Implemented CBUAE/MOHRE Wage Protection System `.SIF` (`EDR` + `SCR`) validation, preview dialog, and export (`src/modules/payroll/services/wps-service.ts`, `/api/businesses/[businessId]/payroll/wps`).
  - Implemented receivable and payable Post-Dated Cheque lifecycle (`held` → `deposited` → `cleared` | `bounced` | `cancelled`) with PDC clearing GL accounts (`1120` / `2020`), configurable PDC numbering sequences, overview maturity widget, and `/banking/pdcs` register (`src/modules/banking/pdc-service.ts`).
  - Implemented 15-digit UAE TRN Luhn mod-10 validation (`src/modules/tax/trn-validation.ts`) with UI status badges and 1-click UAE FTA Audit File (`FAF`) export (`src/modules/tax/faf-service.ts`, `/api/businesses/[businessId]/tax/vat/faf`).
- **Pillar 3 — Maker-Checker Approvals & Bidirectional Notifications**:
  - Added System migration `v7` (`business_memberships.requires_approval`) and Business migration `v37` (`approval_rules`, `approval_requests`, `notifications`, and `pending_approval` document states).
  - Administrators can configure per-user approval requirement (`Can proceed without approval` vs `Requires approval before posting`) in `/settings/users` and per-document spend thresholds / separation rules in `/settings/approvals`.
  - Submitting a document notifies eligible approvers in-app and via email (`NotificationBell`, `src/modules/notifications/notification-service.ts`); approving or rejecting on `/approvals` or the document banner atomically posts/reverts the document, broadcasts live refresh, and notifies the submitter with a direct document link.
  - Standardized batch-post/void/delete error details and mixed-result toasts (`postedCount` vs `pendingApprovalCount`) across Sales & Purchase Invoice tables.
- **Verification**: Passed `typecheck`, `lint`, `check:permissions` (`159` guarded business command functions), `db:check` (system schema `7`, business schema `37`), `409` unit/integration tests across 53 suites, production build, and `15` isolated Playwright Chromium E2E scenarios (`e2e/hardening.spec.ts`, `e2e/acceptance.spec.ts`, `e2e/pillars.spec.ts`).
