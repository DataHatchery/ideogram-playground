import { ElapsedTime } from "./ElapsedTime";
import { Handle, NodeResizer, Position, useUpdateNodeInternals, type Node, type NodeProps } from "@xyflow/react";
import { EditPencil, InfoCircle } from "iconoir-react";
import { NodeTextarea } from "./NodeTextarea";
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { colors, frozenImageOutputs, imageSlot, isNodeEnabled, ports, primitiveType, type Port, type ReplaySettings, type RunState, type SavedImages, type Value } from "./graph";
import { fieldPort, imageMaskBehavior, imageOperation, imageOperations } from "./image-operations";
import { isWorkspaceAsset, uploadImageAsset } from "./image-assets";
import { MaskPainter } from "./MaskPainter";
import { LibraryButton } from "./LibraryButton";
import { NodeIcon } from "./NodeIcon";
import { ComposerDialog } from "./RunPanels";
import { isWorkspaceImage, useImageLibrary } from "./asset-library";
import { resolveNodeInputs, useNodeInputs } from "./use-node-inputs";
import { referencePaths } from "./reference-images";
import { AttachmentDetails, ImageUploadControl } from "./ImageUploadControl";
import type { NodeProgress } from "./use-run-queue";
import { useComposeWorkflowStore } from "../store/use-compose-workflow-store";

import { nodePriceLabel, type NodePrice } from "./PriceQuote";

export const imageResultActions = {
  "Use as source": ["/v2/image/generate/ideogram-4-6", "images"],
  "Edit area": ["/v2/image/precise-edit/ideogram-4-6", "image"],
  "Edit image": ["/v2/image/precise-edit/ideogram-4-6", "image"],
  "Remove background": ["/v2/image/remove-background/ideogram-1", "image"],
  "Remix": ["/v2/image/remix/ideogram-4", "image"],
  "Describe": ["/v2/image/describe/ideogram-4", "image"],
  "Open layer editor": ["local:compose", "background"],
  "Upscale": ["/v2/image/upscale/auto", "image"],
} as const;

type NodeRuntime = {
  results: Record<string, RunState>;
  savedImages: SavedImages;
  nodeProgress?: Record<string, NodeProgress>;
  nodeStartedAt?: Record<string, number>;
  flowId?: string;
  prices?: Record<string, NodePrice>;
  update: (id: string, data: Record<string, unknown>, persist?: boolean) => void;
  maskEditorToOpen?: string;
  clearMaskEditorTarget?: () => void;
  editorToOpen?: string;
  clearEditorTarget?: () => void;
  recreateImage?: (settings: ReplaySettings, id?: string) => void;
  addImageAction?: (id: string | undefined, action: keyof typeof imageResultActions, asset: string) => void;
  attachAssets?: (node: string, field: string, assets: { path: string; name: string }[], prompt?: string) => void;
  openMaskEditor?: (id: string) => void;
};

export const NodeRuntimeContext = createContext<NodeRuntime>({
  results: {},
  savedImages: {},
  update: () => undefined,
});

export function PortHandle({ port, side, top }: { port: Port; side: "input" | "output"; top: number }) {
  const target = side === "input";
  return (
    <div className={`node-port ${side}`} style={{ top }}>
      <Handle
        id={port.id}
        type={target ? "target" : "source"}
        position={target ? Position.Left : Position.Right}
        className="flow-handle"
        style={{ background: colors[port.type] }}
        aria-label={`${side}: ${port.label ?? port.id} (${port.type})`}
      />
      <span>{port.label ?? port.id}</span>
    </div>
  );
}

