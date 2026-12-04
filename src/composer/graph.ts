import type { Connection, Edge, Node } from "@xyflow/react";
import { buildIdeogramPromptOutputs, type IdeogramPromptConfig } from "../lib/ideogram-prompt";
import { layerizeResultId, editableFields, imageFamilies, imageMaskBehavior, imageOperation, imagePorts, imageResult } from "./image-operations";
import { parseEditRegion } from "./edit-window";
import { isWorkspaceImage } from "./media-formats";

export const primitives = ["text", "number", "image", "video", "audio", "slider", "checkbox"] as const;
export type Primitive = (typeof primitives)[number];
export type PortType = Primitive | "images" | "mask" | "masks" | "svg" | "file" | "files" | "json" | "request" | "any";
export type Value = string | number | boolean | string[] | Record<string, unknown>;
export type Port = { id: string; type: PortType; label?: string; required?: boolean; defaultValue?: string | number | boolean; options?: string[] };

export const colors: Record<PortType, string> = {
  text: "#ff5555", number: "#55ff55", image: "#55aaff", images: "#55aaff",
  video: "#55ffff", audio: "#aa55ff", slider: "#55ffaa", checkbox: "#ff55ff",
  request: "#ffaa55", any: "#ffff55",
  mask: "#f0abfc", masks: "#f0abfc", svg: "#7dd3fc", file: "#cbd5e1", files: "#cbd5e1", json: "#facc15",
};

export const promptDefaults: IdeogramPromptConfig = {
  prompt: "", style: "", typography: "", negativePrompt: "",
  aspectRatio: "1x1", renderingSpeed: "DEFAULT", magicPrompt: "AUTO",
};

const input = (id: string, type: PortType): Port => ({ id, type });
const output = (type: PortType): Port => input("output", type);
const specs = {
  combineTextNode: {
    label: "Combine Text", inputs: [input("in1", "text"), input("in2", "text")], outputs: [output("text")],
  },
  combineImagesNode: {
    label: "Combine Images", inputs: [input("in1", "images"), input("in2", "images")], outputs: [output("images")],
  },
  replaceAudioNode: {
    label: "Replace Audio", inputs: [input("video", "video"), input("audio", "audio")], outputs: [output("video")],
  },
  ideogramPromptNode: {
    label: "Ideogram Prompt",
    inputs: ["prompt", "style", "typography", "negative_prompt"].map((id) => input(id, "text")),
    outputs: [
      input("request", "request"), input("prompt", "text"), input("negative_prompt", "text"),
      input("aspect_ratio", "text"), input("rendering_speed", "text"), input("magic_prompt", "text"),
    ],
  },
  outputNode: { label: "Result", inputs: [input("input", "any")], outputs: [output("any")] },
  comment: { label: "Comment", inputs: [], outputs: [] },
};

export type WorkflowSpec = {
  provider: "fal" | "replicate" | "ideogram" | "local";
  model: string;
  operation?: string;
  version?: string;
  imported?: true;
  fields: Port[];
  outputType: PortType;
};

export const workflowModels: Record<string, WorkflowSpec> = {
  "Ideogram Generate": {
    provider: "ideogram", model: "ideogram-4-5", fields: [input("prompt", "text")], outputType: "image",
  },
  "fal.ai FLUX Schnell": {
    provider: "fal", model: "fal-ai/flux/schnell", fields: [input("prompt", "text")], outputType: "image",
  },
  "Replicate FLUX Schnell": {
    provider: "replicate", model: "black-forest-labs/flux-schnell", fields: [input("prompt", "text")], outputType: "image",
  },
};

export type CatalogEntry = {
  label: string;
  type: string;
  data: Record<string, unknown> & { workflow?: WorkflowSpec };
  group: string;
};

