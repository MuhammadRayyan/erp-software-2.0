import { ASK_APPROVER_TO_POST } from "@/modules/approvals/approval-constants";

/** Stands where Post would be, for someone who can only save a draft (`assertMayPostAlone`). */
export const AskApprover = () => <p className="self-center text-[13px] text-muted-foreground">{ASK_APPROVER_TO_POST}</p>;
