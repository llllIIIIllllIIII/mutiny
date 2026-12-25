import { useCallback, useEffect, useRef, useState } from "react";
import type { Backend, LogLine, Muster, Position, Vault } from "../backend";
import { createRehearsalBackend } from "../rehearsal";
import { explain } from "./format";

export type Mode = "rehearsal" | "testnet";

export interface Snapshot {
  vault: Vault;
  musters: Muster[];
  position: Position;
}

/** Public events. Loads on its own: reading old history can take a while and must not hold up the page. */
export interface LogState {
  lines: LogLine[];
  /** True until the whole history has been read once. `lines` fills up meanwhile. */
  loading: boolean;
  error: string | null;
}

// Globs instead of plain imports: the app must build and rehearse before anything is deployed.
const liveModules = import.meta.glob("../live/index.ts");
const deployments = import.meta.glob("../deployment.json", { eager: true, import: "default" });

/** A deployment counts once every contract the app talks to has an address. */
export function deployment(): Record<string, unknown> | null {
  const d = Object.values(deployments)[0] as Record<string, unknown> | undefined;
  if (!d) return null;
  return ["sailmaker", "mutiny", "vault", "token"].every((k) => typeof d[k] === "string") ? d : null;
}

async function makeLive(): Promise<Backend> {
  const load = Object.values(liveModules)[0];
  const d = deployment();
  if (!load || !d) throw new Error("Not deployed yet");
  const mod = (await load()) as { createLiveBackend: (d: unknown) => Backend | Promise<Backend> };
  return mod.createLiveBackend(d);
}

export function useBackend(mode: Mode) {
  // One rehearsal per page, so looking at the testnet tab and coming back does not restart the story.
  const [rehearsal] = useState(() => createRehearsalBackend());
  const [live, setLive] = useState<Backend | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLive(null);
    setLoadError(null);
    if (mode === "testnet")
      makeLive().then(
        (b) => alive && setLive(b),
        (e) => alive && setLoadError(explain(e)),
      );
    return () => {
      alive = false;
    };
  }, [mode]);

  // While testnet is unavailable the page stays usable on the simulation.
  const active: Backend | null = mode === "rehearsal" || loadError ? rehearsal : live;
  return { active, loadError };
}

/**
 * At most one run at a time and at most one waiting. A slow run is never thrown away because a newer
 * one was asked for: with a slow node that would mean never showing anything.
 */
function oneAtATime(task: () => Promise<void>) {
  let running = false;
  let again = false;
  return async function run() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    do {
      again = false;
      await task();
    } while (again);
    running = false;
  };
}

const noLog: LogState = { lines: [], loading: true, error: null };

export function useSnapshot(backend: Backend | null, selected: number | null) {
  const [snapshot, setSnapshot] = useState<{ of: Backend; data: Snapshot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<{ of: Backend; state: LogState } | null>(null);
  const [now, setNow] = useState(0);
  const runs = useRef({ snapshot: () => {}, log: () => {} });

  const refresh = useCallback(() => {
    runs.current.snapshot();
    runs.current.log();
  }, []);

  // Restarted when another muster is picked: a position read for the old one would be wrong.
  useEffect(() => {
    if (!backend) return;
    let alive = true;
    const run = oneAtATime(async () => {
      const who = backend.account();
      try {
        const [vault, musters] = await Promise.all([backend.vault(), backend.musters()]);
        const id = musters.find((m) => m.id === selected)?.id ?? musters[0]?.id ?? null;
        const position = await backend.position(id).catch(() => emptyPosition);
        if (!alive) return;
        // The wallet switched accounts meanwhile. That change has already asked for another run.
        if (backend.account() !== who) return;
        setSnapshot({ of: backend, data: { vault, musters, position } });
        setNow(backend.now());
        setError(null);
      } catch (e) {
        if (alive) setError(explain(e));
      }
    });
    const start = () => void (alive && run());
    runs.current.snapshot = start;
    start();
    return () => {
      alive = false;
    };
  }, [backend, selected]);

  useEffect(() => {
    if (!backend) return;
    let alive = true;
    let loaded = false;
    let count = -1;
    const show = (state: LogState) => {
      setLog({ of: backend, state });
      // New public facts change what can be said about the voters.
      if (loaded && state.lines.length !== count) runs.current.snapshot();
      count = state.lines.length;
    };
    const partial = () => (backend as { logSoFar?: () => LogLine[] }).logSoFar?.() ?? [];
    const run = oneAtATime(async () => {
      try {
        const lines = await backend.log();
        if (!alive) return;
        loaded = true;
        show({ lines, loading: false, error: null });
      } catch (e) {
        // Keep what is already there. The next poll picks up where this one stopped.
        if (alive) show({ lines: partial(), loading: !loaded, error: explain(e) });
      }
    });
    const start = () => void (alive && run());
    runs.current.log = start;
    start();

    const off = backend.onChange(refresh);
    const clock = setInterval(() => {
      setNow(backend.now());
      if (!loaded) setLog((l) => ({ of: backend, state: { lines: partial(), loading: true, error: l?.of === backend ? l.state.error : null } }));
    }, 1000);
    // A chain only changes a block at a time, and public RPCs dislike being polled every second.
    const poll = setInterval(refresh, backend.kind === "live" ? 8000 : 1000);
    return () => {
      alive = false;
      off();
      clearInterval(clock);
      clearInterval(poll);
    };
  }, [backend, refresh]);

  return {
    data: snapshot && snapshot.of === backend ? snapshot.data : null,
    error,
    now,
    refresh,
    log: log && log.of === backend ? log.state : noLog,
  };
}

const emptyPosition: Position = {
  account: "0x0000000000000000000000000000000000000000",
  gas: 0n,
  open: 0n,
  sealedHandle: null,
  sealed: null,
  lockedHandle: null,
  locked: null,
  approved: false,
};
