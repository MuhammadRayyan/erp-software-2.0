import "server-only";

import { NextResponse } from "next/server";

/**
 * The single file of a multipart upload (field "file"), refused early when
 * the request is larger than the limit allows.
 */
export async function readUploadedFile(request: Request, maxBytes: number, tooLargeMessage: string): Promise<{ file: File } | { response: NextResponse }> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes + 64 * 1024) {
    return { response: NextResponse.json({ error: tooLargeMessage }, { status: 413 }) };
  }
  let file: FormDataEntryValue | null = null;
  try {
    file = (await request.formData()).get("file");
  } catch {
    file = null;
  }
  if (!(file instanceof File)) return { response: NextResponse.json({ error: "Choose a file to upload." }, { status: 400 }) };
  return { file };
}
