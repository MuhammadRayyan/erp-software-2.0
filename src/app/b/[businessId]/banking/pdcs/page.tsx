import { requireModule } from "@/core/permissions/require-module";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { getPdcMaturitySummary, listPdcs } from "@/modules/banking/pdc-service";
import { PdcsClient } from "./pdcs-client";

export const metadata = {
  title: "Cheques",
};

export default async function PdcsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "banking");

  const pdcs = listPdcs(businessId, user.id);
  const summary = getPdcMaturitySummary(businessId, user.id, 30);
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <PdcsClient
      businessId={businessId}
      currency={access.business.currency}
      initialPdcs={pdcs}
      summary={summary}
      serverSnapshot={columnSnapshots["banking-pdcs"]}
    />
  );
}
