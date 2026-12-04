import type { Edge, Node, Viewport } from "@xyflow/react";
import { catalog, colors, connectionType } from "./graph";
import { parseImportedWorkflow } from "./workflow-schema";
import { imageOperation, isCardOnlyImageField } from "./image-operations";

export type FlowFile = { title: string; nodes: Node[]; edges: Edge[]; viewport?: Viewport };
export const storageKey = "ideogram-playground.flow.v1";
const libraryKey = "ideogram-playground.library.v1";
const recoveryKey = "ideogram-playground.recovery.v1";
export type Library = { activeId: string; flows: Record<string, FlowFile> };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseFlow(raw: string): FlowFile {
  const flow: unknown = JSON.parse(raw);
  if (!record(flow) || typeof flow.title !== "string" || !Array.isArray(flow.nodes) || !Array.isArray(flow.edges)) {
    throw new Error("Expected a playground flow JSON file.");
  }
  const lookup = new Set<string>();
  const nodes: Node[] = flow.nodes.map((node: unknown) => {
    if (!record(node) || typeof node.id !== "string" || lookup.has(node.id) ||
        typeof node.type !== "string" || !record(node.position) ||
        typeof node.position.x !== "number" || typeof node.position.y !== "number" ||
        !Number.isFinite(node.position.x) || !Number.isFinite(node.position.y) || !record(node.data)) {
      throw new Error("Invalid or duplicate node.");
    }
    const entry = catalog.find((item) => item.type === node.type && (
      item.type !== "workflowNode" || (record(node.data) && record(node.data.workflow) && node.data.workflow.imported !== true &&
        item.data.workflow?.provider === node.data.workflow.provider && item.data.workflow?.model === node.data.workflow.model)
    ));
    if (!entry && node.type !== "workflowNode") throw new Error(`Unsupported node type: ${node.type}.`);
    if (node.type === "imageOperationNode" && !imageOperation(node.data.operation)) throw new Error("Unsupported image operation.");
    const workflow = node.type === "workflowNode" ? entry?.data.workflow ?? parseImportedWorkflow(node.data.workflow) : undefined;
    lookup.add(node.id);
    return {
      id: node.id, type: node.type, position: { x: node.position.x, y: node.position.y },
      data: { ...node.data, ...(workflow && { workflow }) },
      draggable: node.draggable !== false,
      ...(node.type === "comment" && { zIndex: -1 }),
      width: typeof node.width === "number" ? node.width : undefined,
      height: typeof node.height === "number" ? node.height : undefined,
    };
  });
  const edges: Edge[] = [];
  const edgeIds = new Set<string>();
  for (const item of flow.edges as unknown[]) {
    if (!record(item) || typeof item.id !== "string" || edgeIds.has(item.id) ||
        typeof item.source !== "string" || typeof item.target !== "string" ||
        typeof item.sourceHandle !== "string" || typeof item.targetHandle !== "string") {
      throw new Error("Invalid or duplicate connection.");
    }
    const edge = { id: item.id, source: item.source, target: item.target, sourceHandle: item.sourceHandle, targetHandle: item.targetHandle };
    if (isCardOnlyImageField(edge.targetHandle) &&
      nodes.some((node) => node.id === edge.target && node.type === "imageOperationNode")) continue;
    if (edges.some((existing) => edge.target === existing.target && edge.targetHandle === existing.targetHandle)) {
      throw new Error("Invalid graph connection.");
    }
    const stroke = record(item.style) && typeof item.style.stroke === "string" &&
      /^#[\da-f]{6}$/i.test(item.style.stroke) ? item.style.stroke : undefined;
    edges.push({ ...edge, style: { stroke, strokeWidth: 3, strokeDasharray: "6 6" } });
    edgeIds.add(edge.id);
  }
  for (const edge of edges) {
    const type = connectionType(nodes, edges, edge);
    if (!type) throw new Error("Invalid graph connection.");
    if (!edge.style?.stroke) edge.style = { ...edge.style, stroke: colors[type] };
  }
  const view = flow.viewport;
  const viewport = record(view) && typeof view.x === "number" && typeof view.y === "number" &&
    typeof view.zoom === "number" && [view.x, view.y, view.zoom].every(Number.isFinite) &&
    view.zoom >= 0.05 && view.zoom <= 2 ? { x: view.x, y: view.y, zoom: view.zoom } : undefined;
  return { title: flow.title, nodes, edges, viewport };
}

export function exportFlow(flow: FlowFile) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(flow, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "ideogram-flow.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readLibrary(): Library | undefined {
  const raw = localStorage.getItem(libraryKey);
  if (!raw) {
    const legacy = localStorage.getItem(storageKey);
    return legacy ? { activeId: "starter", flows: { starter: parseFlow(legacy) } } : undefined;
  }
  const value: unknown = JSON.parse(raw);
  if (!record(value) || typeof value.activeId !== "string" || !record(value.flows)) {
    throw new Error("Invalid flow library.");
  }
  const flows = Object.fromEntries(Object.entries(value.flows).map(([id, flow]) => [id, parseFlow(JSON.stringify(flow))]));
  if (!Object.hasOwn(flows, value.activeId)) throw new Error("Active flow is missing.");
  return { activeId: value.activeId, flows };
}

export class LibraryChanged extends Error {
  constructor() {
    super("The flow library changed in another tab.");
  }
}

export function libraryVersion() {
  return localStorage.getItem(libraryKey);
}

export function writeLibrary(library: Library, expected?: string | null) {
  if (expected !== undefined && libraryVersion() !== expected) throw new LibraryChanged();
  const serialized = JSON.stringify(library);
  localStorage.setItem(libraryKey, serialized);
  return serialized;
}

export function rememberRecovery(flow: FlowFile) {
  sessionStorage.setItem(recoveryKey, JSON.stringify(flow));
}

export function readRecovery() {
  const raw = sessionStorage.getItem(recoveryKey);
  return raw ? parseFlow(raw) : undefined;
}

export function clearRecovery() {
  sessionStorage.removeItem(recoveryKey);
}

const sharePrefix = "#flow=";

export function makeFlowLink(flow: FlowFile) {
  const url = new URL(window.location.href);
  url.hash = `flow=${encodeURIComponent(JSON.stringify(flow))}`;
  if (url.href.length > 24_000) throw new Error("This flow is too large for a link. Export its JSON instead.");
  return url.href;
}

export function readFlowLink(hash: string) {
  if (!hash.startsWith(sharePrefix)) return;
  if (hash.length > 24_000) throw new Error("This flow link is too large.");
  return parseFlow(decodeURIComponent(hash.slice(sharePrefix.length)));
}
