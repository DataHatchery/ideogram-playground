import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseFlow, type FlowFile } from "../src/composer/flow-file";
import { executeGraph, hasImageResultPort, isNodeEnabled, type RunAdapter, type RunContext, type RunState, type SavedImages } from "../src/composer/graph";
import type { RunLog } from "../src/composer/run-history";
import { object } from "../src/composer/workflow-schema";

type Job = {
  id: string; flowId: string; flow: FlowFile; date: string; state: "waiting" | "running" | "recoverable" | "done";
  startedAt?: number; nodeStartedAt?: Record<string, number>;
  outcome?: string; durationMs?: number; nodes?: RunLog["nodes"];
  results: Record<string, RunState>; archived?: boolean; pending?: Record<string, string>; recovering?: boolean;
};

export class JobError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const profile = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
const dataRoot = process.env.IDEOGRAM_PLAYGROUND_DATA_DIR?.trim() || resolve(homedir(), ".ideogram-playground");
export function createComposerJobs(adapter: RunAdapter, directory = resolve(dataRoot, profile)) {
  const sessions = new Map<string, { jobs: Job[]; savedImages: Record<string, SavedImages> }>();
  const active = new Map<string, AbortController>();
  const contexts = new WeakMap<Job, RunContext>();
  function readContext(value: unknown): RunContext | undefined {
    const key = value && typeof value === "object" && "ideogramApiKey" in value ? value.ideogramApiKey : undefined;
    if (key === undefined) return;
    if (typeof key !== "string" || !/^[!-~]{1,500}$/.test(key)) throw new JobError(400, "Enter a valid Ideogram API key.");
    return { ideogramApiKey: key };
  }

  function persist(owner: string, jobs: Job[]) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = resolve(directory, `${owner}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify({ jobs, savedImages: sessions.get(owner)?.savedImages }), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }

  function load(owner: string) {
    const cached = sessions.get(owner);
    if (cached) return cached.jobs;
    let jobs: Job[];
    let legacy = false;
    let savedImages: Record<string, SavedImages> = Object.create(null);
    try {
      const stored = JSON.parse(readFileSync(resolve(directory, `${owner}.json`), "utf8"));
      legacy = Array.isArray(stored);
      jobs = legacy ? stored : stored.jobs;
      for (const [flowId, images] of Object.entries(stored.savedImages ?? {})) {
        savedImages[flowId] = Object.assign(Object.create(null), images);
      }
      if (!Array.isArray(jobs)) throw new Error("Invalid queue.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      jobs = [];
    }
    // A provider may already have accepted an interrupted billable job.
    const interrupted = jobs.filter((job) => job.state === "waiting" || job.state === "running");
    for (const job of interrupted) {
      if (Object.keys(job.pending ?? {}).length) {
        job.state = "recoverable";
        job.outcome = "Ready to recover accepted Ideogram results";
      } else {
        job.state = "done";
        job.outcome = "Interrupted by server restart";
        job.results = {};
      }
    }
    // Older queue files stored successful ports inside each historical run.
    for (const job of legacy ? [...jobs].reverse() : []) {
      if (job.flowId.startsWith("studio-")) continue;
      for (const [id, state] of Object.entries(job.results)) {
        const outputs = state.status === "done" && (state.cache?.outputs ?? state.ports);
        if (!outputs || !outputs.output) continue;
        const images = savedImages[job.flowId] ??= Object.create(null);
        if (!Object.hasOwn(images, id)) images[id] = outputs;
      }
    }
    sessions.set(owner, { jobs, savedImages });
    if (legacy || interrupted.length) persist(owner, jobs);
    return jobs;
  }

  async function drain(owner: string, jobs: Job[]) {
    if (active.has(owner)) return;
    const job = jobs.find((item) => item.state === "waiting");
    if (!job) return;
    const controller = new AbortController();
    active.set(owner, controller);
    job.state = "running";
    const started = job.startedAt = Date.now();
    const nodeStartedAt: Record<string, number> = job.nodeStartedAt = Object.create(null);
    try {
      persist(owner, jobs);
      const previous = Object.assign(Object.create(null), ...jobs.filter((entry) =>
        entry !== job && entry.flowId === job.flowId && entry.state === "done" && entry.durationMs !== undefined).map((entry) => entry.results));
      const saved = job.recovering ? { ...job.results } : previous;
      const pending = job.pending ??= Object.create(null);
      const context: RunContext = {
        ...contexts.get(job), recovering: job.recovering, pending,
        rememberGeneration(id, generationId) {
          if (generationId) pending[id] = generationId;
          else delete pending[id];
          persist(owner, jobs);
        },
      };
      const savedImages = sessions.get(owner)!.savedImages;
      const images = job.flowId.startsWith("studio-") ? {} : savedImages[job.flowId] ??= Object.create(null);
      const imageNodes = new Set(job.flow.nodes.filter(hasImageResultPort).map((node) => node.id));
      const failures = await executeGraph(job.flow.nodes, job.flow.edges, adapter, controller.signal, (id, state) => {
        if (state.status === "running") nodeStartedAt[id] = Date.now();
        job.results[id] = state;
        if (state.status === "done" && imageNodes.has(id)) {
          const outputs = state.cache?.outputs ?? state.ports;
          if (outputs?.output) images[id] = outputs;
        }
        if (state.status === "done" && state.cache) {
          if (Object.hasOwn(pending, id)) delete pending[id];
          persist(owner, jobs);
        }
      }, context, saved, images);
      job.outcome = failures ? `${failures} node(s) failed` : "Workflow completed successfully";
    } catch (error) {
      job.outcome = controller.signal.aborted ? "Run canceled" : error instanceof Error ? error.message : "Workflow failed.";
      if (controller.signal.aborted) {
        for (const [id, state] of Object.entries(job.results)) {
          if (state.status === "running") job.results[id] = { status: "error", message: "Run canceled" };
        }
      }
    }
    job.durationMs = Date.now() - started;
    job.nodes = job.flow.nodes.flatMap((node) => {
      const state = job.results[node.id];
      return state ? [{ label: String(node.data.label ?? node.type ?? "Node"), status: state.status,
        ...(state.status === "error" && { message: state.message }) }] : [];
    });
    job.state = Object.keys(job.pending ?? {}).length ? "recoverable" : "done";
    if (job.state === "done") {
      job.flow = { title: job.flow.title, nodes: [], edges: [] };
      job.pending = undefined;
    }
    contexts.delete(job);
    active.delete(owner);
    try { persist(owner, jobs); }
    catch { job.outcome += " (could not persist results)"; }
    void drain(owner, jobs);
  }

  function view(jobs: Job[], savedImages: Record<string, SavedImages>, studioDetail = false) {
    const publicJob = (job: Job) => ({
      id: job.id, flowId: job.flowId, flow: { title: job.flow.title },
      startedAt: job.startedAt, nodeStartedAt: job.nodeStartedAt,
      nodeProgress: Object.fromEntries(job.flow.nodes.flatMap((node) => {
        if (node.type === "comment" || !isNodeEnabled(node)) return [];
        const state = job.results[node.id];
        if (job.state === "waiting") return [[node.id, "queued"]];
        if (job.state !== "running") return [];
        if (!state) return [[node.id, "waiting"]];
        return state.status === "running" ? [[node.id, "running"]] : [];
      })),
    });
    const current = jobs.find((job) => job.state === "running");
    const results: Record<string, Record<string, RunState>> = Object.create(null);
    const recent = [...jobs].reverse();
    for (const job of recent) {
      if ((studioDetail || !job.flowId.startsWith("studio-")) && (job.state === "running" || job.durationMs !== undefined)) {
        results[job.flowId] = { ...Object.fromEntries(Object.entries(job.results).map(([id, state]) => {
          if (state.status !== "done") return [id, state];
          const metadata = object(state.cache?.outputs.metadata);
          const first = object(Array.isArray(metadata.data) ? metadata.data[0] : undefined);
          const prompt = typeof first.prompt === "string" ? first.prompt.slice(0, 1024) : undefined;
          const ports = state.cache?.outputs ?? state.ports;
          return [id, { status: state.status, value: state.value, reused: state.reused, ports, prompt, replay: state.replay, cacheKey: state.cache?.key }];
        })), ...results[job.flowId] };
      }
    }
    return {
      current: current ? publicJob(current) : null,
      waiting: jobs.filter((job) => job.state === "waiting").map(publicJob),
      recoverable: jobs.filter((job) => job.state === "recoverable").map(publicJob),
      history: recent.filter((job) => job.state === "done" && !job.archived).slice(0, 30).map((job): RunLog => ({
        id: job.id, flowId: job.flowId, title: job.flow.title, date: job.date, outcome: job.outcome ?? "Run ended", durationMs: job.durationMs, nodes: job.nodes,
      })),
      results,
      savedImages,
    };
  }

  return function jobsRequest(body: Record<string, unknown>) {
    const { owner, action } = body;
    if (typeof owner !== "string" || !/^[a-f\d-]{36}$/i.test(owner)) throw new JobError(400, "Invalid browser identifier.");
    const jobs = load(owner);
    const { savedImages } = sessions.get(owner)!;
    if (action === "studio") {
      const job = jobs.find((item) => item.id === body.id && item.flowId === `studio-${body.id}`);
      if (!job) throw new JobError(404, "This Studio job is no longer in the local queue.");
      return view([{ ...job, archived: false }], {}, true);
    }
    if (action === "enqueue") {
      if (typeof body.flowId !== "string" || !/^[a-z\d-]{1,80}$/i.test(body.flowId) ||
          typeof body.id !== "string" || !/^[a-f\d-]{36}$/i.test(body.id)) {
        throw new JobError(400, "Invalid workflow run.");
      }
      if (jobs.some((job) => job.id === body.id)) return view(jobs, savedImages);
      if (jobs.filter((job) => job.state !== "done").length >= 10) throw new JobError(429, "Queue is full.");
      let flow: FlowFile;
      try { flow = parseFlow(JSON.stringify(body.flow)); }
      catch (error) { throw new JobError(400, error instanceof Error ? error.message : "Invalid flow."); }
      const batch = flow.edges.length === 0 && flow.nodes.every((node) => node.type === "imageOperationNode" &&
        typeof node.data.operation === "string" && node.data.operation.startsWith("/v2/image/generate/"));
      if (flow.nodes.length === 0 || flow.nodes.length > (batch ? 500 : 250) || flow.edges.length > 1000) {
        throw new JobError(400, "Unsupported graph size.");
      }
      const context = readContext(body.context);
      const job: Job = { id: body.id, flowId: body.flowId, flow, date: new Date().toISOString(), state: "waiting", results: Object.create(null) };
      const recent = new Set([
        ...jobs.filter((item) => item.state === "done" && !item.flowId.startsWith("studio-")).slice(-30),
        ...jobs.filter((item) => item.state === "done" && item.flowId.startsWith("studio-") && !item.archived).slice(-100),
      ]);
      const next = [...jobs.filter((item) => item.state !== "done" || recent.has(item)), job];
      persist(owner, next);
      if (context) contexts.set(job, context);
      jobs.splice(0, jobs.length, ...next);
      void drain(owner, jobs);
    } else if (action === "recover") {
      const job = jobs.find((item) => item.id === body.id);
      if (job?.state !== "recoverable") throw new JobError(409, "This run is not available for recovery.");
      const context = readContext(body.context);
      if (context) contexts.set(job, context);
      job.state = "waiting";
      job.recovering = true;
      persist(owner, jobs);
      void drain(owner, jobs);
    } else if (action === "cancel") {
      const job = jobs.find((item) => item.id === body.id);
      if (job?.state === "running") active.get(owner)?.abort();
      else if (job?.state === "waiting" || job?.state === "recoverable") {
        contexts.delete(job);
        job.state = "done";
        job.outcome = "Run canceled";
        job.pending = undefined;
        job.flow = { title: job.flow.title, nodes: [], edges: [] };
        persist(owner, jobs);
      }
    } else if (action === "archive") {
      for (const job of jobs) if (job.state === "done" && (body.id === undefined || job.id === body.id)) job.archived = true;
      persist(owner, jobs);
    } else if (action !== "list") throw new JobError(400, "Unsupported queue action.");
    return view(jobs, savedImages);
  };
}
