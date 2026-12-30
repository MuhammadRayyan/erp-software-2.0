import { createHash, randomUUID } from "node:crypto";
import { ProviderTransportError, type AspProvider, type ProviderContext, type ProviderOutcome, type ProviderSubmitRequest } from "./types";

/**
 * Mock ASP (Phase 1). It never leaves the server. What it "received" is kept
 * in einvoice_mock_transmissions, keyed by idempotency key, so a resent
 * document gets its original outcome — the behaviour the outbox relies on to
 * never double-send after a crash.
 */
export const MOCK_SCENARIOS = [
  { value: "accepted", label: "Delivered" },
  { value: "delayed_acceptance", label: "Delivered after a while" },
  { value: "provider_rejected", label: "Refused before it is sent" },
  { value: "exchange_rejected", label: "Refused by the customer" },
  { value: "reporting_rejected", label: "Refused by the FTA" },
  { value: "transport_error", label: "Provider can't be reached" },
  { value: "flaky", label: "Provider can't be reached, then delivered" },
] as const;
type MockScenario = (typeof MOCK_SCENARIOS)[number]["value"];

function isMockScenario(value: unknown): value is MockScenario {
  return typeof value === "string" && MOCK_SCENARIOS.some((scenario) => scenario.value === value);
}

type TransmissionRow = { id: string; scenario: MockScenario; provider_document_id: string; status_checks: number };

function scenarioOf(context: ProviderContext): MockScenario {
  const value = context.config.mockScenario;
  return isMockScenario(value) ? value : "accepted";
}

function outcomeFor(row: TransmissionRow): ProviderOutcome {
  const base = { providerDocumentId: row.provider_document_id, raw: { mock: true, scenario: row.scenario, statusChecks: row.status_checks } };
  switch (row.scenario) {
    case "provider_rejected":
      return { kind: "rejected", stage: "provider", ...base, providerDocumentId: null, exchangeStatus: null, reportingStatus: null, responseCode: "MOCK-VAL-001", message: "Practice: the provider refused it before sending it on." };
    case "exchange_rejected":
      return { kind: "rejected", stage: "exchange", ...base, exchangeStatus: "Rejected", reportingStatus: null, responseCode: "MOCK-EXC-001", message: "Practice: the customer's side refused it." };
    case "reporting_rejected":
      return { kind: "rejected", stage: "reporting", ...base, exchangeStatus: "Delivered", reportingStatus: "Rejected", responseCode: "MOCK-RPT-001", message: "Practice: the FTA refused it." };
    case "delayed_acceptance":
      return row.status_checks >= 2
        ? { kind: "accepted", ...base, exchangeStatus: "Delivered", reportingStatus: "Reported", responseCode: "MOCK-OK" }
        : { kind: "pending", ...base, exchangeStatus: "InTransit", reportingStatus: "Pending", responseCode: "MOCK-PENDING" };
    default:
      return { kind: "accepted", ...base, exchangeStatus: "Delivered", reportingStatus: "Reported", responseCode: "MOCK-OK" };
  }
}

function mockDocumentId(request: ProviderSubmitRequest) {
  return `MOCK-${createHash("sha256").update(request.idempotencyKey).digest("hex").slice(0, 16).toUpperCase()}`;
}

export const mockProvider: AspProvider = {
  key: "mock",
  label: "Mock provider (testing only)",
  environments: ["mock"],

  async submit(context, request) {
    const { sqlite } = context;
    const existing = sqlite.prepare(
      "SELECT id, scenario, provider_document_id, status_checks FROM einvoice_mock_transmissions WHERE idempotency_key = ?",
    ).get(request.idempotencyKey) as TransmissionRow | undefined;
    if (existing) {
      // A resend (crash recovery, retry after a lost response): same answer, no second document.
      if (existing.scenario === "flaky") return outcomeFor({ ...existing, scenario: "accepted" });
      return outcomeFor(existing);
    }
    const scenario = scenarioOf(context);
    if (scenario === "transport_error") throw new ProviderTransportError("Practice: the provider can't be reached.");
    const row: TransmissionRow = { id: randomUUID(), scenario, provider_document_id: mockDocumentId(request), status_checks: 0 };
    sqlite.prepare(`
      INSERT INTO einvoice_mock_transmissions (id, idempotency_key, document_uuid, document_number, payload_hash, scenario, provider_document_id, status_checks, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `).run(row.id, request.idempotencyKey, request.documentUuid, request.documentNumber, request.payloadHash, scenario, row.provider_document_id, context.now.toISOString());
    // "flaky": the provider received it but the response was lost.
    if (scenario === "flaky") throw new ProviderTransportError("Practice: the provider's answer was lost.");
    return outcomeFor(row);
  },

  async status(context, providerDocumentId) {
    const { sqlite } = context;
    const row = sqlite.prepare(
      "SELECT id, scenario, provider_document_id, status_checks FROM einvoice_mock_transmissions WHERE provider_document_id = ?",
    ).get(providerDocumentId) as TransmissionRow | undefined;
    if (!row) throw new ProviderTransportError(`Mock provider has no document ${providerDocumentId}.`);
    sqlite.prepare("UPDATE einvoice_mock_transmissions SET status_checks = status_checks + 1 WHERE id = ?").run(row.id);
    return outcomeFor({ ...row, scenario: row.scenario === "flaky" ? "accepted" : row.scenario, status_checks: row.status_checks + 1 });
  },
};
