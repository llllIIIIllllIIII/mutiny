import { isAddressEqual, parseAbiItem, parseEventLogs, zeroAddress, type Address, type Hex, type Log, type PublicClient } from "viem";
import type { LogLine } from "../backend";
import { mutinyAbi, sealedMemeAbi, vaultAbi } from "./abi";

// publicnode refuses ranges of 10,000 blocks or more on BSC testnet (measured), so stay under it.
const CHUNK = 9_900n;
const PARALLEL = 4;
// Re-read a few recent blocks so that a shallow reorg or a lagging node cannot leave a gap.
const OVERLAP = 20n;
// Nodes behind one address disagree about the head by a block or two and refuse ranges beyond their own.
const HEAD_LAG = 3n;
// The sealed token can appear between two scans. Look back this far (about 15 minutes) for its first events.
const WRAPPER_REWIND = 2_000n;
const ATTEMPTS = 5;

const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");

interface Stored extends LogLine {
  key: string;
  block: number;
  order: number;
}

/** What anyone can hold against a voter, plus what is needed to find it again. */
interface Fact {
  /** opened: this vault's muster. burn: `who` asked to unseal, `value` is the request id. */
  kind: "opened" | "vote" | "wrap" | "moved" | "burn";
  who: Address;
  muster?: number;
  /** Raw token amount as a string, for storage. For a burn, the request id. */
  value?: string;
}

/** Everything read so far. Kept in localStorage, and shipped with the site as history.json. */
interface Saved {
  /** Deployment this belongs to. Anything else is ignored. */
  id: string;
  /** First block not read yet. */
  next: string;
  wrapper: Address | null;
  lines: Stored[];
  facts: [string, Fact][];
}

export interface PublicFacts {
  /** False until every block since the deployment has been read once. */
  readonly complete: boolean;
  ballots(muster: number): number;
  voters(muster: number): Address[];
  /** Raw tokens this account sealed, or null if a hidden transfer makes that meaningless. */
  sealedBy(who: Address): bigint | null;
  /** Ids of every unsealing this account ever asked for, finished or not. */
  unwrapsBy(who: Address): Hex[];
}

export interface LogSource {
  client: PublicClient;
  mutiny: Address;
  vault: Address;
  token: Address;
  symbol: string;
  decimals: number;
  wrapper: Address | null;
  /** Deployment block. Nothing before it matters, and nothing after it is skipped. */
  fromBlock: bigint;
}

// A glob, so that the site builds without the file. Written by scripts/snapshot.mjs.
const shipped = import.meta.glob("./history.json", { import: "default" });

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const idOf = (s: LogSource) => [s.mutiny, s.vault, s.token, s.fromBlock].join(":").toLowerCase();

/** Public RPCs answer 429 in bursts. Nobody is waiting for this scan, so wait longer each time. */
async function patiently<T>(task: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (attempt === ATTEMPTS) throw error;
      await new Promise((r) => setTimeout(r, 2 ** attempt * 500 + Math.random() * 500));
    }
  }
}

