import { ReferencePrompt } from "./ReferencePrompt";
import { referenceField, referenceMentionIssue, referencePaths } from "./reference-images";
import { useUpdateNodeInternals, type NodeProps } from "@xyflow/react";
import { lazy, Suspense, useContext, useEffect, useId, useState } from "react";
import { NodeCard, NodeRuntimeContext, ResultMedia, useHasImageResult } from "./Nodes";
import { editableFields, fieldPort, imageFamilies, imageOperation, type ImageField } from "./image-operations";
import { fileBytesIssue, imageCombinationIssue, imageFieldIssue } from "./image-inputs";
import { acceptsExtendedImages, extendedImageAccept, standardImageAccept } from "./media-formats";
import { isWorkspaceAsset, uploadImageAsset } from "./image-assets";
import { useComposeWorkflowStore } from "../store/use-compose-workflow-store";
import { LibraryButton } from "./LibraryButton";
import { MaskPainter } from "./MaskPainter";
import { imageMaskBehavior } from "./image-operations";
import { useNodeInputs } from "./use-node-inputs";
import { ImageUploadControl } from "./ImageUploadControl";
import { NodeTextarea } from "./NodeTextarea";
import { editSourceIssue, imageSlot } from "./graph";

const ComposeEditorButton = lazy(() => import("./ComposeEditor").then((module) => ({ default: module.ComposeEditorButton })));

function JsonField({ field, value, change }: { field: ImageField; value: unknown; change: (value: unknown) => void }) {
  const [draft, setDraft] = useState<string>();
  const [issue, setIssue] = useState("");
  return <>
    <textarea className="node-textarea compact nodrag nowheel" aria-invalid={Boolean(issue)} placeholder={field.kind === "list" ? "JSON array" : "JSON"}
      value={draft ?? (value === undefined ? "" : JSON.stringify(value))} onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        try {
          const parsed: unknown = next.trim() ? JSON.parse(next) : undefined;
          setIssue(imageFieldIssue(field, parsed, false) ?? "");
          change(parsed);
        } catch { setIssue("Invalid JSON. The last parseable value is retained."); }
      }} onBlur={() => { if (!issue) setDraft(undefined); }} />
    {issue && <span role="alert">{issue}</span>}
  </>;
}

function FileField({ field, value, change, extended, maskDescription, onAssets, materialize }: {
  field: ImageField; value: unknown; change: (value: unknown) => void; extended: boolean;
  maskDescription?: string;
  onAssets?: (assets: { path: string; name: string }[]) => void;
  materialize?: () => void;
}) {
  const [status, setStatus] = useState("");
  const [uploading, setUploading] = useState(false);
  const items = (Array.isArray(value) ? value : typeof value === "string" ? [value] : [])
    .filter((item): item is string => typeof item === "string");
  const maximum = field.maxItems ?? 20;
  const multiple = field.kind === "files" && maximum > 1;
  function attach(assets: { path: string; name: string }[]) {
    if (onAssets) onAssets(assets);
    else change(field.kind === "files" ? assets.map(({ path }) => path) : assets[0]?.path);
  }
  async function upload(files: File[]) {
    if (!files.length) return;
    if (files.length > maximum) { setStatus("Too many files."); return; }
    const issue = files.map((file) => fileBytesIssue(field, file.size)).find(Boolean);
    if (issue) { setStatus(issue); return; }
    setUploading(true);
    setStatus("Uploading…");
    try {
      const assets = [];
      for (const file of files) assets.push({ path: await uploadImageAsset(file, !field.id.includes("mask")), name: file.name });
      attach(assets);
      setStatus("");
    } catch (error) { setStatus(error instanceof Error ? error.message : "Upload failed."); }
    finally { setUploading(false); }
  }
  return <>
    {field.id.includes("font") ? <input className="node-input nodrag" type="file" multiple={multiple} disabled={uploading}
      accept=".ttf,.otf,.woff,.woff2" onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = "";
        void upload(files);
      }} /> : <ImageUploadControl value={items} multiple={multiple} disabled={uploading}
        accept={extended ? extendedImageAccept : standardImageAccept}
        name={field.id.includes("mask") ? "Mask image" : field.kind === "files" ? undefined : "Source image"}
        attachment={field.id.includes("mask") ? "mask" : undefined}
        leadingAction={materialize && <button type="button" className="image-upload-action" disabled={uploading}
          onClick={materialize}>Create input node</button>}
        label={field.id.includes("mask") ? "Upload mask" : field.kind === "files" ? "Upload images" : "Upload image"}
        onClear={() => change(undefined)} onUpload={upload} />}
    {!field.id.includes("font") && !field.id.includes("mask") && <LibraryButton rasterOnly extended={extended} maximum={multiple ? maximum : 1}
      pick={(images) => {
        try { attach(images); }
        catch (error) { setStatus(error instanceof Error ? error.message : "Could not attach images."); }
      }} />}
    {maskDescription && <span className="node-description">{maskDescription}</span>}
    {field.maxBytes !== undefined && <span className="node-description">{field.maxBytes / 1_000_000} MB per file{multiple && field.maxItems ? ` · up to ${field.maxItems} files` : ""}</span>}
    {field.id.includes("font") && items.length > 0 && <div className="panel-actions"><span>{items.length} attached</span>
      <button type="button" className="nodrag" disabled={uploading} onClick={() => change(undefined)}>Clear</button></div>}
    {status && <span role="status">{status}</span>}
  </>;
}

