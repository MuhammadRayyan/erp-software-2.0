import { recordVersion } from "@/modules/shared/record-version";
import { PageHeader } from "@/components/page-header";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { InventoryLocationForm } from "@/modules/inventory/inventory-location-form";
import { getInventoryLocation } from "@/modules/inventory/inventory-location-service";
import { Breadcrumbs } from "@/components/breadcrumbs";
export default async function EditLocationPage({ params }: { params: Promise<{ businessId: string; locationId: string }> }) { const { businessId, locationId } = await params; const { user } = await requireModule(businessId, "inventory"); const record = getInventoryLocation(businessId, user.id, locationId); if (!record) notFound(); const location = record.location; return <div className="page-container"><Breadcrumbs businessId={businessId} items={[{ label: "Inventory locations", href: `/b/${businessId}/inventory/locations` }, { label: String(location.name), href: `/b/${businessId}/inventory/locations/${locationId}` }, { label: "Edit" }]} /><PageHeader title="Edit inventory location" /><InventoryLocationForm businessId={businessId} locationId={locationId} initial={{ version: recordVersion(businessId, user.id, "inventory_locations", locationId), code: String(location.code), name: String(location.name), address: String(location.address ?? ""), isDefault: Boolean(location.is_default), isActive: Boolean(location.is_active) }} /></div>; }
