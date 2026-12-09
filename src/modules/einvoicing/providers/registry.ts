import { mockProvider } from "./mock";
import type { AspProvider, ProviderEnvironment } from "./types";

/** Provider adapters by key. Phase 2 registers a real ASP here. */
const PROVIDERS: Record<string, AspProvider> = {
  [mockProvider.key]: mockProvider,
};

/** The adapter that serves `environment` (the configured key, else the first that supports it). */
export function providerFor(environment: ProviderEnvironment, providerKey?: string | null): AspProvider | null {
  if (providerKey && PROVIDERS[providerKey]?.environments.includes(environment)) return PROVIDERS[providerKey];
  return Object.values(PROVIDERS).find((provider) => provider.environments.includes(environment)) ?? null;
}
