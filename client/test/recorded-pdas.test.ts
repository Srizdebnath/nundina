import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NPCS_MINT, pdas } from "@/lib/programs";

// The app reads the live devnet accounts at addresses it derives itself.
// Pin those derivations to the addresses the deploy records name, so a seed
// or program-id drift fails here instead of rendering empty pages.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

function recorded(label: string): string {
  const row = read("../../DEPLOYMENTS.md")
    .split("\n")
    .find((l) => l.startsWith(`| ${label} |`));
  if (!row) throw new Error(`DEPLOYMENTS.md has no '${label}' row`);
  return row.match(/`([1-9A-HJ-NP-Za-km-z]{32,44})`/)![1]!;
}

describe("derived PDAs equal the recorded devnet accounts", () => {
  it("mark-engine feed, auction venue and queue for NPCS", async () => {
    expect(await pdas.feed(NPCS_MINT)).toBe(recorded("mark-engine feed (NPCS)"));
    expect(await pdas.venue()).toBe(recorded("auction-engine venue"));
    expect(await pdas.queue(NPCS_MINT)).toBe(recorded("queue-claim queue (NPCS)"));
  });

  it("npcs-treasury PDAs of the approved hand-over (ops/squads record)", async () => {
    const t = JSON.parse(read("../../ops/squads/deployment-devnet.json")).treasury as Record<string, string>;
    expect(t.mint).toBe(NPCS_MINT);
    const treasury = await pdas.treasury(NPCS_MINT);
    expect(treasury).toBe(t.treasury);
    expect(await pdas.treasurySigner(treasury)).toBe(t.signer);
    expect(await pdas.treasuryVault(treasury)).toBe(t.vault);
  });
});
