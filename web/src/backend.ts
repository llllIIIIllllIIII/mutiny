import type { Address, Hex } from "viem";

/** Seats 1..4 can win. 0 backs nobody and looks identical on chain. */
export type Seat = 0 | 1 | 2 | 3 | 4;
export type Phase = "open" | "counting" | "quiet" | "carried" | "done";

/** Everything here is public. Amounts of the memecoin are in sealed units (6 decimals). */
export interface Vault {
  address: Address;
  token: { address: Address; name: string; symbol: string };
  /** Confidential ERC-7984 wrapper. Null until someone seals the token for the first time. */
  sealed: { address: Address; rate: bigint } | null;
  captain: Address;
  captainSince: number;
  quorumBps: number;
  musterSeconds: number;
  /** Non-zero while a result is being read or a winner has not taken the helm. */
  holds: number;
  /** Royalties waiting in the vault, in wei. */
  hold: bigint;
}

export interface Muster {
  id: number;
  vault: Address;
  phase: Phase;
  /** Unix seconds. */
  openedAt: number;
  closesAt: number;
  helmDeadline: number;
  /** Ballots cast, including empty ones. */
  ballots: number;
  /** Weight one nominee needs. */
  quorum: bigint;
  /** All sealed tokens that exist. */
  ceiling: bigint;
  /** Who cast a ballot, each once. Public. */
  voters: readonly Address[];
  /**
   * The most the voters could have brought, added up from public seal amounts. Equal to `ceiling`
   * when a voter received a hidden transfer, because then nobody can bound them.
   */
  reach: bigint;
  /** 0 until settled, or if nothing happened. */
  result: Seat;
  seals: readonly [Hex, Hex, Hex, Hex];
  /** Encrypted tallies. Handles only: nobody can decrypt these. */
  tallyHandles: readonly [Hex, Hex, Hex, Hex];
  outcomeHandle: Hex | null;
  /** Anyone may release the hold now: the winner never came, was overtaken, or no proof arrived. */
  releasable: boolean;
}

/** What the connected holder can know about themselves. `null` means "encrypted, not decrypted yet". */
export interface Position {
  account: Address;
  gas: bigint;
  /** Public, unsealed memecoin balance, in sealed units. */
  open: bigint;
  sealedHandle: Hex | null;
  sealed: bigint | null;
  lockedHandle: Hex | null;
  locked: bigint | null;
  /** Mutiny may move sealed tokens for this account. */
  approved: boolean;
}

/** A nominee hidden behind a seal. The salt is the only way to take the helm later: never lose it. */
export interface SealedNominee {
  nominee: Address;
  salt: Hex;
  seal: Hex;
}

export interface LogLine {
  /** Unix seconds. */
  at: number;
  /** Exactly what a block explorer would show: public facts only. */
  text: string;
  tx?: Hex;
}

export type Step = (message: string) => void;

export interface Backend {
  readonly kind: "rehearsal" | "live";
  readonly explorer: string | null;

  account(): Address | null;
  connect(): Promise<Address>;

  vault(): Promise<Vault>;
  /** Newest first. */
  musters(): Promise<Muster[]>;
  position(musterId: number | null): Promise<Position>;
  /** Public chain events, newest first. */
  log(): Promise<LogLine[]>;
  /** Seconds. The rehearsal clock can be fast-forwarded. */
  now(): number;

  /** Ask the wallet to sign, then decrypt this holder's own sealed and locked balances. */
  reveal(musterId: number | null, step?: Step): Promise<{ sealed: bigint; locked: bigint }>;

  /** Testnet only: one helping of the demo token per wallet, enough to carry a muster alone. */
  readonly pour: ((step?: Step) => Promise<void>) | null;

  seal(amount: bigint, step?: Step): Promise<void>;
  /** Turn sealed tokens back into plain ones. The amount becomes public. */
  unseal(amount: bigint, step?: Step): Promise<void>;
  castBallot(id: number, weight: bigint, seat: Seat, step?: Step): Promise<void>;
  reclaim(id: number, step?: Step): Promise<void>;

  makeSeal(nominee: Address): SealedNominee;
  openMuster(seals: readonly [Hex, Hex, Hex, Hex], step?: Step): Promise<number>;
  closeMuster(id: number, step?: Step): Promise<void>;
  /** Fetch the decrypted outcome and its proof, then post both. */
  settle(id: number, step?: Step): Promise<Seat>;
  takeHelm(id: number, salt: Hex, step?: Step): Promise<void>;
  forfeitHelm(id: number, step?: Step): Promise<void>;
  /** Captain only: send the hold to the captain. */
  draw(step?: Step): Promise<void>;

  /** Called after anything changes. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void;
}
