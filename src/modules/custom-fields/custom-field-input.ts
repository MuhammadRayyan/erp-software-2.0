import { z } from "zod";

const customFieldEntityTypes = [
  "customer",
  "supplier",
  "sales_invoice",
  "sales_quote",
  "sales_order",
  "sales_credit_note",
  "purchase_quote",
  "purchase_order",
  "purchase_invoice",
  "debit_note",
  "sales_invoice_line",
  "sales_quote_line",
  "sales_order_line",
  "sales_credit_note_line",
  "purchase_quote_line",
  "purchase_order_line",
  "purchase_invoice_line",
  "debit_note_line",
  "sales_proforma",
  "purchase_proforma",
  "sales_proforma_line",
  "purchase_proforma_line",
  "delivery_note",
  "goods_receipt",
  "delivery_note_line",
  "goods_receipt_line",
  "receipt",
  "supplier_payment",
  "employee",
] as const;

export const customFieldEntityLabels: Record<CustomFieldEntityType, string> = {
  customer: "Customers",
  supplier: "Suppliers",
  sales_invoice: "Sales invoices",
  sales_quote: "Sales quotes",
  sales_order: "Sales orders",
  sales_credit_note: "Credit notes",
  purchase_quote: "Purchase quotes",
  purchase_order: "Purchase orders",
  purchase_invoice: "Purchase invoices",
  debit_note: "Debit notes",
  sales_invoice_line: "Sales invoice lines",
  sales_quote_line: "Sales quote lines",
  sales_order_line: "Sales order lines",
  sales_credit_note_line: "Credit note lines",
  purchase_quote_line: "Purchase quote lines",
  purchase_order_line: "Purchase order lines",
  purchase_invoice_line: "Purchase invoice lines",
  debit_note_line: "Debit note lines",
  sales_proforma: "Pro forma invoices",
  purchase_proforma: "Supplier pro formas",
  sales_proforma_line: "Pro forma invoice lines",
  purchase_proforma_line: "Supplier pro forma lines",
  delivery_note: "Delivery notes",
  goods_receipt: "Goods receipts",
  delivery_note_line: "Delivery note lines",
  goods_receipt_line: "Goods receipt lines",
  receipt: "Receipts",
  supplier_payment: "Payments",
  employee: "Employees",
};

const customFieldFieldTypes = ["text", "number", "date", "select", "checkbox"] as const;

export type CustomFieldEntityType = (typeof customFieldEntityTypes)[number];
export type CustomFieldFieldType = (typeof customFieldFieldTypes)[number];

const selectOptionSchema = z
  .string()
  .trim()
  .min(1, "Options cannot be empty")
  .max(60, "Each option must be 60 characters or fewer");

export const customFieldDefinitionSchema = z
  .object({
    entityType: z.enum(customFieldEntityTypes),
    name: z.string().trim().min(1, "Enter a field name").max(60),
    fieldType: z.enum(customFieldFieldTypes),
    selectOptions: z.array(selectOptionSchema).max(20, "A select field can have at most 20 options").default([]),
    position: z.number().int().min(0).optional().default(0),
    isRequired: z.boolean().optional().default(false),
    showInList: z.boolean().optional().default(false),
    showOnPdf: z.boolean().optional().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.fieldType === "select") {
      if (data.selectOptions.length === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["selectOptions"],
          message: "Add at least one option for a select field",
        });
      }
      const seen = new Set<string>();
      for (const option of data.selectOptions) {
        if (seen.has(option)) {
          ctx.addIssue({
            code: "custom",
            path: ["selectOptions"],
            message: `Duplicate option "${option}"`,
          });
        }
        seen.add(option);
      }
    } else if (data.selectOptions.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["selectOptions"],
        message: "Options are only allowed for select fields",
      });
    }
  });

export type CustomFieldDefinitionData = z.output<typeof customFieldDefinitionSchema>;
