import type { Edge, Node } from "@xyflow/react";
import { colors, connectionType } from "./graph";
import type { FlowFile } from "./flow-file";

export function newLayerWorkflow(): FlowFile {
  function operation(id: string, label: string, x: number, y: number, path: string, inputs = {}): Node {
    return { id, type: "imageOperationNode", position: { x, y }, data: { label, operation: path, inputs } };
  }
  const nodes: Node[] = [
    { id: "source", type: "inputNode", position: { x: 0, y: 0 }, data: { label: "Source image", primitive: "image", value: "" } },
    operation("split", "Split Image into Layers", 420, 0, "fal:split", { num_layers: 4 }),
    operation("pick", "Pick Image / Layer", 840, 0, "local:pick"),
    { id: "headline", type: "inputNode", position: { x: 840, y: 470 }, data: { label: "Shared headline", primitive: "text", value: "MADE FOR THE CITY" } },
    operation("studio", "Generate Image · Studio", 420, 470, "/v2/image/generate/ideogram-4-6",
      { prompt: "Minimal empty studio backdrop, dark slate plinth and soft cool side lighting, no products or lettering", size: "2048x2048" }),
    operation("market", "Generate Image · Night Market", 420, 930, "/v2/image/generate/ideogram-4-6",
      { prompt: "Empty counter at a night market, blurred warm neon lighting, no products or lettering", size: "2048x2048" }),
    operation("compose-a", "Compose · Studio", 1260, 0, "local:compose"),
    operation("compose-b", "Compose · Night Market", 1260, 520, "local:compose"),
  ];
  const edges: Edge[] = [];
  function connect(source: string, target: string, targetHandle: string, sourceHandle = "output") {
    const edge = { id: `${source}-${target}-${targetHandle}`, source, target, sourceHandle, targetHandle };
    const type = connectionType(nodes, edges, edge);
    if (!type) throw new Error("Invalid connection in the layer workflow.");
    edges.push({ ...edge, style: { stroke: colors[type], strokeWidth: 3, strokeDasharray: "6 6" } });
  }
  connect("source", "split", "image");
  connect("split", "pick", "images");
  connect("pick", "compose-a", "foreground");
  connect("pick", "compose-b", "foreground");
  connect("studio", "compose-a", "background");
  connect("market", "compose-b", "background");
  connect("headline", "compose-a", "headline");
  connect("headline", "compose-b", "headline");
  return { title: "Layered campaign", nodes, edges };
}
