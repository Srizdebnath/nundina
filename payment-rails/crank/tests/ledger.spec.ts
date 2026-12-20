// R4 reconciliation (ledger.ts) against an in-memory RPC: accounts are built
// from the IDL with the crank's own encoder, so the test reads the same bytes
// the program writes. Clean books pass; every kind of gap fails or warns.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, getBase58Decoder, type Address } from "@solana/kit";
import type { R } from "../src/chain.ts";
import { encode, idl, PROGRAM_ID, type Struct } from "../src/idl.ts";
import { formatReport, reconcileFacility, reconcileSession } from "../src/ledger.ts";

type T = string | { defined: { name: string } } | { array: [unknown, number] } | { option: unknown } | { vec: unknown };
const types = new Map((idl.types as { name: string; type: { kind: string; fields?: { name: string; type: T }[]; variants?: { name: string }[] } }[]).map((t) => [t.name, t]));
const ZERO_KEY = address("11111111111111111111111111111111");

/** A zero value of any IDL type (first variant for enums). */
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

function account(name: string, fields: Struct): Uint8Array {
  const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === name)!.discriminator;
  const value = { ...(zero({ defined: { name } }) as Struct), ...fields };
  return Uint8Array.from([...disc, ...encode({ defined: { name } }, value as never)]);
}

const SESSION = address("SysvarC1ock11111111111111111111111111111111");
const BUY = address("SysvarRent111111111111111111111111111111111");
const SELL = address("SysvarRecentB1ockHashes11111111111111111111");
const V_BUY = address("SysvarStakeHistory1111111111111111111111111");
const V_SELL = address("SysvarEpochSchedu1e111111111111111111111111");
const A_SELL = address("SysvarS1otHashes111111111111111111111111111");
const RECEIPT = address("Sysvar1nstructions1111111111111111111111111");

interface World {
  session: Struct;
  escrows: [Address, Struct][];
  receipts: [Address, Struct][];
  balances: Record<string, bigint>;
}

function fakeRpc(w: World): R {
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
  const b58 = getBase58Decoder();
  const discOf = (name: string) => b58.decode(Uint8Array.from((idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === name)!.discriminator));
  const send = <V>(v: V) => ({ send: async () => v });
  return {
    getAccountInfo: (a: Address) =>
      send({ value: a === SESSION ? { owner: PROGRAM_ID, data: [b64(account("CashSession", w.session)), "base64"] } : null }),
    getProgramAccounts: (_p: Address, o: { filters: { memcmp: { bytes: string } }[] }) => {
      const disc = o.filters[0]!.memcmp.bytes;
      const [name, rows] = disc === discOf("Escrow") ? ["Escrow", w.escrows] as const : ["FillReceipt", w.receipts] as const;
      return send(rows.map(([pubkey, f]) => ({ pubkey, account: { data: [b64(account(name, f)), "base64"] } })));
    },
    getTokenAccountBalance: (a: Address) => ({
      send: async () => {
        if (!(a in w.balances)) throw new Error("no account");
        return { value: { amount: String(w.balances[a]) } };
      },
    }),
  } as unknown as R;
}

const clean = (): World => ({
  session: { open_escrows: 2, total_cash: 1_000n, total_bonds: 20n, total_asset: 5n, fills_settled: 1, volume_settled: 3n, gross_settled: 300n },
  escrows: [
    [BUY, { session: SESSION, owner: BUY, vault: V_BUY, side: "Buy", cash: 1_000n, bond: 10n }],
    [SELL, { session: SESSION, owner: SELL, vault: V_SELL, side: "Sell", asset: 5n, asset_vault: A_SELL, bond: 10n }],
  ],
  receipts: [[RECEIPT, { session: SESSION, qty: 3n, split: { gross: 300n, fee: 0n, to_reserve: 30n, to_seller: 270n } }]],
  balances: { [V_BUY]: 1_010n, [V_SELL]: 10n, [A_SELL]: 5n },
});

