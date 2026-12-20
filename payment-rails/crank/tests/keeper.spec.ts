// keeper.ts (register / top-up / assign / release / withdraw) has only run
// against devnet. Drive each command offline: an in-memory RPC serves the
// accounts it reads and fails the blockhash fetch (support/accounts.ts), so
// nothing is signed or sent. Reaching that fetch proves the instruction was
// built: ix() throws first on any account or argument the IDL wants and the
// command left out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, generateKeyPairSigner, type Address } from "@solana/kit";
import { PROGRAM_ID } from "../src/idl.ts";
import { assignKeeper, registerKeeper, releaseAssignment, topUpKeeper, withdrawKeeper } from "../src/keeper.ts";
import { configPda, keeperPda, sessionKeeperPda } from "../src/pda.ts";
import { account, idlAccountCount, instructionName, offlineCtx } from "./support/accounts.ts";

const TOKEN_2022 = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const USDC = address("SysvarRent111111111111111111111111111111111");
const KEEPER_TOKEN = address("SysvarC1ock11111111111111111111111111111111");
const VAULT = address("SysvarStakeHistory1111111111111111111111111");
const SESSION = address("SysvarEpochSchedu1e111111111111111111111111");
const OPERATOR = address("SysvarS1otHashes111111111111111111111111111");

type Accounts = Record<string, [Address, Uint8Array]>;
async function world(accounts: (payer: Address) => Promise<Accounts>) {
  const payer = await generateKeyPairSigner();
  return offlineCtx(payer, await accounts(payer.address));
}

const withConfig = async (): Promise<Accounts> => ({
  [await configPda()]: [PROGRAM_ID, account("RailsConfig", { usdc_mint: USDC })],
  [USDC]: [TOKEN_2022, new Uint8Array()],
});

/** Each signed transaction as [instruction name, account count]. */
const signed = (sent: { data: Uint8Array; accounts: number }[][]) => sent.map((tx) => tx.map((i) => [instructionName(i.data), i.accounts]));
const expect = (...names: string[]) => names.map((n) => [[n, idlAccountCount(n)]]);

test("register, top-up and withdraw sign their instructions with every IDL account", async () => {
  const { ctx, seen, sent } = await world(async (me) => ({
    ...(await withConfig()),
    [await keeperPda(me)]: [PROGRAM_ID, account("Keeper", { wallet: me, vault: VAULT })],
  }));
  for (const run of [() => registerKeeper(ctx, 5_000_000n, KEEPER_TOKEN), () => topUpKeeper(ctx, 1n, KEEPER_TOKEN), () => withdrawKeeper(ctx, KEEPER_TOKEN)]) {
    const before = seen.blockhash;
    const o = await run();
    assert.equal(o.result, "failed");
    assert.equal(seen.blockhash, before + 1, "a program error is not retried");
  }
  assert.deepEqual(signed(sent), expect("register_keeper", "top_up_keeper", "withdraw_keeper"));
  // register_keeper's one arg: the bond, u64 LE after the discriminator.
  assert.equal(new DataView(sent[0]![0]!.data.buffer, sent[0]![0]!.data.byteOffset).getBigUint64(8, true), 5_000_000n);
});

test("assign and release sign their instructions with every IDL account", async () => {
  const keeperWallet = address("Sysvar1nstructions1111111111111111111111111");
  const { ctx, seen, sent } = await world(async () => ({
    [SESSION]: [PROGRAM_ID, account("CashSession", { operator: OPERATOR })],
    [await sessionKeeperPda(SESSION)]: [PROGRAM_ID, account("SessionKeeper", { session: SESSION, keeper: await keeperPda(keeperWallet) })],
  }));
  const operator = await generateKeyPairSigner();
  assert.equal((await assignKeeper(ctx, SESSION, operator, keeperWallet)).result, "failed");
  assert.equal((await releaseAssignment(ctx, SESSION)).result, "failed");
  assert.equal(seen.blockhash, 2);
  assert.deepEqual(signed(sent), expect("assign_keeper", "release_assignment"));
});

test("guards: no config, not registered, no assignment", async () => {
  const { ctx, seen } = await world(async () => ({}));
  await assert.rejects(registerKeeper(ctx, 1n, KEEPER_TOKEN), /rails config not found/);
  await assert.rejects(topUpKeeper(ctx, 1n, KEEPER_TOKEN), /not a registered keeper/);
  const o = await releaseAssignment(ctx, SESSION);
  assert.deepEqual([o.result, o.detail], ["skipped", "no keeper assignment"]);
  assert.equal(seen.blockhash, 0);
});
