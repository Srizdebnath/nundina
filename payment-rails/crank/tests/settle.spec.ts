// settlePlan (the DvP settlement loop) against an in-memory RPC: fills run in
// index order, one per transaction; an existing receipt is resumed past;
// maxSends stops the crank (the kill-the-crank drill); a fill without token
// accounts or a gate-admitted buyer is skipped and the rest continue. The
// signed instruction is decoded: settle_fill with every account the IDL
// lists (rails + credit-gate) and the fill's index, qty and price.
// finish (the operator closing settlement) is a no-op once not Open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, generateKeyPairSigner, type Address } from "@solana/kit";
import { finish, settlePlan, type FillPlan } from "../src/crank.ts";
import { PROGRAM_ID } from "../src/idl.ts";
import { holderLinkPda } from "../src/gate.ts";
import { receiptPda } from "../src/pda.ts";
import { CREDIT_GATE } from "../src/seasoning.ts";
import { account, idlAccountCount, instructionName, offlineCtx } from "./support/accounts.ts";

const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const SESSION = address("SysvarRent111111111111111111111111111111111");
const USDC = address("SysvarStakeHistory1111111111111111111111111");
const ASSET = address("SysvarEpochSchedu1e111111111111111111111111");


const key = async () => (await generateKeyPairSigner()).address;

async function run(plan: FillPlan[], o: { receipts?: number[]; admitted?: Address[]; noTokens?: Address[]; maxSends?: number } = {}) {
  const accounts: Record<string, [Address, Uint8Array]> = {
    [SESSION]: [PROGRAM_ID, account("CashSession", { usdc_mint: USDC, asset_mint: ASSET })],
    [USDC]: [TOKEN, new Uint8Array()],
    [ASSET]: [TOKEN, new Uint8Array()],
  };
  for (const i of o.receipts ?? []) accounts[await receiptPda(SESSION, i)] = [PROGRAM_ID, new Uint8Array(8)];
  for (const b of o.admitted ?? []) accounts[await holderLinkPda(ASSET, b)] = [CREDIT_GATE, new Uint8Array(200).fill(9)];
  const { ctx, sent } = offlineCtx(await generateKeyPairSigner(), accounts, {
    getTokenAccountsByOwner: (owner: Address) => ({
      send: async () => ({ value: o.noTokens?.includes(owner) ? [] : [{ pubkey: owner }] }),
    }),
  });
  const out = await settlePlan(ctx, SESSION, await generateKeyPairSigner(), plan, { maxSends: o.maxSends });
  return { out: out.map((x) => [x.target, x.result, x.detail]), sent: sent.map((tx) => tx[0]!) };
}

test("each fill signs one settle_fill with every IDL account and its index, qty and price", async () => {
  const [buyer, seller] = [await key(), await key()];
  const { out, sent } = await run([{ index: 7, buyer, seller, qty: 3n, price: 980_000n }], { admitted: [buyer] });
  assert.deepEqual(out.map(([t, r]) => [t, r]), [["fill #7", "failed"]]);
  assert.equal(sent.length, 1);
  assert.equal(instructionName(sent[0]!.data), "settle_fill");
  assert.equal(sent[0]!.accounts, idlAccountCount("settle_fill"));
  const args = new DataView(sent[0]!.data.buffer, sent[0]!.data.byteOffset + 8);
  assert.deepEqual([args.getUint32(0, true), args.getBigUint64(4, true), args.getBigUint64(12, true)], [7, 3n, 980_000n]);
});

test("index order, resume past existing receipts, maxSends stops the rest", async () => {
  const b = await key(), s = await key();
  const plan = [3, 1, 2, 4].map((index) => ({ index, buyer: b, seller: s, qty: 1n, price: 1n }));
  const { out, sent } = await run(plan, { receipts: [1], admitted: [b], maxSends: 2 });
  assert.deepEqual(out.map(([t, r]) => [t, r]), [
    ["fill #1", "already-done"],
    ["fill #2", "failed"],
    ["fill #3", "failed"],
    ["fill #4", "skipped"],
  ]);
  assert.equal(out[3]![2], "crank stopped (maxSends)");
  assert.equal(sent.length, 2);
});

test("a fill missing token accounts or a gate-admitted buyer is skipped; the rest continue", async () => {
  const [b1, b2, b3, s] = [await key(), await key(), await key(), await key()];
  const { out, sent } = await run(
    [
      { index: 1, buyer: b1, seller: s, qty: 1n, price: 1n },
      { index: 2, buyer: b2, seller: s, qty: 1n, price: 1n },
      { index: 3, buyer: b3, seller: s, qty: 1n, price: 1n },
    ],
    { admitted: [b1, b3], noTokens: [b2] },
  );
  assert.deepEqual(out.map(([, r]) => r), ["failed", "skipped", "failed"]);
  assert.equal(out[1]![2], "seller USDC or buyer asset account missing");
  assert.equal(sent.length, 2);
  const gateless = await run([{ index: 1, buyer: b2, seller: s, qty: 1n, price: 1n }]);
  assert.deepEqual(gateless.out[0]!.slice(1), ["skipped", "buyer not admitted by credit-gate (no holder link)"]);
  assert.equal(gateless.sent.length, 0);
});

test("finish signs finish_session only while the session is Open", async () => {
  for (const [status, result, names] of [["Open", "failed", ["finish_session"]], ["Settled", "already-done", []]] as const) {
    const { ctx, sent } = offlineCtx(await generateKeyPairSigner(), {
      [SESSION]: [PROGRAM_ID, account("CashSession", { status })],
    });
    const o = await finish(ctx, SESSION, await generateKeyPairSigner());
    assert.equal(o.result, result);
    assert.deepEqual(sent.map((tx) => instructionName(tx[0]!.data)), names);
    if (status === "Open") assert.equal(sent[0]![0]!.accounts, idlAccountCount("finish_session"));
  }
});
