import type { Port, PortType, WorkflowSpec } from "./graph";

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export const modelId = /^[a-z\d][a-z\d_-]*(?:\/[a-z\d][a-z\d_.-]*){1,7}$/i;
export const versionId = /^[a-f\d]{64}$/i;
const fieldId = /^[a-zA-Z_][a-zA-Z0-9_-]{0,79}$/;
const supportedTypes = new Set(["text", "number", "checkbox", "image", "audio", "video", "images", "any"]);

export function parseModelUrl(text: string) {
  let url: URL;
  try { url = new URL(text.trim()); } catch { throw new Error("Enter a fal.ai or Replicate model URL."); }
  const fal = url.hostname === "fal.ai" && url.pathname.startsWith("/models/");
  const replicate = url.hostname === "replicate.com";
  const segments = url.pathname.split("/").filter(Boolean);
  const model = fal ? segments.slice(1).filter((segment, index, rest) => index !== rest.length - 1 || segment !== "api").join("/")
    : segments.slice(0, 2).join("/");
  if (url.protocol !== "https:" || url.username || url.password || url.port || (!fal && !replicate) ||
      model.length > 200 || !modelId.test(model)) throw new Error("Enter a supported HTTPS model URL.");
  return { provider: fal ? "fal" as const : "replicate" as const, model };
}

function mode(name: string, schema: Record<string, unknown>): PortType {
  if (schema.type === "integer" || schema.type === "number") return "number";
  if (schema.type === "boolean") return "checkbox";
  if (schema.type === "array" && /image/i.test(name)) return "images";
  if (schema.type === "object" || schema.type === "array") return "any";
  if (schema.format === "uri" || /(?:_url|_file)$/i.test(name)) {
    if (/audio|sound|voice/i.test(name)) return "audio";
    if (/video/i.test(name)) return "video";
    if (/image|mask|photo/i.test(name)) return "image";
  }
  return "text";
}

export function fieldsFromSchema(schema: unknown): Port[] {
  const input = object(schema);
  const required = Array.isArray(input.required) ? input.required : [];
  return Object.entries(object(input.properties)).filter(([id]) => fieldId.test(id) && !["constructor", "prototype", "__proto__"].includes(id))
    .slice(0, 100).map(([id, value]) => {
      const schema = object(value);
      const alternatives = Array.isArray(schema.anyOf) ? schema.anyOf.map(object).filter((item) => item.type !== "null") : [];
      const field = alternatives.length === 1 ? { ...alternatives[0], ...schema } : schema;
      return {
        id, label: typeof field.title === "string" ? field.title.slice(0, 80) : id,
        type: mode(id, field), required: required.includes(id),
        ...(typeof field.default === "string" || typeof field.default === "number" || typeof field.default === "boolean" ? { defaultValue: field.default } : {}),
        ...(Array.isArray(field.enum) && field.enum.every((entry) => typeof entry === "string") ? { options: field.enum.slice(0, 60) } : {}),
      };
    });
}

export function parseImportedWorkflow(value: unknown): WorkflowSpec {
  const data = object(value);
  const { provider, model, version, fields, outputType } = data;
  if ((provider !== "fal" && provider !== "replicate") || typeof model !== "string" ||
      model.length > 200 || !modelId.test(model) || !Array.isArray(fields) || fields.length > 100 ||
      (provider === "replicate" && (typeof version !== "string" || !versionId.test(version))) ||
      typeof outputType !== "string" || !supportedTypes.has(outputType)) throw new Error("Invalid imported model.");
  const seen = new Set<string>();
  const parsedFields = fields.map((item): Port => {
    const field = object(item);
    if (typeof field.id !== "string" || !fieldId.test(field.id) || seen.has(field.id) ||
        ["constructor", "prototype", "__proto__"].includes(field.id) ||
        typeof field.type !== "string" || !supportedTypes.has(field.type)) throw new Error("Invalid model field.");
    seen.add(field.id);
    return {
      id: field.id, type: field.type as PortType, required: field.required === true,
      label: typeof field.label === "string" ? field.label.slice(0, 80) : field.id,
      ...(typeof field.defaultValue === "string" || typeof field.defaultValue === "number" || typeof field.defaultValue === "boolean" ? { defaultValue: field.defaultValue } : {}),
      ...(Array.isArray(field.options) ? { options: field.options.filter((option): option is string => typeof option === "string").slice(0, 60) } : {}),
    };
  });
  return { provider, model, version: typeof version === "string" ? version : undefined, fields: parsedFields, outputType: outputType as PortType, imported: true };
}
