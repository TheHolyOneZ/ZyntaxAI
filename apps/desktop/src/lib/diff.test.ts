import { describe, expect, it } from "vitest";
import { removedCount, shownSegments } from "./diff";
import type { DiffSegment } from "./bindings/DiffSegment";

const segments: DiffSegment[] = [
  { kind: "delete", text: "their" },
  { kind: "insert", text: "there" },
  { kind: "equal", text: " was an issue" },
  { kind: "delete", text: "\n" },
  { kind: "insert", text: " " },
  { kind: "equal", text: "with the server." },
];

describe("shownSegments", () => {
  it("does not highlight a change that is only whitespace", () => {
    const shown = shownSegments(segments, false);
    expect(shown.filter((s) => s.kind === "added").map((s) => s.text)).toEqual(["there"]);
    expect(shown.map((s) => s.text).join("")).toBe("there was an issue with the server.");
  });

  it("hides removed words until asked", () => {
    expect(shownSegments(segments, false).some((s) => s.kind === "removed")).toBe(false);
    expect(shownSegments(segments, true).filter((s) => s.kind === "removed")).toEqual([
      { kind: "removed", text: "their" },
    ]);
  });
});

describe("removedCount", () => {
  it("counts removed words, not every change", () => {
    expect(removedCount(segments)).toBe(1);
  });
});
