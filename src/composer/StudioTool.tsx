import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { recordStudioResult, useImageLibrary } from "./asset-library";
import { readIdeogramApiKey } from "./api-key";
import type { ReplaySettings } from "./graph";
import { uploadImageAsset } from "./image-assets";
import { imageOperation, imageResult } from "./image-operations";
import { LibraryButton } from "./LibraryButton";
import { MaskPainter } from "./MaskPainter";
import { ComposerDialog } from "./RunPanels";
import { getImageQuote } from "./quote-client";
import { getQueueOwner, requestQueue } from "./use-run-queue";
import { object } from "./workflow-schema";

const precise = "/v2/image/precise-edit/ideogram-4-6";
export const studioTools = {
  "AI edit": precise,
  "Edit background": precise,
  "Select area": precise,
  Extend: precise,
  Remix: "/v2/image/remix/ideogram-4",
  Reframe: "/v2/image/reframe/ideogram-3",
  Upscale: "/v2/image/upscale/auto",
  "Remove background": "/v2/image/remove-background/ideogram-1",
  "Layerize text": "/v2/design/layerize/ideogram-3",
  Crop: "",
  Regenerate: "",
};
export type StudioToolName = keyof typeof studioTools;
type Edge = "top" | "right" | "bottom" | "left";
type Insets = Record<Edge, number>;
const emptyInsets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
const edges = Object.keys(emptyInsets) as Edge[];
type Point = { x: number; y: number };
type Crop = { x: number; y: number; width: number; height: number };

export type StudioDraft = {
  id: string; tool: StudioToolName; source: string; request: ReplaySettings;
  size: { width: number; height: number }; insets: Insets;
};

async function collectStudioJob(draft: StudioDraft, action: "enqueue" | "recover" | "list", signal: AbortSignal) {
  const owner = getQueueOwner();
  const flowId = `studio-${draft.id}`;
  const context = { ideogramApiKey: readIdeogramApiKey() || undefined };
  if (action === "enqueue") await requestQueue(owner, action, {
    id: draft.id, flowId, context, flow: {
      title: `Studio · ${draft.tool}`, edges: [],
      nodes: [{ id: "result", type: "imageOperationNode", position: { x: 0, y: 0 },
        data: { label: draft.tool, operation: draft.request.operation, inputs: draft.request.inputs, reuse: false } }],
    },
  }, signal);
  if (action === "recover") await requestQueue(owner, action, { id: draft.id, context }, signal);
  let queue = await requestQueue(owner, "studio", { id: draft.id }, signal);
  while (!signal.aborted) {
    const output = queue.results[flowId]?.result;
    if (queue.history.some((item) => item.id === draft.id)) {
      if (output?.status === "done" && output.ports) return output.ports;
      throw new Error(output?.status === "error" ? output.message : "The Studio job ended without an image.");
    }
    if (queue.recoverable.some((item) => item.id === draft.id)) throw new Error("Ideogram accepted this job. Resume it to collect the result.");
    if (queue.current?.id !== draft.id && !queue.waiting.some((item) => item.id === draft.id)) {
      throw new Error("This job is missing from the local queue. Check whether the original run finished before starting another.");
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    signal.throwIfAborted();
    queue = await requestQueue(owner, "studio", { id: draft.id }, signal);
  }
  throw new Error("Studio polling stopped.");
}

export async function studioRequest(request: ReplaySettings) {
  const key = readIdeogramApiKey() || undefined;
  const response = await fetch("/api/composer/run", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...request, context: { ideogramApiKey: key } }),
  });
  const body = object(await response.json());
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "The image request failed.");
  return body;
}

