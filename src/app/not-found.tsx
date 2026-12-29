import { SearchX } from "lucide-react";
import { MessagePage } from "@/components/message-page";

export default function NotFound() {
  return (
    <main>
      <MessagePage icon={SearchX} title="We couldn't find that" href="/businesses" linkLabel="Go to my businesses">
        It may have been deleted, or the link may be wrong. Nothing was changed.
      </MessagePage>
    </main>
  );
}