export const catalog: CatalogEntry[] = [
  ...primitives.map((primitive) => ({
    label: `${primitive[0].toUpperCase()}${primitive.slice(1)} Input`,
    type: "inputNode", data: { primitive, value: primitive === "checkbox" ? false : primitive === "number" || primitive === "slider" ? 0 : "" },
    group: "Primitive Nodes",
  })),
  ...Object.entries(specs).map(([type, spec]) => ({
    label: spec.label, type, data: type === "ideogramPromptNode" ? { ...promptDefaults } : {},
    group: "Model Nodes",
  })),
  ...Object.entries(workflowModels).map(([label, workflow]) => ({
    label, type: "workflowNode", data: { workflow, inputs: {} }, group: "Workflow Nodes",
  })),
  ...imageFamilies.map(({ name, preferred }) => ({
    label: name, type: "imageOperationNode", data: { operation: preferred.path, inputs: {} },
    group: preferred.provider !== "ideogram" ? "Layers & Composition"
      : preferred.path.startsWith("/v2/tool/") ? "Product & Ad Tools"
        : preferred.path.startsWith("/v2/svg/") || preferred.path.startsWith("/v2/design/") ? "Text & Vector"
          : "Image Operations",
  })),
  { label: "Mask Input", type: "inputNode", data: { primitive: "image", mask: true, value: "" }, group: "Layers & Composition" },
];

const imageMenuGroups = ["Image Operations", "Text & Vector", "Product & Ad Tools", "Layers & Composition"];
export const imageNodeCatalog = [
  ...imageMenuGroups.flatMap((group) => catalog.filter((entry) =>
    entry.group === group && entry.type === "imageOperationNode" && imageOperation(entry.data.operation)?.provider !== "fal")),
  ...catalog.filter((entry) =>
    (entry.type === "inputNode" && entry.data.primitive !== "video" && entry.data.primitive !== "audio") ||
    ["ideogramPromptNode", "combineTextNode", "combineImagesNode", "outputNode", "comment"].includes(entry.type))
    .map((entry) => ({ ...entry, group: "Inputs & Workflow" })),
];

export function createNode(entry: (typeof catalog)[number], position: Node["position"]): Node {
  return {
    id: crypto.randomUUID(),
    position,
    type: entry.type,
    data: { ...entry.data, label: entry.label },
    ...(entry.type === "comment" && { width: 320, height: 160, zIndex: -1 }),
  };
}

export function primitiveType(node: Node): Primitive {
  const kind = node.data.primitive;
  return primitives.find((primitive) => primitive === kind) ?? "text";
}

export function combineImageInputs(count: unknown): Port[] {
  const length = typeof count === "number" && Number.isInteger(count) ? Math.min(20, Math.max(2, count)) : 2;
  return Array.from({ length }, (_, index) => input(`in${index + 1}`, "images"));
}

export function imageSlot(handle: string) {
  return handle.replace(/:\d+$/, "");
}

export function appendConnectedValue(inputs: Outputs, handle: string, value: Value) {
  const base = imageSlot(handle);
  if (base === handle && !Object.hasOwn(inputs, base)) inputs[base] = value;
  else inputs[base] = [inputs[base], value].flatMap((item) =>
    Array.isArray(item) ? item : typeof item === "string" ? [item] : []);
}

export function orderedInputEdges(edges: Edge[]) {
  const index = (edge: Edge) => Number(edge.targetHandle?.split(":")[1] ?? 1);
  return [...edges].sort((a, b) => index(a) - index(b));
}

