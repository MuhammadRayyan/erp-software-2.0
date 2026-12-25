import { ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { getPdcMaturitySummary, listPdcs } from "@/modules/banking/pdc-service";
import { RegisterChequeMenu } from "@/modules/banking/register-cheque-menu";
import { PdcsClient } from "./pdcs-client";

export const metadata = {
  title: "Cheques",
};

export default async function PdcsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "banking");

  const pdcs = listPdcs(businessId, user.id);

  const registerCheque = <RegisterChequeMenu businessId={businessId} />;

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Cheques">{registerCheque}</PageHeader>
      {pdcs.length ? (
        <PdcsClient
          businessId={businessId}
          currency={access.business.currency}
          initialPdcs={pdcs}
          summary={getPdcMaturitySummary(businessId, user.id, 30)}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["banking-pdcs"]}
        />
      ) : (
        <EmptyState
          icon={<ReceiptText className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No cheques yet"
          action={registerCheque}
        />
      )}
    </div>
  );
}
