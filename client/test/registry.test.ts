import { describe, expect, it } from "vitest";
import { getChapter } from "@/lib/docs";
import { PROGRAMS } from "@/lib/programs";
import { REGISTRY } from "@/lib/registry";

describe("public program registry", () => {
  it("lists the eight programs once each", () => {
    const keys = REGISTRY.map((r) => r.key);
    expect(new Set(keys).size).toBe(8);
    expect(new Set(REGISTRY.map((r) => r.name)).size).toBe(8);
    for (const k of keys) expect(PROGRAMS[k]).toBeTruthy();
  });

  it("links every program to an existing docs chapter", () => {
    for (const r of REGISTRY) expect(getChapter(r.doc), `${r.name} → /docs/${r.doc}`).toBeDefined();
  });
});
