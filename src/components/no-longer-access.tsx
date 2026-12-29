import { Lock } from "lucide-react";
import { MessagePage } from "@/components/message-page";
import { NO_LONGER_ACCESS } from "@/lib/action-result";

/** Instead of a business somebody was suspended from. Whoever never had access isn't told that it exists. */
export const NoLongerAccess = () => <MessagePage icon={Lock} title="You can't open this business" href="/businesses" linkLabel="Go to my businesses">{NO_LONGER_ACCESS}</MessagePage>;
