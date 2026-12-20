// logs.ts beyond attribution (codec.spec covers that): the raw fallback for
// payloads that match a discriminator but not our IDL layout, event indexes,
// and the JSON-safe projection.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { eventsFromLogs, plain } from "../src/logs.ts";

const RAILS = "GdWmRivxe1k76apQB7EgJ4yBq8Fi3Lw25E8V3XosPocn";
const txs = JSON.parse(readFileSync(new URL("./fixtures/localnet-txs.json", import.meta.url), "utf8")) as { logs: string[] }[];
const fill = txs
  .flatMap((t) => t.logs)
  .find((l) => l.startsWith("Program data: ") && eventsFromLogs([`Program ${RAILS} invoke [1]`, l]).some((e) => e.name === "FillSettled"))!;

test("a payload cut mid-field is kept raw as undecoded, never projected", () => {
  const bytes = Buffer.from(fill.slice("Program data: ".length), "base64");
  const cut = bytes.subarray(0, 8 + 3).toString("base64"); // discriminator + 3 bytes of the first field
  const [ev] = eventsFromLogs([`Program ${RAILS} invoke [1]`, `Program data: ${cut}`]);
  assert.equal(ev!.name, "FillSettled");
  assert.equal(ev!.program, "payment-rails");
  assert.deepEqual(ev!.data, {});
  assert.equal(ev!.undecoded, cut);
});

test("index counts every Program data line, including skipped ones", () => {
  const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const evs = eventsFromLogs([
    `Program ${TOKEN} invoke [1]`,
    fill, // under a program we do not index: skipped, but it is data line 0
    `Program ${TOKEN} success`,
    `Program ${RAILS} invoke [1]`,
    "Program log: hello",
    fill,
    `Program ${RAILS} success`,
  ]);
  assert.equal(evs.length, 1);
  assert.equal(evs[0]!.index, 1);
});

test("a data line outside any invoke is ignored", () => {
  assert.deepEqual(eventsFromLogs([fill]), []);
});

test("plain() makes decoded values JSON-safe", () => {
  assert.deepEqual(plain({ a: 1n, b: Uint8Array.of(0, 255), c: [2n, { d: null }], e: "x", f: true }), {
    a: "1",
    b: "00ff",
    c: ["2", { d: null }],
    e: "x",
    f: true,
  });
  assert.equal(JSON.stringify(plain({ big: 2n ** 70n })), '{"big":"1180591620717411303424"}');
});
