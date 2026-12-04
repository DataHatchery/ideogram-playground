import { useContext } from "react";
import { NodeRuntimeContext } from "./Nodes";
import { useComposeWorkflowStore } from "../store/use-compose-workflow-store";
import { appendConnectedValue, connectedValue, evaluateLocalNode, frozenImageOutputs, imageSlot, isNodeEnabled, numberedImageValue, orderedInputEdges, type RunState, type SavedImages, type Value } from "./graph";
import type { Node, Edge } from "@xyflow/react";

export function resolveNodeInputs(id: string, settings: unknown, nodes: Node[], edges: Edge[], results: Record<string, RunState>, savedImages: SavedImages = {}) {
  const values = { ...(settings && typeof settings === "object" ? settings : {}) } as Record<string, unknown>;
  const unresolved: string[] = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const offSources = new Set(nodes.filter((node) => !isNodeEnabled(node) && !frozenImageOutputs(node, savedImages)).map((node) => node.id));
  const inactive = new Set(edges.filter((edge) => edge.target === id && offSources.has(edge.source))
    .map((edge) => imageSlot(edge.targetHandle ?? "")));
  edges = edges.filter((edge) => !offSources.has(edge.source));
  const visiting = new Set([id]);
  function output(sourceId: string, handle: string): Value | undefined {
    const source = byId.get(sourceId);
    if (!source || visiting.has(sourceId)) return;
    const frozen = frozenImageOutputs(source, savedImages);
    if (frozen) return frozen[handle] ?? numberedImageValue(handle, frozen.images);
    if (source.type === "outputNode") {
      const edge = edges.find((item) => item.target === sourceId && item.targetHandle === "input");
      if (!edge) return source.data.savedOutput as Value | undefined;
      visiting.add(sourceId);
      try { return output(edge.source, edge.sourceHandle ?? "output"); }
      finally { visiting.delete(sourceId); }
    }
    if (["inputNode", "combineTextNode", "combineImagesNode", "ideogramPromptNode"].includes(source.type ?? "")) {
      visiting.add(sourceId);
      try {
        const inputs: Record<string, Value> = {};
        for (const edge of edges) {
          if (edge.target !== sourceId) continue;
          const value = connectedValue(source, edge.targetHandle ?? "input", output(edge.source, edge.sourceHandle ?? "output"));
          if (value === undefined) return;
          inputs[edge.targetHandle ?? "input"] = value;
        }
        return evaluateLocalNode(source, inputs)?.[handle];
      } catch {
        return undefined;
      } finally {
        visiting.delete(sourceId);
      }
    }
    const run = results[sourceId];
    return run?.status === "done" ? run.ports?.[handle] ?? numberedImageValue(handle, run.ports?.images ?? run.value)
      ?? (handle === "output" && !run.ports ? run.value : undefined) : undefined;
  }
  const target = byId.get(id);
  const connected: Record<string, Value> = {};
  for (const edge of orderedInputEdges(edges)) {
    if (edge.target !== id || !edge.targetHandle) continue;
    const upstream = output(edge.source, edge.sourceHandle ?? "output");
    const value = target ? connectedValue(target, edge.targetHandle, upstream) : upstream;
    if (value === undefined) {
      unresolved.push(edge.targetHandle);
      values[imageSlot(edge.targetHandle)] = undefined;
    } else appendConnectedValue(connected, edge.targetHandle, value);
  }
  Object.assign(values, connected);
  return { values, unresolved, connected, inactive };
}

export function useNodeInputs(id: string, settings: unknown) {
  const { results, savedImages } = useContext(NodeRuntimeContext);
  const nodes = useComposeWorkflowStore((state) => state.nodes);
  const edges = useComposeWorkflowStore((state) => state.edges);
  return resolveNodeInputs(id, settings, nodes, edges, results, savedImages);
}
