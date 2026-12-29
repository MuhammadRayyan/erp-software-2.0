"use client";

import { useParams } from "next/navigation";
import { SearchX } from "lucide-react";
import { MessagePage } from "@/components/message-page";

/** Shown inside the business shell when a record or page under /b/[businessId] doesn't exist. */
export default function BusinessNotFound() {
  const { businessId } = useParams<{ businessId: string }>();
  return (
    <MessagePage icon={SearchX} title="We couldn't find that" href={`/b/${businessId}/overview`} linkLabel="Go to overview">
      It may have been deleted, or the link may be wrong. Nothing was changed.
    </MessagePage>
  );
}
