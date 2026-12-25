import { useState, type FormEvent } from "react";
import { isAddress, type Address, type Hex } from "viem";
import type { Backend, Muster, Position, Seat, Vault } from "../backend";
import { Pennant } from "./Flags";
import { bnb, parseTokens, readSalts, short, tokens, UNIT, isHandle, type Known } from "./format";
import { TaskNote, type Task } from "./useTask";

interface Common {
  backend: Backend;
  task: Task;
  vault: Vault;
}

interface MoveProps extends Common {
  muster: Muster;
  /** Open musters with ballots that closed, or will close, at the same moment as this one. */
  rivals: Muster[];
  /** Null while the connected account's own numbers are still on their way. */
  position: Position | null;
  known: Known[];
  now: number;
  skip: ((seconds: number) => void) | null;
  sealFor: (nominee: Address, salt: Hex) => Hex;
  onCast: (seat: Seat) => void;
  onSettled: (seat: Seat) => void;
  onSalts: (salts: Known[]) => void;
  onSelect: (id: number) => void;
}

const nobody: Position = { account: "0x0000000000000000000000000000000000000000", gas: 0n, open: 0n, sealedHandle: null, sealed: null, lockedHandle: null, locked: null, approved: false };

/** The sequence of one muster. Only the steps that can happen now are open. */
export function YourMove({ backend, task, vault, muster: m, rivals, position, known, now, skip, sealFor, onCast, onSettled, onSalts, onSelect }: MoveProps) {
  const p = position ?? nobody;
  const [amount, setAmount] = useState("");
  const [weight, setWeight] = useState("");
  const [seat, setSeat] = useState<Seat | null>(null);
  const [back, setBack] = useState("");
  /** Sealed here and not yet used. The chain only returns a ciphertext, but we know what went in. */
  const [fresh, setFresh] = useState(0n);
  const busy = task.busy !== null;
  const open = m.phase === "open" && now < m.closesAt;
  const due = now >= m.closesAt;
  const sym = vault.token.symbol;

  const sealAmount = parseTokens(amount || (p.open / UNIT).toString());
  const castAmount = seat === 0 ? 0n : parseTokens(weight || (p.sealed !== null ? tokens(p.sealed) : ""));
  const backAmount = parseTokens(back || (p.sealed !== null ? tokens(p.sealed) : ""));
  const isSealed = isHandle(p.sealedHandle);

  const prefill = (units: bigint) => {
    setFresh(units);
    setWeight(units ? tokens(units) : "");
  };
  const submitSeal = async (e: FormEvent) => {
    e.preventDefault();
    if (!sealAmount || !(await task.run("seal", (s) => backend.seal(sealAmount, s)))) return;
    setAmount("");
    prefill(fresh + sealAmount);
  };
  const submitUnseal = async (e: FormEvent) => {
    e.preventDefault();
    if (!backAmount || !(await task.run("unseal", (s) => backend.unseal(backAmount, s)))) return;
    setBack("");
    prefill(0n);
  };
  const submitCast = async (e: FormEvent) => {
    e.preventDefault();
    if (seat === null || castAmount === null) return;
    if (!(await task.run("cast", (s) => backend.castBallot(m.id, castAmount, seat, s)))) return;
    onCast(seat);
    if (seat !== 0) prefill(0n);
  };
  const why =
    backend.account() === null
      ? "Connect your wallet first."
      : seat === null
        ? "Pick a seat, or an empty ballot."
        : castAmount !== null
          ? null
          : weight
            ? "Type the weight as a plain number, such as 1000."
            : isSealed
              ? `${isHandle(p.lockedHandle) ? "Your ballot is in. To add another, type" : "Type"} a weight, or press Decrypt my balance to use it all.`
              : `Seal some ${sym} first, or choose an empty ballot.`;

  const winning = m.result ? known.find((k) => k.seal === m.seals[m.result - 1]) : undefined;
  const isMe = winning && winning.nominee.toLowerCase() === p.account.toLowerCase();
  const expired = m.helmDeadline > 0 && now > m.helmDeadline;

  return (
    <section className="moves" id="your-move" tabIndex={-1} aria-labelledby="moves-title">
      <h2 id="moves-title">Your move</h2>
      <ol>
        <li className={open && p.open > 0n && !p.sealed ? "live" : ""}>
          <h3>Seal your {sym}</h3>
          {backend.account() === null ? (
            <p>Connect your wallet to see your balance.</p>
          ) : !position ? (
            <p>Reading your balance.</p>
          ) : (
          <p>
            Unsealed: <strong>{tokens(p.open)}</strong>.{" "}
            {p.sealed !== null ? (
              <>
                Sealed: <strong>{tokens(p.sealed)}</strong>.
              </>
            ) : isSealed ? (
              <>Sealed balance is encrypted.</>
            ) : (
              <>Nothing sealed yet.</>
            )}
          </p>
          )}
          {backend.kind === "live" && position && backend.account() !== null && p.open === 0n && !isSealed && (
            <p className="hint">This wallet holds no {sym}. Get some of the token, then seal it here.</p>
          )}
          {backend.pour && position && p.open === 0n && !isSealed && (
            <>
              <button className="primary" disabled={busy} onClick={() => void task.run("pour", (s) => backend.pour!(s))}>
                Get test {sym}
              </button>
              <p className="hint">Free on testnet, once per wallet. One helping is enough to win a muster alone, so you can try every step.</p>
            </>
          )}
          <TaskNote task={task} id="pour" />
          {isSealed && p.sealed === null && (
            <button onClick={() => void task.run("reveal", (s) => backend.reveal(m.id, s))} disabled={busy}>
              Decrypt my balance
            </button>
          )}
          {p.open > 0n && (
            <form onSubmit={(e) => void submitSeal(e)}>
              <label>
                Amount to seal
                <input inputMode="decimal" value={amount} placeholder={tokens(p.open)} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <button className="primary" disabled={busy || !sealAmount}>
                Seal tokens
              </button>
              <p className="hint">The amount you seal is public. So is casting a ballot, and so is any amount you later unseal.</p>
            </form>
          )}
          <TaskNote task={task} id="seal" />
          <TaskNote task={task} id="reveal" />
          {isSealed && (
            <details>
              <summary>Turn sealed {sym} back into plain {sym}</summary>
              <form onSubmit={(e) => void submitUnseal(e)}>
                <p className="warn">Unsealing publishes the amount. During a muster it can give away whether your ballot carried weight, so wait until after the close.</p>
                <label>
                  Amount to unseal
                  <input inputMode="decimal" value={back} placeholder={p.sealed !== null ? tokens(p.sealed) : "how much"} onChange={(e) => setBack(e.target.value)} />
                </label>
                <button disabled={busy || !backAmount}>Unseal</button>
                <p className="hint">
                  {p.sealed !== null && backAmount !== null && backAmount > p.sealed
                    ? "That is more than you hold sealed, so nothing would come back."
                    : !backAmount
                      ? "Type an amount above zero. Weight locked in a muster has to be taken back first."
                      : "Weight locked in a muster has to be taken back first."}
                </p>
              </form>
            </details>
          )}
          <TaskNote task={task} id="unseal" />
        </li>

        <li className={open ? "live" : ""}>
          <h3>Cast a ballot</h3>
          {open ? (
            <form onSubmit={(e) => void submitCast(e)}>
              <fieldset>
                <legend>Back which seat?</legend>
                <div className="seats">
                  {([1, 2, 3, 4] as const).map((n) => (
                    <label key={n} className="seat">
                      <input type="radio" name="seat" checked={seat === n} onChange={() => setSeat(n)} />
                      <Pennant seat={n} size={24} label={false} />
                      <span>Seat {n}</span>
                    </label>
                  ))}
                  <label className="seat empty">
                    <input type="radio" name="seat" checked={seat === 0} onChange={() => setSeat(0)} />
                    <span>Empty ballot</span>
                  </label>
                </div>
              </fieldset>
              {seat === 0 ? (
                isSealed ? (
                  <p className="hint">Backs nobody and looks like a real ballot. It is cover for everyone who did vote.</p>
                ) : (
                  <p className="warn">This wallet never held sealed {sym}, so everyone can tell an empty ballot from it is empty. Seal a little first.</p>
                )
              ) : (
                <label>
                  Weight in sealed {sym}
                  <input inputMode="decimal" value={weight} placeholder={p.sealed !== null ? tokens(p.sealed) : "how much to lock"} onChange={(e) => setWeight(e.target.value)} />
                </label>
              )}
              {!!castAmount && position && (p.sealed !== null ? castAmount > p.sealed : !isSealed) && (
                <p className="warn">That is more than you hold sealed, so the ballot would carry zero.</p>
              )}
              <button className="primary" disabled={busy || why !== null} aria-describedby="cast-reason">
                {seat === 0 ? "Cast empty ballot" : "Cast sealed ballot"}
              </button>
              {(why || (backend.kind === "rehearsal" && m.id === 0 && !isHandle(p.lockedHandle))) && (
                <p id="cast-reason" className="hint">
                  {why ?? "All 40M on seat 2 gives one ending. An empty ballot shows the other."}
                </p>
              )}
            </form>
          ) : (
            <p>Ballots are closed.</p>
          )}
          <TaskNote task={task} id="cast" />
        </li>

        <li className={m.phase === "open" || m.phase === "counting" ? "live" : ""}>
          <h3>Close and count</h3>
          {m.phase === "open" && !due && (
            <>
              <p>Anyone can close it when the clock runs out.</p>
              {skip && (
                <button onClick={() => skip(m.closesAt - now)} disabled={busy}>
                  Skip to the close
                </button>
              )}
            </>
          )}
          {m.phase === "open" && due && (
            <button className="primary" disabled={busy} onClick={() => void task.run("close", (s) => backend.closeMuster(m.id, s))}>
              Close the muster
            </button>
          )}
          {m.phase === "counting" && (
            <>
              <p>The count is encrypted. Post the one decrypted number to finish.</p>
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  void task.run("settle", async (s) => {
                    onSettled(await backend.settle(m.id, s));
                  })
                }
              >
                Reveal the result
              </button>
            </>
          )}
          {!["open", "counting"].includes(m.phase) && <p>{m.result !== 0 ? `Counted. Seat ${m.result} won.` : m.phase === "quiet" ? "Counted. All quiet." : "The result was never posted."}</p>}
          <TaskNote task={task} id="close" />
          <TaskNote task={task} id="settle" />
        </li>

        <li className={m.phase === "carried" || (due && isHandle(p.lockedHandle)) ? "live" : ""}>
          <h3>Afterwards</h3>
          {m.phase === "carried" && !m.releasable && (
            <>
              {isMe ? (
                <button className="primary" disabled={busy} onClick={() => void task.run("helm", (s) => backend.takeHelm(m.id, winning!.salt, s))}>
                  Take the helm
                </button>
              ) : winning ? (
                <p>
                  Seat {m.result} is <code>{short(winning.nominee)}</code>. Connect that wallet to take the helm.
                </p>
              ) : (
                <p>Only the nominee in seat {m.result} can take the helm, with their wallet and salt file.</p>
              )}
              {rivals.length > 0 && (
                <p className="hint">
                  Muster {rivals[0].id + 1} closed at the same moment. If it could have won, it has to be closed first.{" "}
                  <button className="link-button" onClick={() => onSelect(rivals[0].id)}>
                    Show muster {rivals[0].id + 1}
                  </button>
                </p>
              )}
              {skip && !isMe && <button onClick={() => skip(m.helmDeadline - now + 1)}>Skip past the helm window</button>}
            </>
          )}
          {m.releasable && (
            <>
              <p>
                {!expired
                  ? "A heavier or later muster already took the helm."
                  : m.phase === "counting"
                    ? "Nobody posted the result in 7 days, so anyone can release the hold."
                    : "The winner never came, so the captain stays."}
              </p>
              <button disabled={busy} onClick={() => void task.run("forfeit", (s) => backend.forfeitHelm(m.id, s))}>
                Release the hold
              </button>
            </>
          )}
          {m.phase === "done" && <p>{vault.captain.toLowerCase() === p.account.toLowerCase() ? "You are the captain now. Draw the hold below." : "The handover is finished."}</p>}
          {isHandle(p.lockedHandle) ? (
            <>
              <p>{due ? "Your weight is free to take back." : "Your weight unlocks when the clock runs out, whatever else happens."}</p>
              <button disabled={busy || !due} onClick={() => void task.run("reclaim", (s) => backend.reclaim(m.id, s))}>
                Take my sealed tokens back
              </button>
            </>
          ) : (
            position && m.phase !== "done" && <p>Nothing of yours is locked here.</p>
          )}
          {["open", "counting", "carried"].includes(m.phase) && <ImportSalts muster={m} wanted={m.phase === "carried" && !m.releasable && !winning} account={p.account} sealFor={sealFor} onSalts={onSalts} />}
          <TaskNote task={task} id="helm" />
          <TaskNote task={task} id="forfeit" />
          <TaskNote task={task} id="reclaim" />
        </li>
      </ol>
    </section>
  );
}

