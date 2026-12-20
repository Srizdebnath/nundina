// The NAV publisher derives the mark-engine feed it publishes to. Pin that
// derivation to the live devnet feed recorded in DEPLOYMENTS.md, so a seed or
// program-id drift fails here instead of publishing to an empty account.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { address } from "@solana/kit";
import { feedPda } from "../src/nav-publisher.ts";

test("feedPda(NPCS) is the recorded devnet NPCS feed", async () => {
  const deployments = readFileSync(new URL("../../DEPLOYMENTS.md", import.meta.url), "utf8");
  const row = deployments.split("\n").find((l) => l.startsWith("| mark-engine feed (NPCS) |"));
  assert.ok(row, "DEPLOYMENTS.md has no 'mark-engine feed (NPCS)' row");
  const recorded = row.match(/`([1-9A-HJ-NP-Za-km-z]{32,44})`/)![1]!;
  const npcs = address("6vt1wHVQVuhnfJ3FtNbq4647mCjWUBmJCDABsYUgVKL4");
  assert.equal(await feedPda(npcs), recorded);
});
