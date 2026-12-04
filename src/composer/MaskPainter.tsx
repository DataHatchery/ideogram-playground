import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { getStroke } from "perfect-freehand";
import { Check, EditPencil, Erase, FrameSelect, MagicWand, Redo, Square, Trash, Undo, ZoomIn, ZoomOut } from "iconoir-react";
import { ComposerDialog } from "./RunPanels";
import { uploadImageAsset } from "./image-assets";
import { ImageUploadControl } from "./ImageUploadControl";
import { NodeTextarea } from "./NodeTextarea";
import { editWindowError, parseEditRegion, type EditRegion } from "./edit-window";

type EditWindowSettings = { model: string; quality: unknown; value: unknown; editable: boolean };
type EditDraft = { contextWindow?: string; prompt?: string };

type Pointer = { x: number; y: number; pressure?: number };
type DrawTool = "brush" | "erase" | "rectangle" | "lasso";
type Gesture = { tool: DrawTool; points: Pointer[]; width: number; pointerId: number };
type MaskEdit = { kind: "path"; path: string; erase: boolean } | { kind: "image"; image: HTMLCanvasElement } | { kind: "clear" };
type MaskPainterProps = {
  save: (asset?: string, draft?: EditDraft) => void;
  sourceAsset?: string;
  existingMask?: string;
  description?: string;
  allowMagicSelect?: boolean;
  openOnMount?: boolean;
  acknowledgeOpen?: () => void;
  prompt?: string;
  promptLimit?: number;
  maskConflict?: (prompt?: string) => string | undefined;
  maskReadOnly?: boolean;
  hideLauncher?: boolean;
  editWindow?: EditWindowSettings;
};

