import { mockProvider } from "./mock";
import type { AspProvider, ProviderEnvironment } from "./types";

/** Provider adapters by key. Phase 2 registers a real ASP here. */
const PROVIDERS: Record<string, AspProvider> = {
  [mockProvider.key]: mockProvider,
};

/** Environments selectable in settings. Sandbox and production need a real adapter (Phase 2). */
export function availableEnvironments(): ProviderEnvironment[] {
  return [...new Set(Object.values(PROVIDERS).flatMap((provider) => provider.environments))];
}

/** The adapter that serves `environment` (the configured key, else the first that supports it). */
export function providerFor(environment: ProviderEnvironment, providerKey?: string | null): AspProvider | null {
  if (providerKey && PROVIDERS[providerKey]?.environments.includes(environment)) return PROVIDERS[providerKey];
  return Object.values(PROVIDERS).find((provider) => provider.environments.includes(environment)) ?? null;
}
