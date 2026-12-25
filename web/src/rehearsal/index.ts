import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import type { Backend, LogLine, Muster, Phase, Position, Seat, SealedNominee, Step, Vault } from "../backend";

/*
 * The rules of Mutiny.sol, replayed in memory. Nothing here is encrypted: "sealed" values are
 * held in private fields and simply never returned, which is why every screen that uses this class
 * must say it is a simulation.
 */

export const UNIT = 1_000_000n; // one whole token in sealed units (6 decimals)
export const HELM_WINDOW = 3 * 24 * 60 * 60;
export const COUNT_WINDOW = 7 * 24 * 60 * 60;
export const MUSTER_SECONDS = 3 * 24 * 60 * 60;
const RATE = 10n ** 12n;
const SUPPLY = 1_000_000_000n * UNIT;
const QUORUM_BPS = 1_000;
const WEI = 10n ** 18n;

export const YOUR_TOKENS = 40_000_000n * UNIT;

type Four<T> = [T, T, T, T];

export interface CrewMember {
  name: string;
  address: Address;
  sealed: bigint;
  /** False means this member only ever casts empty ballots, as cover. */
  backs: boolean;
  /** Seconds after a muster opens. */
  delay: number;
}

interface Entry {
  data: Muster;
  tally: Four<bigint>;
  locked: Map<Address, { amount: bigint; handle: Hex }>;
  /** Public on chain: who cast, in order. */
  voters: Address[];
  /** Fixed at the close, shown once settled. */
  outcome: Seat;
  /** At some ballot, enough tokens were sealed to make a quorum possible. */
  reachable: boolean;
}

interface Scheduled {
  at: number;
  run: () => void;
}

export interface RehearsalOptions {
  /** Real clock in milliseconds. Injected by tests. */
  clock?: () => number;
  /** Pause between wallet-like steps, so the steps can be read. */
  stepMs?: number;
  /** Simulated crew, captain and buyer. Tests turn them off to drive every move by hand. */
  crew?: boolean;
}

/** All musters on a vault close at shared moments, so that rivals can be ranked by weight. */
export function nextClose(now: number, length: number): number {
  const end = (Math.floor(now / length) + 1) * length;
  return end - now < Math.floor(length / 2) ? end + length : end;
}

