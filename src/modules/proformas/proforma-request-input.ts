import { z } from "zod";

/** What a pro forma asks for (form fields shared by both sides). */
export const proformaRequestShape = {
  requestMode: z.enum(["full", "percentage", "amount"]).optional().default("full"),
  requestValue: z.string().trim().max(40).optional().default(""),
  requestIncludesVat: z.boolean().optional().default(false),
  showFullValue: z.boolean().optional().default(true),
};

/** A percentage or an amount needs a number (the server checks it against the total). */
export function refineProformaRequest(data: { requestMode: string; requestValue: string }, ctx: z.RefinementCtx) {
  if (data.requestMode === "full") return;
  const text = data.requestValue.replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(text) || !(Number(text) > 0)) {
    ctx.addIssue({ code: "custom", path: ["requestValue"], message: data.requestMode === "percentage" ? "Enter a percentage" : "Enter an amount" });
  } else if (data.requestMode === "percentage" && Number(text) > 100) {
    ctx.addIssue({ code: "custom", path: ["requestValue"], message: "Enter a percentage up to 100" });
  }
}
