"use client";

import { ListRowActions } from "@/components/list-row-actions";

export function InventoryLocationRowActions({
  businessId,
  locationId,
  locationName,
}: {
  businessId: string;
  locationId: string;
  locationName: string;
}) {
  return <ListRowActions placement="start" name={locationName} editHref={`/b/${businessId}/inventory/locations/${locationId}/edit`} />;
}
