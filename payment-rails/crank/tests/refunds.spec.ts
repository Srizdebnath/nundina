// refundAll is the kill-the-crank guarantee: any wallet can refund every
// escrow the program would refund now. Drive it against an in-memory RPC
// (support/accounts.ts) and check, per escrow, the outcome and which rails
// instruction it signed: refund / refund_ask, or their escalated forms when
// an assigned keeper has missed its SLA and the caller names a USDC account.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, generateKeyPairSigner, type Address } from "@solana/kit";
import { refundAll } from "../src/crank.ts";
import { idl, PROGRAM_ID, type Struct } from "../src/idl.ts";
import { keeperPda, sessionKeeperPda } from "../src/pda.ts";
import { account, b64, offlineCtx } from "./support/accounts.ts";

const CLOCK = address("SysvarC1ock11111111111111111111111111111111");
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SESSION = address("SysvarRent111111111111111111111111111111111");
const USDC = address("SysvarStakeHistory1111111111111111111111111");
const ASSET = address("SysvarEpochSchedu1e111111111111111111111111");
const KEEPER_WALLET = address("SysvarS1otHashes111111111111111111111111111");
const ESCALATE_TO = address("Sysvar1nstructions1111111111111111111111111");
const NOW = 1_000n;

const nameOf = (data: Uint8Array) =>
  (idl.instructions as { name: string; discriminator: number[] }[]).find((i) => i.discriminator.every((b, k) => data[k] === b))?.name;

interface Row { escrow: Address; owner: Address; fields: Struct; usdc?: boolean; asset?: boolean; gone?: boolean }

async function run(session: Struct, rows: Row[], opts: { keeperDueAt?: bigint; escalateTo?: Address } = {}) {
  const clock = new Uint8Array(40);
  new DataView(clock.buffer).setBigInt64(32, NOW, true);
  const accounts: Record<string, [Address, Uint8Array]> = {
    [CLOCK]: [address("Sysvar1111111111111111111111111111111111111"), clock],
    [SESSION]: [PROGRAM_ID, account("CashSession", { usdc_mint: USDC, asset_mint: ASSET, reveal_end: 500n, settle_deadline: 2_000n, ...session })],
    [USDC]: [TOKEN, new Uint8Array()],
    [ASSET]: [TOKEN, new Uint8Array()],
  };
  for (const r of rows) if (!r.gone) accounts[r.escrow] = [PROGRAM_ID, account("Escrow", { session: SESSION, owner: r.owner, ...r.fields })];
  if (opts.keeperDueAt !== undefined) {
    const keeper = await keeperPda(KEEPER_WALLET);
    accounts[await sessionKeeperPda(SESSION)] = [PROGRAM_ID, account("SessionKeeper", { session: SESSION, keeper, due_at: opts.keeperDueAt })];
    accounts[keeper] = [PROGRAM_ID, account("Keeper", { wallet: KEEPER_WALLET })];
  }
  const tokenAccounts = (owner: Address, { mint }: { mint: Address }) => ({
    send: async () => {
      const r = rows.find((x) => x.owner === owner)!;
      const has = mint === USDC ? r.usdc !== false : r.asset !== false;
      return { value: has ? [{ pubkey: owner }] : [] };
    },
  });
  const programAccounts = () => ({
    send: async () => rows.map((r) => ({ pubkey: r.escrow, account: { data: [b64(account("Escrow", { session: SESSION, owner: r.owner, ...r.fields })), "base64"] } })),
  });
  const { ctx, sent } = offlineCtx(await generateKeyPairSigner(), accounts, {
    getTokenAccountsByOwner: tokenAccounts,
    getProgramAccounts: programAccounts,
  });
  const out = await refundAll(ctx, SESSION, { escalateTo: opts.escalateTo });
  return { out, signed: sent.map((tx) => tx.map((i) => nameOf(i.data))) };
}

// Fresh keys; escrows sorted, the order refundAll walks them in.
const key = async () => (await generateKeyPairSigner()).address;
const E = (await Promise.all([key(), key(), key(), key()])).sort();
const O = await Promise.all([key(), key(), key(), key()]);

test("open session before reveal end: nothing is refundable, nothing is signed", async () => {
  const late = await run({ status: "Open", reveal_end: 5_000n, settle_deadline: 9_000n }, [
    { escrow: E[0]!, owner: O[0]!, fields: { side: "Buy", revealed: false } },
    { escrow: E[1]!, owner: O[1]!, fields: { side: "Sell", revealed: true } },
  ]);
  assert.deepEqual(late.out.map((o) => [o.result, o.detail]), [["not-yet", "reveals open"], ["not-yet", "awaiting settlement"]]);
  assert.deepEqual(late.signed, []);
});

test("failed session: bids sign refund, asks sign refund_ask; missing token accounts skip", async () => {
  const { out, signed } = await run({ status: "Failed", failed_at: 400n }, [
    { escrow: E[0]!, owner: O[0]!, fields: { side: "Buy" } },
    { escrow: E[1]!, owner: O[1]!, fields: { side: "Sell" } },
    { escrow: E[2]!, owner: O[2]!, fields: { side: "Buy" }, usdc: false },
    { escrow: E[3]!, owner: O[3]!, fields: { side: "Sell" }, asset: false },
  ]);
  assert.deepEqual(out.map((o) => o.result), ["failed", "failed", "skipped", "skipped"]);
  assert.equal(out[2]!.detail, "owner has no USDC account to refund into");
  assert.equal(out[3]!.detail, "owner has no asset account to return asset into");
  assert.deepEqual(signed, [["refund"], ["refund_ask"]]);
});

test("an escrow closed while we were sending is already-done, not failed", async () => {
  const { out } = await run({ status: "Settled" }, [{ escrow: E[0]!, owner: O[0]!, fields: { side: "Buy" }, gone: true }]);
  assert.deepEqual([out[0]!.result, out[0]!.detail], ["already-done", "refunded concurrently"]);
});

test("keeper SLA missed + escalate-to: the escalated forms; otherwise the plain ones", async () => {
  const rows: Row[] = [
    { escrow: E[0]!, owner: O[0]!, fields: { side: "Buy" } },
    { escrow: E[1]!, owner: O[1]!, fields: { side: "Sell" } },
  ];
  const missed = await run({ status: "Failed" }, rows, { keeperDueAt: NOW, escalateTo: ESCALATE_TO });
  assert.deepEqual(missed.signed, [["refund_escalated"], ["refund_ask_escalated"]]);
  const inSla = await run({ status: "Failed" }, rows, { keeperDueAt: NOW + 1n, escalateTo: ESCALATE_TO });
  assert.deepEqual(inSla.signed, [["refund"], ["refund_ask"]]);
  const noTarget = await run({ status: "Failed" }, rows, { keeperDueAt: NOW });
  assert.deepEqual(noTarget.signed, [["refund"], ["refund_ask"]]);
});
