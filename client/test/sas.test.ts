import { address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { concat, u32le, u64le } from "@/lib/borsh";
import { parseAccreditation, parseAttestation, parseIdentity, SAS_ATTESTATION_DISCRIMINATOR } from "@/lib/sas";

// Synthetic SAS accounts, laid out as credit-gate's eligibility.rs reads them:
// disc | nonce | credential | schema | u32-len data | signer | i64 expiry | token_account.
const enc = getAddressEncoder();
const key = (s: string) => new Uint8Array(enc.encode(address(s)));
const NONCE = "SysvarC1ock11111111111111111111111111111111";
const CRED = "SysvarRent111111111111111111111111111111111";
const SCHEMA = "Cw6wMJ3sTnB1ZuddZQjRbm8LMUDrw9eovnZpPWNQ6Ccu";
const SIGNER = "11111111111111111111111111111111";

function account(data: Uint8Array, expiry = 1_900_000_000n, disc = SAS_ATTESTATION_DISCRIMINATOR) {
  return concat(Uint8Array.of(disc), key(NONCE), key(CRED), key(SCHEMA), u32le(data.length), data, key(SIGNER), u64le(expiry), key(SIGNER));
}

const identity = (jur: string, kyc: number, len = 2) =>
  concat(Uint8Array.from({ length: 16 }, (_, i) => i), u32le(len), new TextEncoder().encode(jur), Uint8Array.of(kyc));

describe("parseAttestation", () => {
  it("decodes every field", () => {
    const data = Uint8Array.of(1, 3);
    expect(parseAttestation(account(data))).toEqual({
      nonce: NONCE,
      credential: CRED,
      schema: SCHEMA,
      data,
      signer: SIGNER,
      expiry: 1_900_000_000,
    });
  });

  it("reads expiry as signed, 0 meaning never", () => {
    expect(parseAttestation(account(new Uint8Array(), 0n))?.expiry).toBe(0);
    expect(parseAttestation(account(new Uint8Array(), 2n ** 64n - 1n))?.expiry).toBe(-1);
  });

  it("rejects the wrong discriminator, short accounts and length mismatches", () => {
    expect(parseAttestation(account(Uint8Array.of(1, 3), 1n, 1))).toBeNull();
    expect(parseAttestation(Uint8Array.of(SAS_ATTESTATION_DISCRIMINATOR))).toBeNull();
    const ok = account(Uint8Array.of(1, 3));
    expect(parseAttestation(ok.subarray(0, ok.length - 1))).toBeNull();
    expect(parseAttestation(concat(ok, Uint8Array.of(0)))).toBeNull();
  });

  it("respects a non-zero byteOffset (subarray of a larger buffer)", () => {
    const ok = account(Uint8Array.of(1, 3));
    const padded = concat(Uint8Array.of(9, 9, 9), ok).subarray(3);
    expect(parseAttestation(padded)?.signer).toBe(SIGNER);
  });
});

describe("schema payloads", () => {
  it("parses nundina.identity.v1", () => {
    expect(parseIdentity(identity("US", 2))).toEqual({
      investorId: Uint8Array.from({ length: 16 }, (_, i) => i),
      jurisdiction: "US",
      kycLevel: 2,
    });
  });

  it("rejects identity payloads that are not a 2-char jurisdiction", () => {
    expect(parseIdentity(identity("USA", 2, 3))).toBeNull();
    expect(parseIdentity(concat(identity("US", 2).subarray(0, 16), u32le(3), Uint8Array.of(0x55, 0x53, 2)))).toBeNull();
    expect(parseIdentity(new Uint8Array(0))).toBeNull();
  });

  it("parses identity from a subarray with a byteOffset", () => {
    const padded = concat(Uint8Array.of(7), identity("DE", 3)).subarray(1);
    expect(parseIdentity(padded)?.jurisdiction).toBe("DE");
  });

  it("parses nundina.accreditation.v1 and rejects non-boolean flags", () => {
    expect(parseAccreditation(Uint8Array.of(1, 4))).toEqual({ accredited: true, method: 4 });
    expect(parseAccreditation(Uint8Array.of(0, 0))).toEqual({ accredited: false, method: 0 });
    expect(parseAccreditation(Uint8Array.of(2, 0))).toBeNull();
    expect(parseAccreditation(Uint8Array.of(1))).toBeNull();
  });
});
