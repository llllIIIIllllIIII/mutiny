import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { Address } from "viem";
import type { Backend, Muster, SealedNominee, Seat } from "../backend";
import type { RehearsalBackend } from "../rehearsal";
import { CaptainsVault, OpenMuster, YourMove } from "./Actions";
import { Eyes } from "./Eyes";
import { Pennant } from "./Flags";
import { duration, short } from "./format";
import { TaskNote, useTask } from "./useTask";
import { deployment, useBackend, useSnapshot, type Mode } from "./useBackend";

type Known = SealedNominee & { seat: Seat };

const readMode = (): Mode => (location.hash === "#testnet" ? "testnet" : "rehearsal");

/** Set by the deploy workflow. */
const repo = import.meta.env.VITE_REPO_URL as string | undefined;

/** Muster numbers restart with every deployment, so stored values are tied to one. */
const storageKey = (what: string) => `mutiny.${what}.${String(deployment()?.mutiny)}`;

/** Salts and remembered choices. Rehearsal values die with the page, live ones must survive it. */
function load<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "") as T;
  } catch {
    return fallback;
  }
}

// Rehearsal memory outlives the Deck (remounted on a mode switch) but not the page.
const memory: { salts: Known[]; choices: Record<number, Seat[]> } = { salts: [], choices: {} };

