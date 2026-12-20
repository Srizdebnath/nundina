import { address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { Codec, concat, fromBase64, fromHex, hex, prefixed, toBase64, u16le, u32le, u64le, type Idl } from "@/lib/borsh";

// A synthetic IDL that exercises every IdlType branch of the decoder
// independently of the real program IDLs (those are covered in decode.test).
const KEY = "Cw6wMJ3sTnB1ZuddZQjRbm8LMUDrw9eovnZpPWNQ6Ccu";
const IDL: Idl = {
  address: KEY,
  metadata: { name: "synthetic" },
  instructions: [],
  accounts: [{ name: "Thing", discriminator: [1, 2, 3, 4, 5, 6, 7, 8] }],
  events: [{ name: "Evt", discriminator: [9, 9, 9, 9, 9, 9, 9, 9] }],
  errors: [{ code: 6000, name: "Nope" }],
  types: [
    {
      name: "Thing",
      type: {
        kind: "struct",
        fields: [
          { name: "a", type: "u8" },
          { name: "b", type: "i16" },
          { name: "c", type: "u64" },
          { name: "d", type: "i128" },
          { name: "e", type: "bool" },
          { name: "f", type: "pubkey" },
          { name: "g", type: "string" },
          { name: "h", type: { option: "u32" } },
          { name: "i", type: { option: "u32" } },
          { name: "j", type: { vec: "u16" } },
          { name: "k", type: { array: ["u8", 3] } },
          { name: "l", type: { defined: { name: "Kind" } } },
          { name: "m", type: { defined: { name: "Kind" } } },
          { name: "n", type: { defined: { name: "Pair" } } },
        ],
      },
    },
    {
      name: "Kind",
      type: { kind: "enum", variants: [{ name: "Unit" }, { name: "Named", fields: [{ name: "x", type: "u8" }] }] },
    },
    { name: "Pair", type: { kind: "struct", fields: ["u8", "i8"] } },
    {
      name: "Evt",
      type: { kind: "struct", fields: [{ name: "old", type: "u32" }, { name: "appended", type: "u64" }] },
    },
  ],
};
const codec = new Codec(IDL);

const i128le = (n: bigint) => {
  const u = BigInt.asUintN(128, n);
  return concat(u64le(u & ((1n << 64n) - 1n)), u64le(u >> 64n));
};

const thing = concat(
  Uint8Array.of(200), // a
  Uint8Array.of(0xfe, 0xff), // b = -2
  u64le(2n ** 64n - 1n), // c
  i128le(-123_456_789_012_345_678_901n), // d
  Uint8Array.of(1), // e
  new Uint8Array(getAddressEncoder().encode(address(KEY))), // f
  u32le(2), new TextEncoder().encode("hi"), // g
  Uint8Array.of(1), u32le(7), // h = Some(7)
  Uint8Array.of(0), // i = None
  u32le(2), u16le(1), u16le(65535), // j
  Uint8Array.of(4, 5, 6), // k
  Uint8Array.of(0), // l = Unit
  Uint8Array.of(1, 42), // m = Named { x: 42 }
  Uint8Array.of(3, 0xff), // n = (3, -1)
);

describe("Codec", () => {
  it("decodes every IdlType", () => {
    expect(codec.decodeType("Thing", thing)).toEqual({
      a: 200,
      b: -2,
      c: 2n ** 64n - 1n,
      d: -123_456_789_012_345_678_901n,
      e: true,
      f: KEY,
      g: "hi",
      h: 7,
      i: null,
      j: [1, 65535],
      k: Uint8Array.of(4, 5, 6),
      l: "Unit",
      m: { Named: { x: 42 } },
      n: [3, -1],
    });
  });

  it("decodes i128 at both extremes", () => {
    const c = new Codec({ ...IDL, types: [{ name: "W", type: { kind: "struct", fields: [{ name: "v", type: "i128" }] } }] });
    for (const v of [-(2n ** 127n), 2n ** 127n - 1n, -1n, 0n]) expect(c.decodeType("W", i128le(v)).v).toBe(v);
  });

  it("checks the account discriminator", () => {
    const data = concat(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8), thing);
    expect(codec.accountName(data)).toBe("Thing");
    expect(codec.decodeAccount("Thing", data).g).toBe("hi");
    expect(codec.accountName(thing)).toBeNull();
    expect(() => codec.decodeAccount("Thing", thing)).toThrow("not a Thing account");
    expect(() => codec.decodeAccount("Other", data)).toThrow("no account Other");
    expect(codec.discriminator("Thing")).toEqual(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8));
  });

  it("throws on truncated data, bad enum tags and unknown types", () => {
    expect(() => codec.decodeType("Thing", thing.subarray(0, 20))).toThrow(RangeError);
    expect(() => codec.decodeType("Kind", Uint8Array.of(9))).toThrow("bad enum tag 9");
    expect(() => codec.decodeType("Missing", thing)).toThrow("synthetic: unknown type Missing");
  });

  it("decodes events append-only: older payloads omit newer fields", () => {
    expect(codec.decodeEvent("Evt", concat(u32le(5), u64le(6n)))).toEqual({ old: 5, appended: 6n });
    expect(codec.decodeEvent("Evt", u32le(5))).toEqual({ old: 5 });
  });

  it("extracts events from transaction logs", () => {
    const b64 = toBase64(concat(Uint8Array.of(9, 9, 9, 9, 9, 9, 9, 9), u32le(1), u64le(2n)));
    const logs = ["Program log: hi", `Program data: ${b64}`, `Program data: ${toBase64(Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0))}`];
    expect(codec.eventsFromLogs(logs)).toEqual([{ name: "Evt", data: { old: 1, appended: 2n } }]);
  });

  it("names custom errors", () => {
    expect(codec.errorName(6000)).toBe("Nope");
    expect(codec.errorName(6001)).toBeNull();
  });
});

describe("byte helpers", () => {
  it("round-trips base64 and hex", () => {
    const b = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fromBase64(toBase64(b))).toEqual(b);
    expect(fromHex(hex(b))).toEqual(b);
    expect(fromHex("")).toEqual(new Uint8Array());
    expect(() => fromHex("abc")).toThrow("bad hex");
    expect(() => fromHex("zz")).toThrow("bad hex");
  });

  it("encodes little-endian integers", () => {
    expect(hex(u16le(0x1234))).toBe("3412");
    expect(hex(u32le(0x12345678))).toBe("78563412");
    expect(hex(u64le(0x0102030405060708n))).toBe("0807060504030201");
  });

  it("matches prefixes", () => {
    expect(prefixed(Uint8Array.of(1, 2, 3), [1, 2])).toBe(true);
    expect(prefixed(Uint8Array.of(1), [1, 2])).toBe(false);
    expect(prefixed(Uint8Array.of(1, 3), [1, 2])).toBe(false);
  });
});
