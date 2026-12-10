import "server-only";

import { BILL_READING_PROMPT, billExtractionResponseSchema, billExtractionSchema, type BillExtraction } from "./bill-extraction";

/**
 * Reads one supplier document with Google's Gemini API (paid quota: Google
 * does not use the content to improve its products). The key is the server's
 * GEMINI_API_KEY; GEMINI_MODEL overrides the model.
 */
const DEFAULT_MODEL = "gemini-3.5-flash";
const TIMEOUT_MS = 120_000;

export function billReaderConfigured() {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

function billReaderModel() {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

type GeminiResponse = {
  candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  error?: { code?: number; status?: string; message?: string };
};

/** Model used when the main one is busy (Google answers 503 under high demand). */
const FALLBACK_MODEL = "gemini-2.5-flash";
const BUSY_RETRY_DELAYS_MS = [2_000];

class BusyError extends Error {}

export async function readBillWithGemini(file: { data: Buffer; mimeType: string }): Promise<BillExtraction & { model: string }> {
  const primary = billReaderModel();
  const models = primary === FALLBACK_MODEL ? [primary] : [primary, FALLBACK_MODEL];
  let lastError: Error = new Error("The bill couldn't be read. Try again.");
  for (const model of models) {
    for (let attempt = 0; attempt <= BUSY_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        return { ...(await readOnce(model, file)), model };
      } catch (error) {
        if (!(error instanceof BusyError)) throw error;
        lastError = error;
        const delay = BUSY_RETRY_DELAYS_MS[attempt];
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw new Error(lastError.message);
}

async function readOnce(model: string, file: { data: Buffer; mimeType: string }): Promise<BillExtraction> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error("Bill reading isn't set up on this server.");
  let response: Response;
  try {
    response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        contents: [{
          role: "user",
          parts: [
            { inlineData: { mimeType: file.mimeType, data: file.data.toString("base64") } },
            { text: BILL_READING_PROMPT },
          ],
        }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseSchema: billExtractionResponseSchema,
        },
      }),
    });
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error("Reading the bill took too long. Try again.");
    }
    throw new Error("The bill reader couldn't be reached. Try again.");
  }

  const body = (await response.json().catch(() => ({}))) as GeminiResponse;
  if (!response.ok || body.error) {
    const status = body.error?.status ?? String(response.status);
    console.error("[bill-reader] Gemini error", status, body.error?.message);
    if (response.status === 503 || response.status === 500 || status === "UNAVAILABLE" || status === "INTERNAL") {
      throw new BusyError("The bill reader is busy. Try again in a minute.");
    }
    if (response.status === 429 || status === "RESOURCE_EXHAUSTED") throw new Error("The bill reader's limit is reached for now. Try again later.");
    if (response.status === 400 && /pages|size|too large|exceeds/i.test(body.error?.message ?? "")) throw new Error("This file is too large to read.");
    if (response.status === 401 || response.status === 403) throw new Error("The bill reader's key was refused. Check GEMINI_API_KEY.");
    throw new Error("The bill couldn't be read. Try again.");
  }
  if (body.promptFeedback?.blockReason) throw new Error("The bill reader declined this file.");
  const text = body.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("") ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("The bill couldn't be read. Try again.");
  }
  const result = billExtractionSchema.safeParse(parsed);
  if (!result.success) throw new Error("The bill couldn't be read. Try again.");
  return result.data;
}