export function ports(node: Node): { inputs: Port[]; outputs: Port[] } {
  if (node.type === "combineImagesNode") return { ...specs.combineImagesNode, inputs: combineImageInputs(node.data.inputCount) };
  if (node.type === "inputNode") {
    const assetPort = node.data.assetPort;
    const type = assetPort === "images" || assetPort === "masks" || assetPort === "file" || assetPort === "files"
      ? assetPort : node.data.mask === true ? "mask" : primitiveType(node);
    return { inputs: [], outputs: [output(type)] };
  }
  if (node.type === "imageOperationNode") {
    const operation = imageOperation(node.data.operation);
    if (!operation) return { inputs: [], outputs: [] };
    const base = imagePorts(operation);
    const count = operation.fields.find(({ id }) => id === "num_images")?.maximum ?? 1;
    const numbered = base.outputs.some(({ id, type }) => id === "images" && type === "images")
      ? Array.from({ length: Math.max(0, count - 1) }, (_, index) => input(`image:${index + 2}`, "image"))
        .map((port, index) => ({ ...port, label: `Image ${index + 2}` }))
      : [];
    const outputs = base.outputs.flatMap((port) => port.id === "output" && numbered.length ? [port, ...numbered] : [port]);
    return { outputs, inputs: base.inputs.flatMap((port) => {
      if (port.type !== "images") return [port];
      const max = operation.fields.find((field) => field.id === port.id)?.maxItems ?? 1;
      return [port, ...Array.from({ length: Math.max(0, max - 1) }, (_, i) =>
        ({ ...port, id: `${port.id}:${i + 2}`, label: `${port.label ?? port.id} ${i + 2}` }))];
    }) };
  }
  if (node.type === "workflowNode") {
    const workflow = node.data.workflow as WorkflowSpec;
    return { inputs: workflow.fields, outputs: [output(workflow.outputType)] };
  }
  return specs[node.type as keyof typeof specs] ?? { inputs: [], outputs: [] };
}

export function connectedValue(target: Node, handle: string, value: Value | undefined) {
  const type = ports(target).inputs.find((port) => port.id === handle)?.type;
  if (Array.isArray(value) && type === "image") return value[0];
  return value;
}

export function numberedImageValue(handle: string, images: Value | undefined) {
  const number = /^image:(\d+)$/.exec(handle);
  return number && Array.isArray(images) ? images[Number(number[1]) - 1] : undefined;
}

export function withImageResults<T extends { nodes: Node[]; edges: Edge[] }>(flow: T, scoped: T, enabled: T) {
  const added: Node[] = [];
  const previews: Edge[] = [];
  const byId = new Map(flow.nodes.map((node) => [node.id, node]));
  const runnable = new Set(enabled.nodes.map((node) => node.id));
  const workIds = new Set(scoped.nodes.map((node) => node.id));
  const workEdges = new Map(scoped.edges.map((edge) => [edge.id, edge]));
  for (const source of scoped.nodes) {
    if (!isNodeEnabled(source) || !hasImageResultPort(source)) continue;
    const outputs = ports(source).outputs;
    const first = outputs.find((port) => port.id === "output" && (port.type === "image" || port.type === "images" || port.type === "svg"));
    if (!first) continue;
    const count = Number((source.data.inputs as { num_images?: number } | undefined)?.num_images ?? 1);
    const handles = [first, ...outputs.filter((port) => port.id.startsWith("image:") && Number(port.id.slice(6)) <= count)];
    const existing = flow.edges.filter((edge) => edge.source === source.id && byId.get(edge.target)?.type === "outputNode" &&
      (edge.sourceHandle === "images" || handles.some((port) => port.id === edge.sourceHandle)));
    for (const edge of existing) {
      if (!runnable.has(edge.target)) continue;
      workIds.add(edge.target);
      workEdges.set(edge.id, edge);
    }
    if (existing.some((edge) => edge.sourceHandle === "images")) continue;

    for (const [index, port] of handles.entries()) {
      if (existing.some((edge) => edge.sourceHandle === port.id)) continue;
      const x = source.position.x + (source.measured?.width ?? source.width ?? 350) + 75;
      let y = source.position.y + index * 380;
      while ([...flow.nodes, ...added].some((node) =>
        x < node.position.x + (node.measured?.width ?? node.width ?? 350) + 30 && x + 380 > node.position.x &&
        y < node.position.y + (node.measured?.height ?? node.height ?? 350) + 30 && y + 380 > node.position.y)) y += 380;
      const node = createNode({
        type: "outputNode", label: handles.length === 1 ? "Result" : `Result · Image ${index + 1}`,
        group: "Inputs & Workflow", data: { automaticImageResult: true },
      }, { x, y });
      const edge = { id: crypto.randomUUID(), source: source.id, sourceHandle: port.id,
        target: node.id, targetHandle: "input", style: { stroke: colors[port.type], strokeWidth: 3, strokeDasharray: "6 6" } };
      added.push(node);
      previews.push(edge);
      workIds.add(node.id);
      workEdges.set(edge.id, edge);
    }
  }
  return {
    flow: { ...flow, nodes: [...flow.nodes, ...added], edges: [...flow.edges, ...previews] },
    work: { ...scoped, nodes: [...enabled.nodes, ...added].filter((node) => workIds.has(node.id)), edges: [...workEdges.values()] },
    added: added.length,
  };
}

