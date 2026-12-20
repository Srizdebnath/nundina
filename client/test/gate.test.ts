import { describe, expect, it } from "vitest";
import idl from "@/idl/credit_gate.json";
import { describeError, REJECT_TEXT } from "@/lib/gate";

type EnumDef = { name: string; type: { kind: string; variants?: { name: string }[] } };
const variants = (name: string) =>
  ((idl.types as EnumDef[]).find((t) => t.name === name)?.type.variants ?? []).map((v) => v.name);

describe("credit-gate rejection text", () => {
  // The gate page shows REJECT_TEXT[reject]; a variant appended to the
  // program's GateReject enum without text here would render a blank reason.
  it("explains every GateReject variant in the IDL, and nothing else", () => {
    const names = variants("GateReject");
    expect(names.length).toBeGreaterThan(0);
    expect(Object.keys(REJECT_TEXT).sort()).toEqual([...names].sort());
    for (const n of names) expect(REJECT_TEXT[n]).toMatch(/\.$/);
  });
});

describe("describeError", () => {
  it("names custom program errors from the IDL", () => {
    const e = idl.errors[0];
    expect(describeError({ InstructionError: [0, { Custom: e.code }] })).toBe(e.name);
    expect(describeError({ InstructionError: [0, { Custom: BigInt(e.code) }] })).toBe(e.name);
  });

  it("falls back for unknown codes, built-in errors and no error", () => {
    expect(describeError({ InstructionError: [0, { Custom: 1 }] })).toBe("custom error 1");
    expect(describeError({ InstructionError: [1, "InvalidAccountData"] })).toBe('{"InstructionError":[1,"InvalidAccountData"]}');
    expect(describeError({ Big: 5n })).toBe('{"Big":"5"}');
    expect(describeError(null)).toBe("no decision event (unexpected)");
  });
});
