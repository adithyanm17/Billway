# BillWay

Single-user billing and stock software: Electron with the built-in SQLite database. No server.

## Run

Double-click `Start BillWay.bat`, or run `npm start`.

## Installer

`dist\BillWay-Setup-1.15.0.exe` installs the app with desktop and Start menu shortcuts. It is not code-signed,
so Windows may show a warning: choose **More info → Run anyway**. Installing a newer version or uninstalling keeps your data.
Rebuild after code changes with `npm run dist` (raise `version` in `package.json` first).

## Updates and releases

The installed app (1.11.0 or later) looks for a new release on GitHub when it starts, and from **Settings → Check for
updates**. It downloads it, asks before installing and copies the database to `billing-before-update.db` first.

To release a version:

    npm version 1.11.1 --no-git-tag-version
    git commit -am "Release 1.11.1"
    git tag v1.11.1
    git push origin main v1.11.1

GitHub Actions tests, builds and creates a **draft** release. Open it under Releases, check it and choose
**Publish release**: only then do installed apps see it.

## First-time setup

1. **Settings**: company details, logo, seal, signature, document number formats and terms.
2. **Parts, Customers, Suppliers**: enter the GST state code for your company and each party. It decides CGST+SGST or IGST.
3. **Stock → Opening stock / correction**: enter what you already have.

## Bank details, seal and signature

- **Settings → Bank account details** prints on quotations, invoices and proforma invoices.
- In **Print / PDF** of a quotation, purchase order, invoice, proforma or delivery challan, tick **Seal** and
  **Signature** as needed. The choice is kept with that document; otherwise the ticks in Settings apply.

## Themes

**Settings → Appearance**: Light, Dark, Glass, Modern (skeuomorphic) or Red, black and white. Printouts are not affected.

## Purchase orders, receipts and status

- On a goods receipt, choose the supplier and tick the pending POs (or type a PO number); their pending items load.
  Receiving more than ordered is allowed after a warning. A receipt without a PO is a normal entry.
- Orders and POs are **Pending** until everything is invoiced or received, then **Completed**. They can also be marked
  completed by hand, reopened or cancelled. One that already has a receipt or invoice cannot be cancelled: mark it completed.
- Reports: Sales Order Status, Purchase Order Status (Pending, Completed, Cancelled) and Excess Material.
- Printed documents carry a Code 128 barcode of the document number.

## Enquiries, order acknowledgement and advances on orders

- **Sales → Enquiries** records what a customer or prospect asks for, with no prices. **Create Quotation** turns it into
  a quotation (customer reference, items and sale rates carried over). Status: Open, Quoted, Closed or Cancelled.
- A sales order has **Order Acknowledgement** (Print / PDF). It lists the advances received and the balance pending.
- From the Sales Orders list, or the order itself: **Advance** records money received (it also shows under
  Accounts > Advances), **Invoice** raises the invoice, **Acknowledgement** prints it.

## Delivery challans, customer receipts and scrap

- A delivery challan (to a customer or supplier) takes goods out of stock. An invoice made from a challan does not
  take them again. Returnable challans are not tracked.
- Goods Receipts also takes material from a customer. It adds stock and posts nothing to the accounts.
- Stock > Scrap moves quantity out with a reason; an entry can be returned to stock. See the Scrap Register report.
- Quotations have a **Convert to Order** button. The menu has a search box, and your company logo heads it.
- The first start after an update upgrades the database and keeps the old one as `billing.db.before-upgrade`.

## Advances (Accounts > Advances)

- Receive an advance from a customer or pay one to a supplier, optionally against a sales order or PO.
  It posts to the party's ledger at once: Dr Cash/Bank, Cr Customer (or Dr Supplier, Cr Cash/Bank), with TDS.
- **Adjust** it against an invoice or goods receipt. No money moves, so nothing new is posted; the bill's balance drops.
- After a credit or debit note leaves a bill over-settled, undo the adjustment to free the advance, or record a refund.
- Unused advances can be refunded. Balance Sheet shows them as Advances from Customers / to Suppliers.
- No GST entry is made on an advance. If you supply services, GST on advances must be handled by journal.

## Returnable challans, attachments, proforma and dashboard

- A returnable challan (job work) is not invoiced. Record what comes back; goods still out keep their stock value.
- Invoices can pick several pending orders or challans. An order is Completed once fully invoiced.
- Parts, sales orders and POs hold up to 5 files (pictures, PDF, Word, Excel).
- A proforma invoice affects neither stock nor accounts.
- The dashboard shows what is owed (as of today), what needs attention, and sales and purchases for a chosen period.