export function connectionType(nodes: Node[], edges: Edge[], connection: Connection | Edge) {
  const source = nodes.find((node) => node.id === connection.source);
  const target = nodes.find((node) => node.id === connection.target);
  if (!source || !target || source.id === target.id) return;
  const from = ports(source).outputs.find((port) => port.id === connection.sourceHandle);
  const to = ports(target).inputs.find((port) => port.id === connection.targetHandle);
  if (!from || !to) return;
  function sourceType(node: Node, handle: string | null | undefined, visited = new Set<string>()): PortType | undefined {
    if (visited.has(node.id)) return;
    if (node.type !== "outputNode") return ports(node).outputs.find((port) => port.id === handle)?.type;
    visited.add(node.id);
    const edge = edges.find((item) => item.target === node.id && item.targetHandle === "input");
    const upstream = edge && nodes.find((item) => item.id === edge.source);
    return upstream ? sourceType(upstream, edge?.sourceHandle, visited) : "any";
  }
  const sourcePort = sourceType(source, connection.sourceHandle);
  const compatible = (a: PortType | undefined, b: PortType) => b === "any" || a === b ||
    (a === "image" && b === "images") || (a === "images" && b === "image") ||
    (a === "mask" && b === "masks") || (a === "file" && b === "files") ||
    (a === "slider" && b === "number");
  // A disconnected Result keeps its outgoing edges until it gets a new source.
  const legacyVectorControl = target.data.operation === "/v2/svg/vectorize/ideogram-vector-1" && sourcePort === "text" &&
    (to.id === "shape_density" || to.id === "color_variety");
  if (!compatible(sourcePort, to.type) && !legacyVectorControl && !(source.type === "outputNode" && sourcePort === "any")) return;

  // Reject cycles before adding the edge.
  const pending = [target.id];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === source.id) return;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const edge of edges) if (edge.source === id) pending.push(edge.target);
  }
  return sourcePort ?? from.type;
}

type Outputs = Record<string, Value>;
export type SavedImages = Record<string, Outputs>;
export type RunContext = {
  ideogramApiKey?: string;
  recovering?: boolean;
  pending?: Record<string, string>;
  rememberGeneration?: (nodeId: string, id?: string) => void;
  generationId?: string;
  onGeneration?: (id?: string) => void;
};
export type RunAdapter = (workflow: WorkflowSpec, inputs: Outputs, signal: AbortSignal, context?: RunContext) => Promise<Value>;
export type ReplaySettings = { operation: string; inputs: Outputs };

export function readReplaySettings(value: unknown): ReplaySettings | undefined {
  if (!value || typeof value !== "object" || !("operation" in value) || !("inputs" in value)) return;
  const operation = imageOperation(value.operation);
  if (operation?.provider !== "ideogram" || !value.inputs || typeof value.inputs !== "object" || Array.isArray(value.inputs)) return;
  const inputs = Object.fromEntries(editableFields(operation).flatMap(({ id }) => {
    if (id === "webhook_url" || !Object.hasOwn(value.inputs as object, id)) return [];
    return [[id, (value.inputs as Outputs)[id]]];
  }));
  return { operation: operation.path, inputs };
}

function operationInputs(node: Node, connected: Outputs): Outputs {
  return { ...(node.data.inputs as Outputs | undefined), ...connected };
}

