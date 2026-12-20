import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// programs.ts derives every PDA the app reads or writes from seed literals
// copied out of the programs. A renamed seed yields a valid-looking address
// that holds nothing, so check each literal against its own program's source.
const ROOT = new URL("../../", import.meta.url);
const SRC: Record<string, string> = {
  gate: "programs/credit-gate/src/",
  auction: "programs/auction-engine/src/",
  mark: "programs/mark-engine/src/",
  rails: "payment-rails/programs/payment-rails/src/",
  queue: "programs/queue-claim/src/",
  facility: "programs/liquidity-facility/src/",
  tranche: "programs/tranche-engine/src/",
  treasury: "programs/npcs-treasury/src/",
};

function rustOf(dir: string): string {
  const base = new URL(dir, ROOT);
  return (readdirSync(base, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".rs"))
    .map((f) => readFileSync(new URL(f.replaceAll("\\", "/"), base), "utf8"))
    .join("\n");
}

describe("client PDA seeds", () => {
  const ts = readFileSync(new URL("../src/lib/programs.ts", import.meta.url), "utf8");
  const uses = [...ts.matchAll(/pda\(PROGRAMS\.(\w+), \["([a-z_]+)"/g)].map((m) => ({ program: m[1]!, seed: m[2]! }));

  it("finds the derivations (guards the regex)", () => {
    expect(uses.length).toBeGreaterThanOrEqual(35);
    for (const u of uses) expect(SRC[u.program], u.program).toBeDefined();
  });

  it("every seed literal is a byte-string seed in its program's source", () => {
    const rust = Object.fromEntries(Object.entries(SRC).map(([k, d]) => [k, rustOf(d)]));
    const missing = uses.filter((u) => !rust[u.program]!.includes(`b"${u.seed}"`)).map((u) => `${u.program}:${u.seed}`);
    expect(missing).toEqual([]);
  });
});
