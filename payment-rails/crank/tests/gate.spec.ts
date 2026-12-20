// The crank reads credit-gate HolderLink fields at fixed byte offsets to find
// the attestations a fill's settle_check needs. Derive those offsets from the
// synced IDL so a layout change fails here, not as a failed devnet fill.
import assert from "node:assert/strict";
import { test } from "node:test";
import { address, getAddressEncoder } from "@solana/kit";
import idl from "../idl/credit_gate.json" with { type: "json" };
import { HOLDER_LINK_ACCREDITATION_AT, HOLDER_LINK_IDENTITY_AT, HOLDER_LINK_INVESTOR_ID_AT, linkAttestations } from "../src/gate.ts";

const SIZE: Record<string, number> = { u8: 1, bool: 1, u16: 2, u32: 4, u64: 8, i64: 8, u128: 16, pubkey: 32 };

function offsets(name: string): Map<string, number> {
  const t = (idl.types as { name: string; type: { fields?: { name: string; type: unknown }[] } }[]).find((x) => x.name === name)!;
  const out = new Map<string, number>();
  let o = 8; // discriminator
  for (const f of t.type.fields!) {
    out.set(f.name, o);
    const ty = f.type as string | { array: [string, number] };
    o += typeof ty === "string" ? SIZE[ty]! : SIZE[ty.array[0]]! * ty.array[1];
  }
  return out;
}

test("HolderLink offsets match the credit-gate IDL", () => {
  const o = offsets("HolderLink");
  assert.equal(HOLDER_LINK_IDENTITY_AT, o.get("identity_attestation"));
  assert.equal(HOLDER_LINK_ACCREDITATION_AT, o.get("accreditation_attestation"));
  assert.equal(HOLDER_LINK_INVESTOR_ID_AT, o.get("investor_id"));
});

test("linkAttestations reads both attestation keys, or null when short", () => {
  const id = address("SysvarC1ock11111111111111111111111111111111");
  const acc = address("SysvarRent111111111111111111111111111111111");
  const data = new Uint8Array(161);
  data.set(getAddressEncoder().encode(id), HOLDER_LINK_IDENTITY_AT);
  data.set(getAddressEncoder().encode(acc), HOLDER_LINK_ACCREDITATION_AT);
  assert.deepEqual(linkAttestations(data), { identity: id, accreditation: acc });
  assert.equal(linkAttestations(data.subarray(0, HOLDER_LINK_ACCREDITATION_AT + 31)), null);
});
