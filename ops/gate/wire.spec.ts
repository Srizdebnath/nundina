// Offline: wire.ts hand-encodes credit-gate instructions. Pin each builder to
// the synced credit-gate IDL (client/src/idl, refreshed from `anchor build`):
// account count and order of writable/signer flags, discriminator, arg layout.
// The localnet test (test-localnet.sh) runs them for real; this runs in CI.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { appendLotIx, GATE, registerCustodianIx, validateIx } from "./wire.ts";

interface IdlAcc { name: string; writable?: boolean; signer?: boolean; accounts?: IdlAcc[] }
interface IdlIx { name: string; discriminator: number[]; accounts: IdlAcc[] }
const idl = JSON.parse(readFileSync(new URL("../../client/src/idl/credit_gate.json", import.meta.url), "utf8")) as {
  instructions: IdlIx[];
  types: { name: string; type: { variants?: { name: string }[] } }[];
};
const flat = (as: IdlAcc[]): IdlAcc[] => as.flatMap((a) => (a.accounts ? flat(a.accounts) : [a]));

function matchesIdl(ix: TransactionInstruction, name: string) {
  const def = idl.instructions.find((i) => i.name === name)!;
  const accs = flat(def.accounts);
  assert.ok(ix.programId.equals(GATE));
  assert.equal(ix.keys.length, accs.length, `${name}: account count`);
  accs.forEach((a, i) => {
    assert.equal(ix.keys[i]!.isWritable, !!a.writable, `${name}.${a.name} writable`);
    assert.equal(ix.keys[i]!.isSigner, !!a.signer, `${name}.${a.name} signer`);
  });
  assert.deepEqual([...ix.data.subarray(0, 8)], def.discriminator, `${name}: discriminator`);
}

const key = () => Keypair.generate().publicKey;
const payer = key(), mint = key(), wallet = key(), custodian = key();

test("validate matches the IDL; the arg is the owner pubkey", () => {
  const ix = validateIx(payer, mint, wallet, Buffer.alloc(16, 7));
  matchesIdl(ix, "validate");
  assert.deepEqual(ix.data.subarray(8), wallet.toBuffer());
  assert.ok(ix.keys[8]!.pubkey.equals(mint));
  assert.ok(ix.keys[9]!.pubkey.equals(payer));
});

test("append_lot matches the IDL and encodes a PrimaryMint ISSUANCE lot", () => {
  const ix = appendLotIx(payer, mint, wallet, 1_000_000n);
  matchesIdl(ix, "append_lot");
  const variants = idl.types.find((t) => t.name === "LotSource")!.type.variants!.map((v) => v.name);
  assert.equal(variants[ix.data[16]!], "PrimaryMint");
  assert.equal(ix.data.readBigUInt64LE(8), 1_000_000n);
  assert.deepEqual([...ix.data.subarray(16)], [0, 0, 3]); // source, affiliate = false, exemption ISSUANCE
});

test("register_custodian matches the IDL; the arg is the custodian pubkey", () => {
  const ix = registerCustodianIx(payer, mint, custodian);
  matchesIdl(ix, "register_custodian");
  assert.deepEqual(ix.data.subarray(8), custodian.toBuffer());
});

test("every credit-gate seed literal in wire.ts is a seed in credit-gate's source", () => {
  const dir = new URL("../../programs/credit-gate/src/", import.meta.url);
  const rust = (readdirSync(dir, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".rs"))
    .map((f) => readFileSync(new URL(f.replaceAll("\\", "/"), dir), "utf8"))
    .join("\n");
  // Lower-case literals are credit-gate's; MINT_CONFIG / FLAG_ACCOUNT are Token ACL's.
  const used = [...readFileSync(new URL("./wire.ts", import.meta.url), "utf8").matchAll(/pda\(\["([a-z_]+)"/g)].map((m) => m[1]!);
  assert.ok(used.length >= 10, `found only ${used.length} seeds`);
  assert.deepEqual(used.filter((s) => !rust.includes(`b"${s}"`)), []);
});