const run = (w: World) => reconcileSession(fakeRpc(w), SESSION);
const bad = (r: Awaited<ReturnType<typeof run>>) => r.checks.filter((c) => !c.ok).map((c) => c.name);

test("clean books reconcile with no warnings", async () => {
  const r = await run(clean());
  assert.deepEqual(bad(r), []);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, []);
  assert.match(formatReport(r), /^✅ session /);
});

test("a vault one micro short fails", async () => {
  const w = clean();
  w.balances[V_BUY] = 1_009n;
  const r = await run(w);
  assert.equal(r.ok, false);
  assert.equal(bad(r).length, 1);
  assert.match(bad(r)[0]!, /≥ cash \+ bond/);
  assert.match(formatReport(r), /BAD .*expected 1010, actual 1009/);
});

test("a missing asset vault fails; donated dust only warns", async () => {
  const w = clean();
  delete w.balances[A_SELL];
  w.balances[V_BUY] = 1_015n;
  const r = await run(w);
  assert.deepEqual(bad(r).map((n) => n.startsWith("asset vault")), [true]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0]!, /holds 5 donated micro-USDC/);
});

test("a booked shortfall is never clean", async () => {
  const w = clean();
  w.session.total_cash_shortfall = 1n;
  const r = await run(w);
  assert.deepEqual(bad(r), ["no cash shortfall booked (session.total_cash_shortfall)"]);
});

test("session totals and receipt splits must add up", async () => {
  const w = clean();
  w.session.total_bonds = 21n;
  w.receipts[0]![1].split = { gross: 300n, fee: 1n, to_reserve: 30n, to_seller: 270n };
  const r = await run(w);
  assert.equal(bad(r).length, 2);
  assert.ok(bad(r).some((n) => n.includes("Σ escrow.bond")));
  assert.ok(bad(r).some((n) => n.includes("seller+fee+reserve = gross")));
});

// ── facility: vault = funded − principal outstanding + interest collected ──

const FACILITY = address("SysvarFees111111111111111111111111111111111");
const F_VAULT = address("SysvarRewards111111111111111111111111111111");

function facilityRpc(facility: Struct, advances: Struct[], vault: bigint): R {
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
  const send = <V>(v: V) => ({ send: async () => v });
  return {
    getAccountInfo: (a: Address) =>
      send({ value: a === FACILITY ? { owner: PROGRAM_ID, data: [b64(account("Facility", facility)), "base64"] } : null }),
    getProgramAccounts: () => send(advances.map((f, i) => ({ pubkey: [BUY, SELL, RECEIPT][i]!, account: { data: [b64(account("Advance", f)), "base64"] } }))),
    getTokenAccountBalance: () => send({ value: { amount: String(vault) } }),
  } as unknown as R;
}

const facility = { vault: F_VAULT, total_funded: 10_000n, principal_outstanding: 4_000n, interest_collected: 25n };
const advances = [{ facility: FACILITY, principal: 3_000n }, { facility: FACILITY, principal: 1_000n }];

test("facility: balanced vault and advances reconcile", async () => {
  const r = await reconcileFacility(facilityRpc(facility, advances, 6_025n), FACILITY);
  assert.equal(r.ok, true);
  assert.deepEqual(r.warnings, []);
});

test("facility: a short vault or a drifted principal fails, a surplus warns", async () => {
  const short = await reconcileFacility(facilityRpc(facility, advances, 6_024n), FACILITY);
  assert.deepEqual(bad(short), ["vault ≥ funded − outstanding + interest"]);
  const drift = await reconcileFacility(facilityRpc(facility, advances.slice(0, 1), 6_025n), FACILITY);
  assert.deepEqual(bad(drift), ["Σ advance.principal = facility.principal_outstanding"]);
  const extra = await reconcileFacility(facilityRpc(facility, advances, 6_030n), FACILITY);
  assert.equal(extra.ok, true);
  assert.match(extra.warnings[0]!, /holds 5 unaccounted micro-USDC/);
});

test("facility: a missing facility account throws", async () => {
  await assert.rejects(reconcileFacility(facilityRpc(facility, [], 0n), BUY), /not found/);
});
