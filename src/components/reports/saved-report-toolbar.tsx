"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bookmark, BookmarkCheck, Plus, Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { deleteCustomReportViewAction, saveCustomReportViewAction } from "@/modules/reports/actions";
import type {
  SavedReportRecord,
  SavedReportType,
} from "@/modules/reports/saved-report-service";
import { saveAnswer } from "@/lib/action-result";

export function SavedReportToolbar({
  businessId,
  reportType,
  currentConfig,
  savedViews,
  activeViewId,
  basePath,
}: {
  businessId: string;
  reportType: SavedReportType;
  currentConfig: Record<string, unknown>;
  savedViews: SavedReportRecord[];
  activeViewId?: string;
  basePath: string;
}) {
  const router = useRouter();
  const [saveOpen, setSaveOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isShared, setIsShared] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const activeView = savedViews.find((v) => v.id === activeViewId);

  function navigateToView(view: SavedReportRecord) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(view.config)) {
      if (v !== undefined && v !== null && v !== "") {
        qs.set(k, String(v));
      }
    }
    qs.set("viewId", view.id);
    router.push(`${basePath}?${qs.toString()}`);
  }

  function loadView(viewId: string) {
    if (!viewId) {
      router.push(basePath);
      return;
    }
    const target = savedViews.find((v) => v.id === viewId);
    if (!target) return;
    navigateToView(target);
  }

  async function handleSave() {
    if (!name.trim()) {
      toast.error("Enter a name for this view.");
      return;
    }
    setSaving(true);
    const res = await saveAnswer(saveCustomReportViewAction(businessId, {
      name: name.trim(),
      reportType,
      description: description.trim(),
      config: currentConfig,
      isShared,
    }));
    setSaving(false);
    if (res.error || !res.data) {
      toast.error(res.error || "The view could not be saved.");
      return;
    }
    toast.success(`View "${res.data.name}" saved`);
    setSaveOpen(false);
    setName("");
    setDescription("");
    navigateToView(res.data);
  }

  async function handleDeleteActive() {
    if (!activeView) return;
    setDeleting(true);
    const res = await saveAnswer(deleteCustomReportViewAction(businessId, activeView.id));
    setDeleting(false);
    if (res.error) {
      toast.error(res.error);
      return;
    }
    toast.success(`View "${activeView.name}" deleted`);
    router.push(basePath);
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {savedViews.length > 0 && (
        <div className="flex items-center gap-1.5">
          <BookmarkCheck className="size-4 text-muted-foreground" />
          <div className="w-48">
            <Select
              ariaLabel="Load saved report view"
              value={activeViewId ?? ""}
              onValueChange={loadView}
              options={[
                { value: "", label: `Saved views (${savedViews.length})` },
                ...savedViews.map((view) => ({ value: view.id, label: view.name })),
              ]}
              className="h-9 text-xs"
            />
          </div>
        </div>
      )}

      {activeView && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={deleting}
          onClick={handleDeleteActive}
          title="Delete this saved view"
          className="text-danger hover:text-danger hover:bg-danger/10"
        >
          <Trash2 className="size-3.5" />
        </Button>
      )}

      <Button press type="button" variant="secondary" size="sm" onClick={() => setSaveOpen(true)}>
        <Bookmark className="size-3.5" /> Save view
      </Button>

      <DialogRoot open={saveOpen} onOpenChange={setSaveOpen}>
        <DialogContent className="max-w-md" aria-describedby={undefined}>
          <DialogTitle>Save view</DialogTitle>
          <div className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="saved-report-name" required>View name</Label>
              <Input
                id="saved-report-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="saved-report-desc">Description</Label>
              <Input
                id="saved-report-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <CheckboxField checked={isShared} onCheckedChange={(checked) => setIsShared(checked === true)} label="Share with other users" />
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button press type="button" variant="ghost" onClick={() => setSaveOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSave} loading={saving}>
              <Plus className="size-3.5" /> Save view
            </Button>
          </div>
        </DialogContent>
      </DialogRoot>
    </div>
  );
}
