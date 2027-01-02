import { StatusBadge } from "@/components/status-badge";
import type { DocumentStatus, PaymentStatus } from "./invoice-service";

export const DocumentStatusBadge = ({ status }: { status: DocumentStatus }) => <StatusBadge status={status} />;

export const PaymentStatusBadge = ({ status }: { status: PaymentStatus }) => <StatusBadge status={status} />;
