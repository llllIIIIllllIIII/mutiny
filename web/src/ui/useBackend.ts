import { useCallback, useEffect, useRef, useState } from "react";
import type { Backend, LogLine, Muster, Position, Vault } from "../backend";
import { createRehearsalBackend } from "../rehearsal";
import { explain } from "./format";

export type Mode = "rehearsal" | "testnet";

export interface Snapshot {
  vault: Vault;
  musters: Muster[];
  log: LogLine[];
  position: Position;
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

export function useSnapshot(backend: Backend | null, selected: number | null) {
  const [snapshot, setSnapshot] = useState<{ of: Backend; data: Snapshot } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const latest = useRef(0);

  const refresh = useCallback(() => {
    if (!backend) return;
    const ticket = ++latest.current;
    void (async () => {
      try {
        const [vault, musters, log] = await Promise.all([backend.vault(), backend.musters(), backend.log()]);
        const id = musters.find((m) => m.id === selected)?.id ?? musters[0]?.id ?? null;
        const position = await backend.position(id).catch(() => emptyPosition);
        if (ticket !== latest.current) return;
        setSnapshot({ of: backend, data: { vault, musters, log, position } });
        setNow(backend.now());
        setError(null);
      } catch (e) {
        if (ticket === latest.current) setError(explain(e));
      }
    })();
  }, [backend, selected]);

  useEffect(() => {
    if (!backend) return;
    refresh();
    const off = backend.onChange(refresh);
    const clock = setInterval(() => setNow(backend.now()), 1000);
    // A chain only changes a block at a time, and public RPCs dislike being polled every second.
    const poll = setInterval(refresh, backend.kind === "live" ? 8000 : 1000);
    return () => {
      off();
      clearInterval(clock);
      clearInterval(poll);
    };
  }, [backend, refresh]);

  return { data: snapshot && snapshot.of === backend ? snapshot.data : null, error, now, refresh };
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
