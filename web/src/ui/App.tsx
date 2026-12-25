import { useEffect, useRef, useState, type MouseEvent } from "react";
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";
import type { Backend, Muster, Seat } from "../backend";
import type { RehearsalBackend } from "../rehearsal";
import { CaptainsVault, OpenMuster, YourMove } from "./Actions";
import { Eyes } from "./Eyes";
import { Pennant } from "./Flags";
import { duration, isHandle, short, type Known } from "./format";
import { TaskNote, useTask } from "./useTask";
import { deployment, useBackend, useSnapshot, type Mode } from "./useBackend";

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

/** False when the browser refuses to keep it: storage can be full or blocked. */
function save(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** What a voter backed is their secret, so it is kept per account and never shown to another. */
type Choices = Record<string, Seat[]>;
const choiceKey = (account: Address | null, muster: number) => `${account?.toLowerCase()}:${muster}`;

/** Must stay identical to Mutiny.sealFor. */
function liveSeal(nominee: Address, salt: Hex): Hex {
  const d = deployment() as { chainId: number; mutiny: Address; vault: Address };
  return keccak256(
    encodeAbiParameters(
      [{ type: "uint256" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "bytes32" }],
      [BigInt(d.chainId), d.mutiny, d.vault, nominee, salt],
    ),
  );
}

// Rehearsal memory outlives the Deck (remounted on a mode switch) but not the page.
const memory: { salts: Known[]; choices: Choices } = { salts: [], choices: {} };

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
          <strong>Rehearsal,</strong> simulated in your browser: no chain, no wallet, no real encryption.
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
  /** The newest muster this visitor has been shown or told about. */
  const [seen, setSeen] = useState<number | null>(null);
  const { data, error, now, refresh, log } = useSnapshot(backend, selected);
  const task = useTask(refresh);
  const [saved, setSaved] = useState<Known[]>(() => (rehearsal ? memory.salts : load(storageKey("salts"), [])));
  const [choices, setChoices] = useState<Choices>(() => (rehearsal ? memory.choices : load(storageKey("choices"), {})));
  const [verdict, setVerdict] = useState<{ id: number; seat: Seat } | null>(null);
  const [kept, setKept] = useState(true);

  useEffect(() => {
    if (rehearsal) memory.salts = saved;
    else setKept(save(storageKey("salts"), saved));
  }, [saved, rehearsal]);
  useEffect(() => {
    if (rehearsal) memory.choices = choices;
    else save(storageKey("choices"), choices);
  }, [choices, rehearsal]);

  const select = (id: number) => {
    setSelected(id);
    setSeen((s) => Math.max(s ?? id, id));
  };
  const addSalts = (salts: Known[]) => setSaved((old) => [...old.filter((o) => !salts.some((s) => s.seal === o.seal)), ...salts]);

  // Stay on the muster the visitor is reading. Anyone can open a new one at any time.
  const newest = data?.musters[0]?.id;
  useEffect(() => {
    if (selected === null && newest !== undefined) select(newest);
  }, [selected, newest]);

  if (!data) {
    return (
      <p className={error ? "error" : "notice"} role="status">
        {error ?? "Reading the vault"}
      </p>
    );
  }
  const { vault, musters } = data;
  const muster: Muster | undefined = musters.find((m) => m.id === selected) ?? musters[0];
  const connected = backend.account() as Address | null;
  // After switching wallets the last numbers still belong to the previous account.
  const position = !connected || data.position.account.toLowerCase() === connected.toLowerCase() ? data.position : null;
  const mine = muster ? (choices[choiceKey(connected, muster.id)] ?? []) : [];
  const known = [...(rehearsal?.knownSeals() ?? []), ...saved];
  const skip = rehearsal ? (s: number) => rehearsal.fastForward(s) : null;

  return (
    <>
      <p className="scene">
        {rehearsal && muster?.id === 0 && muster.phase === "open" && now < muster.closesAt && (
          <strong>You hold 40M {vault.token.symbol}. The creator left. Seat 2 is you. Seal your tokens, then back seat 2. </strong>
        )}
        The captain is whoever receives the royalties.
      </p>
      {!kept && (
        <p className="warn" role="status">
          This browser cannot save salts. Keep the file you download. Without it a winning nominee can never take the helm.
        </p>
      )}
      {backend.kind === "live" && (
        <div className="wallet">
          {connected ? (
            <span>
              Connected as <code>{short(connected)}</code>
              {position?.gas === 0n && ". No tBNB for gas: get some from the BNB testnet faucet."}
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
          <Watch
            muster={muster}
            now={now}
            musters={musters}
            opened={newest !== undefined && seen !== null && newest > seen ? newest : null}
            onSelect={select}
            skip={skip}
            voted={mine.length > 0 || isHandle(position?.lockedHandle)}
            symbol={vault.token.symbol}
          />
          <div className="deck">
            <YourMove
              key={`${muster.id}:${connected}`}
              backend={backend}
              task={task}
              vault={vault}
              muster={muster}
              rivals={musters.filter((o) => o.id !== muster.id && o.closesAt === muster.closesAt && o.phase === "open" && o.ballots > 0)}
              position={position}
              known={known}
              now={now}
              skip={skip}
              sealFor={rehearsal ? (nominee, salt) => rehearsal.sealFor(nominee, salt) : liveSeal}
              onCast={(seat) => {
                const key = choiceKey(connected, muster.id);
                setChoices((c) => ({ ...c, [key]: [...(c[key] ?? []), seat] }));
              }}
              onSalts={addSalts}
              onSelect={select}
              onSettled={(seat) => setVerdict({ id: muster.id, seat })}
            />
            <Eyes
              muster={muster}
              helmsman={muster.phase === "done" && muster.openedAt <= vault.captainSince && !musters.some((o) => o.phase === "done" && o.closesAt >= muster.closesAt && o.id !== muster.id) ? vault.captain : null}
              vault={vault}
              position={position}
              known={known}
              choices={mine}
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
          onSeals={addSalts}
          onOpened={(id) => {
            select(id);
            scrollTo({ top: 0 });
          }}
        />
      </div>

      <section className="log" aria-labelledby="log-title">
        <h2 id="log-title">Ship's log: what a block explorer shows</h2>
        <ol>
          {log.lines.slice(0, 14).map((l, i) => (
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
        {log.error ? (
          <p className="error" role="status">
            The log did not load. {log.error}
          </p>
        ) : (
          log.lines.length === 0 && (
            <p className={log.loading ? "step" : "hint"} role="status">
              {log.loading ? "Reading the public events" : "No public events yet."}
            </p>
          )
        )}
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

interface WatchProps {
  muster: Muster;
  musters: Muster[];
  now: number;
  /** A muster that appeared after this one was put on screen. */
  opened: number | null;
  onSelect: (id: number) => void;
  /** Rehearsal only. */
  skip: ((s: number) => void) | null;
  voted: boolean;
  symbol: string;
}

function Watch({ muster: m, musters, now, opened, onSelect, skip, voted, symbol }: WatchProps) {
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
          ? m.phase === "quiet"
            ? "All quiet. Either no seat reached quorum, or a rival muster closing at the same moment was at least as heavy."
            : "The hold was released. This muster is finished."
          : m.phase === "carried"
            ? `Seat ${m.result} won. ${duration(m.helmDeadline - now)} to take the helm.`
            : `Seat ${m.result} won. This muster is finished.`;
  return (
    <section className={`watch ${m.result ? "carried" : ""}`} aria-label="Muster status">
      <div className="watch-line">
        <p className="watch-name">
          {m.result !== 0 && <Pennant seat={m.result as 1 | 2 | 3 | 4} size={26} />}
          Vote {m.id + 1} on ${symbol} (a muster)
        </p>
        <p className="watch-state">{state}</p>
        {m.phase === "open" && left > 0 && skip && (
          <button className={voted ? "primary" : "link-button"} onClick={() => skip(left)}>
            Skip to the close
          </button>
        )}
        {skip && (m.phase === "quiet" || m.phase === "done") && <button onClick={startAgain}>Start again</button>}
        {opened !== null && (
          <button className="link-button" onClick={() => onSelect(opened)}>
            Muster {opened + 1} just opened
          </button>
        )}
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

/** The rehearsal lives and dies with the page, so a reload is a fresh one. */
function startAgain() {
  history.scrollRestoration = "manual";
  location.reload();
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
          ? "Either no seat reached quorum, or a rival muster closing at the same moment was at least as heavy. How close it came is never decrypted."
          : "The nominee can now show themselves and take the royalties. The margin and the ballots are never decrypted."}
      </p>
      <button className="primary" autoFocus onClick={() => ref.current?.close()}>
        {seat === 0 ? "Back to the deck" : "Continue"}
      </button>
    </dialog>
  );
}
