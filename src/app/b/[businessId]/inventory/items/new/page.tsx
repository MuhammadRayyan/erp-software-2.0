import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getAssetAccountOptions, getExpenseAccountOptions, getSalesAccountOptions } from "@/modules/accounting/services/account-service";
import { InventoryItemForm } from "@/modules/inventory/inventory-item-form";
import { listInventoryLocations, usesInventoryLocations } from "@/modules/inventory/inventory-location-service";
import { inventoryInMenu } from "@/modules/inventory/stock-use";
import { newInventoryItemInput } from "@/modules/inventory/inventory-item-service";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { listActiveUnitOptions } from "@/modules/units-of-measure/uom-service";

export default async function NewInventoryItemPage({ params }: { params: Promise<{ businessId: string }> }) { const { businessId } = await params; const { user } = await requireModule(businessId, "inventory"); const sales = getSalesAccountOptions(businessId, user.id); const assets = getAssetAccountOptions(businessId, user.id); const expenses = getExpenseAccountOptions(businessId, user.id); const locations = usesInventoryLocations(businessId, user.id) ? listInventoryLocations(businessId, user.id, true).map(({ id, code, name }) => ({ id, code, name })) : []; const units = listActiveUnitOptions(businessId, user.id); return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Inventory items", href: `/b/${businessId}/inventory/items` }, { label: "New item" }]} /><PageHeader title="New inventory item" /><InventoryItemForm businessId={businessId} eInvoicing={eInvoicingOn(businessId, user.id)} salesAccounts={sales} assetAccounts={assets} expenseAccounts={expenses} units={units} openingLocations={locations} offersStock={inventoryInMenu(businessId, user.id)} initial={{ ...newInventoryItemInput(businessId, user.id), trackStock: false, openingLocationId: locations[0]?.id ?? "" }} /></div>; }