function InlineChoices({ field, choices, value, defaultValue, change }: {
  field: ImageField; choices: (string | number | boolean)[]; value: unknown;
  defaultValue?: string | number | boolean; change: (value: unknown) => void;
}) {
  const name = useId();
  const selected = value ?? defaultValue ?? "";
  const options = defaultValue === undefined ? ["", ...choices] : choices;
  return <div className="node-inline-choices nodrag" role="radiogroup" aria-label={fieldPort(field).label}>
    {options.map((choice) => <label key={String(choice)}>
      <input type="radio" name={name} checked={selected === choice} onChange={() => change(choice === "" ? undefined : choice)} />
      <span>{choice === "" ? "Default" : String(choice).replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase())}</span>
    </label>)}
    {value !== undefined && <button type="button" className="node-choice-reset" onClick={() => change(undefined)}>Reset</button>}
  </div>;
}

function Field({ field, value, change, extended, operation, maskActive, maskDescription, choiceDefault, onAssets, materialize }: {
  field: ImageField; value: unknown; change: (value: unknown) => void; extended: boolean;
  operation: ReturnType<typeof imageOperation>; maskActive?: boolean;
  maskDescription?: string;
  onAssets?: (assets: { path: string; name: string }[]) => void;
  materialize?: () => void;
  choiceDefault?: string | number | boolean;
}) {
  if (field.choices && field.choices.length <= 5) {
    return <InlineChoices field={field} choices={field.choices} value={value}
      defaultValue={choiceDefault ?? field.defaultValue} change={change} />;
  }
  if (field.id === "num_images" && field.minimum === 1 && field.maximum && field.maximum <= 8) {
    return <InlineChoices field={field} choices={Array.from({ length: field.maximum }, (_, index) => index + 1)}
      value={value} defaultValue={field.defaultValue} change={change} />;
  }
  if (field.id === "size" && operation && /^\/v2\/image\/generate\/ideogram-4-[56]$/.test(operation.path)) {
    const presets = operation.path.endsWith("4-6") ? ["auto", "auto_2k", "auto_4k", "source"] : ["auto", "source"];
    const current = typeof value === "string" ? value : "";
    const custom = current !== "" && !presets.includes(current);
    const selection = custom ? "__custom__" : current;
    return <>
      <select className="node-select nodrag" value={maskActive ? "__masked__" : selection} disabled={maskActive}
        onChange={(event) => change(event.target.value === "__custom__" ? "1024x1024" : event.target.value || undefined)}>
        <option value="">Default ({field.defaultValue ?? "auto"})</option>
        {presets.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
        <option value="__custom__">Exact size…</option>
        {maskActive && <option value="__masked__">Source size (mask active)</option>}
      </select>
      {!maskActive && selection === "__custom__" && <input className="node-input nodrag" type="text" value={current}
        placeholder="WIDTHxHEIGHT · e.g. 2048x2048" pattern="^[1-9][0-9]{2,4}x[1-9][0-9]{2,4}$"
        onChange={(event) => change(event.target.value)} />}
      {maskActive && <div className="panel-actions"><span className="node-description">A masked edit uses the source size.</span>
        {current && <button type="button" className="node-input nodrag" onClick={() => change(undefined)}>Clear size</button>}</div>}
    </>;
  }
  if (field.choices) {
    return <select className="node-select nodrag" value={value === undefined ? "" : String(value)}
      onChange={(event) => change(field.choices?.find((item) => String(item) === event.target.value))}>
      <option value="">{field.defaultValue === undefined ? "Default" : `Default (${field.defaultValue})`}</option>
      {field.choices.map((item) => <option key={String(item)} value={String(item)}>{String(item)}</option>)}
    </select>;
  }
  if (field.kind === "file" || field.kind === "files") return <FileField field={field} value={value} change={change} extended={extended}
    maskDescription={maskDescription} onAssets={onAssets} materialize={materialize} />;
  if (field.kind === "json" || field.kind === "list") return <JsonField field={field} value={value} change={change} />;
  if (field.kind === "boolean") {
    return <select className="node-select nodrag" value={value === undefined ? "" : String(value)}
      onChange={(event) => change(event.target.value === "" ? undefined : event.target.value === "true")}>
      <option value="">{typeof field.defaultValue === "boolean" ? `Default (${field.defaultValue ? "on" : "off"})` : "Default"}</option>
      <option value="true">On</option><option value="false">Off</option>
    </select>;
  }
  if (field.id.endsWith("prompt") || field.id === "instruction") {
    return <NodeTextarea className="node-textarea compact nodrag nowheel" value={String(value ?? "")}
      onChange={(event) => change(event.target.value)} maxLength={field.maxLength} />;
  }
  const numeric = field.kind === "integer" || field.kind === "number";
  return <input className="node-input nodrag" type={numeric ? "number" : "text"} value={String(value ?? "")}
    min={field.minimum} max={field.maximum} step={field.kind === "integer" ? 1 : "any"} maxLength={field.maxLength}
    pattern={field.pattern} placeholder={field.defaultValue === undefined ? undefined : String(field.defaultValue)}
    onChange={(event) => change(numeric ? (Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined) : event.target.value)} />;
}

export function ImageOperationNode(node: NodeProps) {
  const hasImageResult = useHasImageResult(node.id);
  const { update, attachAssets, results, editorToOpen, clearEditorTarget, maskEditorToOpen, clearMaskEditorTarget } = useContext(NodeRuntimeContext);
  const { values: resolvedValues, connected, inactive, unresolved } = useNodeInputs(node.id, node.data.inputs);
  const operation = imageOperation(node.data.operation);
  const syncHandles = useUpdateNodeInternals();
  const incoming = useComposeWorkflowStore((state) => state.edges.filter((edge) => edge.target === node.id).map((edge) => edge.targetHandle).join(","));
  useEffect(() => { syncHandles(node.id); }, [node.id, operation, syncHandles]);
  if (!operation) return <NodeCard node={node}><p className="node-error">Unknown image operation.</p></NodeCard>;
  const path = operation.path;
  const values = (node.data.inputs ?? {}) as Record<string, unknown>;
  const references = referenceField(operation);
  const refValues = referencePaths(references && resolvedValues[references.id]);
  const storedRefs = referencePaths(node.data.referenceDraft);
  const mentionIssue = referenceMentionIssue(operation, resolvedValues);
  const family = imageFamilies.find(({ name }) => name === operation.family)!;
  const partnerModels = family.models.filter(({ path }) => /\/(?:gpt-image|nano-banana|topaz|z-image)/.test(path));
  const directModels = family.models.filter((model) => !partnerModels.includes(model));
  const run = results[node.id];
  const output = run?.status === "done" ? run.value : undefined;
  const previews = (Array.isArray(output) ? output : [output]).filter((item): item is string =>
    typeof item === "string" && (isWorkspaceAsset(item) || /^data:image\/|^https:\/\//.test(item)));
  const layers = operation.path === "local:pick" ? referencePaths(resolvedValues.images).filter(isWorkspaceAsset) : [];
  const fieldList = editableFields(operation).filter(({ id }) => id !== "layout");
  const maskBehavior = imageMaskBehavior(operation);
  const wiredFields = new Set(incoming.split(",").map(imageSlot));
  const connectedFields = new Set([...Object.keys(connected), ...unresolved.map(imageSlot)]);
  const sourceValue = maskBehavior ? resolvedValues[maskBehavior.sourceField] : undefined;
  const firstSource = Array.isArray(sourceValue) ? sourceValue[0] : sourceValue;
  const maskSource = typeof firstSource === "string" && firstSource ? firstSource : undefined;
  const maskConnected = connectedFields.has("mask");
  const windowConnected = connectedFields.has("context_window");
  const staleEdit = editSourceIssue(node, resolvedValues, connected);
  const hasIntegratedEditor = maskBehavior?.field === "mask";
  const visibleFields = fieldList.filter(({ id }) =>
    !hasIntegratedEditor || (id !== "mask" && id !== "context_window"));
  const essential = (field: ImageField) => field.required || field.kind === "file" || field.kind === "files" ||
    ["prompt", "size", "quality", "num_images", "rendering_speed", "upscale_factor", "index", "headline", "num_layers"].includes(field.id);
  function changeField(id: string, value: unknown) {
    const next = { ...values, [id]: value };
    if (value === undefined) delete next[id];
    if (staleEdit && id === "mask") delete next.context_window;
    if (staleEdit && id === "context_window") delete next.mask;
    if (id === maskBehavior?.sourceField) {
      const first = (input: unknown) => Array.isArray(input) ? input[0] : input;
      if (first(value) !== first(values[id])) {
        delete next[maskBehavior.field];
        if (typeof next.context_window === "string" && next.context_window.includes(",")) delete next.context_window;
      }
    }
    update(node.id, { inputs: next, ...(id === "mask" || id === "context_window" ? { editSource: maskSource } : {}),
      ...(references?.id === id && { referenceDraft: referencePaths(value) }) });
  }
  const maskEditor = (
      maskSource && maskBehavior?.field === "mask" &&
        <MaskPainter key={`${path}:${maskSource}`} sourceAsset={maskSource}
          existingMask={typeof resolvedValues.mask === "string" && (!staleEdit || maskConnected) ? resolvedValues.mask : undefined}
          maskReadOnly={maskConnected} hideLauncher
          openOnMount={maskEditorToOpen === node.id} acknowledgeOpen={clearMaskEditorTarget}
          allowMagicSelect={false} save={(mask, draft) => {
            const inputs: Record<string, unknown> = { ...values, ...(draft?.prompt !== undefined && { prompt: draft.prompt }),
              ...(draft?.contextWindow !== undefined && { context_window: draft.contextWindow }) };
            if (!maskConnected) {
              if (mask) inputs.mask = mask;
              else delete inputs.mask;
            }
            if (staleEdit && !windowConnected && draft?.contextWindow === undefined) delete inputs.context_window;
            update(node.id, { inputs, editSource: maskSource });
          }}
          prompt={!connectedFields.has("prompt") && fieldList.some(({ id }) => id === "prompt") &&
            typeof values.prompt !== "object" ? String(values.prompt ?? "") : undefined}
          promptLimit={fieldList.find(({ id }) => id === "prompt")?.maxLength}
          maskConflict={(prompt) => imageCombinationIssue(operation, {
            ...resolvedValues, ...(prompt !== undefined && { prompt }), mask: "selection",
          })}
          editWindow={path.includes("/precise-edit/") ? {
            model: path, quality: resolvedValues.quality, value: staleEdit && !windowConnected ? undefined : resolvedValues.context_window,
            editable: !windowConnected,
          } : undefined} />
  );
  function fieldControl(field: ImageField) {
    const sourceField = hasIntegratedEditor && field.id === maskBehavior.sourceField;
    const type = fieldPort(field).type;
    const isImage = type === "image" || type === "images";
    const wiredImages = isImage ? referencePaths(resolvedValues[field.id]) : [];
    const localImages = isImage ? referencePaths(values[field.id]) : [];
    const label = sourceField ? field.id === "images" ? "Source images" : "Source image"
      : field.id === "reference_images" ? "Reference images"
      : field.id === "num_images" ? "Number of images" : fieldPort(field).label;
    return <div key={`${path}:${field.id}`} className="field-label">
      <div className="field-label" role="group" aria-label={label}><span>{label}{field.required && " *"}</span>
      {connectedFields.has(field.id) || (wiredFields.has(field.id) && (field.kind === "file" || field.kind === "files")) ? <>
        <span className="node-description">{inactive.has(field.id) && !Object.hasOwn(connected, field.id)
          ? (resolvedValues[field.id] === undefined ? "Connection is off" : "Connection is off · using local value")
          : isImage && wiredImages.length === 0 ? "Waiting for a connected image" : "Connected"}</span>
        {wiredImages.length > 0 && <ImageUploadControl value={wiredImages} name={label} />}
      </>
        : field.id === "prompt" && references && typeof values.prompt !== "object" ?
          <ReferencePrompt prompt={typeof values.prompt === "string" ? values.prompt : ""} paths={refValues}
            maximum={references.maxItems ?? 20} limit={field.maxLength} change={(prompt) => changeField("prompt", prompt)}
            issue={mentionIssue} attach={wiredFields.has(references.id) || !attachAssets ? undefined : (prompt, images) =>
              attachAssets(node.id, references.id, images.map((asset, index) =>
                ({ path: asset, name: `Reference image ${index + 1}` })), prompt)} />
        : <Field field={field} value={values[field.id]} change={(value) => changeField(field.id, value)}
          operation={operation} maskActive={field.id === "size" && Boolean(maskBehavior?.forbidsSize && resolvedValues.mask)}
          extended={acceptsExtendedImages(path)}
          choiceDefault={field.id === "quality" && path === "/v2/image/generate/ideogram-4-6" ? "medium"
            : field.id === "quality" && path === "/v2/image/generate/ideogram-4-5"
              ? connectedFields.has("images") || referencePaths(resolvedValues.images).length ? "medium" : "high"
              : undefined}
          onAssets={attachAssets ? (assets) => attachAssets(node.id, field.id, assets) : undefined}
          materialize={sourceField && attachAssets && localImages.length ? () =>
            attachAssets(node.id, field.id, localImages.map((asset) => ({ path: asset, name: label ?? "Image Input" }))) : undefined}
          maskDescription={field.id === maskBehavior?.field ? maskBehavior.description : undefined} />}</div>
      {field.id === "prompt" && !references && mentionIssue && <span className="node-error" role="alert">{mentionIssue}</span>}
      {field.id === references?.id && refValues.length > 0 && <div className="reference-thumbnails">
        {refValues.map((path, index) => <figure key={index}><img src={path} alt="" /><figcaption>@img_{index + 1}</figcaption></figure>)}
      </div>}
      {field.id === "webhook_url" && <span className="node-description">Optional public HTTPS endpoint for signed Ideogram results.</span>}
      {field.id === "character_reference_images" && !incoming.split(",").includes(field.id) &&
        <LibraryButton label="Use saved character" useCharacter={({ image, mask }) => {
          const next = { ...values, character_reference_images: [image] };
          update(node.id, { inputs: { ...next, character_reference_mask: mask } });
        }} />}
    </div>;
  }
  return <NodeCard node={node}>
    <div className="node-body">
      {maskEditor}
      {staleEdit && <span className="node-description" role="status">{staleEdit}</span>}
      {family.models.length > 1 && <label className="field-label">Model
        <select className="node-select nodrag" value={operation.path} onChange={(event) => {
          const next = imageOperation(event.target.value);
          if (!next) return;
          const previous = new Map(fieldList.map((field) => [field.id, field.kind]));
          const shared = next.fields.filter((field) => previous.get(field.id) === field.kind &&
            values[field.id] !== undefined && (!field.choices || field.choices.some((item) => item === values[field.id])));
          const inputs = Object.fromEntries(shared.map(({ id }) => [id, values[id]]));
          const remembered = storedRefs.length ? storedRefs : referencePaths(references && values[references.id]);
          const nextReferences = referenceField(next);
          if (nextReferences && remembered.length) inputs[nextReferences.id] = remembered.slice(0, nextReferences.maxItems ?? 20);
          update(node.id, { operation: next.path, inputs, referenceDraft: remembered, pinResult: false });
        }}>
          {directModels.map((model) => <option key={model.path} value={model.path}>{model.title}</option>)}
          {partnerModels.length > 0 && <optgroup label="Partner models · Ideogram API">
            {partnerModels.map((model) => <option key={model.path} value={model.path}>{model.title}</option>)}
          </optgroup>}
        </select>
      </label>}
      {storedRefs.length > refValues.length && <span className="node-description">{storedRefs.length - refValues.length} reference(s) inactive on this model.</span>}
      {operation.path === "fal:split" && <span className="node-description">Qwen Image Layered on fal. Connect Layers to Pick Image / Layer.</span>}
      {operation.path === "local:compose" && <Suspense fallback={null}>
        <ComposeEditorButton id={node.id} settings={values} versions={node.data.layoutVersions}
          openOnMount={editorToOpen === node.id} acknowledgeOpen={clearEditorTarget}
          save={(layout, layoutVersions) => update(node.id, { inputs: { ...values, layout }, layoutVersions }, true)} />
      </Suspense>}
      {operation.path.startsWith("/v2/image/generate/") && fieldList.some((field) => field.id === "images") &&
        <span className="node-description">With image inputs, the first image is edited and the others guide the edit.</span>}
      {visibleFields.filter(essential).map(fieldControl)}
      {visibleFields.some((field) => !essential(field)) && <details className="node-options nodrag">
        <summary>More settings</summary>
        <div>{visibleFields.filter((field) => !essential(field)).map(fieldControl)}</div>
      </details>}
      {layers.length > 0 && <div className="layer-thumbnails nodrag" aria-label="Choose a layer">
        {layers.map((layer, index) => <button type="button" key={index}
          aria-pressed={Number(values.index ?? 1) === index + 1} onClick={() => changeField("index", index + 1)}>
          <img src={layer} alt={`Layer ${index + 1}`} />
        </button>)}
      </div>}
      {operation.provider !== "local" && run?.status === "done" && run.reused &&
        <span className="node-description" role="status">Reused saved result</span>}
      {!hasImageResult && previews.length > 0 && <div className={previews.length > 1 ? "layer-previews" : undefined}>
        {previews.map((item, index) => <ResultMedia key={index} value={item} nodeId={node.id} />)}
      </div>}
      {typeof output === "string" && !previews.length && <pre className="node-json nodrag nowheel">{output}</pre>}
    </div>
  </NodeCard>;
}
