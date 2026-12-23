import { mockProvider } from "./mock";
import type { AspProvider, ProviderEnvironment } from "./types";

/** Provider adapters by key. Phase 2 registers a real ASP here. */
const PROVIDERS: Record<string, AspProvider> = {
  [mockProvider.key]: mockProvider,
};

/**
 * The adapter that serves `environment`: the configured one, else (never in
 * production) the first that supports it. A business has one provider at a
 * time, so a real e-invoice must not go out through another one.
 */
export function providerFor(environment: ProviderEnvironment, providerKey?: string | null): AspProvider | null {
  if (providerKey && PROVIDERS[providerKey]?.environments.includes(environment)) return PROVIDERS[providerKey];
  if (environment === "production") return null;
  return Object.values(PROVIDERS).find((provider) => provider.environments.includes(environment)) ?? null;
}
