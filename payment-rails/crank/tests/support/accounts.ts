// Rails accounts for in-memory RPCs: built from the IDL with the crank's own
// encoder, so a test reads the same bytes the program writes. Unset fields
// are zero (pubkeys the system program, enums their first variant).
import { address, getCompiledTransactionMessageDecoder, getTransactionDecoder, type Address, type TransactionSigner } from "@solana/kit";
import { encode, idl, PROGRAM_ID, type Struct } from "../../src/idl.ts";
import type { Ctx } from "../../src/send.ts";

type T = string | { defined: { name: string } } | { array: [unknown, number] } | { option: unknown } | { vec: unknown };
const types = new Map((idl.types as { name: string; type: { kind: string; fields?: { name: string; type: T }[]; variants?: { name: string }[] } }[]).map((t) => [t.name, t]));
export const ZERO_KEY = address("11111111111111111111111111111111");

/** A zero value of any IDL type (first variant for enums). */
function zero(t: T): unknown {
  if (typeof t === "string") return t === "pubkey" ? ZERO_KEY : t === "bool" ? false : 0n;
  if ("defined" in t) {
    const d = types.get(t.defined.name)!;
    if (d.type.kind === "enum") return d.type.variants![0]!.name;
    return Object.fromEntries(d.type.fields!.map((f) => [f.name, zero(f.type)]));
  }
  if ("option" in t) return null;
  if ("vec" in t) return [];
  return Array.from({ length: t.array[1] }, () => zero(t.array[0] as T));
}

/** Account `name` (discriminator + Borsh), `fields` over a zero value. */
export function account(name: string, fields: Struct): Uint8Array {
  const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === name)!.discriminator;
  const value = { ...(zero({ defined: { name } }) as Struct), ...fields };
  return Uint8Array.from([...disc, ...encode({ defined: { name } }, value as never)]);
}

export const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

/**
 * A Ctx over an in-memory RPC that serves `accounts` (address → [owner,
 * bytes]) plus any `extra` RPC methods. `sendTransaction` records the
 * signed transaction's rails instructions in `sent` (one entry per
 * attempt) and fails with a program error, so `send` returns "failed"
 * without retrying and nothing reaches a cluster.
 */
export function offlineCtx(payer: TransactionSigner, accounts: Record<string, [Address, Uint8Array]>, extra: Record<string, unknown> = {}) {
  const seen = { blockhash: 0 };
  const sent: { data: Uint8Array; accounts: number }[][] = [];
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
        const rails = msg.staticAccounts.indexOf(PROGRAM_ID);
        sent.push(msg.instructions.filter((i) => i.programAddressIndex === rails)
          .map((i) => ({ data: Uint8Array.from(i.data ?? []), accounts: i.accountIndices?.length ?? 0 })));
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
