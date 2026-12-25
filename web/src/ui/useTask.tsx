import { useCallback, useState } from "react";
import type { Step } from "../backend";
import { explain } from "./format";

export interface Task {
  /** Key of the running action, or null. */
  busy: string | null;
  step: string;
  error: { key: string; text: string } | null;
  run: (key: string, job: (step: Step) => Promise<unknown>) => Promise<boolean>;
}

/** One wallet action at a time, with its current step and its failure shown where it started. */
export function useTask(after: () => void): Task {
  const [busy, setBusy] = useState<string | null>(null);
  const [step, setStep] = useState("");
  const [error, setError] = useState<Task["error"]>(null);
  const run = useCallback<Task["run"]>(
    async (key, job) => {
      setBusy(key);
      setError(null);
      setStep("Starting");
      try {
        await job(setStep);
        return true;
      } catch (e) {
        setError({ key, text: explain(e) });
        return false;
      } finally {
        setBusy(null);
        after();
      }
    },
    [after],
  );
  return { busy, step, error, run };
}

export function TaskNote({ task, id }: { task: Task; id: string }) {
  if (task.busy === id) {
    return (
      <p className="step" role="status">
        {task.step}
      </p>
    );
  }
  if (task.error?.key === id) {
    return (
      <p className="error" role="alert">
        {task.error.text}
      </p>
    );
  }
  return null;
}
