import { referenceMentionIssue } from "./reference-images";
import { imageMaskBehavior, type ImageField, type ImageOperation } from "./image-operations";

type SchemaType = "string" | "number" | "integer" | "array" | "object" | "boolean" | "null";
export type ValueRules = {
  type?: SchemaType | SchemaType[];
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  required?: string[];
  items?: ValueRules;
  properties?: Record<string, ValueRules>;
  oneOf?: ValueRules[];
  anyOf?: ValueRules[];
};

function matchesType(type: SchemaType, value: unknown) {
  switch (type) {
    case "null": return value === null;
    case "array": return Array.isArray(value);
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    default: return typeof value === type;
  }
}

function valueIssue(rules: ValueRules, value: unknown, name: string): string | undefined {
  const types = rules.type ? [rules.type].flat() : [];
  if (types.length && !types.some((type) => matchesType(type, value))) return `${name} must be ${types.join(" or ")}.`;
  if (rules.enum && !rules.enum.includes(value)) return `${name} must use a supported value.`;
  if (rules.oneOf && rules.oneOf.filter((rule) => !valueIssue(rule, value, name)).length !== 1) return `${name} must match one supported form.`;
  if (rules.anyOf && !rules.anyOf.some((rule) => !valueIssue(rule, value, name))) return `${name} must match a supported form.`;
  if (typeof value === "string") {
    if (value.length < (rules.minLength ?? 0) || value.length > (rules.maxLength ?? Infinity)) return `${name} has an invalid length.`;
    if (rules.pattern && !new RegExp(rules.pattern).test(value)) return `${name} has an invalid format.`;
  } else if (typeof value === "number") {
    if (value < (rules.minimum ?? -Infinity) || value > (rules.maximum ?? Infinity)) return `${name} is outside the supported range.`;
  } else if (Array.isArray(value)) {
    if (value.length < (rules.minItems ?? 0) || value.length > (rules.maxItems ?? Infinity)) return `${name} has an invalid number of items.`;
    if (rules.items) {
      for (const [index, item] of value.entries()) {
        const issue = valueIssue(rules.items, item, `${name} item ${index + 1}`);
        if (issue) return issue;
      }
    }
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    for (const key of rules.required ?? []) if (!Object.hasOwn(record, key)) return `${name} needs ${key}.`;
    for (const [key, child] of Object.entries(rules.properties ?? {})) {
      if (!Object.hasOwn(record, key)) continue;
      const issue = valueIssue(child, record[key], `${name}.${key}`);
      if (issue) return issue;
    }
  }
}

export const isEmptyInput = (value: unknown) => value === undefined || value === null || value === "";
export function normalizeInput(field: ImageField, value: unknown) {
  if (typeof value !== "string" || !value) return value;
  if (field.kind === "files") return [value];
  // Older Vectorizer cards stored these controls as text.
  if (field.kind === "number" && ["shape_density", "color_variety"].includes(field.id) && /^\d+(?:\.\d+)?$/.test(value.trim())) {
    return Number(value);
  }
  return value;
}

export function imageFieldIssue(field: ImageField, raw: unknown, checkRequired = true) {
  const name = field.id.replaceAll("_", " ");
  if (isEmptyInput(raw)) return field.required && checkRequired ? `${name} is required.` : undefined;
  const value = normalizeInput(field, raw);
  if (field.id === "webhook_url" && (typeof value !== "string" || !URL.canParse(value) || new URL(value).protocol !== "https:")) {
    return "Webhook URL must be an HTTPS address.";
  }
  const { kind, choices, minimum, maximum, minLength, maxLength, minItems, maxItems, pattern, rules } = field;
  if (choices && !choices.includes(value as string | number | boolean)) return `${name} must use a supported option.`;
  if (kind === "list" || kind === "files") return valueIssue({
    ...rules, type: "array", minItems: minItems ?? (field.required ? 1 : 0), maxItems,
    ...(kind === "files" && { items: { type: "string", minLength: 1 } }),
  }, value, name);
  if (kind === "json") return rules ? valueIssue(rules, value, name) : undefined;
  if ((kind === "text" || kind === "file") && typeof value === "string" && !value.trim()) return `${name} needs a value.`;
  return valueIssue({ type: kind === "text" || kind === "file" ? "string" : kind, minimum, maximum, minLength, maxLength, pattern }, value, name);
}

