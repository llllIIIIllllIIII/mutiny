import { useState, type ReactNode } from "react";
import type { Address, Hex } from "viem";
import type { Muster, Position, SealedNominee, Seat, Vault } from "../backend";
import { Pennant } from "./Flags";
import { millions, short, tokens, isHandle } from "./format";

export type Viewer = "you" | "captain" | "chain";
const VIEWERS: { id: Viewer; name: string; note: string }[] = [
  { id: "you", name: "You", note: "a holder, with your keys" },
  { id: "captain", name: "The captain", note: "the creator being voted on" },
  { id: "chain", name: "The chain", note: "anyone with a block explorer" },
];

/** A sealed value, shown as the ciphertext handle that really stands for it. */
export function Cipher({ handle, note }: { handle: Hex | null; note?: string }) {
  return (
    <span className="cipher">
      <span className="cipher-mark">Sealed</span>
      {isHandle(handle) && (
        <code title={handle}>
          {handle.slice(0, 10)}…{handle.slice(-6)}
        </code>
      )}
      {note && <span className="cell-note">{note}</span>}
    </span>
  );
}

function Plain({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <span className="plain">
      <span className="plain-value">{children}</span>
      {note && <span className="cell-note">{note}</span>}
    </span>
  );
}

/** What the captain can honestly work out from public facts. */
export function captainConclusion(m: Muster): { tone: "safe" | "unsure" | "lost"; text: string } {
  if (m.phase === "quiet") return { tone: "safe", text: "No seat won. How close it came is never decrypted." };
  if (m.phase === "done" && m.result === 0) return { tone: "safe", text: "Nobody posted the result in time, so nothing changed." };
  if (m.result !== 0) return { tone: "lost", text: `Seat ${m.result} won with at least ${millions(m.quorum)}. How much more is never decrypted, but public seal amounts can prove who backed it.` };
  if (m.ballots === 0) return { tone: "safe", text: "Nobody has voted yet." };
  const casts = m.ballots === 1 ? "1 ballot is in" : `${m.ballots} ballots are in`;
  if (m.reach < m.quorum) {
    return {
      tone: "safe",
      text: `I am safe for now. ${casts}, but ${m.voters.length === 1 ? "the wallet behind it" : "the wallets behind them"} sealed ${millions(m.reach)} at most, ${millions(m.quorum - m.reach)} short of quorum.`,
    };
  }
  return {
    tone: "unsure",
    text: `I cannot tell. ${casts}. ${m.ballots === 1 ? "It may be empty, or it" : "Any of them may be empty, or together they"} may carry up to ${millions(m.reach)}. Quorum is ${millions(m.quorum)}.`,
  };
}

export interface EyesProps {
  muster: Muster;
  /** Whoever took the helm from this muster, if that is still the current captain. */
  helmsman: Address | null;
  vault: Vault;
  position: Position | null;
  known: (SealedNominee & { seat: Seat })[];
  choices: Seat[];
  onReveal: () => void;
  revealing: boolean;
}

