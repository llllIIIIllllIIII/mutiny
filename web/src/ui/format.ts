import { isAddress, isHex, type Address, type Hex } from "viem";
import type { Muster, SealedNominee, Seat } from "../backend";

export const UNIT = 1_000_000n;

export const short = (h: string) => (h.length > 14 ? `${h.slice(0, 6)}…${h.slice(-4)}` : h);

/** Sealed units to whole tokens, with a compact form for the large numbers. */
export function tokens(units: bigint): string {
  const whole = units / UNIT;
  const frac = units % UNIT;
  const tail = frac ? `.${frac.toString().padStart(6, "0").replace(/0+$/, "")}` : "";
  return whole.toLocaleString("en-US") + tail;
}

export function millions(units: bigint): string {
  const m = Number(units / UNIT) / 1e6;
  return m >= 1 ? `${m.toLocaleString("en-US", { maximumFractionDigits: 2 })}M` : tokens(units);
}

/** Accepts "40,000,000" or "1.5"; null when it is not an amount. */
export function parseTokens(text: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text.replace(/[,_\s]/g, ""));
  if (!m) return null;
  return BigInt(m[1]) * UNIT + BigInt((m[2] ?? "").padEnd(6, "0") || 0);
}

export function bnb(wei: bigint): string {
  return (Number(wei / 10n ** 12n) / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

export function duration(seconds: number): string {
  if (seconds <= 0) return "0s";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m ${s}s`;
  return `${m}m ${s}s`;
}

export const isHandle = (h: Hex | null | undefined): h is Hex => !!h && !/^0x0*$/.test(h);

export type Known = SealedNominee & { seat: Seat };

/**
 * Read what the Download button wrote and keep the names that belong to this muster. The seat comes
 * from the muster, and every salt is tried: a file can list a real seal next to a salt that does not open it.
 */
export function readSalts(text: string, m: Muster, sealFor: (nominee: Address, salt: Hex) => Hex): Known[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("This is not a salt file. Use the file or the text that the opener of the muster saved.");
  }
  const list = (parsed as { nominees?: unknown } | null)?.nominees ?? parsed;
  const names = (Array.isArray(list) ? list : [list]).filter(
    (n): n is SealedNominee => !!n && isAddress(n.nominee, { strict: false }) && isHex(n.salt) && n.salt.length === 66 && isHex(n.seal),
  );
  if (!names.length) throw new Error("There is no nominee with a salt in this file.");
  const here = names.filter((n) => m.seals.includes(n.seal.toLowerCase() as Hex));
  if (!here.length) throw new Error(`This file does not match muster ${m.id + 1}. None of its seals is in this muster. Ask for the right file, or pick another muster.`);
  const good = here.filter((n) => sealFor(n.nominee, n.salt) === n.seal.toLowerCase());
  if (!good.length) throw new Error("The seal in this file is in the muster, but the salt and the address do not open it. Do not rely on this file.");
  return good.map(({ nominee, salt, seal }) => ({ nominee, salt, seal: seal.toLowerCase() as Hex, seat: (m.seals.indexOf(seal.toLowerCase() as Hex) + 1) as Seat }));
}

/** Wallet and contract errors are written for developers. Say what happened and what to do. */
export function explain(error: unknown): string {
  const raw = error instanceof Error ? ((error as { shortMessage?: string }).shortMessage ?? error.message) : String(error);
  if (/reject|denied|4001/i.test(raw)) return "You declined the request in your wallet. Press the button again when ready.";
  if (/insufficient funds|exceeds the balance/i.test(raw)) return "This wallet does not have enough tBNB for gas. Get some from the BNB testnet faucet, then retry.";
  if (/no wallet|ethereum is undefined|provider not found/i.test(raw)) return "No wallet found. Install a browser wallet, or switch to Rehearsal.";
  if (/fetch|network|timeout|timed out/i.test(raw)) return `The network did not answer. Wait a moment and retry. (${raw.slice(0, 120)})`;
  return raw.length > 220 ? `${raw.slice(0, 220)}…` : raw;
}