export function randomHex(bytes = 32): Hex {
  const out = crypto.getRandomValues(new Uint8Array(bytes));
  return `0x${Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const whole = (units: bigint) => (units / UNIT).toLocaleString("en-US");

export class RehearsalBackend implements Backend {
  readonly kind = "rehearsal" as const;
  readonly explorer = null;

  readonly you: Address = randomHex(20);
  readonly captainAddress: Address = randomHex(20);
  readonly crew: CrewMember[] = [
    { name: "Ana", address: randomHex(20), sealed: 38_000_000n * UNIT, backs: true, delay: 2 },
    { name: "Bo", address: randomHex(20), sealed: 27_000_000n * UNIT, backs: true, delay: 9 },
    { name: "Cy", address: randomHex(20), sealed: 12_000_000n * UNIT, backs: false, delay: 16 },
  ];

  private readonly vaultAddress: Address = randomHex(20);
  private readonly mutiny: Address = randomHex(20);
  private readonly token: Address = randomHex(20);
  private readonly wrapper: Address = randomHex(20);

  private readonly clock: () => number;
  private readonly stepMs: number;
  private readonly withCrew: boolean;
  private offset = 0;

  private captain: Address = this.captainAddress;
  private captainSince: number;
  private holds = 0;
  private hold = (WEI * 184n) / 100n;

  private open = YOUR_TOKENS;
  /** Everything you sealed (positive) or unsealed (negative). Public on chain. */
  private moves: { at: number; amount: bigint }[] = [];
  private sealedBalance = 0n;
  private sealedHandle: Hex | null = null;
  private revealedSealed: Hex | null = null;
  private revealedLocked = new Set<Hex>();
  private approved = false;
  private drawnBy = new Map<Address, bigint>();

  private entries: Entry[] = [];
  private lines: LogLine[] = [];
  private queue: Scheduled[] = [];
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private realSeals = new Set<Hex>();
  private known: (SealedNominee & { musterId: number; seat: Seat })[] = [];
  /** Heaviest weight per closing moment, and where each muster ranks. Mirrors the contract. */
  private heaviest = new Map<number, bigint>();
  private ranks = new Map<number, number>();
  /** Musters per closing moment that could have won and are not closed yet. */
  private uncounted = new Map<number, number>();
  private closings = 0;
  private helmRank = 0;
  private changed = false;
  private nextTrade: number;
  private nextDraw: number;

  constructor(options: RehearsalOptions = {}) {
    this.clock = options.clock ?? (() => Date.now());
    this.stepMs = options.stepMs ?? 450;
    this.withCrew = options.crew ?? true;
    const start = this.now();
    this.captainSince = start - 40 * 24 * 60 * 60;
    this.nextTrade = start + 4;
    this.nextDraw = start + 95;
    if (this.withCrew) this.seed(start);
  }

  /** A muster is already running when the page opens: the crew sealed you in as seat 2. */
  private seed(start: number) {
    const nominee = this.makeSeal(this.you);
    // The other three seats hold people you were not told about.
    const seals: Four<Hex> = [randomHex(), nominee.seal, randomHex(), randomHex()];
    const openedAt = start - 2 * 60 * 60;
    this.createMuster(seals, openedAt, this.crew[0].address);
    // One ballot is already in; the other two arrive while you watch.
    this.queue.forEach((job, i) => (job.at = i === 0 ? openedAt + 60 : start + i * 7));
    this.known.push({ ...nominee, musterId: 0, seat: 2 });
    this.advance();
  }

  // ─── Clock ────────────────────────────────────────────────────────────────

  now(): number {
    return Math.floor(this.clock() / 1000) + this.offset;
  }

  fastForward(seconds: number): void {
    if (!(seconds >= 0)) throw new Error("The clock only runs forwards.");
    this.offset += Math.ceil(seconds);
    // Skipping must not hand the captain a free draw just before a count; they get the usual wait.
    this.nextDraw = this.now() + 95;
    this.changed = true;
    this.sync();
  }

  /** Run whatever the simulated world owes us, then tell listeners if anything moved. */
  private sync() {
    this.advance();
    if (this.changed) {
      this.changed = false;
      for (const l of this.listeners) l();
    }
  }

  private advance() {
    if (!this.withCrew) return;
    const now = this.now();
    this.queue.sort((a, b) => a.at - b.at);
    while (this.queue.length && this.queue[0].at <= now) {
      this.queue.shift()!.run();
      this.changed = true;
    }
    if (now >= this.nextTrade) {
      // One lump after a long skip, not thousands of small trades.
      const trades = BigInt(Math.min(40, 1 + Math.floor((now - this.nextTrade) / 7)));
      const amount = ((WEI / 100n) * BigInt(2 + Math.floor(Math.random() * 9))) * trades;
      this.hold += amount;
      this.nextTrade = now + 7;
      this.changed = true;
    }
    if (now >= this.nextDraw) {
      this.nextDraw = now + 95;
      if (this.captain === this.captainAddress && this.holds === 0 && this.hold > 0n) {
        this.payOut(this.captain);
        this.changed = true;
      }
    }
  }

  // ─── Reading ──────────────────────────────────────────────────────────────

  account(): Address {
    return this.you;
  }

  async connect(): Promise<Address> {
    return this.you;
  }

  async vault(): Promise<Vault> {
    this.advance();
    return {
      address: this.vaultAddress,
      token: { address: this.token, name: "Ghost Ship", symbol: "GHOST" },
      sealed: { address: this.wrapper, rate: RATE },
      captain: this.captain,
      captainSince: this.captainSince,
      quorumBps: QUORUM_BPS,
      musterSeconds: MUSTER_SECONDS,
      holds: this.holds,
      hold: this.hold,
    };
  }

  /** Public: what an address had sealed before a moment, less what it unsealed. */
  private sealedBy(who: Address, before = Infinity): bigint {
    if (who !== this.you) return this.crew.find((c) => c.address === who)?.sealed ?? 0n;
    return this.moves.reduce((sum, m) => (m.at < before ? sum + m.amount : sum), 0n);
  }

  /** All sealed tokens. Locked ones still count, so casting a ballot never moves this. */
  private ceiling(before = Infinity): bigint {
    const crew = this.withCrew ? this.crew.reduce((sum, c) => sum + c.sealed, 0n) : 0n;
    return crew + this.sealedBy(this.you, before);
  }

  async musters(): Promise<Muster[]> {
    this.advance();
    return this.entries
      .map((e, id) => {
        const voters = [...new Set(e.voters)];
        // What people seal or unseal after the close says nothing about this vote.
        const end = e.data.closesAt;
        return { ...e.data, ceiling: this.ceiling(end), voters, reach: voters.reduce((sum, v) => sum + this.sealedBy(v, end), 0n), releasable: this.releasable(id) };
      })
      .reverse();
  }

  async position(musterId: number | null): Promise<Position> {
    this.advance();
    const mine = musterId === null ? undefined : this.entries[musterId]?.locked.get(this.you);
    return {
      account: this.you,
      gas: WEI / 4n,
      open: this.open,
      sealedHandle: this.sealedHandle,
      sealed: this.sealedHandle && this.revealedSealed === this.sealedHandle ? this.sealedBalance : null,
      lockedHandle: mine?.handle ?? null,
      locked: mine && this.revealedLocked.has(mine.handle) ? mine.amount : null,
      approved: this.approved,
    };
  }

  async log(): Promise<LogLine[]> {
    this.advance();
    return [...this.lines].sort((a, b) => b.at - a.at);
  }

  /** Nominee secrets this browser was handed by the simulated crew. */
  knownSeals(): (SealedNominee & { musterId: number; seat: Seat })[] {
    return this.known.slice();
  }

  // ─── Acting ───────────────────────────────────────────────────────────────

  private async steps(step: Step | undefined, ...messages: string[]) {
    for (const message of messages) {
      step?.(message);
      if (this.stepMs) await new Promise((r) => setTimeout(r, this.stepMs));
    }
  }

  readonly pour = null;

  async reveal(musterId: number | null, step?: Step): Promise<{ sealed: bigint; locked: bigint }> {
    await this.steps(step, "Pretend signature: proving this account is yours", "Pretending to decrypt your own balances");
    this.advance();
    const mine = musterId === null ? undefined : this.entries[musterId]?.locked.get(this.you);
    this.revealedSealed = this.sealedHandle;
    if (mine) this.revealedLocked.add(mine.handle);
    this.changed = true;
    this.sync();
    return { sealed: this.sealedBalance, locked: mine?.amount ?? 0n };
  }

  async seal(amount: bigint, step?: Step): Promise<void> {
    if (amount <= 0n) throw new Error("Enter an amount above zero.");
    if (amount > this.open) throw new Error(`You only have ${whole(this.open)} unsealed GHOST. Enter that or less.`);
    await this.steps(step, "The amount you seal is public", "Wrapping your GHOST");
    if (amount > this.open) throw new Error("Those tokens were already sealed.");
    this.open -= amount;
    this.sealedBalance += amount;
    this.sealedHandle = randomHex();
    this.moves.push({ at: this.now(), amount });
    this.note(`${short(this.you)} sealed ${whole(amount)} GHOST`);
    this.changed = true;
    this.sync();
  }

  async unseal(amount: bigint, step?: Step): Promise<void> {
    if (amount <= 0n) throw new Error("Enter an amount above zero.");
    if (!this.sealedHandle) throw new Error("You have no sealed GHOST.");
    await this.steps(step, "Asking to unseal. The amount becomes public", "Returning your plain GHOST");
    // ERC-7984 rule: asking for more than you hold moves zero, and that zero is public too.
    const moved = amount <= this.sealedBalance ? amount : 0n;
    this.sealedBalance -= moved;
    this.open += moved;
    this.sealedHandle = randomHex();
    this.moves.push({ at: this.now(), amount: -moved });
    this.note(`${short(this.you)} unsealed ${whole(moved)} GHOST`);
    this.changed = true;
    this.sync();
  }

  async castBallot(id: number, weight: bigint, seat: Seat, step?: Step): Promise<void> {
    this.checkOpen(id);
    if (weight < 0n) throw new Error("Weight cannot be negative.");
    await this.steps(
      step,
      "Pretending to encrypt your weight and seat",
      ...(this.approved ? [] : ["Letting Mutiny move your sealed tokens"]),
      "Casting the ballot",
    );
    this.advance();
    this.checkOpen(id);
    this.approved = true;
    // ERC-7984 rule: asking for more than you hold moves zero instead of failing.
    const moved = weight <= this.sealedBalance ? weight : 0n;
    this.sealedBalance -= moved;
    this.sealedHandle = randomHex();
    this.record(id, this.you, moved, seat);
    this.changed = true;
    this.sync();
  }

  async reclaim(id: number, step?: Step): Promise<void> {
    const e = this.entry(id);
    if (this.now() < e.data.closesAt) throw new Error("Your weight stays locked until the muster closes.");
    if (!e.locked.has(this.you)) throw new Error("You have nothing locked in this muster.");
    await this.steps(step, "Returning your sealed tokens");
    const mine = e.locked.get(this.you);
    if (!mine) throw new Error("You have nothing locked in this muster.");
    e.locked.delete(this.you);
    this.sealedBalance += mine.amount;
    this.sealedHandle = randomHex();
    this.note(`${short(this.you)} took their sealed tokens back from muster ${id + 1}`);
    this.changed = true;
    this.sync();
  }

  makeSeal(nominee: Address): SealedNominee {
    const salt = randomHex();
    const seal = this.sealFor(nominee, salt);
    this.realSeals.add(seal);
    return { nominee, salt, seal };
  }

  sealFor(nominee: Address, salt: Hex): Hex {
    // Chain id 0 so a rehearsal seal can never be mistaken for a usable one.
    return keccak256(
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "bytes32" }],
        [0n, this.mutiny, this.vaultAddress, nominee, salt],
      ),
    );
  }

  async openMuster(seals: readonly [Hex, Hex, Hex, Hex], step?: Step): Promise<number> {
    await this.steps(step, "Posting four sealed names");
    this.advance();
    const id = this.createMuster([...seals] as Four<Hex>, this.now(), this.you);
    this.changed = true;
    this.sync();
    return id;
  }

  async closeMuster(id: number, step?: Step): Promise<void> {
    this.checkClosable(id);
    await this.steps(step, "Comparing the four totals. A real chain does this under encryption");
    this.advance();
    const e = this.checkClosable(id);
    const watch = e.data.closesAt;
    if (e.reachable) this.uncounted.set(watch, this.uncounted.get(watch)! - 1);
    const late = this.now() > watch + COUNT_WINDOW;
    if (!e.reachable || late) {
      e.data.phase = "quiet";
      this.note(`Muster ${id + 1}: all quiet, ${late ? "closed more than 7 days late" : "a quorum was never possible"}`);
    } else {
      e.data.phase = "counting";
      e.data.helmDeadline = this.now() + COUNT_WINDOW;
      let best = e.tally[0];
      let leader = 1;
      for (let i = 1; i < 4; i++) {
        if (e.tally[i] > best) {
          best = e.tally[i];
          leader = i + 1;
        }
      }
      // Musters that close together compete by weight. Of two equals, the one closed first wins.
      const rival = this.heaviest.get(watch);
      const wins = best >= e.data.quorum && (rival === undefined || best > rival);
      this.heaviest.set(watch, rival !== undefined && rival > best ? rival : best);
      this.ranks.set(id, watch * 1000 + ++this.closings);
      e.outcome = (wins ? leader : 0) as Seat;
      e.data.outcomeHandle = randomHex();
      this.holds++;
      this.note(`Muster ${id + 1} closed. Outcome ${short(e.data.outcomeHandle)} may now be decrypted`);
    }
    this.changed = true;
    this.sync();
  }

  async settle(id: number, step?: Step): Promise<Seat> {
    this.checkPhase(id, "counting");
    await this.steps(step, "Pretending to fetch the decrypted number and its proof", "Posting both");
    this.advance();
    const e = this.checkPhase(id, "counting");
    const result = e.outcome;
    e.data.result = result;
    if (result === 0) {
      e.data.phase = "quiet";
      this.holds--;
      this.note(`Muster ${id + 1}: all quiet`);
    } else {
      e.data.phase = "carried";
      e.data.helmDeadline = this.now() + HELM_WINDOW;
      this.note(`Muster ${id + 1} carried: seat ${result}`);
    }
    this.changed = true;
    this.sync();
    return result;
  }

  async takeHelm(id: number, salt: Hex, step?: Step): Promise<void> {
    const check = () => {
      const e = this.checkPhase(id, "carried");
      if (this.now() > e.data.helmDeadline) throw new Error("The three days to take the helm have passed. Release the hold instead.");
      if (this.ranks.get(id)! < this.helmRank) throw new Error("A heavier or later muster already took the helm, so this one no longer counts.");
      if (this.uncounted.get(e.data.closesAt)) throw new Error("Another muster closed at the same moment and has not been counted. Close it first.");
      if (this.sealFor(this.you, salt) !== e.data.seals[e.data.result - 1]) {
        throw new Error("That salt and this account do not open the winning seal. Use the nominee's wallet and saved salt.");
      }
      return e;
    };
    check();
    await this.steps(step, "Opening your seal for the first time");
    const e = check();
    e.data.phase = "done";
    this.helmRank = this.ranks.get(id)!;
    this.holds--;
    this.captain = this.you;
    this.captainSince = this.now();
    this.note(`${short(this.you)} took the helm from muster ${id + 1}`);
    this.changed = true;
    this.sync();
  }

  async forfeitHelm(id: number, step?: Step): Promise<void> {
    const check = () => {
      if (!this.releasable(id)) throw new Error("It is too early to release the hold: the count or the winner still has time.");
      return this.entry(id);
    };
    check();
    await this.steps(step, "Releasing the hold");
    check().data.phase = "done";
    this.holds--;
    this.note(`Muster ${id + 1}: the helm was not taken`);
    this.changed = true;
    this.sync();
  }

  async draw(step?: Step): Promise<void> {
    const check = () => {
      if (this.captain !== this.you) throw new Error("Only the captain can draw the hold.");
      if (this.holds !== 0) throw new Error("The hold is locked while a count is running.");
    };
    check();
    await this.steps(step, "Drawing the hold");
    check();
    this.payOut(this.you);
    this.changed = true;
    this.sync();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    if (!this.timer && this.withCrew) this.timer = setInterval(() => this.sync(), 1000);
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }

  // ─── Internals ────────────────────────────────────────────────────────────

  private releasable(id: number): boolean {
    const { phase, helmDeadline } = this.entry(id).data;
    if (phase !== "carried" && phase !== "counting") return false;
    return this.now() > helmDeadline || this.ranks.get(id)! < this.helmRank;
  }

  private payOut(to: Address) {
    this.drawnBy.set(to, (this.drawnBy.get(to) ?? 0n) + this.hold);
    this.note(`Captain ${short(to)} drew ${(Number(this.hold) / 1e18).toFixed(2)} BNB`);
    this.hold = 0n;
  }

  private createMuster(seals: Four<Hex>, openedAt: number, by: Address): number {
    const id = this.entries.length;
    const data: Muster = {
      id,
      vault: this.vaultAddress,
      phase: "open",
      openedAt,
      closesAt: nextClose(openedAt, MUSTER_SECONDS),
      helmDeadline: 0,
      ballots: 0,
      quorum: (SUPPLY * BigInt(QUORUM_BPS)) / 10_000n,
      ceiling: 0n,
      voters: [],
      reach: 0n,
      result: 0,
      seals,
      tallyHandles: [randomHex(), randomHex(), randomHex(), randomHex()],
      outcomeHandle: null,
      releasable: false,
    };
    this.entries.push({ data, tally: [0n, 0n, 0n, 0n], locked: new Map(), voters: [], outcome: 0, reachable: false });
    this.note(`${short(by)} opened muster ${id + 1} with four sealed names`, openedAt);
    if (this.withCrew) this.muster(id, seals, openedAt);
    return id;
  }

  /** Schedule the crew's ballots. They were told off-chain which seat holds a real nominee. */
  private muster(id: number, seals: Four<Hex>, openedAt: number) {
    const index = [1, 0, 2, 3].find((i) => this.realSeals.has(seals[i]));
    const seat = (index === undefined ? 2 : index + 1) as Seat;
    for (const member of this.crew) {
      const job: Scheduled = { at: openedAt + member.delay, run: () => {} };
      this.queue.push(job);
      Object.assign(job, {
        // A member whose tokens are still locked elsewhere moves zero, like anyone would.
        run: () => {
          const e = this.entries[id];
          if (e.data.phase !== "open") return;
          const busy = this.entries.some((o, i) => i !== id && o.data.closesAt > job.at && o.locked.has(member.address));
          this.record(id, member.address, member.backs && !busy ? member.sealed : 0n, member.backs ? seat : 0, job.at);
        },
      });
    }
  }

  private record(id: number, voter: Address, moved: bigint, seat: Seat, at = this.now()) {
    const e = this.entries[id];
    if (seat >= 1 && seat <= 4) e.tally[seat - 1] += moved;
    e.data.tallyHandles = [randomHex(), randomHex(), randomHex(), randomHex()];
    const before = e.locked.get(voter)?.amount ?? 0n;
    e.locked.set(voter, { amount: before + moved, handle: randomHex() });
    if (!e.reachable && this.ceiling() >= e.data.quorum) {
      e.reachable = true;
      this.uncounted.set(e.data.closesAt, (this.uncounted.get(e.data.closesAt) ?? 0) + 1);
    }
    e.data.ballots++;
    e.voters.push(voter);
    this.note(`${short(voter)} cast a ballot in muster ${id + 1}`, at);
  }

  private note(text: string, at = this.now()) {
    this.lines.push({ at, text });
    if (this.lines.length > 200) this.lines.shift();
  }

  private entry(id: number): Entry {
    const e = this.entries[id];
    if (!e) throw new Error("There is no such muster.");
    return e;
  }

  private checkOpen(id: number): Entry {
    const e = this.entry(id);
    if (e.data.phase !== "open" || this.now() >= e.data.closesAt) throw new Error("This muster is closed to new ballots.");
    return e;
  }

  private checkClosable(id: number): Entry {
    const e = this.checkPhase(id, "open");
    if (this.now() < e.data.closesAt) throw new Error("The muster is still open. Wait for the clock.");
    return e;
  }

  private checkPhase(id: number, phase: Phase): Entry {
    const e = this.entry(id);
    if (e.data.phase !== phase) throw new Error("This muster has already moved on. Reload the view and check its state.");
    return e;
  }
}

export function createRehearsalBackend(options?: RehearsalOptions): RehearsalBackend {
  return new RehearsalBackend(options);
}