export function editSourceIssue(node: Pick<Node, "data">, values: Record<string, unknown>, connected: Record<string, unknown>) {
  const operation = imageOperation(node.data.operation);
  const boundSource = node.data.editSource;
  if (!operation || typeof boundSource !== "string") return;
  const behavior = imageMaskBehavior(operation);
  if (!behavior) return;
  const value = values[behavior.sourceField];
  const source = Array.isArray(value) ? value[0] : value;
  const localMask = values[behavior.field] && !Object.hasOwn(connected, behavior.field);
  const localWindow = parseEditRegion(values.context_window) && !Object.hasOwn(connected, "context_window");
  if (typeof source === "string" && source !== boundSource && (localMask || localWindow)) {
    return "The source image changed. Open the image editor to redraw or clear its mask and edit window.";
  }
}

export type RunState = { status: "running" } | {
  status: "done"; value?: Value; reused?: true; replay?: ReplaySettings; cacheKey?: string; ports?: Outputs; prompt?: string; cache?: { key: string; outputs: Outputs };
} | { status: "error"; message: string };

export async function executeGraph(
  nodes: Node[], edges: Edge[], adapter: RunAdapter, signal: AbortSignal,
  report: (id: string, state: RunState) => void,
  context?: RunContext,
  previous: Record<string, RunState> = {},
  savedImages: SavedImages = {},
) {
  ({ nodes, edges } = enabledCircuit({ nodes, edges }, savedImages));
  const outputs = new Map(nodes.flatMap((node) => {
    const saved = frozenImageOutputs(node, savedImages);
    return saved ? [[node.id, saved] as const] : [];
  }));
  const failed = new Set<string>();
  const remaining = new Set(nodes.filter((node) => node.type !== "comment" && isNodeEnabled(node)));
  const incoming = new Map<string, Edge[]>();
  for (const edge of edges) {
    const row = incoming.get(edge.target);
    if (row) row.push(edge);
    else incoming.set(edge.target, [edge]);
  }
  const running = new Set<Promise<void>>();
  async function executeNode(node: Node) {
    try {
      report(node.id, { status: "running" });
      const connected: Outputs = {};
      const generationId = context?.pending?.[node.id];
      const prior = previous[node.id];
      const operation = imageOperation(node.data.operation);
      const restored = context?.recovering && prior?.status === "done" ? prior.cache : undefined;
      for (const edge of orderedInputEdges(incoming.get(node.id) ?? [])) {
        if (failed.has(edge.source) && !generationId && !restored) throw new Error("An upstream node failed.");
        const source = outputs.get(edge.source);
        const handle = edge.sourceHandle ?? "output";
        const value = connectedValue(node, edge.targetHandle ?? "input", source?.[handle] ?? numberedImageValue(handle, source?.images));
        if (value === undefined && node.type !== "outputNode" && !generationId && !restored) {
          if (/^image:\d+$/.test(handle)) {
            throw new Error(`The upstream result has no Image ${handle.slice(6)}. Choose an available output.`);
          }
          throw new Error(`No output reached the connected ${edge.targetHandle ?? "input"} input.`);
        }
        if (value !== undefined) appendConnectedValue(connected, edge.targetHandle ?? "input", value);
      }
      const cacheKey = restored?.key ?? (node.type === "imageOperationNode"
        ? await operationCacheKey(node, connected) : undefined);
      const cached = restored?.outputs ?? (operation?.provider === "local" && node.data.reuse !== false && cacheKey && !generationId &&
        prior?.status === "done" && prior.cache?.key === cacheKey ? prior.cache.outputs : undefined);
      const paid = node.type === "workflowNode" || node.type === "replaceAudioNode" ||
        (operation && operation.provider !== "local");
      if (context?.recovering && paid && !cached && !generationId) {
        throw new Error("No accepted job was recorded. Start a new run to process this node.");
      }
      if (operation && !cached && !generationId) {
        const issue = editSourceIssue(node, operationInputs(node, connected), connected);
        if (issue) throw new Error(issue);
      }
      const scoped = context && { ...context, generationId, onGeneration: (id?: string) => context.rememberGeneration?.(node.id, id) };
      const result = cached ?? (node.type === "outputNode" && incoming.has(node.id) && connected.input === undefined
        ? {} : await runNode(node, connected, adapter, signal, scoped));
      signal.throwIfAborted();
      outputs.set(node.id, result);
      const replay = cached && prior?.status === "done" ? prior.replay : node.type === "imageOperationNode" && operation?.provider === "ideogram"
        ? readReplaySettings({ operation: operation.path, inputs: operationInputs(node, connected) }) : undefined;
      report(node.id, { status: "done", ...(replay && { replay }), value: result.images ?? result.files ?? result.output ?? result.request,
        ...(cached && { reused: true as const }),
        ...(!cacheKey && hasImageResultPort(node) && { ports: result }),
        ...(cacheKey && { cache: { key: cacheKey, outputs: result } }) });
    } catch (error) {
      signal.throwIfAborted();
      failed.add(node.id);
      report(node.id, { status: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }
  try {
    while (remaining.size || running.size) {
      signal.throwIfAborted();
      for (const node of remaining) {
        if (running.size >= 2) break;
        if (incoming.get(node.id)?.some((edge) => !outputs.has(edge.source) && !failed.has(edge.source))) continue;
        remaining.delete(node);
        const task = executeNode(node).finally(() => running.delete(task));
        running.add(task);
      }
      if (!running.size) throw new Error("Graph contains a cycle or a missing source.");
      await Promise.race(running);
    }
  } finally {
    await Promise.allSettled(running);
  }
  return failed.size;
}

export async function operationCacheKey(node: Node, inputs: Outputs) {
  const data = new TextEncoder().encode(JSON.stringify([node.data.operation, node.data.inputs, inputs]));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function isResultPinned(node: Pick<Node, "type" | "data">) {
  return node.type === "imageOperationNode" && node.data.pinResult === true &&
    imageOperation(node.data.operation)?.provider === "ideogram";
}

export function isNodeEnabled(node: Pick<Node, "type" | "data">) {
  return node.data.enabled !== false && !isResultPinned(node);
}

export function hasImageResultPort(node: Node) {
  return (node.type === "imageOperationNode" || node.type === "workflowNode") &&
    ports(node).outputs.some(({ id, type }) => id === "output" && (type === "image" || type === "images" || type === "svg"));
}

export function frozenImageOutputs(node: Node, savedImages: SavedImages) {
  if (isNodeEnabled(node) || !hasImageResultPort(node)) return;
  const pinnedImage = node.data.pinnedImage;
  const saved: Outputs | undefined = Object.hasOwn(savedImages, node.id) ? savedImages[node.id]
    : node.type === "imageOperationNode" && isWorkspaceImage(pinnedImage)
      ? { output: pinnedImage, images: [pinnedImage] } : undefined;
  if (!saved) return;
  if (node.data.operation === "/v2/design/layerize/ideogram-3" && !saved.layerize_id) {
    const id = layerizeResultId(saved.metadata);
    if (id) return { ...saved, layerize_id: id };
  }
  return saved;
}

function executionCircuit<T extends { nodes: Node[]; edges: Edge[] }>(flow: T, suppliesImage: (node: Node) => boolean): T {
  const enabled = new Set(flow.nodes.filter(isNodeEnabled).map((node) => node.id));
  const nodes = flow.nodes.filter((node) => enabled.has(node.id) || suppliesImage(node));
  const sources = new Set(nodes.map((node) => node.id));
  return { ...flow, nodes, edges: flow.edges.filter((edge) => sources.has(edge.source) && enabled.has(edge.target)) };
}

export function enabledCircuit<T extends { nodes: Node[]; edges: Edge[] }>(flow: T, savedImages: SavedImages = {}): T {
  return executionCircuit(flow, (node) => Boolean(frozenImageOutputs(node, savedImages)));
}

export function queuedCircuit<T extends { nodes: Node[]; edges: Edge[] }>(flow: T): T {
  // A prior queued run can finish producing an image before this run begins.
  return executionCircuit(flow, hasImageResultPort);
}

export function evaluateLocalNode(node: Node, inputs: Outputs): Outputs | undefined {
  switch (node.type) {
    case "inputNode": {
      const value = node.data.value;
      const type = ports(node).outputs[0].type;
      if (["images", "masks", "files"].includes(type) && Array.isArray(value) &&
        value.every((item): item is string => typeof item === "string")) return { output: value };
      if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") return { output: value };
      throw new Error("Missing input value.");
    }
    case "combineTextNode":
      return { output: ["in1", "in2"].map((key) => inputs[key]).filter((value) => value !== undefined).join("\n") };
    case "combineImagesNode":
      return { output: combineImageInputs(node.data.inputCount).flatMap(({ id }) => inputs[id] ?? []).filter((value): value is string => typeof value === "string") };
    case "ideogramPromptNode": {
      const data = { ...promptDefaults, ...node.data } as IdeogramPromptConfig;
      const fields = buildIdeogramPromptOutputs({
        ...data,
        prompt: String(inputs.prompt ?? data.prompt),
        style: String(inputs.style ?? data.style),
        typography: String(inputs.typography ?? data.typography),
        negativePrompt: String(inputs.negative_prompt ?? data.negativePrompt),
      });
      return { ...fields, request: { model: "ideogram-4", ...fields } };
    }
    default:
      return undefined;
  }
}

async function runNode(node: Node, inputs: Outputs, adapter: RunAdapter, signal: AbortSignal, context?: RunContext): Promise<Outputs> {
  const localOutputs = evaluateLocalNode(node, inputs);
  if (localOutputs) return localOutputs;
  switch (node.type) {
    case "imageOperationNode": {
      const operation = imageOperation(node.data.operation);
      if (!operation) throw new Error("Unknown image operation.");
      const values = operationInputs(node, inputs);
      const value = await adapter({
        provider: operation.provider, model: operation.path, operation: operation.path, fields: [], outputType: "any",
      }, values, signal, context);
      return imageResult(operation, value);
    }
    case "workflowNode": {
      const workflow = node.data.workflow as WorkflowSpec;
      const values = { ...Object.fromEntries(workflow.fields.filter((field) => field.defaultValue !== undefined).map((field) => [field.id, field.defaultValue!])), ...(node.data.inputs as Outputs), ...inputs };
      for (const field of workflow.fields) {
        const value = values[field.id];
        if ((field.required || field.id === "prompt") && (value === undefined || (typeof value === "string" && !value.trim()))) {
          throw new Error(`Connect or enter ${field.label ?? field.id}.`);
        }
      }
      return { output: await adapter(workflow, values, signal, context) };
    }
    case "replaceAudioNode":
      if (!inputs.video || !inputs.audio) throw new Error("Connect both video and audio inputs.");
      return { output: await adapter({ provider: "fal", model: "replace-audio", fields: [], outputType: "video" }, inputs, signal, context) };
    case "outputNode":
      const value = inputs.input ?? (node.data.savedOutput as Value | undefined);
      return value === undefined ? {} : { output: value };
    default:
      throw new Error(`Unsupported node type: ${node.type}`);
  }
}

export function scopeFlow<T extends { nodes: Node[]; edges: Edge[] }>(flow: T, target: string, downstream: boolean): T {
  const ids = new Set([target]);
  function follow(from: "target" | "source", to: "target" | "source") {
    const pending = [...ids];
    for (let index = 0; index < pending.length; index++) {
      for (const edge of flow.edges) {
        if (edge[from] !== pending[index] || ids.has(edge[to])) continue;
        ids.add(edge[to]);
        pending.push(edge[to]);
      }
    }
  }
  if (downstream) follow("source", "target");
  follow("target", "source");
  return { ...flow, nodes: flow.nodes.filter((node) => ids.has(node.id)),
    edges: flow.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target)) };
}