export const fileBytesIssue = (field: ImageField, size: number) => field.maxBytes !== undefined && size > field.maxBytes
  ? `${field.id.replaceAll("_", " ")} files must be ${field.maxBytes / 1_000_000} MB or smaller.` : undefined;

export function imageCombinationIssue(operation: ImageOperation, inputs: Record<string, unknown>) {
  const mention = referenceMentionIssue(operation, inputs);
  if (mention) return mention;
  const present = (id: string) => !isEmptyInput(inputs[id]) && (!Array.isArray(inputs[id]) || inputs[id].length > 0);
  const count = (id: string) => Array.isArray(inputs[id]) ? inputs[id].length : Number(present(id));
  const path = operation.path;
  const fields = new Set(operation.fields.map(({ id }) => id));
  if (fields.has("style_preset") && present("style_preset") &&
      (present("style_codes") || present("style_reference_images"))) {
    return "Choose a style preset or use style codes and reference images.";
  }
  const alternateImage = /^\/v2\/image\/remix\/ideogram-4-[56]$/.test(path) || path === "/v2/svg/vectorize/ideogram-vector-1";
  if (alternateImage && present("image") === present("image_asset_identifier")) return "Supply one source image or one Ideogram asset identifier.";
  if (alternateImage && present("reference_images") && present("reference_image_asset_identifiers")) return "Choose uploaded reference images or reference asset identifiers.";
  if (path === "/v2/tool/ghost-mannequin") {
    if (!["garment_images", "front_image", "back_image", "left_image", "right_image", "top_image", "bottom_image"].some(present)) {
      return "Upload at least one garment photo.";
    }
    if (present("output_reference_image") && present("output_reference_asset_identifier")) return "Choose one presentation reference image or asset identifier.";
  }
  const mask = imageMaskBehavior(operation);
  if (mask && present(mask.field)) {
    if (operation.family === "Precise Edit" && count("reference_images") > 3) {
      return "Precise Edit can use at most three reference images with a mask.";
    }
    if (!present(mask.sourceField)) return mask.sourceField === "images"
      ? "Upload at least one source image before using a mask."
      : "Upload the source image before using a mask.";
    if (mask.maxSourceImages && count(mask.sourceField) > mask.maxSourceImages) {
      return `A masked request supports at most ${mask.maxSourceImages} source images in total.`;
    }
    if (mask.forbidsSize && present("size")) return "A masked generation keeps the source size, so clear Size.";
  }
  if (path === "/v2/image/generate/ideogram-4-5" && inputs.quality === "very_low" && !present("images")) {
    return "Ideogram 4.5 Very low quality requires a source image. Choose Low for text-to-image.";
  }
  if (/^\/v2\/image\/generate\/ideogram-4-[56]$/.test(path) && present("size")) {
    const size = String(inputs.size);
    const presets = path.endsWith("4-6") ? ["auto", "auto_2k", "auto_4k", "source"] : ["auto", "source"];
    const sourceImages = present("images");
    if (!presets.includes(size) && !/^\d+x\d+$/.test(size)) return "Size must be a supported preset or WIDTHxHEIGHT.";
    if (size === "source" && !sourceImages) return "Size ‘source’ requires a source image.";
    if (size === "auto_4k" && inputs.quality === "very_low") return "Size ‘auto_4k’ is unavailable at very_low quality.";
    if (/^\d+x\d+$/.test(size)) {
      const [width, height] = size.split("x").map(Number);
      const maxPixels = path.endsWith("4-6") && inputs.quality !== "very_low" ? 4096 ** 2 : 2048 ** 2;
      const maxSide = path.endsWith("4-6") ? (inputs.quality === "very_low" ? 4608 : 8192) : Infinity;
      const constrained = sourceImages || path.endsWith("4-6");
      if (width < 256 || height < 256 || width % 32 || height % 32 || (constrained && (width > maxSide || height > maxSide ||
          width * height > maxPixels || Math.max(width / height, height / width) > 6))) {
        return `Size ${size} is outside this model’s supported dimensions.`;
      }
    }
  }
  if (path === "/v2/tool/colorways" && present("masks") && count("masks") !== count("colors")) return "Provide one color per mask.";
  if (path === "/v2/tool/material-swap" && present("masks") && count("materials") !== 1 && count("materials") !== count("masks")) {
    return "Provide one shared material or one material per mask.";
  }
}
