import schema from "./ideogram-image-schema.json";
import type { Port, Value } from "./graph";
import type { ValueRules } from "./image-inputs";
import { object } from "./workflow-schema";

export type ImageField = {
  id: string;
  kind: "file" | "files" | "text" | "integer" | "number" | "boolean" | "json" | "list";
  required?: boolean;
  choices?: (string | number | boolean)[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  maxBytes?: number;
  defaultValue?: string | number | boolean;
  rules?: ValueRules;
};

type Operation = { path: string; title: string; multipart: boolean; quote?: true; fields: ImageField[] };
export type ImageOperation = Operation & { family: string; provider: "ideogram" | "fal" | "local" };

export type ImageMaskBehavior = {
  field: "mask" | "masks";
  sourceField: "image" | "images";
  required: boolean;
  selectionLabel: string;
  description: string;
  apiPolarity: "black-change" | "white-change" | "white-remove";
  maxSourceImages?: number;
  forbidsSize?: boolean;
};

const families: Record<string, string> = {
  "image/generate": "Generate Image",
  "image/precise-edit": "Precise Edit",
  "image/remix": "Remix",
  "image/inpaint": "Inpaint",
  "image/reframe": "Reframe / Extend",
  "image/upscale": "Upscale",
  "image/replace-background": "Replace Background",
  "image/remove-background": "Remove Background",
  "image/remove-object": "Remove Object",
  "image/describe": "Describe Image",
  "design/layerize": "Extract Text Layers",
  "svg/generate": "Generate SVG",
  "svg/vectorize": "Vectorize Image",
};
const tools: Record<string, string> = {
  "ad-resizer": "Ad Resizer", colorways: "Colorways",
  "ghost-mannequin": "Ghost Mannequin", "material-swap": "Material Swap",
};
const local = (path: string, family: string, fields: ImageField[], provider: ImageOperation["provider"] = "local"): ImageOperation =>
  ({ path, family, title: family, multipart: false, fields, provider });

const operations: ImageOperation[] = [
  ...(schema as Operation[]).map((operation): ImageOperation => {
    const [, , category, action] = operation.path.split("/");
    return { ...operation, provider: "ideogram", family: families[`${category}/${action}`] ?? tools[action] };
  }),
  { ...local("/v1/layerize-logos", "Extract Reference Logos", [
    { id: "design_image", kind: "file", required: true, maxBytes: 25_000_000 },
    { id: "reference_images", kind: "files", required: true, maxItems: 10 },
  ], "ideogram"), multipart: true },
  local("/v1/ideogram-v4/magic-prompt", "Expand Prompt", [
    { id: "text_prompt", kind: "text", required: true },
    { id: "aspect_ratio", kind: "text" },
  ], "ideogram"),
  local("/v2/design/html", "Download Layerize HTML", [
    { id: "layerize_id", kind: "text", required: true, pattern: "^[a-zA-Z0-9_-]{1,200}$" },
  ], "ideogram"),
  local("fal:split", "Split Image into Layers", [
    { id: "image", kind: "file", required: true },
    { id: "num_layers", kind: "integer", minimum: 1, maximum: 8 },
    { id: "seed", kind: "integer", minimum: 0 },
  ], "fal"),
  local("fal:select", "Select Object", [
    { id: "image", kind: "file", required: true },
    { id: "x_percent", kind: "number", minimum: 0, maximum: 100, required: true },
    { id: "y_percent", kind: "number", minimum: 0, maximum: 100, required: true },
  ], "fal"),
  local("local:pick", "Pick Image / Layer", [
    { id: "images", kind: "files", required: true },
    { id: "index", kind: "integer", minimum: 1 },
  ]),
  local("local:compose", "Compose Layers", [
    { id: "background", kind: "file", required: true },
    { id: "foreground", kind: "file" },
    { id: "overlays", kind: "files" },
    { id: "text_blocks", kind: "json" },
    { id: "layout", kind: "json" },
    { id: "x", kind: "integer", minimum: 0 },
    { id: "y", kind: "integer", minimum: 0 },
    { id: "scale_percent", kind: "integer", minimum: 1, maximum: 100 },
    { id: "headline", kind: "text", maxLength: 200 },
    { id: "text_size", kind: "integer", minimum: 8, maximum: 512 },
    { id: "text_color", kind: "text", pattern: "^#[0-9a-fA-F]{6}$" },
  ]),
  local("local:cutout", "Cut Out with Mask", [
    { id: "image", kind: "file", required: true },
    { id: "mask", kind: "file", required: true },
  ]),
  local("local:export-image", "Export Image", [
    { id: "image", kind: "file", required: true },
    { id: "format", kind: "text", choices: ["png", "jpeg", "webp"] },
    { id: "width", kind: "integer", minimum: 1, maximum: 8192 },
    { id: "height", kind: "integer", minimum: 1, maximum: 8192 },
  ]),
];

export const imageOperations = new Map(operations.map((operation) => [operation.path, operation]));
export const imageFamilies = [...new Set(operations.map((operation) => operation.family))].map((name) => {
  const models = operations.filter((operation) => operation.family === name);
  const preferred = models.find((operation) => operation.path.endsWith("/ideogram-4-6")) ?? models[0];
  return { name, models, preferred };
});

export function imageOperation(value: unknown) {
  return typeof value === "string" ? imageOperations.get(value) : undefined;
}

export function imageMaskBehavior(operation: ImageOperation): ImageMaskBehavior | undefined {
  const path = operation.path;
  if (/^\/v2\/image\/generate\/ideogram-4-[56]$/.test(path)) return {
    field: "mask", sourceField: "images", required: false, selectionLabel: "area to change",
    description: "Optional edit mask. Paint the area to change on the first source image. Black is sent to Ideogram as the edit area and white is kept. Add source images first; a mask keeps the first image’s size and disables Size.",
    apiPolarity: "black-change", maxSourceImages: 4, forbidsSize: true,
  };
  if (/^\/v2\/image\/precise-edit\/ideogram-4-[56]$/.test(path)) return {
    field: "mask", sourceField: "image", required: false, selectionLabel: "area to change",
    description: "Optional edit mask. Paint the area to change. The result keeps the source image’s width and height; Auto edit window fits around this mask.",
    apiPolarity: "black-change",
  };
  if (/^\/v2\/image\/inpaint\/ideogram-3(?:-(?:character|custom-model))?$/.test(path)) return {
    field: "mask", sourceField: "image", required: true, selectionLabel: "area to repaint",
    description: "Required inpaint mask. Paint the region to repaint; everything else is preserved as context.",
    apiPolarity: "black-change",
  };
  if (path === "/v2/image/remove-object/ideogram-1") return {
    field: "mask", sourceField: "image", required: true, selectionLabel: "object to remove",
    description: "Required removal mask. Paint the object to remove in white; the rest stays black.",
    apiPolarity: "white-remove",
  };
  if (/^\/v2\/image\/generate\/gpt-image-2(?:$|-5-)/.test(path)) return {
    field: "mask", sourceField: "images", required: false, selectionLabel: "area to change",
    description: "Optional edit mask. Paint the area to change on the first source image. White marks the edit area and black is kept.",
    apiPolarity: "white-change",
  };
  if (path === "/v2/tool/colorways" || path === "/v2/tool/material-swap") return {
    field: "masks", sourceField: "image", required: false, selectionLabel: "area to recolor",
    description: "Optional region masks. Paint each region to recolor in white; the rest stays black.",
    apiPolarity: "white-change",
  };
}

export function imagePriceNote(operation: ImageOperation) {
  if (operation.provider !== "ideogram") return undefined;
  if (operation.quote) return undefined;
  if (operation.path.includes("/describe/")) return "No price quote: Ideogram does not expose dry-run pricing for Describe.";
  return "No price quote is available for this endpoint.";
}

export function editableFields(operation: ImageOperation) {
  return operation.fields.filter(({ id }) => id !== "async");
}

export function fieldPort(field: ImageField): Port {
  const type = field.kind === "file" ? field.id.includes("mask") ? "mask" : field.id.includes("font") ? "file" : "image"
    : field.kind === "files" ? field.id.includes("mask") ? "masks" : field.id.includes("font") ? "files" : "images"
      : field.kind === "integer" || field.kind === "number" ? "number"
        : field.kind === "boolean" ? "checkbox" : field.kind === "text" ? "text" : "json";
  const label = field.id === "images" ? "Images" : field.id.replaceAll("_", " ");
  return { id: field.id, type, required: field.required, label };
}

export const isCardOnlyImageField = (id: string) => id === "quality" || id === "num_images";

export function imagePorts(operation: ImageOperation): { inputs: Port[]; outputs: Port[] } {
  const inputs = editableFields(operation).filter(({ id }) => id !== "layout" && !isCardOnlyImageField(id)).map(fieldPort);
  const output = (id: string, type: Port["type"], label = id): Port => ({ id, type, label });
  if (operation.path.includes("/describe/") || operation.path.endsWith("/magic-prompt")) {
    return { inputs, outputs: [output("output", "text", "Prompt"),
      ...(/\/describe\/ideogram-4$|\/magic-prompt$/.test(operation.path) ? [output("json_prompt", "json", "JSON prompt")] : []),
      ...(operation.path.endsWith("/magic-prompt") ? [output("aspect_ratio", "text", "Aspect ratio")] : []),
      output("metadata", "json")] };
  }
  if (operation.path === "/v1/layerize-logos") return { inputs, outputs: [
    output("output", "image", "Clean base"), output("layers", "json", "Logo positions"), output("metadata", "json", "Logo matches"),
  ] };
  if (operation.path === "/v2/design/html") return { inputs, outputs: [output("output", "file", "HTML file")] };
  if (operation.path.includes("/layerize/")) return { inputs, outputs: [
    output("output", "image", "Clean base"), output("text", "text", "Extracted text"), output("blocks", "json", "Text blocks"),
    output("layerize_id", "text", "Layerize ID"), output("metadata", "json"),
  ] };
  if (operation.path.startsWith("/v2/svg/")) return { inputs, outputs: [
    output("output", "svg", "First SVG"), output("files", "files", "All SVGs"),
    output("asset_id", "text", "First asset ID"), output("metadata", "json"),
  ] };
  if (operation.path === "fal:split") return { inputs, outputs: [output("output", "images", "Layers")] };
  if (operation.path === "fal:select") return { inputs, outputs: [output("output", "mask", "Mask")] };
  if (operation.provider === "local") return { inputs, outputs: [output("output", "image", "Image")] };
  return { inputs, outputs: [output("output", "image", "First image"), output("images", "images", "All images"), output("metadata", "json")] };
}

export function imageResult(operation: ImageOperation, value: Value): Record<string, Value> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid image operation result.");
  const result: Record<string, Value> = {};
  for (const { id, type } of imagePorts(operation).outputs) {
    const item = value[id];
    if (type === "images" || type === "files" ? Array.isArray(item) && item.every((part) => typeof part === "string")
      : type === "json" ? item !== null && typeof item === "object" : typeof item === "string") result[id] = item as Value;
  }
  if (!Object.hasOwn(result, "output")) throw new Error("The image operation returned no usable output.");
  return result;
}

export function layerizeResultId(metadata: unknown) {
  const response = object(metadata);
  const item = object(Array.isArray(response.data) ? response.data[0] : undefined);
  const ids = [item.layered_asset_id, item.layerize_id, response.layered_asset_id, response.layerize_id];
  // Completed Layerize v2 responses can expose only a generation ID.
  if (item.object_type === "layerized_image" && typeof item.base_image_url === "string") ids.push(response.generation_id);
  return ids.find((id): id is string => typeof id === "string" && /^[\w-]{1,200}$/.test(id));
}
