import { getBusinessTodayIso } from "@/core/format";
import { listInventoryLocations, usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { inventoryInMenu } from "@/modules/inventory/stock-use";
import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { getAssetAccountOptions, getExpenseAccountOptions, getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { InventoryItemForm } from "@/modules/inventory/inventory-item-form";
import { getInventoryItem, inventoryItemToInput } from "@/modules/inventory/inventory-item-service";
import { formatQuantityMicros } from "@/modules/inventory/inventory-format";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listActiveUnitOptions } from "@/modules/units-of-measure/uom-service";

export default async function EditInventoryItemPage({ params }: { params: Promise<{ businessId: string; itemId: string }> }) { const { businessId, itemId } = await params; const { user } = await requireModule(businessId, "inventory"); const record = getInventoryItem(businessId, user.id, itemId); if (!record) notFound(); const locations = !record.item.track_stock && usesInventoryLocations(businessId, user.id) ? listInventoryLocations(businessId, user.id, true).map(({ id, code, name }) => ({ id, code, name })) : []; return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Inventory items", href: `/b/${businessId}/inventory/items` }, { label: String(record.item.name), href: `/b/${businessId}/inventory/items/${itemId}` }, { label: "Edit" }]} /><PageHeader title="Edit inventory item" /><InventoryItemForm businessId={businessId} eInvoicing={eInvoicingOn(businessId, user.id)} itemId={itemId} stock={record.movements.length ? { quantity: formatQuantityMicros(record.quantityMicros), unit: String(record.item.unit_name) } : undefined} salesAccounts={getSalesAccountOptions(businessId, user.id)} assetAccounts={getAssetAccountOptions(businessId, user.id)} expenseAccounts={getExpenseAccountOptions(businessId, user.id)} openingLocations={locations} offersStock={Boolean(record.item.track_stock) || inventoryInMenu(businessId, user.id)} units={listActiveUnitOptions(businessId, user.id)} initial={{ ...inventoryItemToInput(record.item), openingQuantity: "", openingUnitCost: "", openingDate: getBusinessTodayIso(), openingLocationId: locations[0]?.id ?? "", version: recordVersion(businessId, user.id, "inventory_items", itemId) }} /></div>; }