export function createLog() {
  let lines = new Map<string, Stored>();
  let facts = new Map<string, Fact>();
  let own = new Set<number>();
  let next: bigint | null = null;
  let wrapper: Address | null = null;
  let scanned = false;
  let identity = "";
  const times = new Map<bigint, number>();
  let running: Promise<LogLine[]> | null = null;

  const storage = () => {
    try {
      return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
      return null;
    }
  };

  async function restore(source: LogSource) {
    const id = idOf(source);
    if (identity === id) return;
    const candidates = await Promise.all([
      (async () => JSON.parse(storage()?.getItem(`mutiny:log3:${id}`) ?? "null") as unknown)(),
      ...Object.values(shipped).map((load) => load()),
      // A broken cache only costs a rescan.
    ].map((p) => p.catch(() => null)));
    lines = new Map();
    facts = new Map();
    next = null;
    wrapper = null;
    scanned = false;
    for (const candidate of candidates) {
      const saved = candidate as Saved | null;
      try {
        if (saved?.id !== id || (next !== null && BigInt(saved.next) <= next)) continue;
        const [l, f, n] = [new Map(saved.lines.map((x) => [x.key, x])), new Map(saved.facts), BigInt(saved.next)];
        [lines, facts, next, wrapper] = [l, f, n, saved.wrapper];
      } catch {
        // Same: ignore what cannot be read.
      }
    }
    own = new Set([...facts.values()].filter((f) => f.kind === "opened").map((f) => f.muster!));
    identity = id;
  }

  const saved = (): Saved => ({ id: identity, next: String(next), wrapper, lines: [...lines.values()], facts: [...facts] });

  function persist() {
    try {
      storage()?.setItem(`mutiny:log3:${identity}`, JSON.stringify(saved()));
    } catch {
      // Storage full or blocked: keep the in-memory copy.
    }
  }

  async function scan(source: LogSource, lag: bigint): Promise<LogLine[]> {
    await restore(source);
    const head = (await source.client.getBlockNumber({ cacheTime: 0 })) - lag;
    let from = next === null ? source.fromBlock : next - OVERLAP;
    if (next !== null && source.wrapper && !wrapper) from = next - WRAPPER_REWIND;
    if (from < source.fromBlock) from = source.fromBlock;

    const ranges: [bigint, bigint][] = [];
    for (let a = from; a <= head; a += CHUNK) ranges.push([a, a + CHUNK - 1n < head ? a + CHUNK - 1n : head]);

    for (let i = 0; i < ranges.length; i += PARALLEL) {
      const batch = ranges.slice(i, i + PARALLEL);
      const read = await Promise.all(batch.map(([a, b]) => patiently(() => fetchRange(source, a, b))));
      // In order: a muster must be known as this vault's own before its ballots are looked at.
      read.forEach((r) => digest(source, r));
      // Only move the cursor past ranges that were read in full.
      const end = batch[batch.length - 1]![1] + 1n;
      if (next === null || end > next) next = end;
      wrapper = source.wrapper;
      persist();
    }
    scanned = true;
    return soFar();
  }

  const soFar = (): LogLine[] =>
    [...lines.values()]
      .sort((a, b) => b.block - a.block || b.order - a.order)
      .map(({ at, text, tx }) => ({ at, text, tx }));

  async function fetchRange(source: LogSource, fromBlock: bigint, toBlock: bigint) {
    const { client } = source;
    const logs = (await client.getLogs({
      address: source.wrapper ? [source.mutiny, source.vault, source.wrapper] : [source.mutiny, source.vault],
      fromBlock,
      toBlock,
    })) as Log<bigint, number, false>[];
    const by = (address: Address | null) => (address ? logs.filter((l) => isAddressEqual(l.address, address)) : []);
    // Unknown topics are skipped, not thrown on.
    const mutiny = parseEventLogs({ abi: mutinyAbi, logs: by(source.mutiny) });
    const vault = parseEventLogs({ abi: vaultAbi, logs: by(source.vault) });
    const sealed = parseEventLogs({ abi: sealedMemeAbi, logs: by(source.wrapper) });

    // The amount of a wrap is only in the plain token's own Transfer. A busy token has far too many of
    // those to read them all, so ask only where something was minted, and only for payments to the wrapper.
    const mints = sealed.filter((l) => l.eventName === "ConfidentialTransfer" && l.args.from === zeroAddress).map((l) => l.blockNumber);
    const paid = mints.length
      ? await client.getLogs({
          address: source.token, event: transfer, args: { to: source.wrapper! }, strict: true,
          fromBlock: mints[0]!, toBlock: mints[mints.length - 1]!,
        })
      : [];

    // Most nodes put the time in the log itself. Ask for the block only where one does not.
    for (const l of [...logs, ...paid]) if (l.blockTimestamp) times.set(l.blockNumber, Number(l.blockTimestamp));
    const missing = [...new Set([...mutiny, ...vault, ...sealed].map((l) => l.blockNumber))].filter((b) => !times.has(b));
    for (let i = 0; i < missing.length; i += 8) {
      await Promise.all(
        missing.slice(i, i + 8).map(async (blockNumber) => {
          times.set(blockNumber, Number((await client.getBlock({ blockNumber })).timestamp));
        }),
      );
    }
    return { mutiny, vault, sealed, paid };
  }

  function digest(source: LogSource, { mutiny, vault, sealed, paid }: Awaited<ReturnType<typeof fetchRange>>) {
    type Place = { blockNumber: bigint; logIndex: number; transactionHash: Hex };
    const keyOf = (l: Place) => `${l.transactionHash}:${l.logIndex}`;
    const push = (l: Place, text: string) =>
      lines.set(keyOf(l), {
        key: keyOf(l), block: Number(l.blockNumber), order: l.logIndex, at: times.get(l.blockNumber)!, text, tx: l.transactionHash,
      });
    const whole = (raw: bigint, decimals: number) => (raw / 10n ** BigInt(decimals)).toLocaleString("en-US");

    for (const l of mutiny) {
      if (l.eventName === "PublicDecryptionVerified") continue;
      const id = Number(l.args.id);
      if (l.eventName === "MusterOpened" && isAddressEqual(l.args.vault, source.vault)) {
        own.add(id);
        facts.set(keyOf(l), { kind: "opened", who: l.args.opener, muster: id });
      }
      // One Mutiny serves many vaults.
      if (!own.has(id)) continue;
      const n = `muster ${id + 1}`;
      switch (l.eventName) {
        case "MusterOpened": push(l, `${short(l.args.opener)} opened ${n} with four sealed names`); break;
        case "BallotCast":
          facts.set(keyOf(l), { kind: "vote", who: l.args.voter, muster: id });
          push(l, `${short(l.args.voter)} cast a ballot in ${n}`);
          break;
        case "MusterClosed": push(l, `Muster ${id + 1} closed. Outcome ${short(l.args.outcome)} may now be decrypted`); break;
        case "AllQuiet": push(l, `Muster ${id + 1}: all quiet`); break;
        case "MutinyCarried": push(l, `Muster ${id + 1} carried: seat ${l.args.seat}`); break;
        case "HelmTaken": push(l, `${short(l.args.newCaptain)} took the helm from ${n}`); break;
        case "HelmForfeited": push(l, `Muster ${id + 1}: the helm was not taken`); break;
        case "Reclaimed": push(l, `${short(l.args.voter)} took their sealed tokens back from ${n}`); break;
      }
    }

    for (const l of vault) {
      if (l.eventName === "Drawn") {
        push(l, `Captain ${short(l.args.captain)} drew ${(Number(l.args.amount) / 1e18).toFixed(4)} BNB`);
      } else if (l.eventName === "CaptainChanged" && !l.args.mutinied && BigInt(l.args.from) !== 0n) {
        push(l, `Captain ${short(l.args.from)} handed the helm to ${short(l.args.to)}`);
      }
    }

    for (const l of sealed) {
      if (l.eventName === "UnwrapFinalized") {
        // Sealed units never have more than 6 decimals, whatever the token has.
        if (l.args.cleartextAmount > 0n) push(l, `${short(l.args.receiver)} unsealed ${whole(l.args.cleartextAmount, Math.min(source.decimals, 6))} ${source.symbol}`);
        continue;
      }
      if (l.eventName !== "ConfidentialTransfer") continue;
      const { from, to, amount } = l.args;
      if (to === zeroAddress) {
        facts.set(keyOf(l), { kind: "burn", who: from, value: amount });
      } else if (from === zeroAddress) {
        // A mint is a wrap: the plain transfer in the same transaction carries the amount.
        const paying = paid.filter((s) => s.transactionHash === l.transactionHash);
        facts.set(keyOf(l), paying.length === 1 ? { kind: "wrap", who: to, value: String(paying[0]!.args.value) } : { kind: "moved", who: to });
        for (const p of paying) push(p, `${short(p.args.from)} sealed ${whole(p.args.value, source.decimals)} ${source.symbol}`);
      } else if (!isAddressEqual(to, source.mutiny) && !isAddressEqual(from, source.mutiny)) {
        facts.set(keyOf(l), { kind: "moved", who: to });
      }
    }
  }

  /** One scan at a time: the UI may ask again while a long first scan is still running. */
  const readLog = (source: LogSource, lag = HEAD_LAG) => (running ??= scan(source, lag).finally(() => (running = null)));

  const about = (kind: Fact["kind"], who: Address) => [...facts.values()].filter((f) => f.kind === kind && f.who === who);
  const votes = (muster: number) => [...facts.values()].filter((f) => f.kind === "vote" && f.muster === muster);
  const known: PublicFacts = {
    get complete() {
      return scanned;
    },
    ballots: (muster) => votes(muster).length,
    voters: (muster) => [...new Set(votes(muster).map((f) => f.who))],
    sealedBy: (who) =>
      about("moved", who).length ? null : about("wrap", who).reduce((sum, f) => sum + BigInt(f.value!), 0n),
    unwrapsBy: (who) => about("burn", who).map((f) => f.value as Hex),
  };
  return { readLog, soFar, saved, known };
}
