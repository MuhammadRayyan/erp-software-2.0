import "server-only";

import { NextResponse } from "next/server";

/**
 * The single file of a multipart upload (field "file"), refused early when
 * the request is larger than the limit allows, with the form it came in.
 */
export async function readUploadedFile(request: Request, maxBytes: number, tooLargeMessage: string): Promise<{ file: File; form: FormData } | { response: NextResponse }> {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes + 64 * 1024) {
    return { response: NextResponse.json({ error: tooLargeMessage }, { status: 413 }) };
  }
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) return { response: NextResponse.json({ error: "Choose a file to upload." }, { status: 400 }) };
  return { file, form };
}
