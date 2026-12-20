// Offline: the treasury hand-over (Squads proposal #5) was built from
// treasuryPdas() and treasuryStatus(). Re-derive both and compare with the
// recorded, already-approved proposal, and pin the seeds to npcs-treasury's
// own constants. Also pin the BPF loader SetAuthority layout used for every
// upgrade-authority move. No cluster, no keys.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { setUpgradeAuthorityIx, treasuryPdas, treasuryStatus } from "./migrate.ts";

const record = JSON.parse(readFileSync(new URL("./deployment-devnet.json", import.meta.url), "utf8")) as {
  treasury: { program: string; mint: string; treasury: string; signer: string; vault: string; status: string };
};
const t = record.treasury;

test("treasuryPdas reproduces the recorded proposal #5 addresses", () => {
  const p = treasuryPdas(new PublicKey(t.program), new PublicKey(t.mint));
  assert.equal(p.treasury.toBase58(), t.treasury);
  assert.equal(p.signer.toBase58(), t.signer);
  assert.equal(p.vault.toBase58(), t.vault);
});

test("treasuryStatus reproduces the recorded metadata status", () => {
  assert.equal(treasuryStatus(new PublicKey(t.program)), t.status);
});

test("treasury seeds are npcs-treasury's TREASURY/SIGNER/VAULT seeds", () => {
  const rs = readFileSync(new URL("../../programs/npcs-treasury/src/lib.rs", import.meta.url), "utf8");
  const seed = (n: string) => rs.match(new RegExp(`pub const ${n}: &\\[u8\\] = b"([a-z_]+)";`))?.[1];
  const src = readFileSync(new URL("./migrate.ts", import.meta.url), "utf8");
  for (const n of ["TREASURY_SEED", "SIGNER_SEED", "VAULT_SEED"]) {
    const s = seed(n);
    assert.ok(s, `${n} not found in lib.rs`);
    assert.ok(src.includes(`Buffer.from("${s}")`), `migrate.ts does not derive with "${s}" (${n})`);
  }
});

test("setUpgradeAuthorityIx is loader-v3 SetAuthority with a non-signing new authority", () => {
  const BPF = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const program = Keypair.generate().publicKey, current = Keypair.generate().publicKey, next = Keypair.generate().publicKey;
  const ix = setUpgradeAuthorityIx(program, current, next);
  assert.ok(ix.programId.equals(BPF));
  assert.deepEqual([...ix.data], [4, 0, 0, 0]);
  const [programData] = PublicKey.findProgramAddressSync([program.toBuffer()], BPF);
  assert.deepEqual(
    ix.keys.map((k) => [k.pubkey.toBase58(), k.isWritable, k.isSigner]),
    [
      [programData.toBase58(), true, false],
      [current.toBase58(), false, true],
      [next.toBase58(), false, false], // a PDA vault can receive it
    ],
  );
});
