// keeper.ts (register / top-up / assign / release / withdraw) has only run
// against devnet. Drive each command offline: an in-memory RPC serves the
// accounts it reads (built from the IDL with the crank's own encoder), and
// the blockhash fetch fails with a program error so nothing is signed or
// sent. Reaching that fetch proves the instruction was built: ix() throws
// first on any account or argument the IDL wants and the command left out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, generateKeyPairSigner, type Address } from "@solana/kit";
import { encode, idl, PROGRAM_ID, type Struct } from "../src/idl.ts";
import { assignKeeper, registerKeeper, releaseAssignment, topUpKeeper, withdrawKeeper } from "../src/keeper.ts";
import { configPda, keeperPda, sessionKeeperPda } from "../src/pda.ts";
import type { Ctx } from "../src/send.ts";

type T = string | { defined: { name: string } } | { array: [unknown, number] } | { option: unknown } | { vec: unknown };
const types = new Map((idl.types as { name: string; type: { kind: string; fields?: { name: string; type: T }[]; variants?: { name: string }[] } }[]).map((t) => [t.name, t]));
const ZERO_KEY = address("11111111111111111111111111111111");
const TOKEN_2022 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const USDC = address("SysvarRent111111111111111111111111111111111");
const KEEPER_TOKEN = address("SysvarC1ock11111111111111111111111111111111");
const VAULT = address("SysvarStakeHistory1111111111111111111111111");
const SESSION = address("SysvarEpochSchedu1e111111111111111111111111");
const OPERATOR = address("SysvarS1otHashes111111111111111111111111111");

function zero(t: T): unknown {
  if (typeof t === "string") return t === "pubkey" ? ZERO_KEY : t === "bool" ? false : 0n;
  if ("defined" in t) {
    const d = types.get(t.defined.name)!;
    if (d.type.kind === "enum") return d.type.variants![0]!.name;
    return Object.fromEntries(d.type.fields!.map((f) => [f.name, zero(f.type)]));
  }
  if ("option" in t) return null;
  if ("vec" in t) return [];
  return Array.from({ length: t.array[1] }, () => zero(t.array[0] as T));
}

function account(name: string, fields: Struct): string {
  const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === name)!.discriminator;
  const value = { ...(zero({ defined: { name } }) as Struct), ...fields };
  return Buffer.from([...disc, ...encode({ defined: { name } }, value as never)]).toString("base64");
}

/** accounts: address → [owner, base64 data]. Counts blockhash fetches. */
async function world(accounts: (payer: Address) => Promise<Record<string, [Address, string]>>) {
  const payer = await generateKeyPairSigner();
  const map = await accounts(payer.address);
  const seen = { blockhash: 0 };
  const rpc = {
    getAccountInfo: (a: Address) => ({
      send: async () => ({ value: map[a] ? { owner: map[a]![0], data: [map[a]![1], "base64"] } : null }),
    }),
    getRecentPrioritizationFees: () => ({ send: async () => [] }),
    getLatestBlockhash: () => ({
      send: async () => {
        seen.blockhash++;
        throw new Error("Transaction simulation failed: custom program error: 0x1770");
      },
    }),
  };
  const ctx = {
    rpc, rpcSubscriptions: {}, payer, maxAttempts: 3, baseDelayMs: 0, log: () => {},
    fee: { minMicroLamports: 1n, maxMicroLamports: 10n, percentile: 50, retryFloorMicroLamports: 1n, jitterPct: 0 },
  } as unknown as Ctx;
  return { ctx, seen, payer };
}

const withConfig = async (): Promise<Record<string, [Address, string]>> => ({
  [await configPda()]: [PROGRAM_ID, account("RailsConfig", { usdc_mint: USDC })],
  [USDC]: [TOKEN_2022, ""],
});

test("register, top-up and withdraw build their instructions from the on-chain config and keeper", async () => {
  const { ctx, seen } = await world(async (me) => ({
    ...(await withConfig()),
    [await keeperPda(me)]: [PROGRAM_ID, account("Keeper", { wallet: me, vault: VAULT })],
  }));
  for (const run of [() => registerKeeper(ctx, 5_000_000n, KEEPER_TOKEN), () => topUpKeeper(ctx, 1n, KEEPER_TOKEN), () => withdrawKeeper(ctx, KEEPER_TOKEN)]) {
    const before = seen.blockhash;
    const o = await run();
    assert.equal(o.result, "failed");
    assert.equal(seen.blockhash, before + 1, "a program error is not retried");
  }
});

test("assign and release build their instructions", async () => {
  const keeperWallet = address("Sysvar1nstructions1111111111111111111111111");
  const { ctx, seen } = await world(async () => ({
    [SESSION]: [PROGRAM_ID, account("CashSession", { operator: OPERATOR })],
    [await sessionKeeperPda(SESSION)]: [PROGRAM_ID, account("SessionKeeper", { session: SESSION, keeper: await keeperPda(keeperWallet) })],
  }));
  const operator = await generateKeyPairSigner();
  assert.equal((await assignKeeper(ctx, SESSION, operator, keeperWallet)).result, "failed");
  assert.equal((await releaseAssignment(ctx, SESSION)).result, "failed");
  assert.equal(seen.blockhash, 2);
});

test("guards: no config, not registered, no assignment", async () => {
  const { ctx, seen } = await world(async () => ({}));
  await assert.rejects(registerKeeper(ctx, 1n, KEEPER_TOKEN), /rails config not found/);
  await assert.rejects(topUpKeeper(ctx, 1n, KEEPER_TOKEN), /not a registered keeper/);
  const o = await releaseAssignment(ctx, SESSION);
  assert.deepEqual([o.result, o.detail], ["skipped", "no keeper assignment"]);
  assert.equal(seen.blockhash, 0);
});
