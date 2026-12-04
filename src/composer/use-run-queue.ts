import { useEffect, useRef, useState } from "react";
import type { FlowFile } from "./flow-file";
import type { RunContext, RunState, SavedImages } from "./graph";
import { readRunHistory, writeRunHistory, type RunLog } from "./run-history";
import { recordGeneratedImages } from "./asset-library";

export type NodeProgress = "submitting" | "queued" | "waiting" | "running";
type Job = { id: string; flowId: string; flow: { title: string }; nodeProgress?: Record<string, NodeProgress>;
  startedAt?: number; nodeStartedAt?: Record<string, number> };
type QueueView = {
  current: Job | null;
  waiting: Job[];
  recoverable: Job[];
  results: Record<string, Record<string, RunState>>;
  savedImages: Record<string, SavedImages>;
  history: RunLog[];
};
const empty: QueueView = { current: null, waiting: [], recoverable: [], results: {}, savedImages: {}, history: [] };
const ownerKey = "ideogram-playground.queue-owner.v1";

export function getQueueOwner() {
  try {
    const stored = localStorage.getItem(ownerKey);
    if (stored && /^[a-f\d-]{36}$/i.test(stored)) return stored;
    const owner = crypto.randomUUID();
    localStorage.setItem(ownerKey, owner);
    return owner;
  } catch { return crypto.randomUUID(); }
}

export async function requestQueue(owner: string, action: string, fields?: object, signal?: AbortSignal): Promise<QueueView> {
  const response = await fetch("/api/composer/jobs", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner, action, ...fields }),
  });
  if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("The local queue server is unavailable.");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Queue request failed.");
  return data;
}

export function useRunQueue(onStatus: (flowId: string, status: string, tone: "info" | "success" | "error") => void) {
  const [owner] = useState(getQueueOwner);
  const [view, setView] = useState(empty);
  const [legacy, setLegacy] = useState(readRunHistory);
  const [error, setError] = useState("");
  const status = useRef(onStatus);
  status.current = onStatus;
  const observed = useRef(false);
  const seen = useRef(new Set<string>());
  const submitted = useRef(new Set<string>());
  const sequence = useRef(0);
  const applied = useRef(0);
  const schedulePoll = useRef<(delay: number) => void>(() => undefined);

  function accept(next: QueueView, version: number) {
    if (version < applied.current) return;
    applied.current = version;
    for (const entry of [...next.history].reverse()) {
      if ((observed.current || submitted.current.has(entry.id)) && entry.flowId && !entry.flowId.startsWith("studio-") && !seen.current.has(entry.id)) {
        const failure = entry.nodes?.find((node) => node.status === "error" && node.message);
        status.current(entry.flowId, failure ? `${failure.label}: ${failure.message}` : entry.outcome,
          entry.outcome === "Workflow completed successfully" ? "success" : entry.outcome === "Run canceled" ? "info" : "error");
      }
      seen.current.add(entry.id);
      submitted.current.delete(entry.id);
    }
    observed.current = true;
    recordGeneratedImages(next.results);
    setView(next);
    setError("");
  }

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!controller.signal.aborted) timer = setTimeout(poll, delay);
    };
    schedulePoll.current = schedule;

    async function poll() {
      if (polling) return;
      polling = true;
      const version = ++sequence.current;
      let delay = 5000;
      try {
        const next = await requestQueue(owner, "list", undefined, controller.signal);
        accept(next, version);
        if (next.current || next.waiting.length) delay = 1000;
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Queue unavailable.");
      } finally {
        polling = false;
        schedule(delay);
      }
    }
    const onVisible = () => { if (document.visibilityState === "visible") schedule(0); };
    document.addEventListener("visibilitychange", onVisible);
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      schedulePoll.current = () => undefined;
    };
  }, [owner]);

  async function change(action: string, fields?: object) {
    const version = ++sequence.current;
    const next = await requestQueue(owner, action, fields);
    accept(next, version);
    if (next.current || next.waiting.length) schedulePoll.current(1000);
    return next;
  }

  async function enqueue(flowId: string, flow: FlowFile, context?: RunContext) {
    const id = crypto.randomUUID();
    submitted.current.add(id);
    try {
      const next = await change("enqueue", { id, flowId, flow, context });
      const finished = next.history.find((entry) => entry.id === id);
      if (!finished) status.current(flowId, next.current?.id === id ? "Running workflow…" : "Workflow queued", "info");
    } catch (failure) {
      submitted.current.delete(id);
      status.current(flowId, failure instanceof Error ? failure.message : "Could not queue the flow.", "error");
    }
  }

  async function cancel(id: string) {
    try { await change("cancel", { id }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not cancel the run."); }
  }

  async function recover(id: string, ideogramApiKey: string) {
    try { await change("recover", { id, context: { ideogramApiKey: ideogramApiKey || undefined } }); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not recover the run."); }
  }

  async function archive(id?: string) {
    try {
      if (!id || !legacy.some((entry) => entry.id === id)) await change("archive", { id });
      const next = id ? legacy.filter((entry) => entry.id !== id) : [];
      writeRunHistory(next);
      setLegacy(next);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not archive the run."); }
  }

  return { ...view, history: [...view.history, ...legacy].slice(0, 30), error, enqueue, cancel, recover, archive };
}
