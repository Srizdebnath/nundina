import { describe, expect, it } from "vitest";
import facility from "@/idl/liquidity_facility.json";
import queue from "@/idl/queue_claim.json";
import { POSITION_BORROWER_OFFSET, REQUEST_HOLDER_OFFSET } from "@/lib/portfolio";

type Field = { name: string; type: unknown };
type Idl = { types: { name: string; type: { fields?: Field[] } }[] };

const FIXED: Record<string, number> = { u8: 1, i8: 1, bool: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16, pubkey: 32 };

/** Byte offset of `field` in account `account`, after the 8-byte discriminator. */
function offsetOf(idl: Idl, account: string, field: string): number {
  const fields = idl.types.find((t) => t.name === account)?.type.fields ?? [];
  let off = 8;
  for (const f of fields) {
    if (f.name === field) return off;
    const size = typeof f.type === "string" ? FIXED[f.type] : undefined;
    if (size === undefined) throw new Error(`${account}.${f.name} is not fixed-size; a memcmp filter after it cannot use a constant offset`);
    off += size;
  }
  throw new Error(`${account} has no field ${field}`);
}

// The portfolio page filters getProgramAccounts with memcmp at these offsets.
// A wrong offset does not error: the page just shows no claims or advances.
describe("portfolio memcmp offsets match the IDL layouts", () => {
  it("queue-claim Request.holder", () => {
    expect(REQUEST_HOLDER_OFFSET).toBe(offsetOf(queue as Idl, "Request", "holder"));
  });

  it("liquidity-facility Position.borrower", () => {
    expect(POSITION_BORROWER_OFFSET).toBe(offsetOf(facility as Idl, "Position", "borrower"));
  });
});
