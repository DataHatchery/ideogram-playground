import { useContext, useEffect, useRef, useState, type PointerEvent } from "react";
import { StudioTool, studioRequest, type StudioToolName, type StudioDraft } from "./StudioTool";
import { ComposerDialog } from "./RunPanels";
import {
  extractedTextLayers, fontFamilies, newImageLayer, newTextLayer, parseComposeLayout,
  type ComposeLayer, type ComposeLayout, type ImageLayer,
} from "./compose-layout";
import { useNodeInputs } from "./use-node-inputs";
import { NodeRuntimeContext } from "./Nodes";
import { useImageLibrary } from "./asset-library";
import { LibraryButton } from "./LibraryButton";
import { uploadImageAsset } from "./image-assets";
import { standardImageAccept } from "./media-formats";
import { ImageUploadControl } from "./ImageUploadControl";

type LayoutVersion = { id: string; name: string; layout: ComposeLayout };
type LayoutVersions = { activeId: string; items: LayoutVersion[] };

function readVersions(value: unknown, initial: ComposeLayout): LayoutVersions {
  if (value && typeof value === "object" && "items" in value && Array.isArray(value.items)) {
    const items = value.items.slice(0, 20).flatMap((item: Partial<LayoutVersion> | null) => {
      if (typeof item?.id !== "string" || typeof item.name !== "string") return [];
      try { return [{ id: item.id, name: item.name, layout: parseComposeLayout(item.layout) }]; }
      catch { return []; }
    });
    const activeId = "activeId" in value && items.some((item) => item.id === value.activeId) ? String(value.activeId) : items[0]?.id;
    if (activeId) return { activeId, items };
  }
  return { activeId: "original", items: [{ id: "original", name: "Version 1", layout: initial }] };
}