/** A nominee is usually not the person who opened the muster, so the salt reaches them as a file. */
function ImportSalts({ muster, wanted, account, sealFor, onSalts }: { muster: Muster; wanted: boolean; account: Address; sealFor: MoveProps["sealFor"]; onSalts: (salts: Known[]) => void }) {
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const read = (source: string) => {
    try {
      const salts = readSalts(source, muster, sealFor);
      onSalts(salts);
      setText("");
      const mine = salts.filter((s) => s.nominee.toLowerCase() === account.toLowerCase());
      const names = (list: Known[]) => `seat${list.length > 1 ? "s" : ""} ${list.map((s) => s.seat).join(", ")}`;
      setResult({
        ok: true,
        text: mine.length ? `The file matches. You are the nominee in ${names(mine)}.` : `The file matches ${names(salts)}, for ${[...new Set(salts.map((s) => short(s.nominee)))].join(", ")}. That is not the connected wallet.`,
      });
    } catch (e) {
      setResult({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <details open={wanted}>
      <summary>I was sent a salt file</summary>
      <label>
        Choose the file
        <input
          type="file"
          accept=".json,application/json,text/plain"
          onChange={(e) => {
            const input = e.target;
            void input.files?.[0]?.text().then((t) => {
              input.value = "";
              read(t);
            });
          }}
        />
      </label>
      <label>
        Or paste its text
        <textarea rows={3} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button disabled={!text.trim()} onClick={() => read(text)}>
        Check the salt
      </button>
      {result && (
        <p className={result.ok ? "notice" : "error"} role={result.ok ? "status" : "alert"}>
          {result.text}
        </p>
      )}
    </details>
  );
}

export function CaptainsVault({ backend, task, vault, account }: Common & { account: Address | null }) {
  const isCaptain = !!account && vault.captain.toLowerCase() === account.toLowerCase();
  const reason =
    vault.holds > 0
      ? "A count is running, so the hold is locked until it resolves."
      : !isCaptain
        ? "Only the captain can draw. You are not the captain."
        : vault.hold === 0n
          ? "The hold is empty. Royalties arrive as people trade."
          : null;
  return (
    <section className="vault" aria-labelledby="vault-title">
      <h2 id="vault-title">The captain's vault</h2>
      <p className="big-figure">
        {bnb(vault.hold)} <span>BNB in the hold</span>
      </p>
      <dl>
        <dt>Captain</dt>
        <dd>
          <code>{short(vault.captain)}</code> {isCaptain ? "(you)" : ""}
        </dd>
        <dt>Where it comes from</dt>
        <dd>94% of the royalty on every {vault.token.symbol} trade</dd>
      </dl>
      <button disabled={task.busy !== null || reason !== null} aria-describedby="draw-reason" onClick={() => void task.run("draw", (s) => backend.draw(s))}>
        Draw the hold
      </button>
      <p id="draw-reason" className="hint">
        {reason ?? "Sends everything in the hold to your wallet."}
      </p>
      <TaskNote task={task} id="draw" />
    </section>
  );
}

export function OpenMuster({ backend, task, vault, account, onSeals, onOpened }: Common & { account: Address | null; onSeals: (s: Known[]) => void; onOpened: (id: number) => void }) {
  const [names, setNames] = useState(["", "", "", ""]);
  const [made, setMade] = useState<{ seals: [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`]; secrets: Known[] } | null>(null);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState("");

  const make = (e: FormEvent) => {
    e.preventDefault();
    const bad = names.findIndex((n) => n.trim() && !isAddress(n.trim(), { strict: false }));
    if (bad >= 0) return setProblem(`Seat ${bad + 1} is not a wallet address. Paste a 0x address of 42 characters, or leave it empty.`);
    if (!names.some((n) => n.trim())) return setProblem("Name at least one nominee.");
    setProblem("");
    const secrets: Known[] = [];
    const named = names.map((n) => n.trim()).filter(Boolean);
    let spare = 0;
    const seals = names.map((n, i) => {
      // An unused seat must still belong to someone: a captain could win it for nobody otherwise.
      const s = backend.makeSeal((n.trim() || named[spare++ % named.length]) as Address);
      secrets.push({ ...s, seat: (i + 1) as Seat });
      return s.seal;
    }) as [`0x${string}`, `0x${string}`, `0x${string}`, `0x${string}`];
    setMade({ seals, secrets });
    setSaved(false);
  };

  const text = made ? JSON.stringify({ app: "mutiny", mode: backend.kind, vault: vault.address, nominees: made.secrets }, null, 2) : "";
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "mutiny-nominee-salts.json";
    a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
    onSeals(made!.secrets);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaved(true);
      onSeals(made!.secrets);
    } catch {
      setProblem("The browser blocked copying. Use Download instead.");
    }
  };

  return (
    <section className="open-muster" aria-labelledby="open-title">
      <h2 id="open-title">Open a new muster</h2>
      <p>
        Anyone can open one, so an open muster proves nothing. Nominees stay hidden unless they win. Seats you leave empty get another seal for the people you did name, so a captain cannot win one for
        nobody.
      </p>
      <p>Opening is public. Your address is recorded as the opener. People may guess that you are a nominee.</p>
      {!made ? (
        <form onSubmit={make} noValidate>
          {names.map((n, i) => (
            <label key={i} className="nominee-input">
              <Pennant seat={(i + 1) as 1 | 2 | 3 | 4} size={22} label={false} />
              <span>Seat {i + 1}</span>
              <input value={n} placeholder="empty: repeat nominee" spellCheck={false} onChange={(e) => setNames(names.map((v, j) => (j === i ? e.target.value : v)))} />
            </label>
          ))}
          <div className="row">
            <button className="primary">Seal the nominees</button>
            {account && (
              <button type="button" onClick={() => setNames(names.map((v, j) => (j === 1 ? account : v)))}>
                Put me in seat 2
              </button>
            )}
          </div>
        </form>
      ) : (
        <div>
          <p className="warn">Save the salt now. Without it a winning nominee can never take the helm, and nobody can recover it.</p>
          <pre tabIndex={0} aria-label="Nominee salts">
            {text}
          </pre>
          <div className="row">
            <button onClick={download}>Download salts</button>
            <button onClick={() => void copy()}>Copy salts</button>
            <button
              className="primary"
              disabled={!saved || task.busy !== null}
              onClick={() =>
                void task.run("open", async (s) => {
                  const id = await backend.openMuster(made.seals, s);
                  setMade(null);
                  setNames(["", "", "", ""]);
                  onOpened(id);
                })
              }
            >
              Open the muster
            </button>
            <button onClick={() => setMade(null)}>Start over</button>
          </div>
          {!saved && <p className="hint">Download or copy the salts to continue. Give each nominee theirs privately.</p>}
        </div>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <TaskNote task={task} id="open" />
      <p className="hint">Ballots close at a time shared with rival musters, between half and one and a half times {Math.round(vault.musterSeconds / 3600) >= 48 ? `${Math.round(vault.musterSeconds / 86400)} days` : `${Math.round(vault.musterSeconds / 60)} minutes`} from now. Winning needs {vault.quorumBps / 100}% of supply behind one seat, and more than any rival.</p>
    </section>
  );
}
