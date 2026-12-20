import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hex } from "@/lib/borsh";
import { noteHash, ROLE } from "@/lib/admin-tx";

describe("admin transactions", () => {
  // grantEngine sends these bits; a drifted value would grant the wrong role.
  it("ROLE bits equal payment-rails EngineGrant::ROLE_* in state.rs", () => {
    const rs = readFileSync(new URL("../../payment-rails/programs/payment-rails/src/state.rs", import.meta.url), "utf8");
    const rust = Object.fromEntries([...rs.matchAll(/pub const ROLE_([A-Z]+): u8 = (\d+);/g)].map((m) => [m[1].toLowerCase(), Number(m[2])]));
    expect(rust).toEqual(ROLE);
  });

  it("hashes an evidence note as SHA-256 of its UTF-8 bytes", async () => {
    expect(hex(await noteHash(""))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(hex(await noteHash("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
