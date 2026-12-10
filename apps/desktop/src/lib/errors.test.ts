import { describe, expect, it } from "vitest";
import { settingsLinkFor } from "./errors";

describe("settingsLinkFor", () => {
  it("sends provider problems to Providers & models", () => {
    for (const code of ["no_api_key", "auth", "model_not_found", "network"]) {
      expect(settingsLinkFor(code)?.panel).toBe("providers");
    }
  });

  it("sends a missing target language to Languages", () => {
    expect(settingsLinkFor("translate_needs_target")?.panel).toBe("languages");
  });

  it("offers nothing for errors that settings cannot fix", () => {
    for (const code of ["timeout", "server", "rate_limited", "cancelled", "unexpected"]) {
      expect(settingsLinkFor(code)).toBeNull();
    }
  });
});
