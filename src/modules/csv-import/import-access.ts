import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import type { ImportType } from "./import-definitions";

/** An import needs what adding one of its records by hand needs. */
export function assertImportPermission(businessId: string, userId: string, type: ImportType) {
  if (type === "customers") return assertMutationPermission(businessId, userId, "sales", "create");
  if (type === "suppliers") return assertMutationPermission(businessId, userId, "purchases", "create");
  if (type === "inventory_items") return assertMutationPermission(businessId, userId, "inventory", "create");
  if (type === "employees") return assertMutationPermission(businessId, userId, "payroll", "create");
  assertMutationPermission(businessId, userId, "settings", "edit");
  assertMutationPermission(businessId, userId, "accounting", "post");
}
