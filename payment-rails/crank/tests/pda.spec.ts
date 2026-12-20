// The crank derives rails PDAs from seed literals copied out of state.rs.
// A renamed seed on either side silently yields wrong addresses, so check
// every literal pda.ts uses is a seed the program defines.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { address } from "@solana/kit";
import { configPda, le, sessionPda } from "../src/pda.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("every pda.ts seed literal is defined in the program", () => {
  const rust = read("../../programs/payment-rails/src/state.rs") + read("../../programs/payment-rails/src/instructions/gate.rs");
  const defined = new Set([...rust.matchAll(/b"([a-z_]+)"/g)].map((m) => m[1]));
  const used = [...read("../src/pda.ts").matchAll(/pda\("([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(used.length >= 15, `found only ${used.length} seeds in pda.ts`);
  for (const s of used) assert.ok(defined.has(s), `pda.ts seed "${s}" is not a seed in state.rs`);
});

test("le encodes little-endian, truncating to the width", () => {
  assert.deepEqual(le(0x0102n, 4), Uint8Array.of(2, 1, 0, 0));
  assert.deepEqual(le(2n ** 64n - 1n, 8), new Uint8Array(8).fill(255));
  assert.deepEqual(le(0x1_0000_0001n, 4), Uint8Array.of(1, 0, 0, 0));
  assert.deepEqual(le(7, 1), Uint8Array.of(7));
});

test("PDAs are deterministic and keyed by their seeds", async () => {
  const op = address("9WH1WZWBSEQRpixmREZ8RFkzT9xkG9X8NvRpU3Jo2uDZ");
  assert.equal(await configPda(), await configPda());
  assert.equal(await sessionPda(op, 1n), await sessionPda(op, 1n));
  assert.notEqual(await sessionPda(op, 1n), await sessionPda(op, 2n));
});
