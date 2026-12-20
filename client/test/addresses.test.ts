import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MISSING_ENV } from "@/lib/addresses";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const envKeys = (src: string) => [...src.matchAll(/^(NEXT_PUBLIC_[A-Z_]+)=/gm)].map((m) => m[1]).sort();

describe("deployment addresses", () => {
  const env = read("../.env");

  it("the committed .env sets every address the app reads", () => {
    expect(MISSING_ENV).toEqual([]);
  });

  it(".env.example lists the same variables as .env and addresses.ts", () => {
    const code = [...read("../src/lib/addresses.ts").matchAll(/"(NEXT_PUBLIC_[A-Z_]+)"/g)].map((m) => m[1]).sort();
    const committed = envKeys(env).filter((k) => k !== "NEXT_PUBLIC_CLUSTER");
    expect(committed).toEqual(code);
    expect(envKeys(read("../.env.example"))).toEqual(envKeys(env));
  });

  // DEPLOYMENTS.md is the source of truth (.env says so); a redeploy that
  // updates one and not the other points the app at a dead id.
  it("every address in .env appears in DEPLOYMENTS.md", () => {
    const registry = read("../../DEPLOYMENTS.md");
    const ids = [...env.matchAll(/^(NEXT_PUBLIC_[A-Z_]+)=([1-9A-HJ-NP-Za-km-z]{32,44})\s*$/gm)];
    expect(ids.length).toBeGreaterThanOrEqual(11);
    for (const [, name, id] of ids) expect(registry, `${name}=${id}`).toContain(id);
  });
});
