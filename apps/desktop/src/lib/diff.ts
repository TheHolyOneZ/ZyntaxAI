import type { DiffSegment } from "./bindings/DiffSegment";

export type ShownSegment = { kind: "same" | "added" | "removed"; text: string };

const blank = (text: string) => text.trim() === "";

export function shownSegments(segments: readonly DiffSegment[], showRemoved: boolean): ShownSegment[] {
  const shown: ShownSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === "equal") {
      shown.push({ kind: "same", text: segment.text });
    } else if (segment.kind === "insert") {
      shown.push({ kind: blank(segment.text) ? "same" : "added", text: segment.text });
    } else if (showRemoved && !blank(segment.text)) {
      shown.push({ kind: "removed", text: segment.text });
    }
  }
  return shown;
}

export function removedCount(segments: readonly DiffSegment[]): number {
  return segments.filter((segment) => segment.kind === "delete" && !blank(segment.text)).length;
}
