import { ElapsedTime } from "./composer/ElapsedTime";
import {
  addEdge, applyNodeChanges, applyEdgeChanges, Background, BackgroundVariant, Controls,
  MiniMap, Panel, ReactFlow, ReactFlowProvider, SelectionMode, useReactFlow,
  type Connection, type Edge, type Node, type OnEdgesChange, type OnNodesChange,
} from "@xyflow/react";
import { Suspense, useEffect, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { CloudUpload } from "iconoir-react";
import { TerminalComposer } from "./components/icons/terminal-composer";
import { TerminalHistory } from "./components/icons/terminal-history";
import { TerminalQueue } from "./components/icons/terminal-queue";
import { KeyIcon } from "./components/icons/key";
import NodePicker from "./composer/NodePicker";
import { CommentNode, imageResultActions, NodeRuntimeContext, PrimitiveNode, UtilityNode } from "./composer/Nodes";
import { ImageOperationNode } from "./composer/ImageOperationNode";
import { fieldPort, imageMaskBehavior, imageOperation } from "./composer/image-operations";
import { newLayerWorkflow } from "./composer/image-flow";
import PromptNode from "./composer/PromptNode";
import {
  clearRecovery, exportFlow, LibraryChanged, libraryVersion, makeFlowLink, parseFlow, readFlowLink,
  readLibrary, readRecovery, rememberRecovery, writeLibrary, type FlowFile, type Library,
} from "./composer/flow-file";
import { catalog, colors, connectionType, createNode, enabledCircuit, frozenImageOutputs, imageSlot, isNodeEnabled, queuedCircuit, scopeFlow, withImageResults, type PortType } from "./composer/graph";
import { resolveNodeInputs } from "./composer/use-node-inputs";
import { readIdeogramApiKey } from "./composer/api-key";
import { ApiKeyDialog } from "./composer/ApiKeyDialog";
import { ProjectCredits } from "./composer/ProjectCredits";
import { AssetLibraryDialog } from "./composer/LibraryButton";
import { ComposerDialog, ComposerPanel, HistoryPanel } from "./composer/RunPanels";
import { totalPrice, useWorkflowPrices } from "./composer/PriceQuote";
import { useRunQueue, type NodeProgress } from "./composer/use-run-queue";
import { useComposeWorkflowStore as useGraph } from "./store/use-compose-workflow-store";
import { uploadImageAsset } from "./composer/image-assets";
import { standardImageAccept } from "./composer/media-formats";

const nodeTypes = {
  inputNode: PrimitiveNode,
  ideogramPromptNode: PromptNode,
  outputNode: UtilityNode,
  workflowNode: UtilityNode,
  imageOperationNode: ImageOperationNode,
  combineImagesNode: UtilityNode,
  combineTextNode: UtilityNode,
  replaceAudioNode: UtilityNode,
  comment: CommentNode,
};

const edgeOptions = {
  animated: true,
  selectable: true,
  interactionWidth: 20,
  style: { strokeWidth: 3, strokeDasharray: "6 6", stroke: "rgba(255, 255, 255, 0.5)" },
};

const initialNodes: Node[] = [
  {
    id: "subject-source",
    type: "inputNode",
    position: { x: 60, y: 120 },
    data: {
      label: "Campaign subject",
      value: "A sculptural citrus soda bottle on a sunlit stone plinth",
      description: "One reusable content input for every variant.",
      accent: "#ff6b6b",
    },
  },
  {
    id: "style-source",
    type: "inputNode",
    position: { x: 60, y: 405 },
    data: {
      label: "Brand style",
      value: "premium editorial product photography, warm Mediterranean palette",
      description: "Swap style without rewriting the subject prompt.",
      accent: "#a98bff",
    },
  },
  {
    id: "ideogram-prompt",
    type: "ideogramPromptNode",
    position: { x: 510, y: 110 },
    data: {
      label: "Ideogram Prompt",
      prompt: "",
      style: "",
      typography: "",
      negativePrompt: "watermark, blurry label, distorted bottle",
      aspectRatio: "4x3",
      renderingSpeed: "DEFAULT",
      magicPrompt: "AUTO",
    },
  },
  {
    id: "generation-request",
    type: "outputNode",
    position: { x: 1030, y: 205 },
    data: { label: "Result" },
  },
];

const initialEdges: Edge[] = [
  {
    id: "subject-to-prompt",
    source: "subject-source",
    sourceHandle: "output",
    target: "ideogram-prompt",
    targetHandle: "prompt",
  },
  {
    id: "style-to-prompt",
    source: "style-source",
    sourceHandle: "output",
    target: "ideogram-prompt",
    targetHandle: "style",
  },
  {
    id: "prompt-to-request",
    source: "ideogram-prompt",
    sourceHandle: "request",
    target: "generation-request",
    targetHandle: "input",
  },
].map((edge) => ({
  ...edge,
  style: { ...edgeOptions.style, stroke: edge.target === "generation-request" ? "#ffff55" : "#ff5555" },
}));



type Menu = { x: number; y: number; node?: Node; edge?: Edge };
type Subgraph = Pick<FlowFile, "nodes" | "edges">;
type Position = Node["position"];
const clipboardPrefix = "ideogram-playground:nodes:v1\n";
const starter = { title: "Campaign prompt system", nodes: initialNodes, edges: initialEdges };

function Composer() {
  const graph = useGraph();
  const api = useReactFlow();
  const [maskEditorToOpen, setMaskEditorToOpen] = useState<string>();
  const [editorToOpen, setEditorToOpen] = useState<string>();
  const canvas = useRef<HTMLElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const batchInput = useRef<HTMLInputElement>(null);
  const initialized = useRef(false);
  const clipboard = useRef<Subgraph | null>(null);
  const reconnecting = useRef<string | undefined>(undefined);
  const dragOrigin = useRef<Position | null>(null);
  const fileDragDepth = useRef(0);
  const [picker, setPicker] = useState<Position | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [panel, setPanel] = useState<"flows" | "history" | "queue" | null>(null);
  const [library, setLibrary] = useState<Library>({ activeId: "starter", flows: { starter } });
  const libraryRef = useRef(library);
  const savedVersion = useRef<string | null>(null);
  const autosaveAllowed = useRef(true);
  const [flowSearch, setFlowSearch] = useState("");
  const [sharedFlow, setSharedFlow] = useState<FlowFile>();
  const [recovery, setRecovery] = useState<FlowFile>();
  const [commands, setCommands] = useState(false);
  const [apiKeyDialog, setApiKeyDialog] = useState(false);
  const [showImages, setShowImages] = useState(false);
  const [closedTabs, setClosedTabs] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const [runNotice, setRunNotice] = useState<{ message: string; tone: "info" | "success" | "error" }>();
  const [submission, setSubmission] = useState<{ flowId: string; nodeIds: string[] }>();
  const submitting = useRef(false);
  const [canvasDropActive, setCanvasDropActive] = useState(false);
  const [canvasUploading, setCanvasUploading] = useState(false);
  const activeFlow = useRef(library.activeId);
  const queue = useRunQueue((id, message, tone) => {
    if (activeFlow.current === id) setStatus(message);
    setRunNotice({ message, tone });
  });
  useEffect(() => {
    if (!runNotice || runNotice.tone === "error") return;
    const timer = setTimeout(() => setRunNotice(undefined), 5000);
    return () => clearTimeout(timer);
  }, [runNotice]);
  const nodeProgress: Record<string, NodeProgress> = {};
  for (const job of queue.waiting) {
    if (job.flowId === library.activeId) Object.assign(nodeProgress, job.nodeProgress);
  }
  if (queue.current?.flowId === library.activeId) Object.assign(nodeProgress, queue.current.nodeProgress);
  if (submission?.flowId === library.activeId) {
    for (const id of submission.nodeIds) nodeProgress[id] ??= "submitting";
  }
  const flowResults = queue.results[library.activeId] ?? {};
  const savedImages = queue.savedImages?.[library.activeId] ?? {};
  const circuit = enabledCircuit(graph, savedImages);
  const offSources = new Set(graph.nodes.filter((node) => !isNodeEnabled(node) && !frozenImageOutputs(node, savedImages)).map((node) => node.id));
  const canvasEdges = graph.edges.map((edge) => !offSources.has(edge.source) ? edge :
    { ...edge, animated: false, className: [edge.className, "is-inactive-wire"].filter(Boolean).join(" ") });
  const prices = useWorkflowPrices(circuit.nodes, circuit.edges, flowResults, Boolean(queue.current || queue.waiting.length), savedImages);
  const runPrice = totalPrice(Object.values(prices));
  const runAmount = runPrice.amount
    ? `${runPrice.approximate ? "~" : ""}${runPrice.amount.replace("–", " to ")}${runPrice.partial ? "+" : ""}`
    : undefined;
  const title = graph.meta.title ?? "Campaign prompt system";

  function load(flow: FlowFile) {
    graph.loadFromJson({
      nodes: flow.nodes, edges: flow.edges, meta: { title: flow.title },
      viewport: flow.viewport ?? { x: 0, y: 0, zoom: 1 },
    });
    const id = activeFlow.current;
    requestAnimationFrame(() => {
      if (activeFlow.current !== id) return;
      if (flow.viewport) void api.setViewport(flow.viewport);
      else void api.fitView({ padding: 0.18, maxZoom: 1 });
    });
  }

  function rememberLibrary(next: Library) {
    libraryRef.current = next;
    activeFlow.current = next.activeId;
    setLibrary(next);
  }

  function commitLibrary(next: Library) {
    savedVersion.current = writeLibrary(next, savedVersion.current);
    autosaveAllowed.current = true;
    rememberLibrary(next);
  }

  useEffect(() => {
    function updateSharedLink() {
      try {
        setSharedFlow(readFlowLink(window.location.hash));
      } catch {
        setSharedFlow(undefined);
        setStatus("This link could not be opened.");
      }
    }
    updateSharedLink();
    window.addEventListener("hashchange", updateSharedLink);
    return () => window.removeEventListener("hashchange", updateSharedLink);
  }, []);

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    try {
      savedVersion.current = libraryVersion();
      const saved = readLibrary();
      if (saved) {
        rememberLibrary(saved);
        load(saved.flows[saved.activeId]);
      } else {
        load(starter);
      }
    } catch {
      autosaveAllowed.current = false;
      setStatus("Saved flow could not be opened.");
      load(starter);
    }
    try { setRecovery(readRecovery()); }
    catch { setStatus("A recovery draft could not be opened."); }
  }, []);

  useEffect(() => {
    let pending = false;
    let saveFailed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function flush(liveViewport?: FlowFile["viewport"]) {
      clearTimeout(timer);
      if (!pending || !autosaveAllowed.current) return;
      const current = libraryRef.current;
      const { nodes, edges, meta, viewport } = useGraph.getState();
      const flow = {
        title: meta.title ?? current.flows[current.activeId].title,
        nodes, edges, viewport: liveViewport ?? viewport,
      };
      const next = { ...current, flows: { ...current.flows, [current.activeId]: flow } };
      try {
        savedVersion.current = writeLibrary(next, savedVersion.current);
        libraryRef.current = next;
        pending = false;
      } catch (failure) {
        if (failure instanceof LibraryChanged) preserveDraft(flow);
        else if (!saveFailed) setStatus("Could not autosave this canvas. Export JSON to keep a copy.");
        saveFailed = true;
        return;
      }
      saveFailed = false;
    }

    const unsubscribe = useGraph.subscribe((state, previous) => {
      const nodesChanged = state.nodes !== previous.nodes && (state.nodes.length !== previous.nodes.length ||
        state.nodes.some((node, index) => {
          const before = previous.nodes[index];
          return node.id !== before.id || node.data !== before.data || node.position.x !== before.position.x ||
            node.position.y !== before.position.y || node.draggable !== before.draggable ||
            node.width !== before.width || node.height !== before.height;
        }));
      const edgesChanged = state.edges !== previous.edges && (state.edges.length !== previous.edges.length ||
        state.edges.some((edge, index) => {
          const before = previous.edges[index];
          return edge.id !== before.id || edge.source !== before.source || edge.target !== before.target ||
            edge.sourceHandle !== before.sourceHandle || edge.targetHandle !== before.targetHandle || edge.style !== before.style;
        }));
      const viewChanged = state.viewport.x !== previous.viewport.x || state.viewport.y !== previous.viewport.y ||
        state.viewport.zoom !== previous.viewport.zoom;
      if (!nodesChanged && !edgesChanged && state.meta === previous.meta && !viewChanged) return;
      pending = true;
      clearTimeout(timer);
      timer = setTimeout(() => flush(), 180);
    });
    function flushOnExit() {
      const viewport = api.getViewport();
      const current = libraryRef.current;
      const saved = current.flows[current.activeId].viewport;
      if (!saved || viewport.x !== saved.x || viewport.y !== saved.y || viewport.zoom !== saved.zoom) pending = true;
      // Wheel and drag handlers may not have emitted onMoveEnd before reload.
      flush(viewport);
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") flushOnExit();
    }

    window.addEventListener("pagehide", flushOnExit);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", flushOnExit);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      flush();
    };
  }, []);

  const center = () => {
    const rect = canvas.current?.getBoundingClientRect();
    return api.screenToFlowPosition(rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : { x: 0, y: 0 });
  };

  function isImageDrop(event: DragEvent<HTMLElement>) {
    return event.dataTransfer.types.includes("Files");
  }

  async function addDroppedImages(files: File[], client: { x: number; y: number }) {
    const images = files.filter((file) => standardImageAccept.split(",").includes(file.type));
    if (!images.length) {
      setStatus("Drop a PNG, JPEG, or WebP image on the canvas.");
      return;
    }
    const flowId = activeFlow.current;
    setCanvasUploading(true);
    setStatus(`Uploading ${images.length} image${images.length === 1 ? "" : "s"}…`);
    try {
      const entry = catalog.find((item) => item.type === "inputNode" && item.data.primitive === "image" && item.data.mask !== true);
      if (!entry) throw new Error("The image input node is unavailable.");
      const origin = api.screenToFlowPosition(client);
      const added: Node[] = [];
      for (const [index, file] of images.entries()) {
        const value = await uploadImageAsset(file);
        const node = createNode(entry, { x: origin.x + (index % 3) * 380, y: origin.y + Math.floor(index / 3) * 220 });
        added.push({ ...node, data: { ...node.data, label: file.name.slice(0, 64) || "Dropped image", fileName: file.name, value } });
      }
      if (activeFlow.current !== flowId) return;
      graph.setNodesWithHistory((nodes) => [...nodes.map((node) => ({ ...node, selected: false })), ...added.map((node) => ({ ...node, selected: true }))]);
      setStatus(`${added.length} image${added.length === 1 ? "" : "s"} added to the canvas.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not add the dropped image.");
    } finally {
      setCanvasUploading(false);
    }
  }

  const onNodesChange: OnNodesChange = (changes) => {
    const removed = new Set(changes.flatMap((change) => change.type === "remove" ? [change.id] : []));
    if (removed.size) {
      graph.setNodesAndEdgesWithHistory(
        (nodes) => applyNodeChanges(changes, nodes),
        (edges) => edges.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)),
      );
    } else graph.setNodesSilent((nodes) => applyNodeChanges(changes, nodes));
  };
  const onEdgesChange: OnEdgesChange = (changes) => graph.setEdges((edges) => applyEdgeChanges(changes, edges));
  function connect(connection: Connection, replacedId?: string) {
    const modality = connectionType(graph.nodes, graph.edges.filter((edge) => edge.id !== replacedId), connection);
    if (!modality) return;
    graph.setEdgesWithHistory((edges) => {
      const next = addEdge(
        { ...connection, style: { ...edgeOptions.style, stroke: colors[modality] } },
        edges.filter((edge) => edge.id !== replacedId && (edge.target !== connection.target || edge.targetHandle !== connection.targetHandle)),
      );
      if (next.some((edge) => !connectionType(graph.nodes, next, edge))) {
        setRunNotice({ message: "This connection would change the type of a downstream input.", tone: "error" });
        return edges;
      }
      return next;
    });
  }

  function update(id: string, data: Record<string, unknown>, persist = false) {
    if (library.activeId !== activeFlow.current) return;
    const patch = (nodes: Node[]) => nodes.map((node) => node.id === id ? { ...node, data: { ...node.data, ...data } } : node);
    if (typeof data.operation === "string") {
      const current = useGraph.getState();
      const next = patch(current.nodes);
      const edges = current.edges.filter((edge) =>
        (edge.source !== id && edge.target !== id) || connectionType(next, current.edges, edge));
      current.setNodesAndEdgesWithHistory(() => next, () => edges);
      const removed = current.edges.length - edges.length;
      if (removed) setStatus(`Model changed. Removed ${removed} incompatible connection(s).`);
    } else if (persist) {
      const current = useGraph.getState();
      const active = libraryRef.current;
      const nodes = patch(current.nodes);
      commitLibrary({ ...active, flows: { ...active.flows, [active.activeId]: {
        title: current.meta.title ?? title, nodes, edges: current.edges, viewport: api.getViewport(),
      } } });
      current.setNodes(() => nodes);
    } else graph.setNodes(patch);
  }

  const snapshot = (): FlowFile => ({ title, nodes: graph.nodes, edges: graph.edges, viewport: api.getViewport() });

  function preserveDraft(flow: FlowFile) {
    try {
      rememberRecovery(flow);
      setStatus("Changed in another tab. Reload to recover this draft as a copy.");
    } catch { setStatus("Changed in another tab. Export this draft before reloading."); }
  }

  function saveError(error: unknown, fallback: string) {
    if (error instanceof LibraryChanged) preserveDraft(snapshot());
    else setStatus(fallback);
  }

  function save() {
    try {
      const next = { ...library, flows: { ...library.flows, [library.activeId]: snapshot() } };
      commitLibrary(next);
      setStatus("Flow saved locally");
    } catch (error) {
      saveError(error, "Could not save locally. Export the flow to keep a copy.");
    }
  }

  function openFlow(id: string, imported?: FlowFile): boolean {
    if (id === library.activeId) return true;
    const flows = { ...library.flows, [library.activeId]: snapshot(), ...(imported && { [id]: imported }) };
    const next = { activeId: id, flows };
    try {
      commitLibrary(next);
      setClosedTabs((tabs) => tabs.filter((tab) => tab !== id));
      load(flows[id]);
      setStatus(imported ? "Flow created" : "Flow opened");
      return true;
    } catch (error) {
      saveError(error, "Could not save the flow library.");
      return false;
    }
  }

  async function copyFlowLink() {
    try {
      await navigator.clipboard.writeText(makeFlowLink(snapshot()));
      setStatus("Flow link copied");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not copy the link.");
    }
  }

  function dismissSharedFlow() {
    setSharedFlow(undefined);
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }

  function newFlow() {
    const name = window.prompt("Flow name", "New flow")?.trim();
    if (name) openFlow(crypto.randomUUID(), { title: name, nodes: [], edges: [] });
  }

  function renameFlow(id: string) {
    const flow = id === library.activeId ? snapshot() : library.flows[id];
    const name = window.prompt("Flow name", flow.title)?.trim();
    if (!name || name === flow.title) return;
    const next = { ...library, flows: { ...library.flows, [id]: { ...flow, title: name } } };
    try {
      commitLibrary(next);
      if (id === library.activeId) graph.setMeta({ ...graph.meta, title: name });
      setStatus("Flow renamed");
    } catch (error) { saveError(error, "Could not save the flow name."); }
  }

  function deleteFlow(id: string) {
    if (!window.confirm(`Delete “${library.flows[id].title}” from this browser?`)) return;
    const flows = { ...library.flows };
    delete flows[id];
    let activeId = library.activeId;
    if (id === activeId) {
      activeId = Object.keys(flows)[0] ?? crypto.randomUUID();
      flows[activeId] ??= { title: "New flow", nodes: [], edges: [] };
    } else flows[activeId] = snapshot();
    const next = { activeId, flows };
    try {
      commitLibrary(next);
      if (id === library.activeId) load(flows[activeId]);
      setStatus("Flow deleted");
    } catch (error) { saveError(error, "Could not save the flow library."); }
  }

  function closeTab(id: string) {
    if (id === library.activeId) {
      const next = Object.keys(library.flows).find((key) => key !== id && !closedTabs.includes(key));
      if (!next || !openFlow(next)) return;
    }
    setClosedTabs((tabs) => [...tabs, id]);
  }

  function run(target?: string, downstream = false) {
    if (submitting.current) return;
    if (graph.nodes.length === 0) {
      setStatus("Add a node before running the flow.");
      setRunNotice({ message: "Add a node before running the flow.", tone: "error" });
      return;
    }
    const flow = snapshot();
    const enabled = queuedCircuit(flow);
    const scoped = target ? scopeFlow(enabled, target, downstream) : enabled;
    const start = target ? scoped.nodes.find((node) => node.id === target) : undefined;
    const canStart = !target || (start && (isNodeEnabled(start) ||
      (downstream && (frozenImageOutputs(start, savedImages) || nodeProgress[start.id]))));
    if (!canStart || !scoped.nodes.some((node) => node.type !== "comment" && isNodeEnabled(node))) {
      const message = "Turn on a node to run it.";
      setStatus(message);
      setRunNotice({ message, tone: "info" });
      return;
    }
    const invalid = scoped.nodes.find((node) => prices[node.id]?.kind === "invalid");
    const invalidPrice = invalid && prices[invalid.id];
    const waitingForImage = scoped.nodes.some((node) => !isNodeEnabled(node) && nodeProgress[node.id]);
    if (target && invalidPrice?.kind === "invalid" && !waitingForImage) {
      setStatus(`${String(invalid?.data.label ?? "Node")}: ${invalidPrice.detail}`);
      setRunNotice({ message: invalidPrice.detail, tone: "error" });
      return;
    }
    if (target) {
      const price = totalPrice(scoped.nodes.map((node) => prices[node.id]).filter(Boolean));
      if (!window.confirm(`Run ${downstream ? "this branch" : "this node and its dependencies"}? ${price.text}. ${price.title}`)) return;
    }
    const prepared = withImageResults(flow, scoped, enabled);
    const { work } = prepared;
    try {
      commitLibrary({ ...library, flows: { ...library.flows, [library.activeId]: prepared.flow } });
    } catch (error) {
      saveError(error, "Could not save the flow for recovery.");
      setRunNotice({ message: "Could not save the flow for recovery.", tone: "error" });
      return;
    }
    if (prepared.added) graph.setNodesAndEdgesWithHistory(() => prepared.flow.nodes, () => prepared.flow.edges);
    const usesIdeogram = work.nodes.filter(isNodeEnabled).some((node) => node.type === "imageOperationNode"
      ? imageOperation(node.data.operation)?.provider === "ideogram" : node.type === "workflowNode" &&
        (node.data.workflow as { provider?: string } | undefined)?.provider === "ideogram");
    const ideogramApiKey = usesIdeogram ? readIdeogramApiKey() : "";
    submitting.current = true;
    setSubmission({ flowId: library.activeId, nodeIds: work.nodes.filter((node) => node.type !== "comment" && isNodeEnabled(node)).map((node) => node.id) });
    setRunNotice({ message: "Submitting workflow…", tone: "info" });
    void queue.enqueue(library.activeId, work, ideogramApiKey ? { ideogramApiKey } : undefined).finally(() => {
      submitting.current = false;
      setSubmission(undefined);
    });
  }

  function selectNodes(preferred?: Node) {
    const selected = graph.nodes.filter((node) => node.selected);
    return preferred && !preferred.selected ? [preferred] : selected;
  }

  function copy(nodes: Node[], transfer?: DataTransfer | null) {
    if (!nodes.length) return;
    const ids = new Set(nodes.map((node) => node.id));
    const edges = graph.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
    const internalInputs = new Map<string, Set<string>>();
    for (const edge of edges) {
      const handles = internalInputs.get(edge.target) ?? new Set<string>();
      if (edge.targetHandle) handles.add(imageSlot(edge.targetHandle));
      internalInputs.set(edge.target, handles);
    }
    clipboard.current = { edges, nodes: nodes.map((node) => {
      const { connected } = resolveNodeInputs(node.id, undefined, graph.nodes, graph.edges, flowResults, savedImages);
      const external = Object.fromEntries(Object.entries(connected).filter(([id]) => !internalInputs.get(node.id)?.has(id)));
      let data = node.data;
      if (node.type === "imageOperationNode" || node.type === "workflowNode") {
        const inputs = data.inputs && typeof data.inputs === "object" ? data.inputs : {};
        data = { ...data, inputs: { ...inputs, ...external }, pinResult: false };
      } else if (node.type === "ideogramPromptNode") {
        const { negative_prompt, ...text } = external;
        data = { ...data, ...text, ...(negative_prompt !== undefined && { negativePrompt: negative_prompt }) };
      } else if (node.type === "outputNode" && external.input !== undefined) {
        data = { ...data, savedOutput: external.input };
      }
      return { ...node, data };
    }) };
    const text = clipboardPrefix + JSON.stringify({ title: "Copied nodes", ...clipboard.current });
    if (transfer) transfer.setData("text/plain", text);
    else void navigator.clipboard?.writeText(text).catch(() => undefined);
    setStatus(`Copied ${nodes.length} node(s)`);
  }

  function remove(nodes: Node[], edge?: Edge) {
    const ids = new Set(nodes.map((node) => node.id));
    graph.setNodesAndEdgesWithHistory(
      (current) => current.filter((node) => !ids.has(node.id)),
      (current) => current.filter((item) => item.id !== edge?.id && !ids.has(item.source) && !ids.has(item.target)),
    );
  }

  function paste(at: Position, copied = clipboard.current) {
    if (!copied?.nodes.length) return;
    const ids = new Map(copied.nodes.map((node) => [node.id, crypto.randomUUID()]));
    const x = Math.min(...copied.nodes.map((node) => node.position.x));
    const y = Math.min(...copied.nodes.map((node) => node.position.y));
    graph.setNodesAndEdgesWithHistory(
      (nodes) => [...nodes.map((node) => ({ ...node, selected: false })), ...copied.nodes.map((node) => ({
        ...node, id: ids.get(node.id)!, position: { x: at.x + node.position.x - x, y: at.y + node.position.y - y }, selected: true,
      }))],
      (edges) => [...edges, ...copied.edges.map((edge) => ({
        ...edge, id: crypto.randomUUID(), source: ids.get(edge.source)!, target: ids.get(edge.target)!, selected: false,
      }))],
    );
  }

  function clipboardGraph(text: string) {
    if (!text.startsWith(clipboardPrefix) || text.length > 5_500_000) return null;
    try { return parseFlow(text.slice(clipboardPrefix.length)); }
    catch { return null; }
  }

  async function pasteFromMenu(at: Position) {
    const id = library.activeId;
    let copied: Subgraph | null = null;
    try { copied = clipboardGraph(await navigator.clipboard.readText()); }
    catch { /* Fall back to the current tab's clipboard. */ }
    if (id !== activeFlow.current) return;
    const source = copied ?? clipboard.current;
    if (source) paste(at, source);
    else setStatus("No copied composer nodes.");
  }

  function context(event: MouseEvent | globalThis.MouseEvent, item?: Node | Edge) {
    event.preventDefault();
    setMenu({
      x: Math.max(0, Math.min(event.clientX, window.innerWidth - 180)),
      y: Math.max(0, Math.min(event.clientY, window.innerHeight - 270)),
      ...(item && ("source" in item ? { edge: item } : { node: item })),
    });
  }

  function choose(entry: (typeof catalog)[number]) {
    const node = createNode(entry, picker ?? center());
    graph.setNodesWithHistory((nodes) => [...nodes, node]);
    setPicker(null);
  }

  function assetInput(type: PortType, assets: { path: string; name: string }[], position: Position): Node {
    if (assets.length === 1) {
      if (type === "images") type = "image";
      if (type === "masks") type = "mask";
      if (type === "files") type = "file";
    }
    const list = type === "images" || type === "masks" || type === "files";
    const label = assets.length === 1 ? assets[0].name : `${assets.length} ${type}`;
    return createNode({ type: "inputNode", label, group: "Inputs & Workflow", data: {
      primitive: "image", mask: type === "mask", assetPort: type,
      value: list ? assets.map(({ path }) => path) : assets[0].path, fileName: assets[0].name,
    } }, position);
  }

  function attachAssets(id: string, fieldId: string, assets: { path: string; name: string }[], prompt?: string) {
    if (!assets.length || library.activeId !== activeFlow.current) return;
    const current = useGraph.getState();
    const target = current.nodes.find((node) => node.id === id);
    const operation = imageOperation(target?.data.operation);
    const field = operation?.fields.find(({ id }) => id === fieldId);
    if (!target || !operation || !field || (field.kind !== "file" && field.kind !== "files")) {
      throw new Error("This input changed during upload.");
    }
    if (assets.length > (field.kind === "file" ? 1 : field.maxItems ?? 20)) throw new Error("Too many files for this input.");
    if (current.edges.some((edge) => edge.target === id && imageSlot(edge.targetHandle ?? "") === fieldId)) {
      throw new Error("Remove the existing wire before attaching another input.");
    }
    const type = fieldPort(field).type;
    const input = assetInput(type, assets, { x: target.position.x - 415, y: target.position.y +
      170 * current.edges.filter((edge) => edge.target === id).length });
    const edge = { id: crypto.randomUUID(), source: input.id, sourceHandle: "output", target: id,
      targetHandle: fieldId, style: { ...edgeOptions.style, stroke: colors[type] } };
    if (!connectionType([...current.nodes, input], current.edges, edge)) throw new Error("This asset cannot connect to the input.");
    const inputs = { ...(target.data.inputs as Record<string, unknown> | undefined) };
    if (prompt !== undefined) inputs.prompt = prompt;
    delete inputs[fieldId];
    const behavior = imageMaskBehavior(operation);
    const previousSource = (target.data.inputs as Record<string, unknown> | undefined)?.[fieldId];
    if (behavior?.sourceField === fieldId && (Array.isArray(previousSource) ? previousSource[0] : previousSource) !== assets[0].path) {
      delete inputs[behavior.field];
      if (typeof inputs.context_window === "string" && inputs.context_window.includes(",")) delete inputs.context_window;
    }
    current.setNodesAndEdgesWithHistory(
      (nodes) => [...nodes.map((node) => node.id === id ? { ...node, data: { ...node.data, inputs } } : node), input],
      (edges) => [...edges, edge],
    );
    setStatus(`Connected ${input.data.label}`);
  }

  function addPreparedOperation(path: string, inputs: Record<string, unknown>, id?: string, asset?: { field: string; path: string }) {
    const operation = imageOperation(path);
    if (!operation) return;
    const current = useGraph.getState();
    const source = current.nodes.find((node) => node.id === id);
    const position = source
      ? { x: source.position.x + (source.measured?.width ?? 320) + 72, y: source.position.y }
      : center();
    const node = createNode({
      type: "imageOperationNode", label: operation.family, group: "Image Operations",
      data: { operation: path, inputs },
    }, position);
    if (asset) {
      const connection = { source: source?.id ?? "", sourceHandle: "output", target: node.id, targetHandle: asset.field };
      const existing = source?.type === "inputNode" && source.data.value === asset.path && isNodeEnabled(source)
        && connectionType([...current.nodes, node], current.edges, connection) ? source : undefined;
      const input = existing ?? assetInput("image", [{ path: asset.path, name: "Image Input" }],
        { x: position.x - 410, y: position.y + (source ? 220 : 0) });
      const wire = { ...connection, source: input.id };
      const type = connectionType([...current.nodes, input, node], current.edges, wire);
      if (!type) return;
      const edge = { ...wire, id: crypto.randomUUID(), style: { ...edgeOptions.style, stroke: colors[type] } };
      current.setNodesAndEdgesWithHistory(
        (nodes) => [...nodes.map((item) => ({ ...item, selected: false })), ...(existing ? [] : [input]), { ...node, selected: true }],
        (edges) => [...edges, edge],
      );
    } else current.setNodesWithHistory((nodes) => [...nodes.map((item) => ({ ...item, selected: false })), { ...node, selected: true }]);
    void api.setCenter(position.x + 160, position.y + 190, { zoom: api.getZoom(), duration: 220 });
    setStatus(`Added ${operation.family} with the selected settings`);
    return node.id;
  }

  function addImageAction(id: string | undefined, action: keyof typeof imageResultActions, asset: string) {
    const [path, field] = imageResultActions[action];
    const target = addPreparedOperation(path, {}, id, { field, path: asset });
    if (!target) return;
    if (action === "Edit area" || action === "Edit image") setMaskEditorToOpen(target);
    if (path === "local:compose") setEditorToOpen(target);
  }

  const recreateImage = ({ operation, inputs }: import("./composer/graph").ReplaySettings, id?: string) =>
    addPreparedOperation(operation, inputs, id);

  useEffect(() => {
    function isEditing(target: EventTarget | null) {
      return target instanceof HTMLElement && target.closest("dialog,input,textarea,select,[contenteditable=true]");
    }
    function pasteEvent(event: ClipboardEvent) {
      if (picker || commands || isEditing(event.target)) return;
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const copied = clipboardGraph(text) ?? (!text ? clipboard.current : null);
      if (!copied) return;
      event.preventDefault();
      paste(center(), copied);
    }
    function copyEvent(event: ClipboardEvent) {
      if (picker || commands || isEditing(event.target)) return;
      const selected = selectNodes();
      if (!selected.length) return;
      event.preventDefault();
      copy(selected, event.clipboardData);
    }
    function shortcuts(event: KeyboardEvent) {
      if (event.key === "Escape") setMenu(null);
      if (picker || commands || isEditing(event.target)) return;
      if (!event.metaKey && !event.ctrlKey) return;
      switch (event.key.toLowerCase()) {
        case "a": event.preventDefault(); setPicker(center()); break;
        case "s": event.preventDefault(); save(); break;
        case "enter": event.preventDefault(); run(); break;
        case "k": event.preventDefault(); setCommands(true); break;
        case "t": event.preventDefault(); newFlow(); break;
        case "z": event.preventDefault(); if (event.shiftKey) graph.redo(); else graph.undo(); break;
        case "x": if (selectNodes().length) { event.preventDefault(); copy(selectNodes()); remove(selectNodes()); } break;
      }
    }
    window.addEventListener("keydown", shortcuts);
    window.addEventListener("paste", pasteEvent);
    window.addEventListener("copy", copyEvent);
    return () => {
      window.removeEventListener("keydown", shortcuts);
      window.removeEventListener("paste", pasteEvent);
      window.removeEventListener("copy", copyEvent);
    };
  });

  const menuNode = menu?.node;
  const activeRun = queue.current?.flowId === library.activeId ? queue.current : undefined;
  const isRunningFlow = Boolean(activeRun || submission?.flowId === library.activeId);
  return (
    <main className={`app-shell${isRunningFlow ? " is-running-flow" : ""}`} onClick={() => setMenu(null)}>
      <aside className="icon-rail" aria-label="Composer tools">
        <img src="/ideogram-mark.svg" width="28" height="28" alt="Ideogram Playground" />
        <button type="button" title="History" aria-label="History" aria-expanded={panel === "history"} onClick={() => setPanel(panel === "history" ? null : "history")}><TerminalHistory /><span>History</span></button>
        <button type="button" title="Queue" aria-label="Queue" aria-expanded={panel === "queue"} onClick={() => setPanel(panel === "queue" ? null : "queue")}><TerminalQueue /><span>Queue</span></button>
        <button type="button" title="Flows" aria-label="Flows" aria-expanded={panel === "flows"} onClick={() => setPanel(panel === "flows" ? null : "flows")}><TerminalComposer /><span>Flows</span></button>
        <button type="button" title="Image library" aria-label="Image library" aria-haspopup="dialog" onClick={() => setShowImages(true)}>▧<span>Images</span></button>
        <button type="button" title="Keyboard shortcuts" aria-label="Keyboard shortcuts" onClick={() => setCommands(true)}>⌘<span>Shortcuts</span></button>
        <button type="button" title="Ideogram API key" aria-label="Ideogram API key" aria-haspopup="dialog" onClick={() => setApiKeyDialog(true)}><KeyIcon /><span>API key</span></button>
        <ProjectCredits />
      </aside>
      <header className="tab-bar">
        {Object.entries(library.flows).filter(([id]) => !closedTabs.includes(id) || id === library.activeId).map(([id, flow]) => (
          <div className={`flow-tab ${id === library.activeId ? "active-tab" : ""}`} key={id}>
            <button type="button" onClick={() => openFlow(id)}>{id === library.activeId ? title : flow.title}</button>
            <button type="button" aria-label={`Close ${flow.title} tab`} onClick={() => closeTab(id)}
              disabled={id === library.activeId && !Object.keys(library.flows).some((key) => key !== id && !closedTabs.includes(key))}>×</button>
          </div>
        ))}
        <button type="button" aria-label="New flow" onClick={newFlow}>+</button>
      </header>
      <section ref={canvas} className={`flow-viewport${canvasDropActive ? " is-file-target" : ""}`} aria-label="Composer canvas"
        onDragEnter={(event) => {
          if (!isImageDrop(event)) return;
          event.preventDefault();
          fileDragDepth.current += 1;
          setCanvasDropActive(true);
        }} onDragOver={(event) => {
          if (!isImageDrop(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }} onDragLeave={(event) => {
          if (!isImageDrop(event)) return;
          fileDragDepth.current = Math.max(0, fileDragDepth.current - 1);
          if (!fileDragDepth.current) setCanvasDropActive(false);
        }} onDrop={(event) => {
          if (!isImageDrop(event)) return;
          event.preventDefault();
          fileDragDepth.current = 0;
          setCanvasDropActive(false);
          void addDroppedImages(Array.from(event.dataTransfer.files), { x: event.clientX, y: event.clientY });
        }}>
        {canvasDropActive && <div className="canvas-drop-overlay" role="status"><CloudUpload aria-hidden="true" /><strong>Drop image to add an Image Input</strong><span>PNG, JPEG, or WebP</span></div>}
        {canvasUploading && <div className="canvas-upload-status" role="status">Uploading image…</div>}
        <NodeRuntimeContext.Provider value={{ results: flowResults, savedImages, nodeProgress, nodeStartedAt: activeRun?.nodeStartedAt, flowId: library.activeId, prices, update, attachAssets, openMaskEditor: setMaskEditorToOpen, addImageAction, recreateImage, editorToOpen, maskEditorToOpen, clearMaskEditorTarget: () => setMaskEditorToOpen(undefined), clearEditorTarget: () => setEditorToOpen(undefined) }}>
          <ReactFlow nodes={graph.nodes} edges={canvasEdges} nodeTypes={nodeTypes}
            onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={connect}
            onReconnect={(edge, connection) => connect(connection, edge.id)}
            onReconnectStart={(_, edge) => { reconnecting.current = edge.id; }}
            onReconnectEnd={() => { reconnecting.current = undefined; }}
            onBeforeDelete={async ({ nodes, edges }) => {
              const nodeIds = new Set(nodes.map((node) => node.id));
              const edgeIds = new Set(edges.map((edge) => edge.id));
              graph.setNodesAndEdgesWithHistory(
                (current) => current.filter((node) => !nodeIds.has(node.id)),
                (current) => current.filter((edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.source) && !nodeIds.has(edge.target)),
              );
              return false;
            }}
            isValidConnection={(connection) => Boolean(connectionType(graph.nodes, graph.edges.filter((edge) => edge.id !== reconnecting.current), connection))}
            onPaneContextMenu={context} onNodeContextMenu={context} onEdgeContextMenu={context}
            onSelectionContextMenu={(event, nodes) => context(event, nodes[0])}
            onNodeDragStart={(_, node) => { dragOrigin.current = node.position; }}
            onNodeDragStop={(_, node) => {
              if (dragOrigin.current && (dragOrigin.current.x !== node.position.x || dragOrigin.current.y !== node.position.y)) graph.setNodesWithHistory((nodes) => nodes);
              dragOrigin.current = null;
            }}
            defaultEdgeOptions={edgeOptions} connectionLineStyle={{ strokeWidth: 3, stroke: "#ff4d4d" }}
            onMoveEnd={(_, viewport) => graph.setViewport(viewport)}
            minZoom={0.05} selectionMode={SelectionMode.Partial} colorMode="dark" onlyRenderVisibleElements={graph.nodes.length > 120}>
            <Background id="grid-primary" variant={BackgroundVariant.Dots} gap={20} color="rgba(255,255,255,.5)" bgColor="#000" />
            <Background id="grid-secondary" variant={BackgroundVariant.Lines} gap={100} color="rgba(255,255,255,.1)" />
            <Controls showInteractive={false} position="bottom-left" />
            <MiniMap position="bottom-right" pannable zoomable nodeColor="rgba(255,255,255,.8)" maskColor="rgba(255,255,255,.1)" />
            <Panel position="top-right" className="edit-actions">
              <button type="button" aria-label="Undo" onClick={graph.undo} disabled={!graph.canUndo}>↶</button>
              <button type="button" aria-label="Redo" onClick={graph.redo} disabled={!graph.canRedo}>↷</button>
              <button type="button" className="save-action" onClick={save}>SAVE</button>
              <button type="button" className="add-action" onClick={() => setPicker(center())}>+ ADD NODE</button>
              <button type="button" className="copy-action" disabled={Boolean(submission)} title={runPrice.partial || runPrice.amount ? runPrice.title : undefined} onClick={() => run()}>
                {submission ? "Submitting…" : queue.current ? "Queue run" : "Run"}{!submission && runAmount ? ` (${runAmount})` : ""}
                {activeRun?.startedAt !== undefined && <> · <ElapsedTime startedAt={activeRun.startedAt} /></>}
              </button>
            </Panel>
          </ReactFlow>
        </NodeRuntimeContext.Provider>
        {panel === "flows" && (
          <aside className="flows-panel" aria-label="Flows">
            <header><strong>FLOWS</strong><button type="button" aria-label="Close flows" onClick={() => setPanel(null)}>×</button></header>
            <div className="flow-search">
              <input className="node-input" aria-label="Search flows" placeholder="Search…" value={flowSearch} onChange={(event) => setFlowSearch(event.target.value)} />
              <button type="button" aria-label="New flow from library" onClick={newFlow}>+</button>
            </div>
            <button type="button" className="flow-item" onClick={() => {
              if (openFlow(crypto.randomUUID(), newLayerWorkflow())) setPanel(null);
            }}>NEW LAYER WORKFLOW</button>
            <button type="button" className="flow-item" onClick={() => batchInput.current?.click()}>IMPORT IMAGE BATCH</button>
            <input type="file" accept=".csv,.xls,.xlsx,.ods" hidden ref={batchInput} onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              try {
                const flow = await (await import("./composer/image-batch")).importBatchFile(file);
                if (openFlow(crypto.randomUUID(), flow)) {
                  setPanel(null);
                  const count = flow.nodes.reduce((total, node) => total + Number((node.data.inputs as { num_images: number }).num_images), 0);
                  setStatus(`${flow.nodes.length} rows imported · ${count} images requested`);
                }
              } catch (error) { setStatus(error instanceof Error ? error.message : "Batch import failed."); }
            }} />
            {Object.entries(library.flows).filter(([, flow]) => flow.title.toLowerCase().includes(flowSearch.trim().toLowerCase())).map(([id, flow]) => (
              <div className="run-entry" key={id}>
                <button type="button" onClick={() => { openFlow(id); setPanel(null); }}>{flow.title}</button>
                <span>{flow.nodes.length} nodes · {flow.edges.length} connections</span>
                <div className="panel-actions">
                  <button type="button" onClick={() => renameFlow(id)}>Rename</button>
                  <button type="button" onClick={() => {
                    const source = id === library.activeId ? snapshot() : flow;
                    openFlow(crypto.randomUUID(), { ...source, title: `${source.title} copy` });
                  }}>Duplicate</button>
                  <button type="button" onClick={() => deleteFlow(id)}
                    disabled={queue.current?.flowId === id || [...queue.waiting, ...queue.recoverable].some((job) => job.flowId === id)}>Delete</button>
                </div>
              </div>
            ))}
            <button type="button" className="flow-item" onClick={() => exportFlow(snapshot())}>EXPORT JSON</button>
            <button type="button" className="flow-item" onClick={async () => {
              try { await (await import("./composer/portable-media")).exportPortableFlow(snapshot()); setStatus("Flow and workspace assets exported."); }
              catch (error) { setStatus(error instanceof Error ? error.message : "Bundle export failed."); }
            }}>EXPORT FLOW + MEDIA</button>
            <button type="button" className="flow-item" onClick={async () => {
              try {
                await (await import("./composer/portable-media")).exportImageResults(snapshot(), queue.results[library.activeId] ?? {});
                setStatus("Image results exported.");
              } catch (error) { setStatus(error instanceof Error ? error.message : "Results export failed."); }
            }}>EXPORT RESULTS ZIP</button>
            <button type="button" className="flow-item" title="The link contains the entire flow. Share it only with intended recipients." onClick={() => void copyFlowLink()}>COPY FLOW LINK</button>
            <button type="button" className="flow-item" onClick={() => importInput.current?.click()}>IMPORT JSON</button>
            <input type="file" accept=".json,application/json" hidden ref={importInput} onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              try { openFlow(crypto.randomUUID(), await (await import("./composer/portable-media")).importPortableFlow(file)); }
              catch (error) { setStatus(error instanceof Error ? error.message : "Import failed."); }
            }} />
          </aside>
        )}
        {panel === "history" && <HistoryPanel history={queue.history} close={() => setPanel(null)} archive={queue.archive} />}
        {panel === "queue" && <ComposerPanel title="QUEUE" label="Active run" close={() => setPanel(null)}>
          {queue.error && <p role="alert">{queue.error}</p>}
          {!queue.current && queue.waiting.length === 0 && queue.recoverable.length === 0 && !queue.error && <p>No active workflow.</p>}
          {queue.recoverable.map((job) => <div className="run-entry" key={job.id}>
            <strong>{job.flow.title}</strong><span>Accepted Ideogram jobs can be recovered.</span>
            <div className="panel-actions">
              <button type="button" onClick={() => void queue.recover(job.id, readIdeogramApiKey())}>Recover accepted jobs</button>
              <button type="button" onClick={() => queue.cancel(job.id)}>Dismiss</button>
            </div>
          </div>)}
          {[...(queue.current ? [queue.current] : []), ...queue.waiting].map((job) => <div className="run-entry" key={job.id}>
            <strong>{job.flow.title}</strong>
            <span>{queue.current?.id === job.id ? "Running" : "Waiting"}</span>
            <div className="panel-actions">
              <button type="button" onClick={() => openFlow(job.flowId)}>Go to flow</button>
              <button type="button" onClick={() => queue.cancel(job.id)}>{queue.current?.id === job.id ? "Stop local run" : "Cancel run"}</button>
            </div>
          </div>)}
        </ComposerPanel>}
      </section>
      {picker && <NodePicker onChoose={choose} onClose={() => setPicker(null)} />}
      {showImages && <Suspense fallback={null}><AssetLibraryDialog close={() => setShowImages(false)} editArea={(asset) => { setShowImages(false); addImageAction(undefined, "Edit area", asset); }} recreate={(settings) => { recreateImage(settings); setShowImages(false); }} /></Suspense>}
      {commands && <ComposerDialog label="Keyboard shortcuts" close={() => setCommands(false)}>
        <dl className="shortcut-list">
          {[
            ["Add node", "A"], ["Save flow", "S"], ["Run or queue flow", "Enter"],
            ["New flow", "T"], ["Undo", "Z"], ["Redo", "Shift + Z"],
            ["Copy nodes", "C"], ["Cut nodes", "X"], ["Paste nodes", "V"],
          ].map(([label, key]) => <div key={label}><dt>{label}</dt><dd><kbd>⌘ / Ctrl + {key}</kbd></dd></div>)}
        </dl>
      </ComposerDialog>}
      {apiKeyDialog && <ApiKeyDialog close={() => setApiKeyDialog(false)} saved={setStatus} />}
      {recovery && <div className="shared-flow" role="region" aria-label="Recovery draft">
        <span>Recover edits to {recovery.title}?</span>
        <button type="button" onClick={() => {
          if (openFlow(crypto.randomUUID(), { ...recovery, title: `${recovery.title} (recovered)` })) {
            clearRecovery();
            setRecovery(undefined);
          }
        }}>Open recovery copy</button>
        <button type="button" onClick={() => setRecovery(undefined)}>Dismiss</button>
      </div>}
      {sharedFlow && !recovery && <div className="shared-flow" role="region" aria-label="Shared flow">
        <span>Open a copy of {sharedFlow.title}?</span>
        <button type="button" onClick={() => {
          if (openFlow(crypto.randomUUID(), sharedFlow)) dismissSharedFlow();
        }}>Open copy</button>
        <button type="button" onClick={dismissSharedFlow}>Dismiss</button>
      </div>}
      {menu && (
        <div className="composer-menu" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
          {menu.edge ? <button onClick={() => { remove([], menu.edge); setMenu(null); }}>Delete connection</button> : (
            <>
              <button onClick={() => { setPicker(api.screenToFlowPosition(menu)); setMenu(null); }}>Add node</button>
              <button onClick={() => {
                const comment = catalog.find((entry) => entry.type === "comment");
                if (comment) graph.setNodesWithHistory((nodes) => [...nodes, createNode(comment, api.screenToFlowPosition(menu))]);
                setMenu(null);
              }}>Add comment</button>
              {menuNode && <>
                {menuNode.type !== "comment" && <>
                  <button onClick={() => { setMenu(null); run(menuNode.id); }}>Run to this node</button>
                  <button onClick={() => { setMenu(null); run(menuNode.id, true); }}>Run this branch</button>
                </>}
                <button onClick={() => { copy(selectNodes(menuNode)); setMenu(null); }}>Copy</button>
                <button onClick={() => { copy(selectNodes(menuNode)); remove(selectNodes(menuNode)); setMenu(null); }}>Cut</button>
                <button onClick={() => { graph.setNodesWithHistory((nodes) => nodes.map((node) => node.id === menuNode.id ? { ...node, draggable: node.draggable === false } : node)); setMenu(null); }}>{menuNode.draggable === false ? "Unpin" : "Pin"}</button>
                <button onClick={() => { const label = window.prompt("Node name", String(menuNode.data.label ?? "")); if (label?.trim()) update(menuNode.id, { label: label.trim() }); setMenu(null); }}>Rename</button>
                <label>Color <input type="color" defaultValue={String(menuNode.data.color ?? "#111111")} onChange={(event) => update(menuNode.id, { color: event.target.value })} /></label>
                <button onClick={() => { remove(selectNodes(menuNode)); setMenu(null); }}>Delete</button>
              </>}
              <button onClick={() => { void pasteFromMenu(api.screenToFlowPosition(menu)); setMenu(null); }}>Paste</button>
              <button onClick={() => { save(); setMenu(null); }}>Save flow</button>
            </>
          )}
        </div>
      )}
      {runNotice && <div className={`run-toast is-${runNotice.tone}`}>
        <p role={runNotice.tone === "error" ? "alert" : "status"}>{runNotice.message}</p>
        <button type="button" aria-label="Dismiss notification" onClick={() => setRunNotice(undefined)}>×</button>
      </div>}
      <footer className="status-bar"><span>Composer</span><span role="status">{status || `${graph.nodes.length} nodes · ${graph.edges.length} connections`}</span></footer>
    </main>
  );
}

export default function App() {
  return <ReactFlowProvider><Composer /></ReactFlowProvider>;
}
