// #127 seasoning crank: the HolderLots decoder agrees with credit-gate's
// pinned layout (lots.rs layout_read_by_the_seasoning_crank).
import assert from "node:assert/strict";
import { test } from "node:test";
import { AccountRole, address, generateKeyPairSigner, getAddressEncoder, type Address } from "@solana/kit";
import { loadIdl } from "../src/idl.ts";
import { CREDIT_GATE, HOLDER_LOTS_LEN, hasSeasonedLot, mergeExpiredIx, seasonAll } from "../src/seasoning.ts";
import { b64, offlineCtx } from "./support/accounts.ts";

const CLOCK = address("SysvarC1ock11111111111111111111111111111111");

function ledger(expiries: bigint[]): Uint8Array {
  const b = new Uint8Array(HOLDER_LOTS_LEN);
  const v = new DataView(b.buffer);
  b[84] = expiries.length;
  expiries.forEach((e, i) => v.setBigInt64(85 + 31 * i + 20, e, true));
  return b;
}

test("a ledger is due only once one of its live lots has seasoned", () => {
  assert.equal(hasSeasonedLot(ledger([]), 1_000n), false);
  assert.equal(hasSeasonedLot(ledger([2_000n, 3_000n]), 1_999n), false);
  assert.equal(hasSeasonedLot(ledger([2_000n, 3_000n]), 2_000n), true, "expiry is inclusive, like merge_expired");
  assert.equal(hasSeasonedLot(ledger([5_000n, 1_000n]), 1_500n), true, "any lot, not just the first");
});

test("slots past lot_count are ignored, and other account sizes are not ledgers", () => {
  const b = ledger([9_000n]);
  new DataView(b.buffer).setBigInt64(85 + 31 + 20, 1n, true); // stale slot 1
  assert.equal(hasSeasonedLot(b, 5_000n), false);
  assert.equal(hasSeasonedLot(new Uint8Array(100), 5_000n), false);
});

test("mergeExpiredIx matches credit-gate's merge_expired in the IDL", () => {
  const def = (loadIdl("credit_gate").instructions as { name: string; discriminator: number[]; accounts: { writable?: boolean; signer?: boolean }[]; args: unknown[] }[])
    .find((i) => i.name === "merge_expired")!;
  const lots = address("SysvarRent111111111111111111111111111111111"), mint = address("SysvarC1ock11111111111111111111111111111111");
  const ix = mergeExpiredIx(lots, mint);
  assert.equal(ix.programAddress, CREDIT_GATE);
  assert.deepEqual([...ix.data!], def.discriminator); // no args
  assert.equal(def.args.length, 0);
  assert.deepEqual(
    ix.accounts!.map((a) => [a.address, a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER]),
    [[lots, true], [mint, false]],
  );
  assert.deepEqual(def.accounts.map((a) => [!!a.writable, !!a.signer]), [[true, false], [false, false]]);
});

test("seasonAll sends merge_expired only for ledgers with a seasoned lot", async () => {
  const clock = new Uint8Array(40);
  new DataView(clock.buffer).setBigInt64(32, 2_000n, true);
  const mint = address("SysvarStakeHistory1111111111111111111111111");
  const [due, notDue] = [(await generateKeyPairSigner()).address, (await generateKeyPairSigner()).address].sort() as [Address, Address];
  const holderOf = (l: Uint8Array, h: Address) => (l.set(getAddressEncoder().encode(h), 40), l);
  const ledgers = [
    { pubkey: due, data: holderOf(ledger([1_500n]), due) },
    { pubkey: notDue, data: holderOf(ledger([9_000n]), notDue) },
  ];
  const { ctx, sent } = offlineCtx(await generateKeyPairSigner(), { [CLOCK]: [address("Sysvar1111111111111111111111111111111111111"), clock] }, {
    getProgramAccounts: () => ({ send: async () => ledgers.map((l) => ({ pubkey: l.pubkey, account: { data: [b64(l.data), "base64"] } })) }),
  });
  const out = await seasonAll(ctx, mint);
  assert.deepEqual(out.map((o) => [o.target, o.result]), [[`lots ${due}`, "failed"], [`lots ${notDue}`, "not-yet"]]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]![0]!.program, CREDIT_GATE);
  assert.deepEqual(sent[0]![0]!.metas.map((m) => [m.address, m.writable]), [[due, true], [mint, false]]);
});
