"use client";

import { useRouter } from "next/navigation";
import { EditableTitle } from "@/components/editable-title";
import { useActionPermission } from "@/components/permissions-provider";
import { renameDocumentTemplateAction } from "../actions";
import { saveAnswer } from "@/lib/action-result";

/** The template edit page's title, renamed in place with the pencil next to it. */
export function TemplateTitle({ businessId, templateId, name }: { businessId: string; templateId: string; name: string }) {
  const router = useRouter();
  const canRename = useActionPermission("view");
  return (
    <EditableTitle
      value={name}
      label="Template name"
      canEdit={canRename}
      maxLength={60}
      emptyMessage="Enter a name for the template."
      successMessage="Template renamed"
      onSave={async (next) => {
        const result = await saveAnswer(renameDocumentTemplateAction(businessId, templateId, next));
        if (!result.error) router.refresh();
        return result;
      }}
    />
  );
}
