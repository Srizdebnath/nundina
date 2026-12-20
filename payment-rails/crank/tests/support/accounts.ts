// Program accounts for in-memory RPCs: built from an IDL with the crank's own
// encoder (rails by default), so a test reads the same bytes the program
// writes. Unset fields are zero (pubkeys the system program, enums their
// first variant).
import { address, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Address, type TransactionSigner } from "@solana/kit";
import { encode, idl, type Idl, type Struct } from "../../src/idl.ts";
import type { Ctx } from "../../src/send.ts";

type T = string | { defined: { name: string } } | { array: [unknown, number] } | { option: unknown } | { vec: unknown };
type TypeDef = { name: string; type: { kind: string; fields?: { name: string; type: T }[]; variants?: { name: string }[] } };
export const ZERO_KEY = address("11111111111111111111111111111111");

/** A zero value of any IDL type (first variant for enums). */
function zero(types: Map<string, TypeDef>, t: T): unknown {
  if (typeof t === "string") return t === "pubkey" ? ZERO_KEY : t === "bool" ? false : 0n;
  if ("defined" in t) {
    const d = types.get(t.defined.name)!;
    if (d.type.kind === "enum") return d.type.variants![0]!.name;
    return Object.fromEntries(d.type.fields!.map((f) => [f.name, zero(types, f.type)]));
  }
  if ("option" in t) return null;
  if ("vec" in t) return [];
  return Array.from({ length: t.array[1] }, () => zero(types, t.array[0] as T));
}

const plain = (v: unknown): v is Struct => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
/** `over` laid on `base`, nested structs merged field by field. */
const merge = (base: Struct, over: Struct): Struct =>
  Object.fromEntries(Object.entries(base).map(([k, v]) => [k, k in over ? (plain(v) && plain(over[k]) ? merge(v, over[k] as Struct) : over[k]!) : v]));

/** Account `name` (discriminator + Borsh), `fields` over a zero value (nested structs merge). */
export function account(name: string, fields: Struct, codec: { idl: Idl; encode: typeof encode } = { idl, encode }): Uint8Array {
  const types = new Map((codec.idl.types as TypeDef[]).map((t) => [t.name, t]));
  const disc = (codec.idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === name)!.discriminator;
  const value = merge(zero(types, { defined: { name } }) as Struct, fields);
  return Uint8Array.from([...disc, ...codec.encode({ defined: { name } }, value as never)]);
}

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
export interface SentIx { program: Address; data: Uint8Array; accounts: number; metas: { address: Address; writable: boolean }[] }

export const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

/**
 * A Ctx over an in-memory RPC that serves `accounts` (address → [owner,
 * bytes]) plus any `extra` RPC methods. `sendTransaction` records the
 * signed transaction's instructions, compute-budget ones aside, in `sent` (one entry per
 * attempt) and fails with a program error, so `send` returns "failed"
 * without retrying and nothing reaches a cluster.
 */
export function offlineCtx(payer: TransactionSigner, accounts: Record<string, [Address, Uint8Array]>, extra: Record<string, unknown> = {}) {
  const seen = { blockhash: 0 };
  const sent: SentIx[][] = [];
  const rpc = {
    getAccountInfo: (a: Address) => ({
      send: async () => ({ value: accounts[a] ? { owner: accounts[a]![0], data: [b64(accounts[a]![1]), "base64"] } : null }),
    }),
    getRecentPrioritizationFees: () => ({ send: async () => [] }),
    getLatestBlockhash: () => ({
      send: async () => {
        seen.blockhash++;
        return { value: { blockhash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", lastValidBlockHeight: 1000n } };
      },
    }),
    sendTransaction: (wire: string) => ({
      send: async () => {
        const tx = getTransactionDecoder().decode(Buffer.from(wire, "base64"));
        const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
        if (!("instructions" in msg)) throw new Error("expected a v0 message");
        const keys = msg.staticAccounts, h = msg.header;
        const writable = (k: number) =>
          k < h.numSignerAccounts ? k < h.numSignerAccounts - h.numReadonlySignerAccounts : k < keys.length - h.numReadonlyNonSignerAccounts;
        sent.push(msg.instructions.filter((i) => keys[i.programAddressIndex] !== COMPUTE_BUDGET).map((i) => {
          const idx = i.accountIndices ?? [];
          return {
            program: keys[i.programAddressIndex]!,
            data: Uint8Array.from(i.data ?? []),
            accounts: idx.length,
            metas: idx.map((k) => ({ address: keys[k]!, writable: writable(k) })),
          };
        }));
        throw new Error("Transaction simulation failed: custom program error: 0x1770");
      },
    }),
    ...extra,
  };
  // Confirmation is never reached (the send fails first); subscriptions just
  // have to exist.
  const never = () => ({ subscribe: () => new Promise(() => {}) });
  const ctx = {
    rpc, rpcSubscriptions: { signatureNotifications: never, slotNotifications: never }, payer, maxAttempts: 3, baseDelayMs: 0, log: () => {},
    fee: { minMicroLamports: 1n, maxMicroLamports: 10n, percentile: 50, retryFloorMicroLamports: 1n, jitterPct: 0 },
  } as unknown as Ctx;
  return { ctx, seen, sent };
}

type IdlIx = { name: string; discriminator: number[]; accounts: IdlAcc[] };
type IdlAcc = { name: string; accounts?: IdlAcc[] };
const flatCount = (as: IdlAcc[]): number => as.reduce((n, a) => n + (a.accounts ? flatCount(a.accounts) : 1), 0);

/** The rails instruction whose discriminator starts `data`. */
export const instructionName = (data: Uint8Array) =>
  (idl.instructions as IdlIx[]).find((i) => i.discriminator.every((b, k) => data[k] === b))?.name;

/** How many accounts instruction `name` takes, composites flattened. */
export const idlAccountCount = (name: string) => flatCount((idl.instructions as IdlIx[]).find((i) => i.name === name)!.accounts);