function useDimensions(url: string) {
  const [dimensions, setDimensions] = useState({ url: "", width: 0, height: 0 });
  useEffect(() => {
    if (!url) return;
    const image = new Image();
    image.onload = () => setDimensions({ url, width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => setDimensions({ url, width: 0, height: 0 });
    image.src = url;
    return () => { image.onload = null; image.onerror = null; };
  }, [url]);
  return dimensions.url === url ? dimensions : undefined;
}

export function ComposeEditorButton({ id, settings, versions, save, openOnMount, acknowledgeOpen }: {
  id: string; settings: unknown; versions: unknown; openOnMount: boolean; acknowledgeOpen?: () => void; save: (layout: ComposeLayout, versions: LayoutVersions) => void;
}) {
  const { flowId } = useContext(NodeRuntimeContext);
  const [open, setOpen] = useState(openOnMount);
  useEffect(() => {
    if (openOnMount) {
      setOpen(true);
      acknowledgeOpen?.();
    }
  }, [openOnMount, acknowledgeOpen]);
  const { values } = useNodeInputs(id, settings);
  const background = typeof values.background === "string" ? values.background : "";
  const foregroundUrl = typeof values.foreground === "string" ? values.foreground : "";
  const dimensions = useDimensions(open ? background : "");
  const foreground = useDimensions(open ? foregroundUrl : "");
  const loading = background && (!dimensions || (foregroundUrl && !foreground));
  return <>
    <button className="node-input nodrag" type="button" onClick={() => setOpen(true)}>Open layer editor</button>
    {open && <ComposerDialog label="Layer editor" className="layer-editor-dialog" close={() => setOpen(false)}>
      {dimensions?.width && !loading ? <ComposeEditor key={`${flowId}:${id}`} storageId={`${flowId}:${id}`} values={values} width={dimensions.width} height={dimensions.height}
        foreground={foreground?.width ? foreground : undefined} savedVersions={versions}
        save={save} close={() => setOpen(false)} />
        : <p>{loading ? "Loading images…" : background ? "The background image could not be opened." : "Upload a background or run its upstream node first."}</p>}
    </ComposerDialog>}
  </>;
}

function initialLayers(values: Record<string, unknown>, width: number, height: number, foreground?: { width: number; height: number }) {
  if (values.layout !== undefined) {
    try { return parseComposeLayout(values.layout).layers; }
    catch { return []; }
  }
  const count = Array.isArray(values.overlays) ? values.overlays.length : typeof values.overlays === "string" ? 1 : 0;
  const layers: ComposeLayer[] = [...Array.from({ length: Math.min(count, 20) }, (_, index) => newImageLayer(index)),
    ...extractedTextLayers(values.text_blocks, width, height)];
  if (typeof values.foreground === "string") {
    const scale = Number(values.scale_percent ?? 100);
    const clamp = (value: number) => Math.max(.1, Math.min(100, value));
    const layer = newImageLayer("foreground", clamp(foreground ? foreground.width / width * scale : scale),
      clamp(foreground ? foreground.height / height * scale : scale));
    layer.x = Math.min(100, Number(values.x ?? 0) * 100 / width);
    layer.y = Math.min(100, Number(values.y ?? 0) * 100 / height);
    layers.unshift(layer);
  }
  if (typeof values.headline === "string" && layers.length < 20) {
    const headline = newTextLayer(values.headline);
    headline.name = "Connected headline";
    headline.bindHeadline = true;
    headline.size = Math.max(.5, Math.min(100, Number(values.text_size ?? 48) * 100 / width));
    if (typeof values.text_color === "string" && /^#[a-f\d]{6}$/i.test(values.text_color)) headline.color = values.text_color;
    layers.push(headline);
  }
  return layers.slice(0, 20);
}

type ToolJob = { draft: StudioDraft; versionId: string; layerId?: string };
function readToolJob(key: string): ToolJob | undefined {
  try {
    const item = JSON.parse(localStorage.getItem(key) ?? "null") as ToolJob | null;
    if (item && /^[a-f\d-]{36}$/i.test(item.draft?.id) && typeof item.versionId === "string") return item;
  } catch { /* An invalid stored job does not prevent editing. */ }
}

function ComposeEditor({ storageId, values, width, height, foreground, savedVersions, save, close }: {
  storageId: string; values: Record<string, unknown>; width: number; height: number; foreground?: { width: number; height: number };
  savedVersions: unknown; save: (layout: ComposeLayout, versions: LayoutVersions) => void; close: () => void;
}) {
  const [versions, setVersions] = useState(() => readVersions(savedVersions, { layers: initialLayers(values, width, height, foreground) }));
  const [layers, setLayers] = useState(() => versions.items.find((item) => item.id === versions.activeId)!.layout.layers);
  const [compareId, setCompareId] = useState("");
  const [selected, setSelected] = useState(layers.at(-1)?.id ?? "");
  const [group, setGroup] = useState<string[]>([]);
  const [zoom, setZoom] = useState(100);
  const [panMode, setPanMode] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const pan = useRef<{ left: number; top: number; x: number; y: number }>(undefined);
  const [, updateHistory] = useState(0);
  const history = useRef<{ past: LayoutVersions[]; next: LayoutVersions[]; group?: string }>({ past: [], next: [] });
  const jobKey = `ideogram-playground.studio-job.v1:${storageId}`;
  const [job, setJob] = useState(() => readToolJob(jobKey));
  const [tool, setTool] = useState<{ name: StudioToolName; source: string; layer?: ImageLayer; draft?: StudioDraft }>();
  const [error, setError] = useState("");
  const [uploading, setUploading] = useState(false);
  const [exportFormat, setExportFormat] = useState("png");
  const [exportSize, setExportSize] = useState(0);
  const [fontSearch, setFontSearch] = useState("");
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ items: ComposeLayer[]; x: number; y: number; recorded?: true }>(undefined);
  const selectedIds = group.length ? group : selected ? [selected] : [];
  const active = layers.find((layer) => layer.id === selected);
  const activeVersion = versions.items.find((item) => item.id === versions.activeId)!;
  const protectedLayers = layers.filter((layer) => layer.locked);
  function storeDraft(draft?: StudioDraft) {
    if (!draft) {
      localStorage.removeItem(jobKey);
      setJob(undefined);
      return;
    }
    const layout = parseComposeLayout(currentLayout());
    const saved = { ...versions, items: versionItems(layout) };
    const next = { draft, versionId: activeVersion.id, layerId: tool?.layer?.id };
    save(layout, saved);
    localStorage.setItem(jobKey, JSON.stringify(next));
    setJob(next);
  }
  function reopenJob() {
    if (!job) return;
    const version = versions.items.find((item) => item.id === job.versionId);
    const layer = (version?.id === activeVersion.id ? layers : version?.layout.layers)?.find((item) => item.id === job.layerId);
    if (!version || (job.layerId && (layer?.kind !== "image" || layer.locked))) {
      setError("The Studio job’s original version or layer is unavailable.");
      return;
    }
    switchVersion(version.id);
    setTool({ name: job.draft.tool, source: job.draft.source, layer: layer?.kind === "image" ? layer : undefined, draft: job.draft });
  }
  const background = activeVersion.layout.background ?? String(values.background);
  const library = useImageLibrary();
  const canRegenerate = library.images.some((item) => item.path === background && item.replay?.operation.startsWith("/v2/image/generate/"));
  const dimensions = useDimensions(activeVersion.layout.background ?? "");
  const canvasWidth = dimensions?.width || width;
  const canvasHeight = dimensions?.height || height;
  const comparison = versions.items.find((item) => item.id === compareId && item.id !== versions.activeId);
  const comparisonDimensions = useDimensions(comparison?.layout.background ?? "");
  const imageSources = typeof values.overlays === "string" ? [values.overlays] : Array.isArray(values.overlays) ? values.overlays : [];
  function currentLayout(): ComposeLayout {
    return { ...activeVersion.layout, layers };
  }
  function selectLayer(id: string, extend = false) {
    if (extend && id) {
      const next = selectedIds.includes(id) ? selectedIds.filter((item) => item !== id) : [...selectedIds, id];
      setGroup(next.length > 1 ? next : []);
      setSelected(next.at(-1) ?? "");
      return;
    }
    setSelected(id);
    setGroup([]);
  }
  function captured(): LayoutVersions {
    return { ...versions, items: versionItems(currentLayout()) };
  }
  function checkpoint(group?: string) {
    const state = history.current;
    if (group && state.group === group) return;
    state.past = [...state.past.slice(-49), captured()];
    state.next = [];
    state.group = group;
    updateHistory((value) => value + 1);
  }
  function navigateHistory(redo = false) {
    if (uploading || job) return;
    const state = history.current;
    const target = redo ? state.next : state.past;
    const next = target.at(-1);
    if (!next) return;
    const layout = next.items.find((item) => item.id === next.activeId)!.layout;
    try { save(parseComposeLayout(layout), next); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not save layout history."); return; }
    (redo ? state.past : state.next).push(captured());
    target.pop();
    state.group = undefined;
    setVersions(next);
    setLayers(layout.layers);
    selectLayer("");
    updateHistory((value) => value + 1);
  }
  function resetZoom() {
    setZoom(100);
    viewport.current?.scrollTo(0, 0);
  }
  async function withCanvas(use: (source: string) => void | Promise<void>, flatten = true, layout = currentLayout()) {
    if (uploading) return;
    setUploading(true);
    setError("");
    try {
      const rendered = flatten ? await studioRequest({ operation: "local:compose",
        inputs: { ...values, layout } as Parameters<typeof studioRequest>[0]["inputs"] }) : undefined;
      const flattened = rendered?.value ? (rendered.value as Record<string, unknown>).output : background;
      if (typeof flattened !== "string") throw new Error("Could not render the current layout.");
      await use(flattened);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not render the current layout.");
    } finally { setUploading(false); }
  }
  function openTool(name: StudioToolName, layer?: ImageLayer) {
    if (job) { reopenJob(); return; }
    if (layer?.locked) return;
    if (layer) {
      const source = picture(layer.source);
      if (source) setTool({ name, source, layer });
    } else if (name === "Edit background") {
      void withCanvas((source) => setTool({ name, source }), true,
        { ...currentLayout(), layers: layers.filter((item) => !item.locked) });
    } else void withCanvas((source) => setTool({ name, source }), name !== "Regenerate");
  }
  function downloadVersion() {
    void withCanvas(async (source) => {
      const size = exportSize && exportSize < Math.max(canvasWidth, canvasHeight) ? exportSize : 0;
      const result = await studioRequest({ operation: "local:export-image", inputs: {
        image: source, format: exportFormat, ...(size && (canvasWidth >= canvasHeight ? { width: size } : { height: size })),
      } });
      const asset = (result.value as { output?: unknown } | undefined)?.output;
      if (typeof asset !== "string") throw new Error("Could not export this version.");
      const link = document.createElement("a");
      link.href = asset;
      link.download = `studio-version.${exportFormat === "jpeg" ? "jpg" : exportFormat}`;
      link.click();
    });
  }
  async function applyTool(output: string, blocks?: unknown, dimensions?: { width: number; height: number }, expansion?: { left: number; top: number; width: number; height: number }) {
    if (!tool) return;
    const layer = tool.layer;
    const position = layers.findIndex((item) => item.id === layer?.id);
    const text = dimensions ? extractedTextLayers(blocks, dimensions.width, dimensions.height) : [];
    try {
      let layout: ComposeLayout;
      let nextVersions: LayoutVersions;
      if (layer && position >= 0) {
        const next = [...layers];
        const available = 20 - layers.length;
        const region = { ...layer };
        if (dimensions && layer.fit === "contain") {
          const scale = Math.min(layer.width * canvasWidth / (100 * dimensions.width),
            layer.height * canvasHeight / (100 * dimensions.height));
          region.width = dimensions.width * scale * 100 / canvasWidth;
          region.height = dimensions.height * scale * 100 / canvasHeight;
          region.x += (layer.width - region.width) / 2;
          region.y += (layer.height - region.height) / 2;
        }
        const projected = text.slice(0, available).map((item) => ({
          ...item, x: Math.min(100, region.x + item.x * region.width / 100),
          y: Math.min(100, region.y + item.y * region.height / 100),
          width: Math.max(.1, item.width * region.width / 100), height: Math.max(.1, item.height * region.height / 100),
          size: Math.max(.5, item.size * region.width / 100), opacity: layer.opacity,
        }));
        const extended = expansion && dimensions ? {
          x: Math.max(0, region.x - expansion.left * region.width / dimensions.width),
          y: Math.max(0, region.y - expansion.top * region.height / dimensions.height),
          width: Math.min(100, region.width * expansion.width / dimensions.width),
          height: Math.min(100, region.height * expansion.height / dimensions.height),
        } : undefined;
        next.splice(position, 1, { ...layer, ...extended, source: output }, ...projected);
        layout = parseComposeLayout({ ...currentLayout(), layers: next });
        nextVersions = { ...versions, items: versionItems(layout) };
        if (text.length > available) setError("The 20-layer limit leaves some text blocks out of this version.");
      } else {
        const id = crypto.randomUUID();
        if (tool.name === "Edit background") {
          const candidate = new Image();
          candidate.src = output;
          await candidate.decode();
          if (candidate.naturalWidth !== canvasWidth || candidate.naturalHeight !== canvasHeight) {
            throw new Error("The result changed canvas size. The protected layout was kept at its original size.");
          }
        }
        layout = parseComposeLayout({ background: output, layers: tool.name === "Edit background" ? protectedLayers : text });
        nextVersions = { activeId: id, items: [...versionItems(currentLayout()), { id, name: tool.name, layout }] };
        selectLayer("");
      }
      checkpoint();
      save(layout, nextVersions);
      setVersions(nextVersions);
      setLayers(layout.layers);
      if (job) storeDraft(undefined);
      setTool(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the edit.");
      setTool(undefined);
    }
  }

  function versionItems(layout: ComposeLayout) {
    return versions.items.map((item) => item.id === versions.activeId ? { ...item, layout } : item);
  }
  function switchVersion(id: string) {
    const items = versionItems(currentLayout());
    const next = items.find((item) => item.id === id);
    if (uploading || !next || id === versions.activeId) return;
    checkpoint();
    setVersions({ activeId: id, items });
    setLayers(next.layout.layers);
    selectLayer("");
    if (compareId === id) setCompareId(versions.activeId);
  }
  function duplicateVersion() {
    if (uploading) return;
    const id = crypto.randomUUID();
    const used = new Set(versions.items.map((item) => item.name));
    let number = versions.items.length + 1;
    while (used.has(`Version ${number}`)) number++;
    checkpoint();
    setVersions({ activeId: id, items: [...versionItems(currentLayout()), { id, name: `Version ${number}`, layout: currentLayout() }] });
  }
  function removeVersion() {
    if (uploading || job?.versionId === versions.activeId) return;
    const items = versions.items.filter((item) => item.id !== versions.activeId);
    if (items.length === 0) return;
    const next = items[0];
    checkpoint();
    setVersions({ activeId: next.id, items });
    setLayers(next.layout.layers);
    selectLayer("");
    setCompareId("");
  }
  function change(id: string, patch: Partial<ComposeLayer>) {
    checkpoint(`${id}:${Object.keys(patch).join(",")}`);
    setLayers((current) => current.map((layer) => layer.id === id && !layer.locked ? { ...layer, ...patch } as ComposeLayer : layer));
  }
  async function toggleLock(layer: ComposeLayer) {
    if (job) { setError("Collect or detach the queued edit before changing protected layers."); return; }
    if (layer.locked) {
      checkpoint();
      setLayers((current) => current.map((item) => item.id === layer.id ? { ...item, locked: undefined } : item));
      return;
    }
    setUploading(true);
    setError("");
    try {
      let snapshot: ComposeLayer;
      if (layer.kind === "text") snapshot = {
        ...layer, locked: true, text: layer.bindHeadline ? String(values.headline ?? "") : layer.text, bindHeadline: undefined,
      };
      else {
        const image = picture(layer.source);
        if (!image) throw new Error("Connect or upload this layer’s image before locking it.");
        const result = await studioRequest({ operation: "local:export-image", inputs: { image, format: "png" } });
        const path = (result.value as { output?: unknown } | undefined)?.output;
        if (typeof path !== "string") throw new Error("Could not snapshot the layer image.");
        snapshot = { ...layer, source: path, locked: true };
      }
      checkpoint();
      setLayers((current) => current.map((item) => item.id === layer.id ? snapshot : item));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not lock this layer."); }
    finally { setUploading(false); }
  }
  function add(layer: ComposeLayer) {
    if (job || layers.length >= 20) return;
    checkpoint();
    setLayers((current) => [...current, layer]);
    selectLayer(layer.id);
  }
  function chooseImage(asset: string, replaceId?: string) {
    if (replaceId) change(replaceId, { source: asset });
    else add(newImageLayer(asset));
  }
  async function uploadLayers(files: File[], replaceId?: string) {
    const supported = files.filter((file) => standardImageAccept.split(",").includes(file.type));
    const available = replaceId ? 1 : 20 - layers.length;
    if (uploading || job || !available) return;
    if (!supported.length) {
      if (files.length) setError("Choose PNG, JPEG, or WebP images.");
      return;
    }
    setUploading(true);
    setError("");
    try {
      if (replaceId) chooseImage(await uploadImageAsset(supported[0]), replaceId);
      else {
        const assets: ImageLayer[] = [];
        for (const file of supported.slice(0, available)) assets.push(newImageLayer(await uploadImageAsset(file)));
        checkpoint();
        setLayers((current) => [...current, ...assets].slice(0, 20));
        selectLayer(assets.at(-1)!.id);
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not upload the layer image."); }
    finally { setUploading(false); }
  }
  function uploadControl(replaceId?: string) {
    return <ImageUploadControl multiple={!replaceId} disabled={uploading} accept={standardImageAccept}
      label={replaceId ? "Replace layer image" : "Upload image layer"}
      onUpload={(files) => uploadLayers(files, replaceId)} />;
  }
  function move(id: string, offset: number) {
    const index = layers.findIndex((layer) => layer.id === id);
    const target = index + offset;
    if (job || index < 0 || target < 0 || target >= layers.length || layers[index].locked || layers[target].locked) return;
    checkpoint();
    const next = [...layers];
    [next[index], next[target]] = [next[target], next[index]];
    setLayers(next);
  }
  function start(event: PointerEvent<HTMLButtonElement>, layer: ComposeLayer) {
    if (event.shiftKey || panMode) return;
    const moving = selectedIds.includes(layer.id) ? selectedIds : [layer.id];
    if (!selectedIds.includes(layer.id)) selectLayer(layer.id);
    if (layer.locked || job || uploading) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { items: layers.filter((item) => !item.locked && moving.includes(item.id)), x: event.clientX, y: event.clientY };
  }
  function reposition(event: PointerEvent<HTMLButtonElement>) {
    const state = drag.current;
    const box = stage.current?.getBoundingClientRect();
    if (!state || !box?.width || !box.height || (state.x === event.clientX && state.y === event.clientY && !state.recorded)) return;
    if (!state.recorded) { checkpoint(); state.recorded = true; }
    const round = (value: number) => Math.round(value * 10) / 10;
    const delta = (axis: "x" | "y", requested: number) =>
      Math.max(-Math.min(...state.items.map((item) => item[axis])), Math.min(100 - Math.max(...state.items.map((item) => item[axis])), requested));
    const dx = delta("x", (event.clientX - state.x) * 100 / box.width);
    const dy = delta("y", (event.clientY - state.y) * 100 / box.height);
    const original = new Map(state.items.map((item) => [item.id, item]));
    setLayers((current) => current.map((item) => {
      const origin = original.get(item.id);
      return origin ? { ...item, x: round(origin.x + dx), y: round(origin.y + dy) } : item;
    }));
  }
  function confirm() {
    try {
      const layout = parseComposeLayout(currentLayout());
      save(layout, { ...versions, items: versionItems(layout) });
      close();
    }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Invalid layout."); }
  }
  function picture(source: ImageLayer["source"]) {
    const value = source === "foreground" ? values.foreground : typeof source === "number" ? imageSources[source] : source;
    return typeof value === "string" ? value : undefined;
  }
  function preview(layout: ComposeLayout, editable: boolean) {
    const items = layout.layers;
    const source = layout.background ?? String(values.background);
    const previewWidth = editable ? canvasWidth : comparisonDimensions?.width || width;
    const previewHeight = editable ? canvasHeight : comparisonDimensions?.height || height;
    return <div className="layer-stage" ref={editable ? stage : undefined} onClick={(event) => { if (editable && !panMode && !(event.target as HTMLElement).closest("button")) selectLayer(""); }} style={{ aspectRatio: `${previewWidth} / ${previewHeight}`, width: `min(${editable ? zoom : 100}%, ${previewWidth / previewHeight * .6 * (editable ? zoom : 100)}dvh)` }}>
      <img className="layer-background" src={source} alt="Composition background" />
      {items.map((layer) => <button key={layer.id} type="button" className="layer-on-stage"
        disabled={!editable} aria-label={`Select ${layer.name}`} aria-pressed={editable && selectedIds.includes(layer.id)}
        style={{ left: `${layer.x}%`, top: `${layer.y}%`, width: `${layer.width}%`, height: `${layer.height}%` }}
        onClick={(event) => {
          if (event.shiftKey || event.detail === 0) selectLayer(layer.id, event.shiftKey);
        }} onPointerDown={(event) => start(event, layer)}
        onPointerMove={reposition} onPointerUp={(event) => { reposition(event); drag.current = undefined; }}
        onPointerCancel={() => { drag.current = undefined; }}>
        {layer.kind === "image" ? <img src={picture(layer.source)} alt="" draggable={false}
          style={{ objectFit: layer.fit, opacity: layer.opacity / 100 }} />
          : <span style={{ opacity: layer.opacity / 100, color: layer.color, fontSize: `${layer.size}cqw`,
            fontFamily: layer.family, textAlign: layer.align, fontWeight: layer.bold ? 700 : 400,
            fontStyle: layer.italic ? "italic" : "normal",
            textDecoration: [layer.underline && "underline", layer.strike && "line-through"].filter(Boolean).join(" "), lineHeight: layer.lineHeight, transform: `rotate(${layer.angle}deg)` }}>
            {layer.bindHeadline ? String(values.headline ?? "") : layer.text}
          </span>}
      </button>)}
    </div>;
  }
  return <div className="layer-editor" onBlur={(event) => {
    if ((event.target as HTMLElement).matches("input,textarea,select")) history.current.group = undefined;
  }} onKeyDown={(event) => {
    if ((event.target as HTMLElement).matches("input,textarea,select,[contenteditable=true]")) return;
    if ((event.metaKey || event.ctrlKey) && ["z", "y"].includes(event.key.toLowerCase())) {
      event.preventDefault();
      navigateHistory(event.shiftKey || event.key.toLowerCase() === "y");
    }
  }} onPaste={(event) => {
    if (event.clipboardData.files.length) {
      event.preventDefault();
      void uploadLayers(Array.from(event.clipboardData.files));
    }
  }}>

    <div className="layer-workspace" onDragOver={(event) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    }} onDrop={(event) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      void uploadLayers(Array.from(event.dataTransfer.files));
    }}>
      <div className={comparison ? "layer-comparison" : undefined}>
        <div>{comparison && <p>{activeVersion.name}</p>}
          <div className={`studio-viewport${panMode ? " is-panning" : ""}`} ref={viewport}
            onPointerDownCapture={(event) => {
              if (!panMode && event.button !== 1) return;
              event.preventDefault(); event.stopPropagation();
              const area = event.currentTarget;
              pan.current = { left: area.scrollLeft, top: area.scrollTop, x: event.clientX, y: event.clientY };
              area.setPointerCapture(event.pointerId);
            }} onPointerMove={(event) => {
              const start = pan.current;
              if (start) event.currentTarget.scrollTo(start.left + start.x - event.clientX, start.top + start.y - event.clientY);
            }} onLostPointerCapture={() => { pan.current = undefined; }}>
            {preview(currentLayout(), true)}
          </div>
        </div>
        {comparison && <div><p>{comparison.name}</p>{preview(comparison.layout, false)}</div>}
      </div>
      <div className="layer-versions" aria-label="Studio navigation">
        <button type="button" disabled={uploading || Boolean(job) || !history.current.past.length} onClick={() => navigateHistory()}>Undo edit</button>
        <button type="button" disabled={uploading || Boolean(job) || !history.current.next.length} onClick={() => navigateHistory(true)}>Redo edit</button>
        <button type="button" aria-pressed={panMode} onClick={() => setPanMode(!panMode)}>Pan</button>
        <label className="layer-toggle">Zoom <input type="range" min={50} max={300} step={10} value={zoom}
          onChange={(event) => setZoom(event.target.valueAsNumber)} /> {zoom}%</label>
        <button type="button" onClick={resetZoom}>Fit</button>
      </div>
      <div className="layer-versions" aria-label="Layout versions">
        {versions.items.map((item) => <button key={item.id} type="button" aria-pressed={item.id === versions.activeId}
          onClick={() => switchVersion(item.id)}>{item.name || "Untitled version"}</button>)}
        <button type="button" disabled={uploading || versions.items.length >= 20} onClick={duplicateVersion}>Duplicate version</button>
      </div>
      <div className="layer-versions" aria-label="Export version">
        <select className="node-select" aria-label="Export format" value={exportFormat} onChange={(event) => setExportFormat(event.target.value)}>
          <option value="png">PNG</option><option value="jpeg">JPEG</option><option value="webp">WebP</option>
        </select>
        <select className="node-select" aria-label="Export size" value={exportSize < Math.max(canvasWidth, canvasHeight) ? exportSize : 0}
          onChange={(event) => setExportSize(Number(event.target.value))}>
          <option value={0}>Original · {canvasWidth} × {canvasHeight}</option>
          {[1024, 2048, 4096].filter((size) => size < Math.max(canvasWidth, canvasHeight)).map((size) =>
            <option key={size} value={size}>{size / 1024}K · {size} px long edge</option>)}
        </select>
        <button type="button" disabled={uploading} onClick={downloadVersion}>Download version</button>
      </div>
    </div>
    <div className="layer-inspector">
      <div className="layer-editor-actions">
        <input className="node-input" aria-label="Version name" disabled={Boolean(job)} value={activeVersion.name} maxLength={48}
          onChange={(event) => {
            checkpoint("version-name");
            setVersions({ ...versions, items: versions.items.map((item) =>
              item.id === versions.activeId ? { ...item, name: event.target.value } : item) });
          }} />
        <select className="node-select" aria-label="Compare version" value={comparison?.id ?? ""} onChange={(event) => setCompareId(event.target.value)}>
          <option value="">Compare version…</option>
          {versions.items.filter((item) => item.id !== versions.activeId).map((item) =>
            <option key={item.id} value={item.id}>{item.name || "Untitled version"}</option>)}
        </select>
        {versions.items.length > 1 && <button type="button" disabled={job?.versionId === activeVersion.id} onClick={removeVersion}>Remove version</button>}
      </div>
      <div className="layer-editor-actions">
        <button type="button" disabled={Boolean(job) || layers.length >= 20} onClick={() => add(newTextLayer())}>Add text</button>
        <select aria-label="Add image layer" className="node-select" value="" disabled={Boolean(job) || layers.length >= 20} onChange={(event) => {
          const value = event.target.value;
          if (value) add(newImageLayer(value === "foreground" ? value : Number(value)));
        }}>
          <option value="">Add image layer…</option>
          {typeof values.foreground === "string" && values.foreground && <option value="foreground">Foreground input</option>}
          {imageSources.map((_, index) => <option key={index} value={index}>Overlay {index + 1}</option>)}
        </select>
        {Boolean(values.text_blocks) && <button type="button" disabled={Boolean(job) || layers.length >= 20} onClick={() => {
          const recovered = extractedTextLayers(values.text_blocks, width, height).slice(0, 20 - layers.length);
          if (recovered.length) { checkpoint(); setLayers([...layers, ...recovered]); selectLayer(recovered[0].id); }
        }}>Import extracted text</button>}
      </div>
      {!job && layers.length < 20 && <div className="layer-editor-actions">
        {uploadControl()}
        <LibraryButton label="Add from library" maximum={1} rasterOnly pick={([image]) => chooseImage(image.path)} />
      </div>}
      <div className="layer-editor-actions">
        <button type="button" aria-pressed={!selected} onClick={() => selectLayer("")}>Canvas</button>
      </div>
      {job && <div className="layer-editor-actions"><button type="button" onClick={reopenJob}>Open queued Studio edit</button></div>}
      {!active && <div className="layer-editor-actions" aria-label="Canvas tools">
        {(protectedLayers.length ? ["Edit background"] as const : ["AI edit", "Extend", "Remix", "Reframe", "Layerize text"] as const).map((name) =>
          <button type="button" key={name} disabled={uploading || versions.items.length >= 20}
            onClick={() => void openTool(name)}>{name}</button>)}
        {!protectedLayers.length && canRegenerate && <button type="button" disabled={uploading || versions.items.length >= 20}
          onClick={() => void openTool("Regenerate")}>Regenerate</button>}
      </div>}
      <div className="layer-list" aria-label="Layers, front to back">
        {[...layers].reverse().map((layer) => <div key={layer.id} className="layer-list-row">
          <button type="button" aria-pressed={selectedIds.includes(layer.id)} onClick={(event) => selectLayer(layer.id, event.shiftKey)}>{layer.locked ? "🔒 " : ""}{layer.name}</button>
          <button type="button" aria-label={`Bring ${layer.name} forward`} onClick={() => move(layer.id, 1)}>↑</button>
          <button type="button" aria-label={`Send ${layer.name} backward`} onClick={() => move(layer.id, -1)}>↓</button>
        </div>)}
      </div>
      {group.length > 1 && <p className="node-description">{group.length} layers selected. Drag to move unlocked layers together.</p>}
      {active && group.length < 2 && <div className="layer-editor-actions">
        <button type="button" aria-pressed={Boolean(active.locked)} disabled={uploading || Boolean(job)}
          onClick={() => void toggleLock(active)}>{active.locked ? "Unlock layer" : "Lock layer"}</button>
      </div>}
      {protectedLayers.length > 0 && <p className="node-description">{protectedLayers.length} protected. Edit background keeps them above the generated image.</p>}
      {active && group.length < 2 && !active.locked && !job && <>
        <label className="field-label">Layer name
          <input className="node-input" maxLength={100} value={active.name} onChange={(event) => change(active.id, { name: event.target.value })} />
        </label>
        <div className="layer-settings">
          {(["x", "y", "width", "height", "opacity"] as const).map((key) => <label key={key} className="field-label">{key} %
            <input className="node-input" type="number" min={key === "width" || key === "height" ? .1 : 0} max={100} step=".1"
              value={Number(active[key].toFixed(1))} onChange={(event) => {
                const value = event.target.valueAsNumber;
                if (Number.isFinite(value)) change(active.id, { [key]: value });
              }} />
          </label>)}
        </div>
        {active.kind === "image" ? <>
          <label className="field-label">Image source
            <select className="node-select" value={active.source} onChange={(event) => {
              const source = event.target.value;
              change(active.id, { source: source === "foreground" ? source : Number(source) });
            }}>
              {typeof active.source === "string" && active.source !== "foreground" && <option value={active.source}>Workspace image</option>}
              {typeof values.foreground === "string" && <option value="foreground">Foreground input</option>}
              {imageSources.map((_, index) => <option key={index} value={index}>Overlay {index + 1}</option>)}
            </select>
          </label>
          {uploadControl(active.id)}
          <LibraryButton label="Replace from library" maximum={1} rasterOnly pick={([image]) => chooseImage(image.path, active.id)} />
          <label className="field-label">Image fit
          <select className="node-select" value={active.fit} onChange={(event) => change(active.id, { fit: event.target.value === "cover" ? "cover" : "contain" })}>
            <option value="contain">Fit</option><option value="cover">Crop to fill</option>
          </select>
          </label>
          {picture(active.source) && <div className="layer-editor-actions" aria-label="Image layer tools">
            {(["AI edit", "Select area", "Extend", "Remix", "Upscale", "Layerize text", "Remove background", "Crop"] as const).map((name) =>
              <button type="button" key={name} disabled={uploading} onClick={() => void openTool(name, active)}>{name}</button>)}
          </div>}
          {picture(active.source) && <a href={picture(active.source)} download>Download layer</a>}
        </> : <>
          <label className="field-label">Text
            <textarea className="node-textarea compact" maxLength={2000} disabled={active.bindHeadline}
              value={active.bindHeadline ? String(values.headline ?? "") : active.text}
              onChange={(event) => change(active.id, { text: event.target.value })} />
          </label>
          <label className="layer-toggle"><input type="checkbox" checked={active.bindHeadline === true}
            onChange={(event) => change(active.id, { bindHeadline: event.target.checked ? true : undefined })} /> Use connected headline</label>
          <div className="layer-settings">
            <label className="field-label">Find font
              <input className="node-input" type="search" value={fontSearch} placeholder="Search fonts"
                onChange={(event) => setFontSearch(event.target.value)} />
            </label>
            <label className="field-label">Font
              <select className="node-select" value={active.family} onChange={(event) => change(active.id, { family: event.target.value })}>
                {[...new Set([active.family, ...fontFamilies.filter((font) => font.toLowerCase().includes(fontSearch.trim().toLowerCase()))])].map((font) => <option key={font}>{font}</option>)}
              </select>
            </label>
            <label className="field-label">Size %
              <input className="node-input" type="number" min=".5" max="100" step=".1" value={Number(active.size.toFixed(1))}
                onChange={(event) => { if (Number.isFinite(event.target.valueAsNumber)) change(active.id, { size: event.target.valueAsNumber }); }} />
            </label>
            <label className="field-label">Color <input type="color" value={active.color} onChange={(event) => change(active.id, { color: event.target.value })} /></label>
            <label className="field-label">Align
              <select className="node-select" value={active.align} onChange={(event) => change(active.id, {
                align: event.target.value === "center" ? "center" : event.target.value === "right" ? "right" : "left",
              })}><option>left</option><option>center</option><option>right</option></select>
            </label>
          </div>
          <div className="layer-settings">
            <label className="field-label">Rotation °
              <input className="node-input" type="number" min={-180} max={180} value={active.angle}
                onChange={(event) => Number.isFinite(event.target.valueAsNumber) && change(active.id, { angle: Math.max(-180, Math.min(180, event.target.valueAsNumber)) })} />
            </label>
            <label className="field-label">Line height
              <input className="node-input" type="number" min={.5} max={3} step={.05} value={active.lineHeight}
                onChange={(event) => Number.isFinite(event.target.valueAsNumber) && change(active.id, { lineHeight: Math.max(.5, Math.min(3, event.target.valueAsNumber)) })} />
            </label>
          </div>
          <div className="panel-actions">
            <label className="layer-toggle"><input type="checkbox" checked={Boolean(active.underline)}
              onChange={(event) => change(active.id, { underline: event.target.checked ? true : undefined })} /> Underline</label>
            <label className="layer-toggle"><input type="checkbox" checked={Boolean(active.strike)}
              onChange={(event) => change(active.id, { strike: event.target.checked ? true : undefined })} /> Strikethrough</label>
            <label className="layer-toggle"><input type="checkbox" checked={active.bold} onChange={(event) => change(active.id, { bold: event.target.checked })} /> Bold</label>
            <label className="layer-toggle"><input type="checkbox" checked={active.italic} onChange={(event) => change(active.id, { italic: event.target.checked })} /> Italic</label>
          </div>
        </>}
        <div className="layer-editor-actions">
          <button type="button" disabled={Boolean(job) || layers.length >= 20}
            onClick={() => add({ ...active, id: crypto.randomUUID(), name: `${active.name.slice(0, 95)} copy` })}>Duplicate layer</button>
          <button type="button" onClick={() => { checkpoint(); setLayers(layers.filter((layer) => layer.id !== active.id)); selectLayer(""); }}>Remove layer</button>
        </div>
      </>}
      {error && <p className="node-error" role="alert">{error}</p>}
      <button type="button" className="layer-save" disabled={uploading} onClick={confirm}>Save layout</button>
    </div>
    {tool && <StudioTool tool={tool.name} canvas={!tool.layer} source={tool.source} close={() => setTool(undefined)} apply={applyTool} storeDraft={storeDraft} resumeDraft={tool.draft} />}
  </div>;
}
