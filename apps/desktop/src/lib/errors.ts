export type FixLink = { panel: string; label: string };

const PROVIDERS: FixLink = { panel: "providers", label: "Open Providers & models" };

const LINKS: Record<string, FixLink> = {
  no_api_key: PROVIDERS,
  auth: PROVIDERS,
  model_not_found: PROVIDERS,
  network: PROVIDERS,
  bad_request: PROVIDERS,
  translate_needs_target: { panel: "languages", label: "Open Languages" },
  nothing_to_correct: { panel: "behavior", label: "Open Behavior" },
  injection_unavailable: { panel: "system", label: "Open System" },
};

export function settingsLinkFor(code: string): FixLink | null {
  return LINKS[code] ?? null;
}
