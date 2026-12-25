import { parseAbiItem, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import type { LogLine } from "../backend";
import { mutinyAbi, vaultAbi } from "./abi";

// publicnode refuses ranges above 10,000 blocks on BSC testnet (measured), so stay under it.
const CHUNK = 9_000n;
const PARALLEL = 4;
// Re-read a few recent blocks so that a shallow reorg or a lagging node cannot leave a gap.
const OVERLAP = 20n;

// First load reads at most this much history (about five days), so the page stays quick.
const MAX_HISTORY = 1_000_000n;

const hidden = parseAbiItem("event ConfidentialTransfer(address indexed from, address indexed to, bytes32 indexed amount)");
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

interface Stored extends LogLine {
  key: string;
  block: number;
  order: number;
  /** Unset for vault and wrapper events, which always belong to this vault. */
  muster?: number;
}

/** What anyone can hold against a voter. */
interface Fact {
  kind: "vote" | "wrap" | "moved";
  who: Address;
  muster?: number;
  /** Raw token amount as a string, for storage. */
  value?: string;
}

export interface PublicFacts {
  /** False when old history was skipped, so wraps may be missing. */
  complete: boolean;
  ballots(muster: number): number;
  voters(muster: number): Address[];
  /** Raw tokens this account sealed, or null if a hidden transfer makes that meaningless. */
  sealedBy(who: Address): bigint | null;
}

export interface LogSource {
  client: PublicClient;
  mutiny: Address;
  vault: Address;
  token: Address;
  symbol: string;
  decimals: number;
  wrapper: Address | null;
  fromBlock: bigint;
  /** Muster ids that belong to this vault: one Mutiny serves many vaults. */
  musters: ReadonlySet<number>;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function createLog() {
  let lines = new Map<string, Stored>();
  let facts = new Map<string, Fact>();
  let complete = false;
  let scanned = false;
  let next: bigint | null = null;
  let identity = "";
  const times = new Map<bigint, number>();
  let running: Promise<LogLine[]> | null = null;

  const storage = typeof localStorage === "undefined" ? null : localStorage;

  function restore(id: string) {
    if (identity === id) return;
    identity = id;
    lines = new Map();
    facts = new Map();
    complete = false;
    scanned = false;
    next = null;
    try {
      const saved = JSON.parse(storage?.getItem(id) ?? "null") as { next: string; complete: boolean; lines: Stored[]; facts: [string, Fact][] } | null;
      if (saved) {
        next = BigInt(saved.next);
        lines = new Map(saved.lines.map((l) => [l.key, l]));
        facts = new Map(saved.facts);
        complete = saved.complete;
      }
    } catch {
      // A broken cache only costs a rescan.
    }
  }

  async function scan(source: LogSource): Promise<LogLine[]> {
    const { client } = source;
    // The wrapper is part of the identity: seals only become findable once it exists.
    restore(`mutiny:log2:${source.mutiny}:${source.vault}:${source.wrapper ?? "unsealed"}`);
    const head = await client.getBlockNumber();
    let from = next === null ? source.fromBlock : next - OVERLAP;
    if (from < source.fromBlock) from = source.fromBlock;
    if (next === null) complete = true;
    if (head - from > MAX_HISTORY) {
      from = head - MAX_HISTORY;
      complete = false;
    }

    const ranges: [bigint, bigint][] = [];
    for (let a = from; a <= head; a += CHUNK) ranges.push([a, a + CHUNK - 1n < head ? a + CHUNK - 1n : head]);

    for (let i = 0; i < ranges.length; i += PARALLEL) {
      const batch = ranges.slice(i, i + PARALLEL);
      await Promise.all(batch.map(([a, b]) => read(source, a, b)));
      // Only move the cursor past ranges that were read in full.
      next = batch[batch.length - 1]![1] + 1n;
      try {
        storage?.setItem(identity, JSON.stringify({ next: String(next), complete, lines: [...lines.values()], facts: [...facts] }));
      } catch {
        // Storage full or blocked: keep the in-memory copy.
      }
    }
    scanned = true;
    return [...lines.values()]
      // Filtered on the way out: a muster opened mid-scan is stored now and shown once it is known.
      .filter((l) => l.muster === undefined || source.musters.has(l.muster))
      .sort((a, b) => b.block - a.block || b.order - a.order)
      .map(({ at, text, tx }) => ({ at, text, tx }));
  }

  async function read(source: LogSource, fromBlock: bigint, toBlock: bigint) {
    const { client } = source;
    const range = { fromBlock, toBlock };
    const [mutinyLogs, vaultLogs, seals, moves] = await Promise.all([
      client.getContractEvents({ address: source.mutiny, abi: mutinyAbi, strict: true, ...range }),
      client.getContractEvents({ address: source.vault, abi: vaultAbi, strict: true, ...range }),
      source.wrapper
        ? client.getLogs({ address: source.token, event: transfer, args: { to: source.wrapper }, strict: true, ...range })
        : Promise.resolve([]),
      source.wrapper ? client.getLogs({ address: source.wrapper, event: hidden, strict: true, ...range }) : Promise.resolve([]),
    ]);

    for (const l of mutinyLogs) {
      if (l.eventName === "BallotCast") facts.set(`${l.transactionHash}:${l.logIndex}`, { kind: "vote", who: l.args.voter, muster: Number(l.args.id) });
    }
    for (const l of moves) {
      const { from, to } = l.args;
      if (to === zeroAddress || to === source.mutiny || from === source.mutiny) continue;
      const key = `${l.transactionHash}:${l.logIndex}`;
      if (from !== zeroAddress) {
        facts.set(key, { kind: "moved", who: to });
        continue;
      }
      // A mint is a wrap: the plain transfer in the same transaction carries the amount.
      const paid = seals.filter((s) => s.transactionHash === l.transactionHash);
      facts.set(key, paid.length === 1 ? { kind: "wrap", who: to, value: String(paid[0]!.args.value) } : { kind: "moved", who: to });
    }

    const found: { block: bigint; index: number; tx: Hex; text: string; muster?: number }[] = [];
    const push = (l: { blockNumber: bigint; logIndex: number; transactionHash: Hex }, text: string, muster?: number) =>
      found.push({ block: l.blockNumber, index: l.logIndex, tx: l.transactionHash, text, muster });

    for (const l of mutinyLogs) {
      const id = Number((l.args as { id: bigint }).id);
      const n = `muster ${id + 1}`;
      switch (l.eventName) {
        case "MusterOpened": push(l, `Muster ${id + 1} opened with four seals`, id); break;
        case "BallotCast": push(l, `${short(l.args.voter)} cast a ballot in ${n}`, id); break;
        case "MusterClosed": push(l, `Muster ${id + 1} closed. Outcome ${short(l.args.outcome)} may now be decrypted`, id); break;
        case "AllQuiet": push(l, `Muster ${id + 1}: all quiet`, id); break;
        case "MutinyCarried": push(l, `Muster ${id + 1} carried: seat ${l.args.seat}`, id); break;
        case "HelmTaken": push(l, `${short(l.args.newCaptain)} took the helm from ${n}`, id); break;
        case "HelmForfeited": push(l, `Muster ${id + 1}: the helm was not taken`, id); break;
        case "Reclaimed": push(l, `${short(l.args.voter)} took their sealed tokens back from ${n}`, id); break;
      }
    }
    for (const l of vaultLogs) {
      if (l.eventName === "Drawn") {
        push(l, `Captain ${short(l.args.captain)} drew ${(Number(l.args.amount) / 1e18).toFixed(4)} BNB`);
      } else if (l.eventName === "CaptainChanged" && !l.args.mutinied && BigInt(l.args.from) !== 0n) {
        push(l, `Captain ${short(l.args.from)} handed the helm to ${short(l.args.to)}`);
      }
    }
    for (const l of seals) {
      const whole = l.args.value / 10n ** BigInt(source.decimals);
      push(l, `${short(l.args.from)} sealed ${whole.toLocaleString("en-US")} ${source.symbol}`);
    }

    const missing = [...new Set(found.map((f) => f.block))].filter((b) => !times.has(b));
    for (let i = 0; i < missing.length; i += 8) {
      await Promise.all(
        missing.slice(i, i + 8).map(async (blockNumber) => {
          times.set(blockNumber, Number((await client.getBlock({ blockNumber })).timestamp));
        }),
      );
    }
    for (const f of found) {
      const key = `${f.tx}:${f.index}`;
      lines.set(key, { key, block: Number(f.block), order: f.index, at: times.get(f.block)!, text: f.text, tx: f.tx, muster: f.muster });
    }
  }

  /** One scan at a time: the UI may ask again while a long first scan is still running. */
  const readLog = (source: LogSource) => (running ??= scan(source).finally(() => (running = null)));

  /** From the last finished scan. */
  const known: PublicFacts = {
    get complete() {
      return complete && scanned;
    },
    ballots: (muster) => [...facts.values()].filter((f) => f.kind === "vote" && f.muster === muster).length,
    voters: (muster) => [...new Set([...facts.values()].filter((f) => f.kind === "vote" && f.muster === muster).map((f) => f.who))],
    sealedBy(who) {
      const about = [...facts.values()].filter((f) => f.who === who);
      if (about.some((f) => f.kind === "moved")) return null;
      return about.reduce((sum, f) => sum + BigInt(f.value ?? 0), 0n);
    },
  };
  return { readLog, known };
}