export function NodeCard({ node, children }: { node: NodeProps; children?: ReactNode }) {
  const { results, savedImages, nodeProgress, nodeStartedAt, update, prices } = useContext(NodeRuntimeContext);
  const price = prices?.[node.id] && nodePriceLabel(prices[node.id]);
  const run = results[node.id];
  const enabled = isNodeEnabled(node);
  const progress = nodeProgress?.[node.id] ?? (run?.status === "running" ? "running" : undefined);
  const startedAt = nodeStartedAt?.[node.id];
  const isActive = progress === "running" || progress === "submitting";
  const graphNode = { ...node, position: { x: 0, y: 0 } };
  const frozen = frozenImageOutputs(graphNode, savedImages);
  const { inputs: availableInputs, outputs: availableOutputs } = ports(graphNode);
  const handles = useComposeWorkflowStore((state) => state.edges.filter((edge) => edge.target === node.id)
    .map((edge) => edge.targetHandle).join(","));
  const connectedHandles = new Set(handles.split(","));
  const inputs = availableInputs.filter((port) => !port.id.includes(":") || connectedHandles.has(port.id));
  const outgoing = useComposeWorkflowStore((state) => state.edges.filter((edge) => edge.source === node.id)
    .map((edge) => edge.sourceHandle).join(","));
  const requested = node.data.inputs && typeof node.data.inputs === "object" && "num_images" in node.data.inputs
    ? Number(node.data.inputs.num_images) : 1;
  const outputs = availableOutputs.filter((port) => !port.id.startsWith("image:") ||
    Number(port.id.slice(6)) <= requested || outgoing.split(",").includes(port.id))
    .map((port) => port.id === "output" && requested > 1 && availableOutputs.some((item) => item.id === "image:2")
      ? { ...port, label: "Image 1" } : port);
  const syncHandles = useUpdateNodeInternals();
  const inputSignature = [...inputs, ...outputs].map((port) => port.id).join(",");
  useEffect(() => { syncHandles(node.id); }, [node.id, inputSignature, syncHandles]);
  const collapsed = node.data.collapsed === true;
  const portCount = Math.max(inputs.length, outputs.length);
  const showPorts = portCount > 0;
  return (
    <div
      className={`node-card ${node.selected ? "is-selected" : ""} ${progress ?? run?.status ?? ""}${enabled ? "" : " is-off"}`}
      style={{ backgroundColor: typeof node.data.color === "string" ? node.data.color : undefined }}
    >
      <header className="node-header">
        <span className="node-mark" style={{ color: colors[outputs[0]?.type ?? "any"], background: `${colors[outputs[0]?.type ?? "any"]}30` }}>
          <NodeIcon type={node.type} data={node.data} />
        </span>
        <span className="node-title">{String(node.data.label ?? "Node")}</span>
        {price && <span className="node-price" title={price.title} aria-label={`Cost ${price.text}. ${price.title}`}>
          {"range" in price && price.range ? <span className="node-price-range">
            <span>Min</span><span>{price.range.min}</span>
            <span>Max</span><span>{price.range.max}</span>
          </span> : price.text}
        </span>}
        <button className="node-switch nodrag" type="button" role="switch" aria-checked={enabled}
          aria-label={`Run ${String(node.data.label ?? "node")}`}
          title={enabled ? "Turn node off" : frozen ? "Turn node on · currently using saved images" : "Turn node on"}
          onClick={() => {
            update(node.id, { enabled: !enabled, pinResult: false, ...(!enabled && node.type === "imageOperationNode" ? { reuse: false } : {}) });
          }}>
          <svg viewBox="5 0 35 35" aria-hidden="true" focusable="false">
            <path fill="currentColor" d="M22.478 16a1.496 1.496 0 0 0-1.498 1.5 1.5 1.5 0 0 0 1.497 1.5 1.497 1.497 0 0 0 1.498-1.5 1.5 1.5 0 0 0-1.498-1.5m.748-13.5c6.74 0 6.905 5.355 3.37 7.125-1.482.735-2.141 2.31-2.426 3.705a4.6 4.6 0 0 1 1.827 1.365c5.542-3 11.503-1.815 11.503 3.555 0 6.75-5.347 6.9-7.114 3.345-.75-1.485-2.337-2.145-3.73-2.43-.3.72-.764 1.335-1.363 1.845 2.98 5.535 1.798 11.49-3.564 11.49-6.74 0-6.875-5.37-3.34-7.14 1.468-.735 2.127-2.295 2.426-3.675a4.6 4.6 0 0 1-1.857-1.38C13.43 23.275 7.5 22.105 7.5 16.75c0-6.75 5.332-6.915 7.1-3.36.748 1.485 2.32 2.13 3.714 2.415.284-.72.764-1.35 1.378-1.83C16.712 8.44 17.894 2.5 23.226 2.5" />
          </svg>
        </button>
        <button
          className="node-collapse nodrag"
          type="button"
          aria-label={collapsed ? "Expand node" : "Collapse node"}
          onClick={() => update(node.id, { collapsed: !collapsed })}
        >{collapsed ? "+" : "−"}</button>
      </header>
      {progress && <div className={`node-run-progress${isActive ? " is-active" : ""}`} role="status">
        <span aria-hidden="true" className={isActive ? "is-spinning" : ""} />
        {{ submitting: "Submitting…", queued: "Queued", waiting: "Waiting to start", running: "Running…" }[progress]}
        {progress === "running" && startedAt !== undefined && <ElapsedTime startedAt={startedAt} />}
      </div>}
      {!collapsed && children}
      {showPorts && (
        <div className="node-port-bank" style={{ height: portCount * 21 + 10 }}>
          {inputs.map((port, index) => <PortHandle key={port.id} port={port} side="input" top={15 + index * 21} />)}
          {outputs.map((port, index) => <PortHandle key={port.id} port={port} side="output" top={15 + index * 21} />)}
        </div>
      )}
      {!progress && run?.status === "error" && <div className="node-error" role="alert">{run.message}</div>}
    </div>
  );
}

