// distribute (the tranche-engine coupon run) against an in-memory RPC. The
// tranche `distribute` instruction forwards rails `DistributeCoupon`'s
// accounts as remaining accounts, a list distributeIx builds by hand; pin
// it to the rails IDL (order, writability, the derived addresses) plus the
// trailing EngineGrant of the tranche signer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, generateKeyPairSigner, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { distribute, railsPeriodId, tranche, TRANCHE } from "../src/distribute.ts";
import { idl, PROGRAM_ID } from "../src/idl.ts";
import { configPda, couponPda, destinationPda } from "../src/pda.ts";
import { account, offlineCtx } from "./support/accounts.ts";

const CLOCK = address("SysvarC1ock11111111111111111111111111111111");
const TOKEN = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const key = async () => (await generateKeyPairSigner()).address;

type Acc = { name: string; writable?: boolean; accounts?: Acc[] };
const flat = (as: Acc[]): Acc[] => as.flatMap((a) => (a.accounts ? flat(a.accounts) : [a]));
const ixDef = (i: { instructions: unknown }, name: string) => (i.instructions as { name: string; accounts: Acc[] }[]).find((x) => x.name === name)!;
const tokenAccount = (owner: Address) => {
  const b = new Uint8Array(165);
  b.set(getAddressEncoder().encode(owner), 32);
  return b;
};

async function setup(state: string) {
  const [pool, cash, usdc, fee, reserve, seniorTok, juniorTok, seniorOwner, juniorOwner] = (await Promise.all(Array.from({ length: 9 }, key))) as [Address, Address, Address, Address, Address, Address, Address, Address, Address];
  const clock = new Uint8Array(40);
  new DataView(clock.buffer).setBigInt64(32, 10_000n, true);
  const accounts: Record<string, [Address, Uint8Array]> = {
    [CLOCK]: [address("Sysvar1111111111111111111111111111111111111"), clock],
    [pool]: [TRANCHE, account("Pool", { pool_id: 3, cash, state, periods: 5, last_distribution: 1n, params: { senior_payee_token: seniorTok, junior_payee_token: juniorTok } }, tranche)],
    [await configPda()]: [PROGRAM_ID, account("RailsConfig", { usdc_mint: usdc, fee_receiver: fee, reserve })],
    [usdc]: [TOKEN, new Uint8Array()],
    [seniorTok]: [TOKEN, tokenAccount(seniorOwner)],
    [juniorTok]: [TOKEN, tokenAccount(juniorOwner)],
  };
  const payer = await generateKeyPairSigner();
  const { ctx, sent } = offlineCtx(payer, accounts, {
    getTokenAccountsByOwner: (owner: Address) => ({ send: async () => ({ value: owner === payer.address ? [{ pubkey: owner }] : [] }) }),
  });
  return { ctx, sent, payer, pool, a: { cash, usdc, fee, reserve, seniorTok, juniorTok, seniorOwner, juniorOwner } };
}

test("the forwarded DistributeCoupon accounts match the rails IDL, then the EngineGrant", async () => {
  const { ctx, sent, payer, pool, a } = await setup("Active");
  const o = await distribute(ctx, pool, 1_000_000n, payer);
  assert.equal(o.result, "failed");
  assert.equal(sent.length, 1);
  const ix = sent[0]![0]!;
  assert.equal(ix.program, TRANCHE);
  const own = flat(ixDef(tranche.idl, "distribute").accounts).length;
  const rails = flat(ixDef(idl, "distribute_coupon").accounts);
  const tail = ix.metas.slice(own);
  assert.equal(tail.length, rails.length + 1, "13 rails accounts + EngineGrant");

  const [signer] = await getProgramDerivedAddress({ programAddress: TRANCHE, seeds: [new TextEncoder().encode("te_signer")] });
  const [grant] = await getProgramDerivedAddress({ programAddress: PROGRAM_ID, seeds: [new TextEncoder().encode("engine"), getAddressEncoder().encode(signer)] });
  const want: Record<string, Address> = {
    config: await configPda(),
    receipt: await couponPda(signer, railsPeriodId(3, 5)),
    source: a.cash,
    fee_receiver: a.fee,
    reserve: a.reserve,
    senior_destination: await destinationPda(a.seniorOwner),
    senior_token: a.seniorTok,
    junior_destination: await destinationPda(a.juniorOwner),
    junior_token: a.juniorTok,
    usdc_mint: a.usdc,
    operator: signer,
  };
  rails.forEach((acc, i) => {
    if (want[acc.name]) assert.equal(tail[i]!.address, want[acc.name], acc.name);
    // Writability is per address in a compiled message, so only a writable
    // IDL account can be checked exactly; a read-only one must not be
    // writable unless the same address is writable elsewhere.
    if (acc.writable) assert.ok(tail[i]!.writable, `${acc.name} must be writable`);
  });
  assert.equal(tail.at(-1)!.address, grant);
});

test("a pool that is not Active or Amortizing is skipped, nothing signed", async () => {
  const { ctx, sent, payer, pool } = await setup("Standstill");
  const o = await distribute(ctx, pool, 1n, payer);
  assert.deepEqual([o.result, o.detail], ["skipped", "pool is Standstill"]);
  assert.equal(sent.length, 0);
});
