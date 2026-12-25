import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { ArrowLeft } from "lucide-react";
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
  searchParams: Promise<{ type?: string; direction?: string; customerId?: string; supplierId?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "banking");

  const options = loadChequeFormOptions(businessId, user.id);

  const direction = query.direction === "payable" || (query.supplierId && !query.customerId) ? "payable" : "receivable";
  const chequeType = (chequeTypes as readonly string[]).includes(query.type ?? "") ? (query.type as ChequeType) : "post_dated";

  return (
    <div className="page-container">
      <Link href={`/b/${businessId}/banking/pdcs`} className="mb-5 inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" /> Cheques
      </Link>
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
