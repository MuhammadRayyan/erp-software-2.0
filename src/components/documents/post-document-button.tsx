"use client";

import { saveAnswer } from "@/lib/action-result";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/toast";

/** "Post …" on a draft document's page: posts it, then refreshes the page. */
export function PostDocumentButton({ label, success, action, editHref }: {
  label: string;
  /** Left out when the action says itself what happened. */
  success?: string;
  action: () => Promise<{ error?: string }>;
  /** Its form, offered with a refusal: what is missing is filled in there. */
  editHref?: string;
}) {
  const router = useRouter();
  const [posting, setPosting] = useState(false);
  return (
    <Button
      permission="post"
      loading={posting}
      className="gap-1.5"
      onClick={async () => {
        setPosting(true);
        const result = await saveAnswer(action());
        setPosting(false);
        if (result.error) {
          toast.error(result.error, editHref ? { action: { label: "Edit", onClick: () => router.push(editHref) } } : undefined);
          return;
        }
        if (!success) return;
        toast.success(success);
        router.refresh();
      }}
    >
      <CheckCircle2 className="size-4" /> {label}
    </Button>
  );
}