export function App() {
  const [mode, setMode] = useState<Mode>(readMode);
  useEffect(() => {
    const on = () => setMode(readMode());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const { active, loadError } = useBackend(mode);

  return (
    <>
      <header className="masthead">
        <p className="wordmark">
          <Pennant seat={2} size={22} label={false} />
          Mutiny
        </p>
        <div className="switch" role="group" aria-label="Where to run">
          <button aria-pressed={mode === "rehearsal"} onClick={() => (location.hash = "rehearsal")}>
            Rehearsal
          </button>
          <button aria-pressed={mode === "testnet"} onClick={() => (location.hash = "testnet")}>
            BNB testnet
          </button>
        </div>
      </header>
      {active?.kind !== "live" && (
        <p className="rehearsal-label">
          <strong>Rehearsal:</strong> simulated in your browser, no chain, no wallet.
        </p>
      )}
      <main>
        <h1>Holders of a memecoin vote in secret to take its royalties from a creator who left.</h1>
        {mode === "testnet" && loadError && (
          <p className="notice" role="status">
            {loadError === "Not deployed yet" || !deployment() ? "Not deployed yet on BNB testnet. " : `Testnet did not load. ${loadError} `}
            You are still in the rehearsal below.
          </p>
        )}
        {active ? <Deck key={active.kind} backend={active} /> : <p className="notice">Loading</p>}
      </main>
    </>
  );
}

function Deck({ backend }: { backend: Backend }) {
  const rehearsal = backend.kind === "rehearsal" ? (backend as RehearsalBackend) : null;
  const [selected, setSelected] = useState<number | null>(null);
  const { data, error, now, refresh } = useSnapshot(backend, selected);
  const task = useTask(refresh);
  const [saved, setSaved] = useState<Known[]>(() => (rehearsal ? memory.salts : load(storageKey("salts"), [])));
  const [choices, setChoices] = useState<Record<number, Seat[]>>(() => (rehearsal ? memory.choices : load(storageKey("choices"), {})));
  const [verdict, setVerdict] = useState<{ id: number; seat: Seat } | null>(null);

  useEffect(() => {
    if (rehearsal) memory.salts = saved;
    else localStorage.setItem(storageKey("salts"), JSON.stringify(saved));
  }, [saved, rehearsal]);
  useEffect(() => {
    if (rehearsal) memory.choices = choices;
    else localStorage.setItem(storageKey("choices"), JSON.stringify(choices));
  }, [choices, rehearsal]);

  if (!data) {
    return (
      <p className={error ? "error" : "notice"} role="status">
        {error ?? "Reading the vault"}
      </p>
    );
  }
  const { vault, musters, position, log } = data;
  const muster: Muster | undefined = musters.find((m) => m.id === selected) ?? musters[0];
  const connected = backend.account() as Address | null;
  const known = [...(rehearsal?.knownSeals() ?? []), ...saved];
  const skip = rehearsal ? (s: number) => rehearsal.fastForward(s) : null;

  return (
    <>
      {backend.kind === "live" && (
        <div className="wallet">
          {connected ? (
            <span>
              Connected as <code>{short(connected)}</code>
              {position.gas === 0n && ". No tBNB for gas: get some from the BNB testnet faucet."}
            </span>
          ) : (
            <button className="primary" disabled={task.busy !== null} onClick={() => void task.run("connect", () => backend.connect())}>
              Connect wallet
            </button>
          )}
          <TaskNote task={task} id="connect" />
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {muster ? (
        <>
          <Watch muster={muster} now={now} musters={musters} onSelect={setSelected} skip={skip} symbol={vault.token.symbol} />
          <div className="deck">
            <YourMove
              key={muster.id}
              backend={backend}
              task={task}
              vault={vault}
              muster={muster}
              position={position}
              known={known}
              now={now}
              skip={skip}
              onCast={(seat) => setChoices((c) => ({ ...c, [muster.id]: [...(c[muster.id] ?? []), seat] }))}
              onSettled={(seat) => setVerdict({ id: muster.id, seat })}
            />
            <Eyes
              muster={muster}
              helmsman={muster.phase === "done" && muster.openedAt <= vault.captainSince && !musters.some((o) => o.phase === "done" && o.closesAt >= muster.closesAt && o.id !== muster.id) ? vault.captain : null}
              vault={vault}
              position={position}
              known={known}
              choices={choices[muster.id] ?? []}
              revealing={task.busy === "reveal"}
              onReveal={() => void task.run("reveal", (s) => backend.reveal(muster.id, s))}
            />
          </div>
        </>
      ) : (
        <p className="notice">No muster is running on this vault. Open the first one below.</p>
      )}

      <div className="below">
        <CaptainsVault backend={backend} task={task} vault={vault} account={connected} />
        <OpenMuster
          backend={backend}
          task={task}
          vault={vault}
          account={connected}
          onSeals={(s) => setSaved((old) => [...old, ...s])}
          onOpened={(id) => {
            setSelected(id);
            scrollTo({ top: 0 });
          }}
        />
      </div>

      <section className="log" aria-labelledby="log-title">
        <h2 id="log-title">Ship's log: what a block explorer shows</h2>
        <ol>
          {log.slice(0, 14).map((l, i) => (
            <li key={`${l.at}-${i}-${l.text}`}>
              <time>{new Date(l.at * 1000).toISOString().slice(5, 19).replace("T", " ")}</time>
              {l.tx && backend.explorer ? (
                <a href={`${backend.explorer}/tx/${l.tx}`} target="_blank" rel="noreferrer">
                  {l.text}
                </a>
              ) : (
                <span>{l.text}</span>
              )}
            </li>
          ))}
        </ol>
        <p className="hint">
          Limits: who cast a ballot and when is public. So is every sealed amount, which caps what a wallet can bring. A voter can show their own ballot to someone else, so this does not stop bribes. It
          relies on Zama's decryption network. Contracts are unaudited.
        </p>
        {backend.kind === "live" && backend.explorer && (
          <p className="hint">
            Contracts:{" "}
            {(["mutiny", "vault", "token", "template"] as const).map((k) => (
              <a key={k} href={`${backend.explorer}/address/${deployment()![k]}`} target="_blank" rel="noreferrer">
                {k}{" "}
              </a>
            ))}
            . The token was launched with our own copy of OpenFour's testnet contracts, because the public ones only accept launches signed by the platform.
          </p>
        )}
        {repo && (
          <p className="hint">
            <a href={repo}>Code, tests and threat model</a>
          </p>
        )}
      </section>

      {verdict && <Verdict seat={verdict.seat} onClose={() => setVerdict(null)} />}
    </>
  );
}

function Watch({ muster: m, musters, now, onSelect, skip, symbol }: { muster: Muster; musters: Muster[]; now: number; onSelect: (id: number) => void; skip: ((s: number) => void) | null; symbol: string }) {
  const left = m.closesAt - now;
  const gone = Math.min(1, Math.max(0, (now - m.openedAt) / (m.closesAt - m.openedAt)));
  const state =
    m.phase === "open"
      ? left > 0
        ? `Ballots close in ${duration(left)}`
        : "Time is up. Close the muster to count."
      : m.phase === "counting"
        ? "Counted under encryption. One number is waiting to be read."
        : m.result === 0
          ? "All quiet. Nothing else is ever decrypted."
          : m.phase === "carried"
            ? `Seat ${m.result} won. ${duration(m.helmDeadline - now)} to take the helm.`
            : `Seat ${m.result} won. This muster is finished.`;
  return (
    <section className={`watch ${m.result ? "carried" : ""}`} aria-label="Muster status">
      <div className="watch-line">
        <p className="watch-name">
          {m.result !== 0 && <Pennant seat={m.result as 1 | 2 | 3 | 4} size={26} />}
          Muster {m.id + 1} on ${symbol}
        </p>
        <p className="watch-state">{state}</p>
        {m.phase === "open" && left > 0 && skip && <button onClick={() => skip(left)}>Skip to the close</button>}
        <a className="jump" href="#your-move" onClick={jump}>
          Go to your move
        </a>
        {musters.length > 1 && (
          <label className="picker">
            Muster
            <select value={m.id} onChange={(e) => onSelect(Number(e.target.value))}>
              {musters.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.id + 1}: {o.phase}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <div className="sand" aria-hidden="true">
        <span style={{ width: `${gone * 100}%` }} />
      </div>
    </section>
  );
}

/** Scroll without touching the hash, which holds the chosen mode. */
function jump(e: MouseEvent) {
  e.preventDefault();
  const target = document.getElementById("your-move");
  target?.scrollIntoView();
  target?.focus({ preventScroll: true });
}

/** The one number the contract ever decrypts, given the whole screen. */
function Verdict({ seat, onClose }: { seat: Seat; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className={`verdict ${seat ? "won" : "calm"}`} onClose={onClose} aria-labelledby="verdict-title">
      <p className="verdict-lead">The only number decrypted</p>
      <p className="verdict-number">{seat}</p>
      <div className="halyard" aria-hidden="true">
        {seat !== 0 && <Pennant seat={seat} size={120} label={false} />}
      </div>
      <h2 id="verdict-title">{seat === 0 ? "All quiet" : `Seat ${seat} takes the helm`}</h2>
      <p>
        {seat === 0
          ? "No seat won. How close it came stays sealed for good."
          : "The nominee can now show themselves and take the royalties. The margin and every ballot stay sealed for good."}
      </p>
      <button className="primary" autoFocus onClick={() => ref.current?.close()}>
        {seat === 0 ? "Back to the deck" : "Continue"}
      </button>
    </dialog>
  );
}