export function Eyes({ muster: m, helmsman, vault, position: p, known, choices, onReveal, revealing }: EyesProps) {
  const [viewer, setViewer] = useState<Viewer>("you");
  const conclusion = captainConclusion(m);
  const settled = m.phase === "quiet" || m.result !== 0;

  const rows: { key: string; label: ReactNode; cells: Record<Viewer, ReactNode> }[] = [];
  const same = (node: ReactNode) => ({ you: node, captain: node, chain: node });

  rows.push({
    key: "ballots",
    label: "Ballots cast",
    cells: {
      you: <Plain note="empty ones count too">{m.ballots}</Plain>,
      captain: <Plain note="cannot tell empty from real">{m.ballots}</Plain>,
      chain: <Plain note={m.voters.length ? `from ${m.voters.map(short).join(", ")}` : "each sender is public"}>{m.ballots}</Plain>,
    },
  });

  const hasBallot = isHandle(p?.lockedHandle);
  const voted = hasBallot || choices.length > 0;
  const hidden = hasBallot ? (
    <Cipher handle={p!.lockedHandle} />
  ) : voted ? (
    <Plain note="the locked tokens were returned">Taken back</Plain>
  ) : (
    <Plain note="no ballot from this holder yet">Nothing</Plain>
  );
  rows.push({
    key: "weight",
    label: "Your weight",
    cells: {
      you:
        hasBallot && p!.locked !== null ? (
          <Plain note="only you can decrypt this">{tokens(p!.locked)}</Plain>
        ) : hasBallot ? (
          <span>
            <Cipher handle={p!.lockedHandle} />
            <button className="quiet-button" onClick={onReveal} disabled={revealing}>
              {revealing ? "Decrypting" : "Decrypt mine"}
            </button>
          </span>
        ) : (
          hidden
        ),
      captain: hidden,
      chain: hidden,
    },
  });

  const unstored = <Cipher handle={null} note="never stored, nobody can decrypt it" />;
  rows.push({
    key: "seat",
    label: "Your seat",
    cells: {
      you: choices.length ? (
        <Plain note="remembered by this browser, not read from the chain">
          {choices.map((c) => (c === 0 ? "Empty" : `Seat ${c}`)).join(", ")}
        </Plain>
      ) : (
        <Plain note={hasBallot ? "cast elsewhere; the chain cannot tell you" : "not chosen yet"}>None</Plain>
      ),
      captain: voted ? unstored : <Plain>Nothing</Plain>,
      chain: voted ? unstored : <Plain>Nothing</Plain>,
    },
  });

  ([1, 2, 3, 4] as const).forEach((seat) => {
    const seal = m.seals[seat - 1];
    const mine = known.find((k) => k.seal === seal);
    const tally = <Cipher handle={m.tallyHandles[seat - 1]} />;
    const sealLine = (
      <span className="nominee">
        Nominee <code title={seal}>{short(seal)}</code>
      </span>
    );
    // Taking the helm is public, so from then on the captain and the chain both know this seat.
    const shown =
      m.result === seat && helmsman ? (
        <Plain note="revealed by taking the helm">{short(helmsman)}</Plain>
      ) : (
        sealLine
      );
    const publicCell = (
      <>
        {shown}
        {tally}
      </>
    );
    rows.push({
      key: `seat${seat}`,
      label: (
        <>
          <span className="seat-label">
            <Pennant seat={seat} size={22} label={false} />
            Seat {seat}
          </span>
          <span className="cell-note">nominee, support</span>
        </>
      ),
      cells: {
        you: (
          <>
            {mine ? (
              <span className="nominee">
                Nominee <strong>{mine.nominee.toLowerCase() === p?.account.toLowerCase() ? "You" : short(mine.nominee)}</strong>
                <span className="cell-note">(you hold the salt)</span>
              </span>
            ) : (
              sealLine
            )}
            {tally}
          </>
        ),
        captain: publicCell,
        chain: publicCell,
      },
    });
  });

  rows.push({ key: "quorum", label: "Quorum", cells: same(<Plain note={`${vault.quorumBps / 100}% of supply`}>{millions(m.quorum)}</Plain>) });
  rows.push({ key: "ceiling", label: "Most support there could be", cells: same(<Plain note={`what the voters sealed, which is public. All wallets together: ${millions(m.ceiling)}`}>{millions(m.reach)}</Plain>) });
  const result = settled ? (
    <Plain note="the only number ever decrypted">
      <strong>{m.result === 0 ? "All quiet" : `Seat ${m.result}`}</strong>
    </Plain>
  ) : (
    <Cipher handle={m.outcomeHandle} note={m.phase === "open" ? "not counted yet" : m.phase === "counting" ? "waiting for its proof" : "never posted"} />
  );
  rows.push({ key: "result", label: "Result", cells: same(result) });

  return (
    <section className="eyes" aria-labelledby="eyes-title" data-viewer={viewer}>
      <div className="eyes-head">
        <h2 id="eyes-title">One muster, three pairs of eyes</h2>
        <div className="switch eyes-switch" role="group" aria-label="Whose eyes">
          {VIEWERS.map((v) => (
            <button key={v.id} aria-pressed={viewer === v.id} onClick={() => setViewer(v.id)}>
              {v.name}
            </button>
          ))}
        </div>
      </div>
      <p className="seal-key">Hatched means encrypted. Support per seat is never decrypted, and nobody can tell whether four seals hide four people or one.</p>
      <p className={`conclusion ${conclusion.tone}`} aria-live="polite">
        <span>The captain can conclude</span>
        <q>{conclusion.text}</q>
      </p>
      <table>
        <thead>
          <tr>
            <th scope="col">
              <span className="sr">Fact</span>
            </th>
            {VIEWERS.map((v) => (
              <th key={v.id} scope="col" data-col={v.id}>
                {v.name}
                <small>{v.note}</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={r.key === "result" ? "result-row" : undefined}>
              <th scope="row">{r.label}</th>
              {VIEWERS.map((v) => (
                <td key={v.id} data-col={v.id}>
                  {r.cells[v.id]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
