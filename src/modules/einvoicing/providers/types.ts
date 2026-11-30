import type Database from "better-sqlite3";

/**
 * Accredited Service Provider (ASP) adapter. Phase 1 ships only the mock;
 * Phase 2 adds one real sandbox adapter behind the same interface, so the
 * outbox, statuses and UI need no change (exit criterion 6.4).
 */
export type ProviderEnvironment = "mock" | "sandbox" | "production";

export type ProviderContext = {
  sqlite: Database.Database;
  environment: ProviderEnvironment;
  /** Non-secret options from business_einvoice_settings.asp_config_json. */
  config: Record<string, unknown>;
  now: Date;
};

export type ProviderSubmitRequest = {
  /** Document UUID + payload hash: a resend of the same payload must not be processed twice. */
  idempotencyKey: string;
  documentUuid: string;
  documentNumber: string;
  documentKind: "invoice" | "credit_note";
  payloadHash: string;
  xml: string;
};

/** Where a rejection happened. Only `provider` (before transmission) leaves the document editable. */
export type RejectionStage = "provider" | "exchange" | "reporting";

export type ProviderOutcome =
  | { kind: "accepted"; providerDocumentId: string; exchangeStatus: string | null; reportingStatus: string | null; responseCode: string | null; raw: unknown }
  /** Received; the final status arrives later (poll with `status`). */
  | { kind: "pending"; providerDocumentId: string; exchangeStatus: string | null; reportingStatus: string | null; responseCode: string | null; raw: unknown }
  | { kind: "rejected"; stage: RejectionStage; providerDocumentId: string | null; exchangeStatus: string | null; reportingStatus: string | null; responseCode: string; message: string; raw: unknown };

/** The request may or may not have reached the provider: retry with the same idempotency key. */
export class ProviderTransportError extends Error {
  readonly code = "EINVOICE_TRANSPORT";
  constructor(message: string) {
    super(message);
    this.name = "ProviderTransportError";
  }
}

export interface AspProvider {
  key: string;
  label: string;
  environments: readonly ProviderEnvironment[];
  submit(context: ProviderContext, request: ProviderSubmitRequest): Promise<ProviderOutcome>;
  status(context: ProviderContext, providerDocumentId: string): Promise<ProviderOutcome>;
}
