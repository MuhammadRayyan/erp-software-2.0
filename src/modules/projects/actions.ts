"use server";

import { openSaved } from "@/lib/open-saved";
import { CHANGES_SAVED, recordNotice } from "@/lib/saved-notice";
import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { deleteProjectAttachment, uploadProjectAttachment } from "./project-attachment-service";
import { projectCustomerInputSchema, projectInputSchema, projectNoteInputSchema } from "./project-input";
import { createProjectNote, deleteProjectNote } from "./project-note-service";
import { addProjectCustomer, createProject, deleteProject, removeProjectCustomer, setProjectCompleted, updateProject } from "./project-service";

export type ProjectActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

export async function createProjectAction(businessId: string, input: unknown): Promise<ProjectActionResult> {
  let projectId: string;
  try {
    const { user } = await requirePermission(businessId, "projects", "create");
    const parsed = projectInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the project fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    projectId = createProject(businessId, user.id, parsed.data);
  } catch (error) { return { error: actionErrorMessage(error, "The project could not be created. Your entries are still here.") }; }
  revalidatePath(`/b/${businessId}/projects`);
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return openSaved(businessId, { path: `/b/${businessId}/projects/${projectId}`, notice: recordNotice("Project", true), created: true });
}

export async function updateProjectAction(businessId: string, projectId: string, input: unknown): Promise<ProjectActionResult> {
  try {
    const { user } = await requirePermission(businessId, "projects", "edit");
    const parsed = projectInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the project fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    updateProject(businessId, user.id, projectId, parsed.data);
  } catch (error) { return { error: actionErrorMessage(error, "The project could not be updated. Your entries are still here.") }; }
  revalidatePath(`/b/${businessId}/projects`);
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return openSaved(businessId, { path: `/b/${businessId}/projects/${projectId}`, notice: CHANGES_SAVED });
}

export async function setProjectCompletedAction(businessId: string, projectId: string, completed: boolean): Promise<ProjectActionResult> {
  try {
    const { user } = await requirePermission(businessId, "projects", "edit");
    setProjectCompleted(businessId, user.id, projectId, completed);
  } catch (error) { return { error: actionErrorMessage(error, "The project could not be changed.") }; }
  revalidatePath(`/b/${businessId}/projects`);
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return {};
}

export async function deleteProjectAction(businessId: string, projectId: string) {
  try {
    const { user } = await requirePermission(businessId, "projects", "delete");
    deleteProject(businessId, user.id, projectId);
    revalidatePath(`/b/${businessId}/projects`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The project could not be deleted.") };
  }
}

export async function addProjectNoteAction(businessId: string, projectId: string, input: unknown): Promise<ProjectActionResult> {
  try {
    const { user } = await requirePermission(businessId, "projects", "edit");
    const parsed = projectNoteInputSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Enter a note." };
    createProjectNote(businessId, user.id, projectId, parsed.data.body);
  } catch (error) {
    return { error: actionErrorMessage(error, "The note could not be added.") };
  }
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return {};
}

export async function deleteProjectNoteAction(businessId: string, projectId: string, noteId: string) {
  try {
    const { user } = await requirePermission(businessId, "projects", "delete");
    deleteProjectNote(businessId, user.id, projectId, noteId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The note could not be deleted.") };
  }
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return {};
}

export async function uploadProjectAttachmentAction(businessId: string, projectId: string, formData: FormData) {
  try {
    const { user } = await requirePermission(businessId, "projects", "create");
    const file = formData.get("file");
    if (!(file instanceof File)) return { error: "Choose a file to upload." };
    await uploadProjectAttachment(businessId, user.id, projectId, file);
    revalidatePath(`/b/${businessId}/projects/${projectId}`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The attachment could not be uploaded.") };
  }
}

export async function deleteProjectAttachmentAction(businessId: string, projectId: string, attachmentId: string) {
  try {
    const { user } = await requirePermission(businessId, "projects", "delete");
    deleteProjectAttachment(businessId, user.id, projectId, attachmentId);
    revalidatePath(`/b/${businessId}/projects/${projectId}`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The attachment could not be deleted.") };
  }
}

export async function addProjectCustomerAction(businessId: string, projectId: string, input: unknown): Promise<ProjectActionResult> {
  try {
    const { user } = await requirePermission(businessId, "projects", "edit");
    const parsed = projectCustomerInputSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check customer fields." };
    addProjectCustomer(businessId, user.id, projectId, parsed.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The client could not be added to the project.") };
  }
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return {};
}

export async function removeProjectCustomerAction(businessId: string, projectId: string, customerId: string) {
  try {
    const { user } = await requirePermission(businessId, "projects", "delete");
    removeProjectCustomer(businessId, user.id, projectId, customerId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The client could not be removed.") };
  }
  revalidatePath(`/b/${businessId}/projects/${projectId}`);
  return {};
}
