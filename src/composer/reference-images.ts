import type { ImageOperation } from "./image-operations";

export function referenceField(operation: ImageOperation) {
  if (!/^\/v2\/image\/generate\//.test(operation.path)) return;
  return operation.fields.find(({ id, kind }) => kind === "files" && id === "images");
}

export function referencePaths(value: unknown): string[] {
  if (typeof value === "string") return value ? [value] : [];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item)) : [];
}

const mentions = /@img_(\d+)\b/g;

export function referenceMentionIssue(operation: ImageOperation, inputs: Record<string, unknown>) {
  if (!operation.path.startsWith("/v2/image/generate/") || typeof inputs.prompt !== "string" || inputs.prompt.trimStart().startsWith("{")) return;
  const field = referenceField(operation);
  const count = field ? Math.min(field.maxItems ?? 20, referencePaths(inputs[field.id]).length) : 0;
  const inactive = [...inputs.prompt.matchAll(mentions)].find((match) => Number(match[1]) < 1 || Number(match[1]) > count);
  if (inactive) return `${inactive[0]} has no active source image on this model.`;
}

export function referencePrompt(operation: ImageOperation, prompt: unknown) {
  return referenceField(operation) && typeof prompt === "string" && !prompt.trimStart().startsWith("{")
    ? prompt.replace(mentions, (_, index) => `source image ${Number(index)}`) : prompt;
}
