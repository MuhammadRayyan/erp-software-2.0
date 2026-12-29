import { withMade } from "@/lib/way-back";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { ChequeForm } from "@/modules/banking/cheque-form";
import { loadChequeFormOptions } from "@/modules/banking/cheque-form-options";
import { chequeTypes, type ChequeType } from "@/modules/banking/pdc-input";

export const metadata = { title: "Register cheque" };

export default async function NewChequePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ made?: string; type?: string; direction?: string; customerId?: string; supplierId?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user } = await requireModule(businessId, "banking");

  const options = loadChequeFormOptions(businessId, user.id);

  const direction = query.direction === "payable" || (query.supplierId && !query.customerId) ? "payable" : "receivable";
  const chequeType = (chequeTypes as readonly string[]).includes(query.type ?? "") ? (query.type as ChequeType) : "post_dated";

  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Cheques", href: `/b/${businessId}/banking/pdcs` }, { label: direction === "payable" ? "Issue cheque" : "Receive cheque" }]} />
      <PageHeader title={direction === "payable" ? "Issue cheque" : "Receive cheque"} />
      <ChequeForm
        businessId={businessId}
        {...options}
        initial={{
          chequeType,
          direction,
          partyId: (direction === "receivable" ? query.customerId : query.supplierId) ?? "",
        }}
      />
    </div>
  );
}
