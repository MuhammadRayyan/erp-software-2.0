import { DetourLink } from "@/components/detour-link";
import { formatDate, formatMoney } from "@/core/format";
import type { Detour } from "@/lib/way-back";
import type { HeldCheque } from "./invoice-cheques";

const WORDS = { receivable: { held: "held", deposited: "deposited" }, payable: { held: "issued", deposited: "issued" } };

/** The cheques that will settle an invoice when they clear, one line each: "Cheque 778120 held · 20 Jan 2027 · AED 2,415.00". */
export function HeldCheques({ cheques, direction, back, className }: { cheques: readonly HeldCheque[] | undefined; direction: "receivable" | "payable"; back?: Detour; className?: string }) {
  return cheques?.map((cheque) => {
    const name = `Cheque ${cheque.chequeNumber}`;
    return (
      <p key={cheque.id} className={className}>
        {cheque.href ? <DetourLink href={cheque.href} back={back} className="font-medium text-primary hover:underline">{name}</DetourLink> : name}
        {" "}{WORDS[direction][cheque.status]} · {formatDate(cheque.date)} · {formatMoney(cheque.amountMinor, cheque.currencyCode)}
      </p>
    );
  });
}
