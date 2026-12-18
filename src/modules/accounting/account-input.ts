import { z } from "zod";
import { accountSections, accountTypes } from "./account-types";

/** An account as the chart form saves it: its type and subtype follow from the group (v82). */
export const accountInputSchema = z.object({
  name: z.string().trim().min(2, "Enter an account name").max(100),
  groupId: z.string().trim().min(1, "Choose a group"),
  isActive: z.boolean().default(true),
});

export type AccountInput = z.input<typeof accountInputSchema>;

const groupName = z.string().trim().min(1, "Enter a group name").max(60);

export const accountGroupInputSchema = z.object({
  name: groupName,
  section: z.enum(accountSections),
});

export type AccountGroupInput = z.input<typeof accountGroupInputSchema>;

export const accountGroupRenameSchema = z.object({ name: groupName });

export const accountTypeLabels: Record<(typeof accountTypes)[number], string> = {
  asset: "Assets",
  liability: "Liabilities",
  equity: "Equity",
  income: "Income",
  expense: "Expenses",
};