async function loadImage(source: string) {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

function surface(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not open the image for editing.");
  return { canvas, context };
}

async function saveRaster(canvas: HTMLCanvasElement, name: string, record = false) {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not encode the image.");
  return uploadImageAsset(new File([blob], name, { type: "image/png" }), record);
}

export function StudioTool({ tool, source, close, apply, canvas, resumeDraft, storeDraft }: {
  tool: StudioToolName; source: string; close: () => void; canvas: boolean;
  resumeDraft?: StudioDraft; storeDraft: (draft?: StudioDraft) => void;
  apply: (output: string, blocks?: unknown, size?: { width: number; height: number }, expansion?: { left: number; top: number; width: number; height: number }) => void | Promise<void>;
}) {
  const library = useImageLibrary();
  const replay = tool === "Regenerate" ? library.images.find((item) => item.path === source)?.replay : undefined;
  const operation = imageOperation(replay?.operation ?? studioTools[tool]);
  const [prompt, setPrompt] = useState(() => typeof replay?.inputs.prompt === "string" ? replay.inputs.prompt : "");
  const [count, setCount] = useState(1);
  const [autoStrength, setAutoStrength] = useState(true);
  const [options, setOptions] = useState({ upscale_factor: "2", resolution: "", image_weight: 50 });
  const [references, setReferences] = useState<string[]>([]);
  const [mask, setMask] = useState("");
  const [size, setSize] = useState(resumeDraft?.size ?? { width: 0, height: 0 });
  const [insets, setInsets] = useState<Insets>(resumeDraft?.insets ?? emptyInsets);
  const [crop, setCrop] = useState<Crop>();
  const [draft, setDraft] = useState(resumeDraft);
  const polling = useRef<AbortController>(undefined);
  useEffect(() => {
    if (resumeDraft) void watchJob(resumeDraft, "list");
    return () => polling.current?.abort();
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [quote, setQuote] = useState("");
  const [result, setResult] = useState<{ paths: string[]; blocks?: unknown }>();
  const [selected, setSelected] = useState(0);
  const prepared = useRef<{ key: string; request: ReplaySettings }>(undefined);
  const preview = useRef<HTMLDivElement>(null);
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!preview.current) return;
    const observer = new ResizeObserver(([entry]) => setPreviewSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(preview.current);
    return () => observer.disconnect();
  }, [result]);
  const drag = useRef<Point>(undefined);
  const extend = tool === "Extend";
  const cropping = tool === "Crop";
  const exceedsProtectedSize = tool === "Edit background" && size.width * size.height > 4096 ** 2;
  const needsPrompt = operation?.fields.some((field) => field.id === "prompt" && field.required);
  const allowsCount = canvas && (tool === "AI edit" || tool === "Edit background" || tool === "Remix" || tool === "Regenerate") && operation?.fields.some((field) => field.id === "num_images");
  const width = size.width + insets.left + insets.right;
  const height = size.height + insets.top + insets.bottom;
  const ready = Boolean(size.width && !exceedsProtectedSize && !draft && !busy && (!needsPrompt || prompt.trim()) &&
    (tool !== "Select area" || mask) && (tool !== "Reframe" || options.resolution) &&
    (tool !== "Upscale" || Math.max(width, height) * Number(options.upscale_factor) <= 8192) &&
    (!extend || ((width > size.width || height > size.height) && Math.max(width, height) <= 2048 && Math.min(width, height) >= 256 && Math.max(width, height) <= Math.min(width, height) * 6)) &&
    (!cropping || (crop && crop.width >= 1 && crop.height >= 1)));
  const scale = Math.min(previewSize.width / (width || 1), 48 * (window.innerHeight / 100) / (height || 1));
  const changed = () => { setQuote(""); setError(""); };

  async function prepare() {
    const inputs: ReplaySettings["inputs"] = replay ? { ...replay.inputs } : { image: source };
    if (allowsCount) inputs.num_images = count;
    if (tool === "Edit background") inputs.context_window = "none";
    if (needsPrompt || tool === "Regenerate" && prompt.trim()) inputs.prompt = prompt.trim();
    if (references.length) inputs.reference_images = references;
    if (mask) inputs.mask = mask;
    if (tool === "Reframe") inputs.resolution = options.resolution;
    if (tool === "Remix" && !autoStrength) inputs.image_weight = options.image_weight;
    if (tool === "Upscale") inputs.upscale_factor = `x${options.upscale_factor}`;
    const key = JSON.stringify([inputs, insets]);
    if (prepared.current?.key === key) return prepared.current.request;
    if (extend) {
      inputs.context_window = "none";
      inputs.quality = "very_low";
      const original = await loadImage(source);
      const padded = surface(width, height);
      padded.context.fillStyle = "#808080";
      padded.context.fillRect(0, 0, width, height);
      padded.context.drawImage(original, insets.left, insets.top);
      const region = surface(width, height);
      region.context.fillStyle = "#fff";
      region.context.fillRect(0, 0, width, height);
      region.context.fillStyle = "#000";
      region.context.fillRect(insets.left, insets.top, size.width, size.height);
      [inputs.image, inputs.mask] = await Promise.all([
        saveRaster(padded.canvas, "extend-source.png"), saveRaster(region.canvas, "extend-mask.png"),
      ]);
    }
    const request = { operation: operation?.path ?? studioTools[tool], inputs };
    prepared.current = { key, request };
    return request;
  }

  async function process(kind: "quote" | "run") {
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      if (cropping && crop) {
        const original = await loadImage(source);
        const patch = {
          x: Math.floor(crop.x), y: Math.floor(crop.y),
          width: Math.max(1, Math.floor(crop.width)), height: Math.max(1, Math.floor(crop.height)),
        };
        const { canvas, context } = surface(patch.width, patch.height);
        context.drawImage(original, -patch.x, -patch.y);
        setResult({ paths: [await saveRaster(canvas, "cropped-image.png", true)] });
        return;
      }
      if (!operation) throw new Error("This tool is unavailable.");
      const request = await prepare();
      if (kind === "quote") {
        const price = await getImageQuote(request.operation, request.inputs, readIdeogramApiKey());
        if (price?.kind !== "priced") throw new Error(price?.detail ?? "Ideogram returned no price.");
        const format = (micros: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 6 }).format(micros / 1e6);
        setQuote(`${price.estimated ? "Estimated " : ""}${format(price.micros)}${price.ceiling === undefined ? "" : ` (up to ${format(price.ceiling)})`}`);
        return;
      }
      const submission = { id: crypto.randomUUID(), request, tool, source, size, insets };
      storeDraft(submission);
      setDraft(submission);
      await watchJob(submission, "enqueue");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not complete the edit.");
    } finally { setBusy(false); }
  }

  async function watchJob(submission: StudioDraft, action: "enqueue" | "recover" | "list") {
    const controller = new AbortController();
    polling.current?.abort();
    polling.current = controller;
    setBusy(true);
    setError("");
    try {
      const value = await collectStudioJob(submission, action, controller.signal);
      const operation = imageOperation(submission.request.operation);
      if (!operation) throw new Error("This Studio operation is unavailable.");
      const output = imageResult(operation, value);
      let path = String(output.output);
      let paths = Array.isArray(output.images) && output.images.length ? output.images : [path];
      if (submission.tool !== "Extend") {
        paths.forEach((asset) => recordStudioResult(asset, String(submission.request.inputs.prompt ?? submission.tool), submission.request));
      } else {
        const { size, insets } = submission;
        const width = size.width + insets.left + insets.right;
        const height = size.height + insets.top + insets.bottom;
        const [original, generated] = await Promise.all([loadImage(submission.source), loadImage(path)]);
        if (generated.naturalWidth !== width || generated.naturalHeight !== height) throw new Error("Ideogram returned an unexpected canvas size.");
        const { canvas, context } = surface(width, height);
        context.drawImage(generated, 0, 0);
        context.clearRect(insets.left, insets.top, size.width, size.height);
        context.drawImage(original, insets.left, insets.top);
        controller.signal.throwIfAborted();
        path = await saveRaster(canvas, "extended-image.png", true);
        paths = [path];
      }
      if (controller.signal.aborted) return;
      setSelected(0);
      setResult({ paths, blocks: output.blocks });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not collect the Studio result.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function drawCrop(event: PointerEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const point = {
      x: Math.max(0, Math.min(width, (event.clientX - box.left) * width / box.width)),
      y: Math.max(0, Math.min(height, (event.clientY - box.top) * height / box.height)),
    };
    if (event.type === "pointerdown") {
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = point;
    }
    const start = drag.current;
    if (start) setCrop({ x: Math.min(start.x, point.x), y: Math.min(start.y, point.y), width: Math.abs(start.x - point.x), height: Math.abs(start.y - point.y) });
    if (event.type === "pointerup") drag.current = undefined;
  }

  function startExtend(event: PointerEvent<HTMLButtonElement>, edge: Edge) {
    const vertical = edge === "top" || edge === "bottom";
    const direction = edge === "top" || edge === "left" ? -1 : 1;
    const origin = vertical ? event.clientY : event.clientX;
    const value = insets[edge];
    const maximum = 2048 - (vertical ? height : width) + value;
    const surface = event.currentTarget;
    surface.setPointerCapture(event.pointerId);
    const move = (event: globalThis.PointerEvent) => {
      const delta = (vertical ? event.clientY : event.clientX) - origin;
      changed();
      setInsets((current) => ({ ...current, [edge]: Math.max(0, Math.min(maximum, Math.round(value + delta * direction / scale))) }));
    };
    surface.addEventListener("pointermove", move);
    surface.addEventListener("lostpointercapture", () => surface.removeEventListener("pointermove", move), { once: true });
  }

  return <ComposerDialog label={tool} className="studio-tool-dialog" close={() => { if (!busy || draft) close(); }}>
    {result ? <>
      <img className="studio-tool-result" src={result.paths[selected]} alt="Edited image" />
      {result.paths.length > 1 && <div className="panel-actions" aria-label="Choose an image">
        {result.paths.map((_, index) => <button type="button" key={index} aria-pressed={index === selected}
          onClick={() => setSelected(index)}>Result {index + 1}</button>)}
      </div>}
      <div className="panel-actions">
        <button type="button" onClick={() => void apply(result.paths[selected], result.blocks, size, extend ? { ...insets, width, height } : undefined)}>Apply to layout</button>
        <button type="button" onClick={() => {
          storeDraft(undefined); setDraft(undefined); setResult(undefined);
        }}>Back to settings</button>
      </div>
    </> : draft ? <>
      <p role="status">{busy ? "Waiting for the Studio queue. You can close this window and return to the result." : "This run is saved in the Studio queue."}</p>
      {!busy && <div className="panel-actions">
        <button type="button" onClick={() => void watchJob(draft, "list")}>Check result</button>
        <button type="button" onClick={() => void watchJob(draft, "recover")}>Resume accepted job</button>
        <button type="button" onClick={() => {
          if (confirm("Detach this run from the editor? An accepted Ideogram generation can still finish.")) {
            storeDraft(undefined); setDraft(undefined); setError("");
          }
        }}>Detach run</button>
      </div>}
    </> : <>
      <div ref={preview} className="studio-tool-preview">
        <div className={extend ? "studio-extend-frame" : "studio-crop-frame"}
          style={scale > 0 ? { width: width * scale, height: height * scale } : {}}>
          <img src={source} alt="Source image" draggable={false} style={extend && scale > 0
            ? { width: size.width * scale, height: size.height * scale, left: insets.left * scale, top: insets.top * scale } : undefined}
            onLoad={(event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => setError("Could not open the source image.")}
            {...(cropping && !busy && { onPointerDown: drawCrop, onPointerMove: drawCrop, onPointerUp: drawCrop, onLostPointerCapture: () => { drag.current = undefined; } })} />
          {cropping && crop && <div className="studio-crop-selection" style={{
            left: crop.x * scale, top: crop.y * scale, width: crop.width * scale, height: crop.height * scale,
          }} />}
          {extend && scale > 0 && edges.map((edge) => <button className={`studio-extend-handle ${edge}`} key={edge}
            disabled={busy} type="button" aria-label={`Drag ${edge} edge`} onPointerDown={(event) => startExtend(event, edge)} />)}
        </div>
      </div>
      {exceedsProtectedSize && <p className="node-error">Use a layout of 16.7 megapixels or less to keep the original dimensions.</p>}
      {cropping && size.width > 0 && <>
        <p>Drag a rectangle over the area to keep, or enter its pixel bounds.</p>
        <div className="layer-settings">
          {(["x", "y", "width", "height"] as const).map((field) => {
            const full = crop ?? { x: 0, y: 0, width, height };
            return <label key={field} className="field-label">{field} (px)
              <input className="node-input" type="number" min={field === "width" || field === "height" ? 1 : 0}
                value={Math.round(full[field])} disabled={busy} onChange={(event) => {
                  const value = event.target.valueAsNumber;
                  if (!Number.isInteger(value)) return;
                  const next = { ...full, [field]: value };
                  next.x = Math.max(0, Math.min(width - 1, next.x));
                  next.y = Math.max(0, Math.min(height - 1, next.y));
                  next.width = Math.max(1, Math.min(width - next.x, next.width));
                  next.height = Math.max(1, Math.min(height - next.y, next.height));
                  setCrop(next);
                }} />
            </label>;
          })}
        </div>
      </>}
      {extend && <div className="layer-settings">{edges.map((edge) => <label key={edge} className="field-label">{edge} padding (px)
        <input className="node-input" type="number" min={0} step={1} disabled={busy} value={insets[edge]}
          onChange={(event) => {
            const amount = event.target.valueAsNumber;
            if (!Number.isInteger(amount)) return;
            changed(); setInsets({ ...insets, [edge]: Math.max(0, Math.min(2048, amount)) });
          }} />
      </label>)}<span>{width} × {height} px · 256–2048 px per side · up to 6:1</span></div>}
      {(needsPrompt || tool === "Regenerate") && <label className="field-label">{extend ? "What should fill the new space?" : "Describe the edit"}
        <textarea className="node-textarea compact" maxLength={10000} disabled={busy} value={prompt}
          onChange={(event) => { changed(); setPrompt(event.target.value); }} />
      </label>}
      {!busy && (tool === "AI edit" || tool === "Select area") &&
        <div className="panel-actions"><LibraryButton label={references.length ? `References (${references.length})` : "Add references"}
          maximum={tool === "Select area" ? 3 : 4} rasterOnly pick={(images) => { changed(); setReferences(images.map(({ path }) => path)); }} />
          {references.length > 0 && <button type="button" onClick={() => { changed(); setReferences([]); }}>Clear references</button>}
        </div>}
      {!busy && tool === "Select area" && <MaskPainter sourceAsset={source} allowMagicSelect={false}
        save={(value) => { changed(); setMask(value ?? ""); }} description={mask ? "Selection ready" : undefined} />}
      {allowsCount && <label className="field-label">Count
        <select className="node-select" value={count} disabled={busy} onChange={(event) => {
          changed(); setCount(Number(event.target.value));
        }}>{[1, 2, 3, 4].map((number) => <option key={number}>{number}</option>)}</select>
      </label>}
      {tool === "Remix" && <>
        <label className="layer-toggle"><input type="checkbox" checked={autoStrength} disabled={busy}
          onChange={(event) => { changed(); setAutoStrength(event.target.checked); }} /> Auto strength</label>
        {!autoStrength && <label className="field-label">Source strength · {options.image_weight}
          <input type="range" min={1} max={100} value={options.image_weight} disabled={busy}
            onChange={(event) => { changed(); setOptions({ ...options, image_weight: event.target.valueAsNumber }); }} />
        </label>}
      </>}
      {tool === "Upscale" && <label className="field-label">Scale
        <select className="node-select" value={options.upscale_factor} disabled={busy} onChange={(event) => {
          changed(); setOptions({ ...options, upscale_factor: event.target.value });
        }}>{[2, 4, 8].map((factor) => <option key={factor} value={factor}
          disabled={Math.max(width, height) * factor > 8192}>{factor}×</option>)}</select>
        {Math.max(width, height) * 2 > 8192 && <span className="node-description">This image is too large for a 2× upscale with Auto.</span>}
      </label>}
      {tool === "Reframe" && <label className="field-label">Resolution
        <select className="node-select" value={options.resolution} disabled={busy} onChange={(event) => {
          changed(); setOptions({ ...options, resolution: event.target.value });
        }}><option value="">Choose resolution</option>
          {operation?.fields.find((field) => field.id === "resolution")?.choices?.map((choice) =>
            <option key={String(choice)}>{String(choice)}</option>)}</select>
      </label>}
      <div className="panel-actions">
        {operation?.quote && <button type="button" disabled={!ready} onClick={() => void process("quote")}>Check price</button>}
        <button type="button" disabled={!ready} onClick={() => void process("run")}>{busy ? "Working…" : cropping ? "Crop image" : "Generate"}</button>
        {quote && <span role="status">{quote}</span>}
      </div>
    </>}
    {error && <p className="node-error" role="alert">{error}</p>}
  </ComposerDialog>;
}
