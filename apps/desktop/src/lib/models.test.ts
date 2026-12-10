import { describe, expect, it } from "vitest";
import { findModel, sameModel, suggestModel } from "./models";

const installed = [
  { id: "llama3.2:latest", label: "llama3.2:latest" },
  { id: "qwen3.5:4b", label: "qwen3.5:4b" },
];

describe("sameModel", () => {
  it("treats an Ollama name without a tag as the latest tag", () => {
    expect(sameModel("ollama", "llama3.2", "llama3.2:latest")).toBe(true);
    expect(sameModel("ollama", "llama3.2:latest", "llama3.2")).toBe(true);
  });

  it("keeps different Ollama tags apart", () => {
    expect(sameModel("ollama", "qwen3.5", "qwen3.5:4b")).toBe(false);
  });

  it("does not apply Ollama tags to other providers", () => {
    expect(sameModel("openAiCompatible", "gpt-4o-mini", "gpt-4o-mini:latest")).toBe(false);
    expect(sameModel("gemini", "gemini-flash-latest", "gemini-flash-latest")).toBe(true);
  });
});

describe("findModel", () => {
  it("finds the installed model a short saved name refers to", () => {
    expect(findModel("ollama", installed, "llama3.2")?.id).toBe("llama3.2:latest");
  });

  it("returns nothing for a model that is not installed", () => {
    expect(findModel("ollama", installed, "mistral")).toBeUndefined();
  });
});

describe("suggestModel", () => {
  it("prefers the provider's default when the provider offers it", () => {
    const gemini = [
      { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
      { id: "gemini-flash-latest", label: "Gemini Flash Latest" },
    ];
    expect(suggestModel("gemini", gemini)?.id).toBe("gemini-flash-latest");
  });

  it("falls back to the first model in the list", () => {
    expect(suggestModel("ollama", [installed[1]!])?.id).toBe("qwen3.5:4b");
  });

  it("has nothing to suggest for an empty list", () => {
    expect(suggestModel("ollama", [])).toBeUndefined();
  });
});
