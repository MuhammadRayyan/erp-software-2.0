import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireApiAuth } from "@/core/auth/api-auth";
import { readUploadedFile } from "@/core/files/uploaded-file";
import { actionErrorMessage } from "@/lib/action-result";
import { UUID_PATTERN } from "@/lib/params";
import { importCsv, inspectImportFile } from "@/modules/csv-import/csv-import-service";
import { IMPORT_TOO_LARGE, IMPORT_TYPES, MAX_IMPORT_BYTES, type ImportType } from "@/modules/csv-import/import-definitions";

export const runtime = "nodejs";

const ACCESS = {
  customers: { module: "sales", action: "create" },
  suppliers: { module: "purchases", action: "create" },
  inventory_items: { module: "inventory", action: "create" },
  employees: { module: "payroll", action: "create" },
  opening_balances: { module: "settings", action: "edit" },
} as const satisfies Record<ImportType, object>;

const mappingSchema = z.record(z.string(), z.number().int().min(0));
const unitsSchema = z.record(z.string().max(200), z.string().max(80));

/**
 * CSV import, in steps that each send the file again, so the server never
 * relies on what the browser made of it: without a mapping it answers with the
 * file's columns, with one it previews the import, and with `commit` it imports.
 * A route rather than a server action, whose body is limited to 1 MB.
 */
export async function POST(request: Request, { params }: { params: Promise<{ businessId: string; type: string }> }) {
  const { businessId, type: requested } = await params;
  const type = IMPORT_TYPES.find((value) => value === requested);
  if (!UUID_PATTERN.test(businessId) || !type) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, ...ACCESS[type] });
  if (authError || !session) return authError;
  const upload = await readUploadedFile(request, MAX_IMPORT_BYTES, IMPORT_TOO_LARGE);
  if ("response" in upload) return upload.response;
  const { file, form } = upload;
  if (file.size > MAX_IMPORT_BYTES) return NextResponse.json({ error: IMPORT_TOO_LARGE }, { status: 413 });
  const field = (name: string) => { const value = form.get(name); return typeof value === "string" ? value : ""; };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!field("mapping")) return NextResponse.json(inspectImportFile(businessId, session.user.id, type, bytes));
    const mapping = mappingSchema.safeParse(JSON.parse(field("mapping")));
    if (!mapping.success) return NextResponse.json({ error: "Choose the columns again." }, { status: 400 });
    const units = unitsSchema.safeParse(JSON.parse(field("units") || "{}"));
    if (!units.success) return NextResponse.json({ error: "Choose the units again." }, { status: 400 });
    const result = importCsv(businessId, session.user.id, type, bytes, { mapping: mapping.data, units: units.data, date: field("date"), fileName: file.name.slice(0, 120), commit: field("commit") === "1" });
    if (result.imported) revalidatePath(`/b/${businessId}`, "layout");
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "The file could not be imported.") }, { status: 422 });
  }
}
