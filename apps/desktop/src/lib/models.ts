import type { ModelInfo } from "./bindings/ModelInfo";
import type { ProviderId } from "./bindings/ProviderId";

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  gemini: "gemini-flash-latest",
  openAiCompatible: "gpt-4o-mini",
  ollama: "llama3.2",
};

function withTag(id: string): string {
  const trimmed = id.trim();
  return trimmed.includes(":") ? trimmed : `${trimmed}:latest`;
}

export function sameModel(provider: ProviderId, a: string, b: string): boolean {
  if (a.trim() === b.trim()) return true;
  return provider === "ollama" && withTag(a) === withTag(b);
}

export function findModel(
  provider: ProviderId,
  models: readonly ModelInfo[],
  id: string,
): ModelInfo | undefined {
  return models.find((model) => sameModel(provider, model.id, id));
}

export function suggestModel(
  provider: ProviderId,
  models: readonly ModelInfo[],
): ModelInfo | undefined {
  return findModel(provider, models, DEFAULT_MODELS[provider]) ?? models[0];
}