function ToolButton({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="image-editor-tool" aria-label={label} title={label} aria-pressed={active} disabled={disabled} onClick={onClick}>
    {children}<span>{label}</span>
  </button>;
}

function pathFor({ tool, points, width }: Gesture, last: boolean) {
  const first = points[0];
  const end = points.at(-1)!;
  if (tool === "rectangle") return `M${first.x},${first.y}H${end.x}V${end.y}H${first.x}Z`;
  const outline = tool === "lasso" ? points.map(({ x, y }) => [x, y])
    : getStroke(points, { size: width, thinning: .35, simulatePressure: false, last });
  return outline.length ? `M${outline.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join("L")}Z` : "";
}

function drawMask(canvas: HTMLCanvasElement, edits: MaskEdit[]) {
  const context = canvas.getContext("2d")!;
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "white";
  for (const edit of edits) {
    context.globalCompositeOperation = edit.kind === "path" && edit.erase ? "destination-out" : "source-over";
    if (edit.kind === "clear") context.clearRect(0, 0, canvas.width, canvas.height);
    else if (edit.kind === "image") context.drawImage(edit.image, 0, 0);
    else context.fill(new Path2D(edit.path));
  }
}

async function loadSelection(url: string, width: number, height: number) {
  const image = new Image();
  image.src = url;
  await image.decode();
  if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error("The saved mask has a different size. Draw a new selection for this image.");
  const layer = document.createElement("canvas");
  layer.width = width;
  layer.height = height;
  const context = layer.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  for (let y = 0; y < height; y += 128) {
    const pixels = context.getImageData(0, y, width, Math.min(128, height - y));
    for (let index = 0; index < pixels.data.length; index += 4) {
      const opacity = pixels.data[index + 3] / 255;
      pixels.data[index + 3] = Math.round((pixels.data[index] + pixels.data[index + 1] + pixels.data[index + 2]) * opacity / 3);
      pixels.data[index] = 255;
      pixels.data[index + 1] = 255;
      pixels.data[index + 2] = 255;
    }
    context.putImageData(pixels, 0, y);
  }
  return layer;
}

export function MaskPainter({ save, sourceAsset, existingMask, description, allowMagicSelect = true, openOnMount, acknowledgeOpen,
  prompt, promptLimit, maskConflict, maskReadOnly = false, hideLauncher = false, editWindow }: MaskPainterProps) {
  const [source, setSource] = useState<File>();
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(Boolean(openOnMount));
  const [size, setSize] = useState(22);
  const [zoom, setZoom] = useState(100);
  const [mode, setMode] = useState<DrawTool | "wand" | "window">("brush");
  const [region, setRegion] = useState<EditRegion>();
  const [draft, setDraft] = useState<EditDraft>({});
  const windowBox = region ?? parseEditRegion(draft.contextWindow ?? editWindow?.value);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [maskLoadFailed, setMaskLoadFailed] = useState(false);
  const [history, setHistory] = useState<{ edits: MaskEdit[]; cursor: number }>({ edits: [], cursor: 0 });
  const hasSelection = history.cursor > 0 && history.edits[history.cursor - 1]?.kind !== "clear";
  const canvas = useRef<HTMLCanvasElement>(null);
  const outline = useRef<SVGPathElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const operation = useRef<AbortController | undefined>(undefined);
  const ready = Boolean(dimensions.width && !pending);

  useEffect(() => {
    if (openOnMount) {
      setOpen(true);
      acknowledgeOpen?.();
    }
  }, [openOnMount, acknowledgeOpen]);

  useEffect(() => {
    setDimensions({ width: 0, height: 0 });
    setHistory({ edits: [], cursor: 0 });
    setError("");
    setMaskLoadFailed(false);
    setPending(false);
    if (!open) return;
    const next = sourceAsset ?? (source && URL.createObjectURL(source));
    setUrl(next ?? "");
    return () => {
      operation.current?.abort();
      operation.current = undefined;
      if (!sourceAsset && next) URL.revokeObjectURL(next);
    };
  }, [open, source, sourceAsset]);

  useEffect(() => {
    if (!open || !dimensions.width || !existingMask) return;
    let live = true;
    setPending(true);
    void loadSelection(existingMask, dimensions.width, dimensions.height)
      .then((image) => { if (live) setHistory({ edits: [{ kind: "image", image }], cursor: 1 }); })
      .catch((failure: unknown) => {
        if (!live) return;
        setMaskLoadFailed(true);
        setError(failure instanceof Error ? failure.message : "Could not open the saved mask.");
      })
      .finally(() => { if (live) setPending(false); });
    return () => { live = false; };
  }, [open, dimensions.width, dimensions.height, existingMask]);

  useEffect(() => {
    if (canvas.current && dimensions.width) drawMask(canvas.current, history.edits.slice(0, history.cursor));
  }, [dimensions, history]);

  function commit(edit: MaskEdit) {
    setHistory(({ edits, cursor }) => ({ edits: [...edits.slice(0, cursor), edit], cursor: cursor + 1 }));
  }

  function close() {
    setRegion(undefined);
    setDraft({});
    operation.current?.abort();
    operation.current = undefined;
    gesture.current = undefined;
    setSource(undefined);
    setOpen(false);
    setMode("brush");
    setZoom(100);
    setPending(false);
  }

  function point(event: PointerEvent<HTMLCanvasElement>): Pointer {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * dimensions.width / box.width,
      y: (event.clientY - box.top) * dimensions.height / box.height,
      pressure: event.pointerType === "pen" ? event.pressure : .5,
    };
  }

  async function selectObject(at: Pointer) {
    if ((!source && !sourceAsset) || !ready) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    setError("");
    try {
      const image = sourceAsset ?? await uploadImageAsset(source!);
      const response = await fetch("/api/composer/run", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ operation: "fal:select", inputs: {
          image, x_percent: at.x / dimensions.width * 100, y_percent: at.y / dimensions.height * 100,
        } }),
      });
      const result = await response.json();
      if (!response.ok || typeof result.value?.output !== "string") throw new Error(result.error ?? "Selection failed.");
      const selection = await loadSelection(result.value.output, dimensions.width, dimensions.height);
      if (!controller.signal.aborted) commit({ kind: "image", image: selection });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Selection failed.");
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setPending(false);
      }
    }
  }

  function clearGesture() {
    gesture.current = undefined;
    outline.current?.removeAttribute("d");
  }


  async function exportMask() {
    const overlay = canvas.current;
    if (!ready || !overlay) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    setError("");
    try {
      const output = document.createElement("canvas");
      output.width = overlay.width;
      output.height = overlay.height;
      const context = output.getContext("2d", { willReadFrequently: true })!;
      context.fillStyle = "black";
      context.fillRect(0, 0, output.width, output.height);
      context.drawImage(overlay, 0, 0);
      const [top, left, bottom, right] = windowBox ?? [0, 0, output.height, output.width];
      let selected = false;
      let protectedArea = false;
      for (let y = 0; y < output.height && (windowBox || !(selected && protectedArea)); y += 128) {
        const pixels = context.getImageData(0, y, output.width, Math.min(128, output.height - y)).data;
        for (let i = 0; i < pixels.length && (windowBox || !(selected && protectedArea)); i += 4) {
          if (pixels[i] >= 128) {
            const x = (i / 4) % output.width;
            const row = y + Math.floor(i / 4 / output.width);
            if (x < left || x >= right || row < top || row >= bottom) {
              throw new Error("Part of the mask is outside the edit window. Enlarge the window, erase that part, or use Auto.");
            }
            selected = true;
          } else protectedArea = true;
        }
      }
      if (!selected || !protectedArea) throw new Error("Select part of the image and leave an area unselected.");
      if (maskReadOnly) {
        save(undefined, currentDraft());
        close();
        return;
      }
      const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("Could not encode the mask.");
      if (controller.signal.aborted) return;
      const asset = await uploadImageAsset(new File([blob], "mask.png", { type: "image/png" }), false);
      if (controller.signal.aborted) return;
      save(asset, currentDraft());
      close();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not save the mask.");
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        setPending(false);
      }
    }
  }

  function currentDraft(): EditDraft {
    return region && editWindow?.editable ? { ...draft, contextWindow: region.join(",") } : draft;
  }

  function finish() {
    const windowIssue = windowBox && editWindow ? editWindowError(windowBox, dimensions, editWindow.model, editWindow.quality) : undefined;
    const issue = maskLoadFailed && history.cursor === 0
      ? maskReadOnly ? "The connected mask could not be loaded. Check its source node."
        : "The saved mask could not be loaded. Draw a new selection or clear the saved mask."
      : windowIssue ?? (hasSelection ? maskConflict?.(draft.prompt) : undefined);
    if (issue) { setError(issue); return; }
    if (hasSelection) void exportMask();
    else { save(undefined, currentDraft()); close(); }
  }

  return <>
    {!sourceAsset && !open && <ImageUploadControl label="Open an image to edit" hint="PNG, JPEG or WebP · drop an image here"
      onUpload={([file]) => { if (file) { setSource(file); setOpen(true); } }} />}
    {description && <span className="node-description">{description}</span>}
    {sourceAsset && !hideLauncher && <button type="button" className="image-editor-launch nodrag" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <EditPencil aria-hidden="true" /> Open image editor
    </button>}
    {open && <ComposerDialog label="Image editor" className="image-editor-dialog" close={close}>
      {!source && !sourceAsset ? <div className="image-editor-empty">
        <ImageUploadControl label="Open an image to edit" hint="PNG, JPEG or WebP · up to 50 MB"
          onUpload={([file]) => { if (file) setSource(file); }} />
      </div> : <div className="image-editor">
        <div className="image-editor-canvas-column">
          <div className="image-editor-toolbar" aria-label="Image editor tools">
            {!maskReadOnly && <>
            <ToolButton label="Brush" active={mode === "brush"} disabled={pending} onClick={() => setMode("brush")}><EditPencil /></ToolButton>
            <ToolButton label="Erase" active={mode === "erase"} disabled={pending} onClick={() => setMode("erase")}><Erase /></ToolButton>
            {allowMagicSelect && <ToolButton label="Magic wand" active={mode === "wand"} disabled={pending} onClick={() => setMode("wand")}><MagicWand /></ToolButton>}
            <ToolButton label="Lasso" active={mode === "lasso"} disabled={pending} onClick={() => setMode("lasso")}><FrameSelect /></ToolButton>
            <ToolButton label="Rectangle" active={mode === "rectangle"} disabled={pending} onClick={() => setMode("rectangle")}><Square /></ToolButton>
            </>}
            {editWindow?.editable && <ToolButton label="Edit window" active={mode === "window"} disabled={pending}
              onClick={() => { setMode("window"); setError(""); }}><FrameSelect /></ToolButton>}
            {!maskReadOnly && (mode === "brush" || mode === "erase") && <label className="layer-toggle">Brush size
              <input type="range" min={3} max={120} value={size} onChange={(event) => setSize(event.target.valueAsNumber)} />
            </label>}
            {maskReadOnly ? <span className="mask-help">Mask supplied by a connected node</span> : <>
            <span className="image-editor-toolbar-divider" />
            <ToolButton label="Undo" disabled={!ready || !history.cursor || pending} onClick={() => setHistory((value) => ({ ...value, cursor: value.cursor - 1 }))}><Undo /></ToolButton>
            <ToolButton label="Redo" disabled={!ready || history.cursor === history.edits.length || pending}
              onClick={() => setHistory((value) => ({ ...value, cursor: value.cursor + 1 }))}><Redo /></ToolButton>
            <ToolButton label="Clear selection" disabled={!ready || (!history.cursor && !maskLoadFailed)} onClick={() => {
              setError("");
              commit({ kind: "clear" });
            }}><Trash /></ToolButton>
            </>}
          </div>
          <div className="image-editor-stage-wrap">
            <div className="mask-scroll">
              <div className="mask-stage" style={dimensions.width ? {
                width: `min(${zoom}cqw, ${zoom * dimensions.width / dimensions.height}cqh)`,
                aspectRatio: `${dimensions.width} / ${dimensions.height}`,
              } : undefined}>
                <img src={url || undefined} alt="Source image to edit" draggable={false} onLoad={(event) => {
                  const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
                  if (!width || !height || width * height > 67_108_864) setError("Use an image under 67 megapixels.");
                  else setDimensions({ width, height });
                }} onError={() => setError("Could not open the source image.")} />
                <canvas ref={canvas} width={dimensions.width} height={dimensions.height} aria-label="Paint selected regions"
                  onPointerDown={(event) => {
                  if (!ready || gesture.current || (maskReadOnly && mode !== "window")) return;
                    const first = point(event);
                    if (mode === "wand") { void selectObject(first); return; }
                    setError("");
                    event.currentTarget.setPointerCapture(event.pointerId);
                    gesture.current = { tool: mode === "window" ? "rectangle" : mode, points: [first], width: size * dimensions.width / event.currentTarget.clientWidth,
                      pointerId: event.pointerId };
                    outline.current?.setAttribute("d", pathFor(gesture.current, false));
                  }} onPointerMove={(event) => {
                    const current = gesture.current;
                    if (!current || current.pointerId !== event.pointerId) return;
                    current.points.push(point(event));
                    outline.current?.setAttribute("d", pathFor(current, false));
                  }} onPointerUp={(event) => {
                    const current = gesture.current;
                    if (!current || current.pointerId !== event.pointerId) return;
                    const end = point(event);
                    current.points.push(end);
                    if (mode === "window") {
                      const first = current.points[0];
                      const x = (value: number) => Math.round(Math.max(0, Math.min(dimensions.width, value)));
                      const y = (value: number) => Math.round(Math.max(0, Math.min(dimensions.height, value)));
                      setRegion([y(Math.min(first.y, end.y)), x(Math.min(first.x, end.x)),
                        y(Math.max(first.y, end.y)), x(Math.max(first.x, end.x))]);
                    } else commit({ kind: "path", path: pathFor(current, true), erase: current.tool === "erase" });
                    clearGesture();
                  }} onLostPointerCapture={clearGesture} />
                {dimensions.width > 0 && <svg aria-hidden="true" className="mask-outline" viewBox={`0 0 ${dimensions.width} ${dimensions.height}`}>
                  {windowBox && <rect x={windowBox[1]} y={windowBox[0]} width={Math.max(0, windowBox[3] - windowBox[1])}
                    height={Math.max(0, windowBox[2] - windowBox[0])} fill="none" stroke="#facc15" vectorEffect="non-scaling-stroke" />}
                  <path ref={outline} fill={mode === "erase" ? "#ffdb4660" : "#7366ff80"} stroke={mode === "erase" ? "#ffdb46" : "#ac9bff"}
                    vectorEffect="non-scaling-stroke" />
                </svg>}
              </div>
            </div>
          </div>
          <div className="image-editor-zoom">
            <button type="button" aria-label="Zoom out" title="Zoom out" disabled={zoom <= 100} onClick={() => setZoom((value) => Math.max(100, value - 25))}><ZoomOut /></button>
            <input aria-label="Zoom" type="range" min={100} max={300} step={25} value={zoom} onChange={(event) => setZoom(event.target.valueAsNumber)} />
            <span>{zoom}%</span>
            <button type="button" aria-label="Zoom in" title="Zoom in" disabled={zoom >= 300} onClick={() => setZoom((value) => Math.min(300, value + 25))}><ZoomIn /></button>
          </div>
        </div>
        <aside className="image-editor-sidebar">
          <div className="image-editor-sidebar-heading"><strong>Edit image</strong><span>{dimensions.width ? `${dimensions.width} × ${dimensions.height}` : "Loading image…"}</span></div>
          {prompt !== undefined && <label className="field-label image-editor-prompt">Describe the change
            <NodeTextarea className="node-textarea nodrag nowheel" value={draft.prompt ?? prompt} maxLength={promptLimit} placeholder="Change the jacket to red leather…"
              onChange={(event) => setDraft((current) => ({ ...current, prompt: event.target.value }))} />
          </label>}
          <div className="image-editor-selection-card">
            <strong>{hasSelection ? "Mask active" : windowBox ? "Edit window only" : "Whole image"}</strong>
            <span>{windowBox ? "Keep the entire mask inside the yellow edit window." :
              hasSelection ? "The mask marks the area to change." : "The edit can apply across the image."}</span>
          </div>
          {error && <p className="node-error" role="alert">{error}</p>}
          <div className="image-editor-sidebar-actions">
            {mode === "window" && editWindow?.editable && <>
              <span className="mask-help">Drag a rectangle for the working area. Done saves the window and mask together.</span>
              {(windowBox || (draft.contextWindow ?? editWindow.value) === "none") &&
                <button type="button" onClick={() => {
                  setDraft((current) => ({ ...current, contextWindow: "auto" }));
                  setRegion(undefined);
                  setError("");
                }}>Reset to automatic window</button>}
              <button type="button" onClick={() => {
                setDraft((current) => ({ ...current, contextWindow: "none" }));
                setRegion(undefined);
                setError("");
              }}>Use whole image as working area</button>
            </>}
            <button type="button" className="image-editor-done" disabled={!ready || pending} onClick={finish}>
              <Check aria-hidden="true" /> {pending ? "Saving…" : "Done"}
            </button>
            <button type="button" className="image-editor-cancel" disabled={pending} onClick={close}>Cancel</button>
          </div>
        </aside>
      </div>}
    </ComposerDialog>}
  </>;
}
