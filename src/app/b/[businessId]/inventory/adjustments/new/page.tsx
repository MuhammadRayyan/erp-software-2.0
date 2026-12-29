import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listInventoryItemOptions } from "@/modules/inventory/inventory-item-service";
import { getDefaultInventoryLocation, listInventoryLocations, usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { StockAdjustmentForm } from "@/modules/inventory/stock-adjustment-form";
import { listProjectOptions } from "@/modules/projects/project-service";
import { getExpenseAccountOptions } from "@/modules/accounting/services/account-service";
import { getAccountingSettings } from "@/modules/accounting/services/accounting-settings-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { getBusinessTodayIso } from "@/core/format";
import { REASON_OPTIONS } from "@/modules/inventory/stock-adjustment-reasons";

/** `quantity`, `reason`, `notes` and `projectId`: goods a debit note sent back, to take out of stock (`goodsStillInStock`). */
type Query = { itemId?: string; locationId?: string; quantity?: string; reason?: string; notes?: string; projectId?: string };

export default async function NewStockAdjustmentPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<Query> }) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "inventory");
  const formDefaults = getFormDefaults(businessId, user.id, "stock-adjustment");
  const items = listInventoryItemOptions(businessId, user.id);
  const locations = listInventoryLocations(businessId, user.id, true);
  const defaultLocation = getDefaultInventoryLocation(businessId, user.id);
  const projects = listProjectOptions(businessId, user.id);
  const known = (rows: readonly { id: string }[], id: string | undefined) => (rows.some((row) => row.id === id) ? id! : "");
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Stock adjustments", href: `/b/${businessId}/inventory/adjustments` }, { label: "New stock adjustment" }]} />
      <PageHeader title="New stock adjustment" />
      <StockAdjustmentForm
        businessId={businessId}
        items={items}
        locations={locations.map((l) => ({ id: l.id, code: l.code, name: l.name }))}
        usesLocations={usesInventoryLocations(businessId, user.id)}
        accounts={getExpenseAccountOptions(businessId, user.id).map(({ id, name }) => ({ id, name }))}
        defaultAccountId={getAccountingSettings(businessId, user.id).inventoryAdjustmentAccountId}
        projects={projects}
        initial={{
          date: getBusinessTodayIso(),
          locationId: known(locations, query.locationId) || defaultLocation?.id || "",
          itemId: known(items, query.itemId),
          quantityChange: /^-?\d{1,8}(\.\d{1,4})?$/.test(query.quantity ?? "") ? query.quantity! : "1",
          unitCost: "",
          reason: REASON_OPTIONS.find((option) => option.value === query.reason)?.value ?? "Stock count correction",
          projectId: known(projects, query.projectId),
          notes: [query.notes?.slice(0, 100), formDefaults.defaultNotes].filter(Boolean).join("\n"),
        }}
      />
    </div>
  );
}
