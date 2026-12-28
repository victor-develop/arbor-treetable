import { describe, expect, it } from "vitest";
import { hashString, pillTone } from "./pills";

describe("pillTone", () => {
  it("gives well-known status and priority words semantic tones", () => {
    expect(pillTone("Done")).toBe("green");
    expect(pillTone("Blocked")).toBe("red");
    expect(pillTone("In progress")).toBe("blue");
    expect(pillTone("in-progress")).toBe("blue");
    expect(pillTone("Not started")).toBe("gray");
    expect(pillTone("P0")).toBe("red");
  });
  it("is deterministic for any other value, and never red/green", () => {
    for (const v of ["Alpha", "Beta", "frontend", "Q3", "染头发"]) {
      expect(pillTone(v)).toBe(pillTone(v));
      expect(["red", "green"]).not.toContain(pillTone(v));
    }
  });
  it("hashes stably (FNV-1a)", () => {
    expect(hashString("")).toBe(0x811c9dc5);
    expect(hashString("a")).toBe(hashString("a"));
    expect(hashString("a")).not.toBe(hashString("b"));
  });
});