## Purchase history and material transactions

- **Purchase > Purchase History** (or **Purchases** on a Stock row): receipts of one part in a date range, value and
  quantity per month, split by supplier, average and last rate, Excel.
- **Stock > Material Transactions**: every movement in a date range with running balance, filtered by part and type,
  Excel. Edited or cancelled documents show their reversal lines.

## Payments

**To receive from customers** and **To pay suppliers** list only bills with a balance, showing debit and credit notes,
money already received or paid, and advances adjusted. A settled bill leaves the list and stays under **Payment history**.

## Taxes, extra charges, quotation layout and notifications

- **Settings > Taxes**: the taxes offered on documents. A GST tax splits into CGST/SGST or IGST; a separate tax is
  added on a line beside GST. A tax **on total, before GST** is added to the
  whole amount first and GST is charged on the new amount (9,000 + 10% = 9,900, then 10% GST = 10,890). **Tax for all items** sets every line at once.
- **Extra charges** on any priced document, with or without GST.
- Quotations: item photos under the description (size in mm, or off, in Settings), **+ Qty** for further quantities and prices of
  one item, and free tables up to 10 rows by 5 columns.
- **Settings > Extra logos on printouts**: more logos at the top left or right.
- **Notifications** (bell in the menu): orders, purchase orders and payments due or late.
- Closing the window asks for confirmation.

## Deleting and formatting

- **Delete** on any list or document removes it for good, with its stock and account entries. A document with a later
  document, payment or adjustment on it must have that removed first. Numbers are not reused.
- **Settings > Format data** erases all records after you type ERASE, keeping a copy as `billing-before-erase.db`.

## Service purchase orders, printing layout and reports

- **Purchase Orders > New Service PO**: no item numbers; numbered SPO. Its bill in Goods Receipts moves no stock.
- **Print preview**: choose Portrait or Landscape; remembered for each kind of document.
- **Reports**: Tax Report, Tax Details by Document, TDS Report, Received from Customers, Paid to Suppliers.
- The company logo replaces the BillWay logo on the menu, start screen, login screen and taskbar.

## Typing customers and items

- Customer box: pick a saved customer or type a new name. Quotations keep the name only; an order, invoice or challan also saves it to Customers.
- Quotations, enquiries and proformas accept item numbers that are not in the Items list (no stock is moved for them).
- Quotation, sales order, invoice, PO and goods receipt numbers are given automatically. To change where a series starts, use Settings.
- Number boxes take digits and a decimal point only.

## Password

**Settings → Login and password** sets a username, password and hint question. The app then asks for them at start, and
**Lock** in the menu locks it again. If the password is forgotten, choose **Forgot password?** and either answer the hint
question or confirm with Windows (PIN, fingerprint or password; needs Windows Hello). The lock protects the app screens;
it does not encrypt the database file, so keep your Windows account protected.

## Flow

- Sales: Quotation → Sales Order → Invoice (stock is deducted here) → Payment
- Purchase: Purchase Order → Goods Receipt (stock is added here) → Payment
- Credit and debit notes are raised from the invoice or goods receipt.
- One stock location. An invoice is refused if there is not enough stock.
- Saved documents are cancelled, not deleted. One that is used by a later document or a payment cannot be changed until that is cancelled.

## Reports and Excel

**Reports → Financial Reports**: Profit and Loss, Balance Sheet, Trial Balance, Cash and Bank Book, Day Book, Sales and
Purchase Registers, GST and HSN summaries, sales by customer and item, receivables and payables ageing, receipts and
payments, and stock summary. Each can be printed, saved as PDF or downloaded to Excel. Lists, ledger statements, stock
history and single documents also have an **Excel** button.

## Data

The database is `billing.db` in `%APPDATA%\BillWay` (the exact path is shown in Settings).

- **Settings → Export backup** writes one zip file with everything, including seal, signature and part images.
- **Settings → Import backup** replaces the current data with a backup; the old data is kept as `billing-before-restore.db`.
  A backup keeps the password it was made with.

On an empty database BillWay first asks whether you have a backup, then for company details and an optional password.

## Tests

    npm test          # stock, accounts, numbering, printing
    npm run test:e2e  # drives the real app with a temporary database
