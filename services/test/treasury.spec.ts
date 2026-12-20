// treasury-agent `status` (I1: NPCS supply == USDC held × 10^(asset_dec − usdc_dec)),
// run in sleeve mode against an in-memory RPC: no network, no keys.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, getAddressEncoder, type Address } from "@solana/kit";
import type { R } from "../src/rpc.ts";
import { formatTreasury, treasuryStatus } from "../src/treasury.ts";

const NPCS = address("6vt1wHVQVuhnfJ3FtNbq4647mCjWUBmJCDABsYUgVKL4");
const USDC_MINT = address("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const SLEEVE = address("B78WTdsY4MYhAvT757xtdb6KZ61pkBTPzKCtohK3NKAz");

/** SPL mint: supply u64 at 36, decimals u8 at 44. */
function mint(supply: bigint, decimals: number): Uint8Array {
  const b = new Uint8Array(82);
  new DataView(b.buffer).setBigUint64(36, supply, true);
  b[44] = decimals;
  return b;
}

/** SPL token account: mint at 0, amount u64 at 64. */
function tokenAccount(mintAddr: Address, amount: bigint): Uint8Array {
  const b = new Uint8Array(165);
  b.set(getAddressEncoder().encode(mintAddr), 0);
  new DataView(b.buffer).setBigUint64(64, amount, true);
  return b;
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

function fakeRpc(accounts: Map<string, Uint8Array>, slot = 42n): R {
  const info = (a: string) => {
    const d = accounts.get(a);
    return d ? { data: [b64(d), "base64"] } : null;
  };
  const send = <T>(v: T) => ({ send: async () => v });
  return {
    getAccountInfo: (a: Address) => send({ context: { slot }, value: info(a) }),
    getMultipleAccounts: (as: Address[]) => send({ context: { slot }, value: as.map(info) }),
  } as unknown as R;
}

const world = (supply: bigint, usdc: bigint, assetDec = 6, usdcDec = 6) =>
  new Map<string, Uint8Array>([
    [NPCS, mint(supply, assetDec)],
    [USDC_MINT, mint(0n, usdcDec)],
    [SLEEVE, tokenAccount(USDC_MINT, usdc)],
  ]);

test("backed when supply equals USDC held (same decimals)", async () => {
  const r = await treasuryStatus(fakeRpc(world(3_000_000_000n, 3_000_000_000n)), { source: `sleeve:${SLEEVE}`, mint: NPCS });
  assert.equal(r.mode, "sleeve");
  assert.equal(r.scale, 1n);
  assert.equal(r.backed, true);
  assert.equal(r.slot, 42n);
  assert.equal(r.treasury, null);
});

test("one micro short is NOT backed, and so is one micro over", async () => {
  for (const usdc of [2_999_999_999n, 3_000_000_001n]) {
    const r = await treasuryStatus(fakeRpc(world(3_000_000_000n, usdc)), { source: `sleeve:${SLEEVE}`, mint: NPCS });
    assert.equal(r.backed, false, `usdc ${usdc}`);
  }
});

test("scales USDC micros up to asset base units by the decimals gap", async () => {
  const r = await treasuryStatus(fakeRpc(world(5_000_000_000n, 5_000_000n, 9, 6)), { source: `sleeve:${SLEEVE}`, mint: NPCS });
  assert.equal(r.scale, 1_000n);
  assert.equal(r.backed, true);
  assert.match(formatTreasury(r), /× 1000 = 5000000000 base units/);
  assert.match(formatTreasury(r), /BACKED$/m);
});

test("rejects bad sources, missing accounts and asset decimals below USDC's", async () => {
  const rpc = fakeRpc(world(1n, 1n));
  await assert.rejects(treasuryStatus(rpc, { source: `sleeve:${SLEEVE}` }), /needs --mint/);
  await assert.rejects(treasuryStatus(rpc, { source: `vault:${SLEEVE}`, mint: NPCS }), /--source must be/);
  await assert.rejects(treasuryStatus(fakeRpc(new Map()), { source: `sleeve:${SLEEVE}`, mint: NPCS }), /mint or USDC account missing/);
  await assert.rejects(
    treasuryStatus(fakeRpc(world(1n, 1n, 2, 6)), { source: `sleeve:${SLEEVE}`, mint: NPCS }),
    /asset decimals below USDC decimals/,
  );
});

test("formats the treasury program's totals when present", () => {
  const text = formatTreasury({
    mode: "treasury",
    assetMint: NPCS,
    usdcAccount: SLEEVE,
    supplyBase: 1n,
    usdcMicros: 0n,
    scale: 1n,
    backed: false,
    slot: 7n,
    treasury: { total_deposited: 10n, total_redeemed: 9n, paused: true },
  });
  assert.match(text, /NOT BACKED/);
  assert.match(text, /deposited total 10 µUSDC/);
  assert.match(text, /paused +true/);
});