const mediaKinds = ["image", "audio", "video"];

const isMedia = (value: string) => isWorkspaceAsset(value) || /^(https?:\/\/|data:(image|audio|video)\/)/i.test(value);

function Media({ value, kind, onImageLoad }: {
  value: string; kind?: string; onImageLoad?: (width: number, height: number) => void;
}) {
  if (!isMedia(value)) return null;
  if (isWorkspaceAsset(value) && /\.(html|ttf|otf|woff2?)$/.test(value)) return null;
  if (kind === "video" || /\.(mp4|webm)(?:[?#]|$)|^data:video\//i.test(value)) {
    return <video className="nodrag nowheel" src={value} controls preload="metadata" />;
  }
  if (kind === "audio" || /\.(mp3|wav|ogg|m4a)(?:[?#]|$)|^data:audio\//i.test(value)) {
    return <audio className="nodrag nowheel" src={value} controls preload="metadata" />;
  }
  return <img className="nodrag" src={value} alt="Media preview" loading="lazy"
    onLoad={({ currentTarget }) => onImageLoad?.(currentTarget.naturalWidth, currentTarget.naturalHeight)} />;
}

export function ResultMedia({ value, nodeId }: { value: string; nodeId?: string }) {
  const { addImageAction, recreateImage } = useContext(NodeRuntimeContext);
  const [status, setStatus] = useState("");
  const [enlarged, setEnlarged] = useState(false);
  const [infoImage, setInfoImage] = useState<string>();
  const [size, setSize] = useState<{ value: string; width: number; height: number }>();
  const infoId = useId();
  const infoOpen = infoImage === value;
  const previewable = isWorkspaceImage(value) || /^data:image\//i.test(value) ||
    /\.(png|jpe?g|webp|gif|avif|svg)(?:[?#]|$)/i.test(value);
  const editResult = addImageAction && isWorkspaceImage(value) && /\.(?:png|jpg|webp)$/.test(value)
    ? () => { setEnlarged(false); addImageAction(nodeId, "Edit image", value); }
    : undefined;
  async function download() {
    setStatus("Downloading…");
    try {
      const response = await fetch(value);
      if (!response.ok) throw new Error();
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const extension = blob.type === "image/svg+xml" ? "svg" : blob.type.split("/")[1]?.split(/[+;]/)[0];
      link.href = url;
      link.download = /^[a-z\d]+$/i.test(extension ?? "") ? `result.${extension}` : "result";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus("");
    } catch { setStatus("Open the original to save this file."); }
  }
  return <div className="result-media">
    {previewable ? <button className="result-preview nodrag" type="button" aria-label="Enlarge image"
      aria-haspopup="dialog" onClick={() => setEnlarged(true)}><Media value={value}
        onImageLoad={(width, height) => setSize({ value, width, height })} /></button> : <Media value={value} />}
    <div className="panel-actions nodrag">
      {editResult && <button className="image-editor-launch" type="button" onClick={editResult}>
        <EditPencil aria-hidden="true" /> Edit this result
      </button>}
      <button className="node-input" type="button" disabled={status === "Downloading…"} onClick={() => void download()}>Download</button>
      {/^https?:\/\//i.test(value) && <a href={value} target="_blank" rel="noreferrer">Open original</a>}
      {previewable && <button type="button" className="node-input result-info" aria-label="Image information"
        title="Image information" aria-expanded={infoOpen} aria-controls={infoOpen ? infoId : undefined}
        onClick={() => setInfoImage(infoOpen ? undefined : value)}><InfoCircle aria-hidden="true" /> Info</button>}
    </div>
    {infoOpen && <AttachmentDetails id={infoId} src={value} fallback="Image result"
      size={size?.value === value && size.width > 0 && size.height > 0 ? size : undefined} />}
    {status && <span role="status">{status}</span>}
    {enlarged && <ComposerDialog label="Image result" className="image-preview-dialog" close={() => setEnlarged(false)}>
      <img src={value} alt="Image result at larger size" />
      {editResult && <button type="button" onClick={editResult}><EditPencil aria-hidden="true" /> Edit this result</button>}
      <button type="button" onClick={() => void download()}>Download image</button>
      {recreateImage && <RecreateButton asset={value} onRecreate={(settings) => {
        recreateImage(settings, nodeId);
        setEnlarged(false);
      }} />}
      {nodeId && addImageAction && isWorkspaceImage(value) && /\.(?:png|jpg|webp)$/.test(value) &&
        <div className="panel-actions">
          {(Object.keys(imageResultActions) as (keyof typeof imageResultActions)[])
            .filter((action) => action !== "Edit area" && action !== "Edit image").map((action) =>
            <button type="button" key={action} onClick={() => {
              addImageAction(nodeId, action, value);
              setEnlarged(false);
            }}>{action}</button>)}
        </div>}
    </ComposerDialog>}
  </div>;
}

function RecreateButton({ asset, onRecreate }: { asset: string; onRecreate: (settings: ReplaySettings) => void }) {
  const library = useImageLibrary();
  const replay = library.images.find((image) => image.path === asset)?.replay;
  return replay ? <button type="button" onClick={() => onRecreate(replay)}>Recreate</button> : null;
}

function ResultGallery({ items, nodeId }: { items: string[]; nodeId: string }) {
  const [index, setIndex] = useState(0);
  const current = Math.min(index, items.length - 1);
  return <>
    <ResultMedia key={items[current]} value={items[current]} nodeId={nodeId} />
    {items.length > 1 && <div className="result-navigation nodrag">
      <button type="button" className="node-input" aria-label="Previous result" disabled={current === 0}
        onClick={() => setIndex(current - 1)}>‹</button>
      <span aria-live="polite">{current + 1} / {items.length}</span>
      <button type="button" className="node-input" aria-label="Next result" disabled={current === items.length - 1}
        onClick={() => setIndex(current + 1)}>›</button>
    </div>}
  </>;
}

function InputEditorActions({ id, image }: { id: string; image: string }) {
  const { openMaskEditor, addImageAction } = useContext(NodeRuntimeContext);
  const nodes = useComposeWorkflowStore((state) => state.nodes);
  const edges = useComposeWorkflowStore((state) => state.edges);
  const targets = edges.flatMap((edge) => {
    if (edge.source !== id) return [];
    const target = nodes.find((node) => node.id === edge.target);
    const operation = imageOperation(target?.data.operation);
    const mask = operation && imageMaskBehavior(operation);
    return target && isNodeEnabled(target) && mask?.field === "mask" && edge.targetHandle === mask.sourceField ? [target] : [];
  });
  if (targets.length && openMaskEditor) return <div className="panel-actions nodrag">
    {targets.map((target) => <button key={target.id} type="button" className="image-editor-launch nodrag"
      onClick={() => openMaskEditor(target.id)}>{targets.length === 1 ? "Open image editor" : `Edit for ${target.data.label}`}</button>)}
  </div>;
  return addImageAction ? <button type="button" className="image-editor-launch nodrag"
    onClick={() => addImageAction(id, "Edit area", image)}>Open image editor</button> : null;
}

export function PrimitiveNode(node: NodeProps) {
  const { update } = useContext(NodeRuntimeContext);
  const [uploading, setUploading] = useState(false);
  const kind = primitiveType({ ...node, position: { x: 0, y: 0 } });
  const value = node.data.value;
  const label = String(node.data.label);
  const setValue = (next: Value) => update(node.id, { value: next });
  const assetPort = node.data.assetPort;
  if (assetPort === "images" || assetPort === "masks" || assetPort === "files" || assetPort === "file") {
    const assets = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string")
      : typeof value === "string" ? [value] : [];
    const first = assets[0];
    return <NodeCard node={node}><div className="node-body">
      {assetPort === "images" || assetPort === "masks"
        ? <ImageUploadControl value={assets} name={label} />
        : <span>{assets.length} file{assets.length === 1 ? "" : "s"}</span>}
      {assetPort === "images" && first && <InputEditorActions id={node.id} image={first} />}
    </div></NodeCard>;
  }
  return (
    <NodeCard node={node}>
      <div className="node-body">
        {kind === "text" && <NodeTextarea aria-label={label} className="node-textarea nodrag nowheel" value={String(value ?? "")} onChange={(event) => setValue(event.target.value)} />}
        {kind === "checkbox" && <input aria-label={label} type="checkbox" className="nodrag" checked={value === true} onChange={(event) => setValue(event.target.checked)} />}
        {(kind === "number" || kind === "slider") && (
          <input aria-label={label} type={kind === "slider" ? "range" : "number"} className="node-input nodrag" value={Number(value ?? 0)} onChange={(event) => setValue(event.target.valueAsNumber || 0)} />
        )}
        {mediaKinds.includes(kind) && (
          <>
            {node.data.mask === true && <span>White selects the region. Each Ideogram operation adapts the mask polarity for its API.</span>}
            {node.data.mask === true && <MaskPainter save={(asset) => setValue(asset ?? "")} />}
            {kind === "image" && node.data.mask !== true && typeof value === "string" && isWorkspaceImage(value) &&
              /\.(?:png|jpg|webp)$/.test(value) && <InputEditorActions id={node.id} image={value} />}
            {kind === "image" && <ImageUploadControl value={typeof value === "string" ? value : undefined}
              name={typeof node.data.fileName === "string" ? node.data.fileName : undefined} disabled={uploading}
              label={node.data.mask === true ? "Upload mask image" : "Upload image"}
              onClear={() => { setValue(""); update(node.id, { fileName: undefined }); }} onUpload={async ([file]) => {
                if (!file) return;
                setUploading(true);
                try { setValue(await uploadImageAsset(file)); update(node.id, { fileName: file.name, fileError: "" }); }
                catch (error) { update(node.id, { fileError: error instanceof Error ? error.message : "Upload failed." }); }
                finally { setUploading(false); }
              }} />}
            <input aria-label={`${label} URL`} type="url" className="node-input nodrag" placeholder="Or use an image URL…" value={/^(data:|\/)/.test(String(value ?? "")) ? "" : String(value ?? "")} onChange={(event) => setValue(event.target.value)} />
            {kind !== "image" && <input aria-label={`Upload ${kind}`} type="file" accept={`${kind}/*`} disabled={uploading} className="node-input nodrag" onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              if (file.size > 2_000_000) {
                update(node.id, { fileError: "Files over 2 MB need a hosted URL." });
                return;
              }
              const reader = new FileReader();
              reader.onload = () => update(node.id, { value: String(reader.result), fileError: "" });
              reader.readAsDataURL(file);
            }} />}
            {typeof node.data.fileError === "string" && <span role="status">{node.data.fileError}</span>}
            {kind === "image" && node.data.mask !== true && <LibraryButton label="Choose from image library" maximum={1} rasterOnly
              pick={(images) => update(node.id, { value: images[0].path, fileName: images[0].name, fileError: "" })} />}
            {kind !== "image" && typeof value === "string" && <Media value={value} kind={kind} />}
          </>
        )}
      </div>
    </NodeCard>
  );
}

function expectedImageCount(source: Node, handle: string | null | undefined) {
  const port = ports(source).outputs.find((port) => port.id === handle);
  if (port?.type === "image") return 1;
  if (handle !== "images" || source.type !== "imageOperationNode") return undefined;
  const operation = imageOperation(source.data.operation);
  const quantity = operation?.fields.find((field) => field.id === "num_images");
  if (!quantity) return undefined;
  const count = Number((source.data.inputs as { num_images?: number } | undefined)?.num_images ?? 1);
  return Number.isInteger(count) && count >= 1 && count <= (quantity.maximum ?? Infinity) ? count : undefined;
}

function CombinedImageLimits({ id }: { id: string }) {
  const { results, savedImages } = useContext(NodeRuntimeContext);
  const nodes = useComposeWorkflowStore((state) => state.nodes);
  const edges = useComposeWorkflowStore((state) => state.edges);
  const combined = resolveNodeInputs(id, undefined, nodes, edges, results, savedImages);
  function pendingCount(target: string, handles: string[], combinedCount?: number) {
    let count = 0;
    let unknown = false;
    for (const edge of edges) {
      if (edge.target !== target || !edge.targetHandle || !handles.includes(edge.targetHandle)) continue;
      const upstream = nodes.find((node) => node.id === edge.source);
      const estimated = edge.source === id ? combinedCount : upstream && expectedImageCount(upstream, edge.sourceHandle);
      if (estimated === undefined) unknown = true;
      else count += estimated;
    }
    return { count, unknown };
  }
  const readyCount = Object.values(combined.connected).flatMap(referencePaths).length;
  const pending = pendingCount(id, combined.unresolved);
  const count = readyCount + pending.count;
  const awaitingImages = combined.unresolved.length > 0;
  const source = nodes.find((node) => node.id === id);
  const seen = new Map<string, Set<string>>();
  const destinations = source && isNodeEnabled(source) ? edges.flatMap((edge) => {
    if (edge.source !== id || !edge.targetHandle) return [];
    const fieldId = imageSlot(edge.targetHandle);
    const target = nodes.find((node) => node.id === edge.target);
    const operation = imageOperation(target?.data.operation);
    const field = operation?.fields.find((field) => field.id === fieldId);
    if (!target || !isNodeEnabled(target) || !operation || !field || fieldPort(field).type !== "images") return [];
    const seenFields = seen.get(target.id) ?? new Set<string>();
    if (seenFields.has(fieldId)) return [];
    seenFields.add(fieldId);
    seen.set(target.id, seenFields);

    const inputs = resolveNodeInputs(target.id, target.data.inputs, nodes, edges, results, savedImages);
    const mask = imageMaskBehavior(operation);
    const maskedMaximum = mask && (field.id === mask.sourceField ? mask.maxSourceImages :
      field.id === "reference_images" && operation.family === "Precise Edit" ? 3 : undefined);
    const maximum = maskedMaximum && inputs.values[mask.field] ? maskedMaximum : field.maxItems;
    const unresolvedImages = inputs.unresolved.filter((handle) => imageSlot(handle) === fieldId);
    const estimate = pendingCount(target.id, unresolvedImages, pending.unknown ? undefined : count);
    const awaiting = unresolvedImages.length > 0 || Boolean(maskedMaximum && inputs.unresolved.includes(mask!.field));
    return [{ id: edge.id, model: operation.title, destination: String(target.data.label ?? operation.family),
      field: fieldPort(field).label, maximum, count: referencePaths(inputs.values[fieldId]).length + estimate.count,
      pending: awaiting, unknown: estimate.unknown }];
  }) : [];
  const eligibleModels = [...imageOperations.values()].flatMap((operation) => {
    if (!operation.path.startsWith("/v2/image/generate/") || operation.path === "/v2/image/generate/auto") return [];
    const maximum = operation.fields.find((field) => field.id === "images")?.maxItems;
    return maximum === undefined ? [] : [{
      id: operation.path, model: operation.title.replace(/^Generate with /, ""),
      field: "Source images", maximum, count, pending: awaitingImages, unknown: pending.unknown,
    }];
  });
  return <div className="combine-image-limits">
    <span>{pending.unknown ? (count ? `${count}+ images expected` : "Waiting for image counts")
      : `${count} image${count === 1 ? "" : "s"}${awaitingImages ? " expected" : ""}`}
      {awaitingImages && (count > 0 || !pending.unknown) ? ` · ${readyCount} ready` : ""}</span>
    {!destinations.length && <span>Source image limits</span>}
    {(destinations.length ? destinations : eligibleModels).map((item) => <div key={item.id} className={item.maximum === undefined ? "" :
      item.count > item.maximum ? "is-over" : item.pending ? "" : "is-within"} title={item.field}>
      {"destination" in item && <span className="combine-image-destination">{String(item.destination)} · {item.field}</span>}
      {item.model}{item.maximum === undefined ? "" : ` (${item.pending && !item.unknown ? "~" : ""}${item.count}${item.unknown ? "+" : ""}/${item.maximum})`}
    </div>)}
  </div>;
}

export function useHasImageResult(id: string) {
  return useComposeWorkflowStore((state) => state.edges.some((edge) =>
    edge.source === id && (edge.sourceHandle === "output" || edge.sourceHandle === "images" ||
      edge.sourceHandle?.startsWith("image:")) && state.nodes.some((target) =>
      target.id === edge.target && target.type === "outputNode" && target.data.enabled !== false)));
}

export function UtilityNode(node: NodeProps) {
  const { results, update } = useContext(NodeRuntimeContext);
  const updateInternals = useUpdateNodeInternals();
  const imageInputCount = node.type === "combineImagesNode" ? ports({ ...node, position: { x: 0, y: 0 } }).inputs.length : 0;
  useEffect(() => {
    if (imageInputCount) updateInternals(node.id);
  }, [imageInputCount, node.id, updateInternals]);
  const [copyStatus, setCopyStatus] = useState("");
  const run = results[node.id];
  const isResult = node.type === "outputNode";
  const hasImageResult = useHasImageResult(node.id);
  const { values, inactive } = useNodeInputs(isResult ? node.id : "", undefined);
  const value = isResult ? (Object.hasOwn(values, "input") ? values.input : node.data.savedOutput)
    : run?.status === "done" ? run.value : undefined;
  const media = Array.isArray(value) && value.length && value.every((item): item is string => typeof item === "string" && isMedia(item))
    ? value : typeof value === "string" && isMedia(value) ? [value] : [];
  const workflowInputs = (node.data.inputs ?? {}) as Record<string, Value>;
  const workflow = node.type === "workflowNode";
  return (
    <NodeCard node={node}>
      <div className="node-body">
        {imageInputCount > 0 && <>
          <CombinedImageLimits id={node.id} />
          <button type="button" className="node-input nodrag" disabled={imageInputCount >= 20}
            onClick={() => update(node.id, { inputCount: imageInputCount + 1 })}>Add image input</button>
        </>}
        {workflow && ports({ ...node, position: { x: 0, y: 0 } }).inputs.map((port) => (
          <label key={port.id} className="field-label">
            {port.label ?? port.id}
            <WorkflowField port={port} value={workflowInputs[port.id]} onChange={(value) =>
              update(node.id, { inputs: { ...workflowInputs, [port.id]: value } })
            } />
          </label>
        ))}
        {isResult && value === undefined && <span>{inactive.has("input") ? "Connection is off." : Object.hasOwn(values, "input")
          ? run?.status === "done" ? "The connected output returned no value." : "Waiting for the connected result."
          : "Connect an output to preview its result."}</span>}
        {isResult && value !== undefined && (
          <button type="button" className="node-input nodrag" onClick={async () => {
            try {
              await navigator.clipboard.writeText(typeof value === "string" ? value : JSON.stringify(value, null, 2));
              setCopyStatus("Copied");
            } catch { setCopyStatus("Copy unavailable"); }
          }}>{copyStatus || "Copy result"}</button>
        )}
        {value !== undefined && node.type !== "inputNode" && (
          media.length ? isResult ? <ResultGallery items={media} nodeId={node.id} />
            : !hasImageResult && media.map((item, index) => <Media key={index} value={item} />)
            : <pre className="node-json nodrag nowheel">{typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}</pre>
        )}
      </div>
    </NodeCard>
  );
}

function WorkflowField({ port, value, onChange }: { port: Port; value?: Value; onChange: (value: Value) => void }) {
  const current = value ?? port.defaultValue;
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  if (port.options?.length) {
    return <select className="node-select nodrag" value={String(current ?? "")} onChange={(event) => onChange(event.target.value)}>
      <option value="">Select…</option>
      {port.options.map((option) => <option key={option}>{option}</option>)}
    </select>;
  }
  if (port.type === "checkbox") {
    return <input type="checkbox" className="nodrag" checked={current === true} onChange={(event) => onChange(event.target.checked)} />;
  }
  if (port.type === "any" || port.type === "images") {
    return <>
      <textarea className="node-textarea nodrag nowheel" aria-invalid={invalid} placeholder="JSON value"
        value={draft ?? (current === undefined ? "" : JSON.stringify(current))} onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => {
          try {
            const parsed: unknown = JSON.parse(event.target.value);
            if (Array.isArray(parsed)) {
              if (!parsed.every((item) => typeof item === "string")) throw new Error();
              onChange(parsed);
            } else if (port.type === "any" && parsed !== null && ["string", "number", "boolean", "object"].includes(typeof parsed)) {
              onChange(parsed as Value);
            } else throw new Error();
            setInvalid(false);
            setDraft(undefined);
          } catch { setInvalid(true); }
        }} />
      {invalid && <span role="alert">Enter {port.type === "images" ? "a JSON array of image URLs" : "valid JSON"}.</span>}
    </>;
  }
  return <input className="node-input nodrag" type={port.type === "number" ? "number" : "text"} value={String(current ?? "")}
    onChange={(event) => onChange(port.type === "number" && Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : event.target.value)} />;
}

export function CommentNode(node: NodeProps) {
  const { update } = useContext(NodeRuntimeContext);
  return (
    <div className="comment-node" style={{ borderColor: String(node.data.color ?? "#efb100") }}>
      <NodeResizer isVisible={node.selected} minWidth={180} minHeight={100} />
      <NodeIcon type={node.type} data={node.data} />
      <textarea aria-label="Comment" className="nodrag nowheel" value={String(node.data.comment ?? "")}
        placeholder="Write a comment…" onChange={(event) => update(node.id, { comment: event.target.value })} />
    </div>
  );
}
