import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { InventoryLocationForm } from "@/modules/inventory/inventory-location-form";
import { Breadcrumbs } from "@/components/breadcrumbs";
export default async function NewLocationPage({ params }: { params: Promise<{ businessId: string }> }) { const { businessId } = await params; await requireModule(businessId, "inventory"); return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Inventory locations", href: `/b/${businessId}/inventory/locations` }, { label: "New location" }]} /><PageHeader title="New inventory location" description="Create a physical stock location." /><InventoryLocationForm businessId={businessId} initial={{ code: "", name: "", address: "", isDefault: false, isActive: true }} /></div>; }
