import { referencePrompt } from "../src/composer/reference-images";
import { parseComposeLayout } from "../src/composer/compose-layout";
import { setTimeout as delay } from "node:timers/promises";
import sharp, { type OverlayOptions } from "sharp";
import { editWindowError, parseEditRegion } from "../src/composer/edit-window";
import { editableFields, imageMaskBehavior, layerizeResultId, type ImageField, type ImageOperation } from "../src/composer/image-operations";
import { fileBytesIssue, imageCombinationIssue, imageFieldIssue, isEmptyInput, normalizeInput } from "../src/composer/image-inputs";
import { acceptsExtendedImages, standardImageAccept } from "../src/composer/media-formats";
import { object } from "../src/composer/workflow-schema";
import { boundedBytes, ImageError, inputFile, saveProviderAsset, storeAsset, storeHtml } from "./image-assets";
import { renderLayerStack } from "./compose-render";
import type { RunContext } from "../src/composer/graph";

function invalid(field: ImageField, reason: string): never {
  throw new ImageError(400, `${field.id.replaceAll("_", " ")}: ${reason}.`);
}

function normalized(operation: ImageOperation, inputs: Record<string, unknown>) {
  const fields = editableFields(operation).flatMap((field) => {
    const raw = inputs[field.id];
    const issue = imageFieldIssue(field, raw);
    if (issue) throw new ImageError(400, issue);
    return isEmptyInput(raw) ? [] : [{ field, value: normalizeInput(field, raw) }];
  });
  const issue = imageCombinationIssue(operation, Object.fromEntries(fields.map(({ field, value }) => [field.id, value])));
  if (issue) throw new ImageError(400, issue);
  return fields;
}

async function providerJson(url: string, key: string, signal: AbortSignal, body?: FormData | string, fal = false) {
  const headers: Record<string, string> = fal ? { Authorization: `Key ${key}` } : { "Api-Key": key };
  if (typeof body === "string") headers["Content-Type"] = "application/json";
  const response = await fetch(url, { method: body === undefined ? "GET" : "POST", headers, body, signal, redirect: "error" });
  if (!response.ok) {
    const reason: Record<number, string> = {
      400: "Check the node inputs and the model's input limits", 401: "Check your API key",
      402: "The provider account has insufficient credits", 403: "This operation is unavailable for this key",
      422: "The provider rejected the inputs", 429: "Provider rate limit reached. Wait and try again",
    };
    let providerMessage = "";
    let rejectReason = "";
    try {
      const body = object(await response.json());
      providerMessage = typeof body.error === "string" ? body.error.trim() : "";
      rejectReason = typeof body.reject_reason === "string" ? body.reject_reason.trim() : "";
    } catch { /* Some provider failures have no JSON body. */ }
    const detail = providerMessage || (rejectReason ? `Provider rejected the request: ${rejectReason}` : reason[response.status] ?? "Provider request failed");
    const error = new ImageError(response.status, `${detail} (HTTP ${response.status}).`);
    throw Object.assign(error, { retryAfter: Math.min(120, Math.max(1, Number(response.headers.get("Retry-After")) || 3)) });
  }
  return object(await response.json());
}

const base = "https://api.ideogram.ai";

async function imageDimensions(value: unknown) {
  if (typeof value !== "string") throw new ImageError(400, "Connect or upload an image before using a mask.");
  const source = await inputFile(value);
  if (!/^image\/(?:png|jpeg|webp)$/.test(source.mime)) throw new ImageError(400, "Masks require PNG, JPEG, or WebP images.");
  const metadata = await sharp(source.bytes, { limitInputPixels: 67_108_864 }).metadata();
  if (!metadata.width || !metadata.height) throw new ImageError(400, "Could not read the image dimensions.");
  return { width: metadata.width, height: metadata.height };
}

async function validateMaskDimensions(operation: ImageOperation, values: Record<string, unknown>) {
  const behavior = imageMaskBehavior(operation);
  if (!behavior || isEmptyInput(values[behavior.field])) return;
  const source = behavior.sourceField === "images"
    ? Array.isArray(values.images) ? values.images[0] : undefined
    : values.image;
  const sourceSize = await imageDimensions(source);
  const masks = behavior.field === "masks"
    ? (Array.isArray(values.masks) ? values.masks : [])
    : [values.mask];
  for (const mask of masks) {
    const maskSize = await imageDimensions(mask);
    if (maskSize.width !== sourceSize.width || maskSize.height !== sourceSize.height) {
      throw new ImageError(400, `The mask must match the source image dimensions (${sourceSize.width}×${sourceSize.height}).`);
    }
  }
}

async function preciseEditInputs(path: string, inputs: Record<string, unknown>) {
  if (!path.includes("/precise-edit/")) return;
  const window = parseEditRegion(inputs.context_window);
  if (!window && !inputs.mask) return;
  const { width, height } = await (await decodeImage(String(inputs.image))).metadata();
  if (window) {
    const issue = editWindowError(window, { width, height }, path, inputs.quality);
    if (issue) throw new ImageError(400, issue);
  }
  return { width, height, window };
}

async function validatePreciseMask(mask: Buffer, image: NonNullable<Awaited<ReturnType<typeof preciseEditInputs>>>) {
  const { data, info } = await sharp(mask).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
  if (info.width !== image.width || info.height !== image.height) throw new ImageError(400, "The mask must match the source image dimensions.");
  let selected = 0;
  const [top, left, bottom, right] = image.window ?? [0, 0, info.height, info.width];
  for (let index = 0; index < data.length; index++) {
    if (data[index] >= 128) continue;
    const x = index % info.width;
    const y = Math.floor(index / info.width);
    if (x < left || x >= right || y < top || y >= bottom) {
      throw new ImageError(400, "The mask selects pixels outside the edit window.");
    }
    selected++;
  }
  if (selected === 0 || selected === data.length) throw new ImageError(400, "The mask needs both selected and unselected pixels.");
}

async function ideogramPayload(operation: ImageOperation, inputs: Record<string, unknown>) {
  const fields = normalized(operation, inputs).map(({ field, value }) => ({
    field, value: field.id === "prompt" ? referencePrompt(operation, value) : value,
  }));
  const values = Object.fromEntries(fields.map(({ field, value }) => [field.id, value]));
  await validateMaskDimensions(operation, values);
  const async = operation.fields.some((field) => field.id === "async");
  const path = operation.path;
  const precise = await preciseEditInputs(path, values);
  const plainGenerate = /^\/v2\/image\/generate\/ideogram-4-[56]$/.test(path) &&
    !fields.some(({ field }) => field.kind === "file" || field.kind === "files");
  let payload: FormData | string;
  if (!operation.multipart || plainGenerate) {
    payload = JSON.stringify(Object.fromEntries([
      ...fields.map(({ field, value }) => [field.id, value]), ...(async ? [["async", true]] : []),
    ]));
  } else {
    const form = new FormData();
    for (const { field, value } of fields) {
      if (field.kind === "file" || field.kind === "files") {
        for (const asset of (Array.isArray(value) ? value : [value]) as string[]) {
          const source = await inputFile(asset);
          const sizeIssue = fileBytesIssue(field, source.bytes.length);
          if (sizeIssue) throw new ImageError(400, sizeIssue);
          const isFont = field.id === "font_candidate_files";
          const standardImage = standardImageAccept.split(",").includes(source.mime);
          const extendedImage = acceptsExtendedImages(path) && /^image\/(?:heif|avif|gif|bmp|tiff)$/.test(source.mime);
          if (isFont ? !source.mime.startsWith("font/") : !standardImage && !extendedImage) {
            invalid(field, isFont ? "upload a font file" : "upload an image in a supported format");
          }
          const inverted = field.id === "mask" && imageMaskBehavior(operation)?.apiPolarity === "black-change";
          const bytes = inverted ? await sharp(source.bytes).flatten({ background: "#000000" }).greyscale().negate().png().toBuffer() : source.bytes;
          if (precise && field.id === "mask") await validatePreciseMask(bytes, precise);
          form.append(field.id, new Blob([new Uint8Array(bytes)], { type: inverted ? "image/png" : source.mime }),
            inverted ? "mask.png" : source.name);
        }
      } else {
        const parts = field.kind === "list" ? value as unknown[] : [value];
        for (const item of parts) form.append(field.id, typeof item === "object" ? JSON.stringify(item) : String(item));
      }
    }
    if (async) form.append("async", "true");
    payload = form;
  }

  return payload;
}

export async function quoteImageOperation(operation: ImageOperation, inputs: Record<string, unknown>, key: string, signal: AbortSignal) {
  if (operation.provider !== "ideogram" || !operation.quote) throw new ImageError(400, "Price quotes are unavailable for this operation.");
  const result = await providerJson(base + operation.path + "?dry_run=true", key, signal, await ideogramPayload(operation, inputs));
  if (result.object !== "price_quote") throw new ImageError(502, "Ideogram did not return a price quote.");
  return result;
}

const validGeneration = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,200}$/.test(value);

async function pollGeneration(id: string, key: string, signal: AbortSignal, settled?: () => void) {
  let wait = 1500;
  while (true) {
    await delay(wait, undefined, { signal });
    let result;
    try { result = await providerJson(`${base}/v2/generations/${id}`, key, signal); }
    catch (error) {
      if (!(error instanceof ImageError) || error.status !== 429) throw error;
      wait = Number((error as ImageError & { retryAfter?: number }).retryAfter ?? 3) * 1000;
      continue;
    }
    if (result.status === "completed") return result;
    if (result.status === "failed") {
      settled?.();
      const reason = typeof result.failure_reason === "string" && /^[a-z\d_]{1,100}$/i.test(result.failure_reason)
        ? ` (${result.failure_reason})` : "";
      throw new ImageError(502, `Ideogram could not complete this generation${reason}.`);
    }
    if (result.status !== "pending") throw new ImageError(502, "Ideogram returned an unknown job status.");
    wait = 1500;
  }
}

async function runIdeogram(operation: ImageOperation, inputs: Record<string, unknown>, key: string, signal: AbortSignal, context?: RunContext) {
  const path = operation.path;
  if (path === "/v2/design/html") {
    const [{ value }] = normalized(operation, inputs);
    const response = await fetch(`${base}${path}/${value}`, { headers: { "Api-Key": key }, signal, redirect: "error" });
    if (!response.ok) throw new ImageError(response.status, `Could not download the Layerize HTML (HTTP ${response.status}).`);
    return { output: await storeHtml(await boundedBytes(response)) };
  }
  let generationId: unknown = context?.generationId;
  let response;
  if (validGeneration(generationId)) {
    response = await pollGeneration(generationId, key, signal, () => context?.onGeneration?.());
  } else {
    response = await providerJson(base + path, key, signal, await ideogramPayload(operation, inputs));
    generationId = response.generation_id;
    if (!Array.isArray(response.data) && validGeneration(generationId)) {
      context?.onGeneration?.(generationId);
      response = await pollGeneration(generationId, key, signal, () => context?.onGeneration?.());
    }
  }
  if (typeof response.error === "string" && response.error) {
    const status = typeof response.status_code === "number" && response.status_code >= 400 && response.status_code <= 599
      ? response.status_code : 502;
    const rejectReason = typeof response.reject_reason === "string" ? ` (${response.reject_reason})` : "";
    throw new ImageError(status, `Ideogram rejected the request: ${response.error}${rejectReason}`);
  }
  if (path.includes("/describe/") || path.endsWith("/magic-prompt")) {
    const prompt = response.json_prompt && typeof response.json_prompt === "object"
      ? JSON.stringify(response.json_prompt)
      : (Array.isArray(response.descriptions) ? response.descriptions.map(object).map((item) => item.text ?? item.description)
        .filter((item): item is string => typeof item === "string").join("\n") : "");
    if (!prompt) throw new ImageError(502, "Ideogram returned no description.");
    return { output: prompt, metadata: response, json_prompt: response.json_prompt, aspect_ratio: response.aspect_ratio };
  }
  if (path === "/v1/layerize-logos") return {
    output: await saveProviderAsset(response.base_image_url, "ideogram", signal),
    layers: { items: Array.isArray(response.layers) ? response.layers : [] },
    metadata: response,
  };
  const items = Array.isArray(response.data) ? response.data.map(object).filter((item) => item.is_image_safe !== false) : [];
  const metadata = { ...response, generation_id: generationId, data: items };
  if (path.includes("/layerize/")) {
    const result = items[0];
    const document = object(result?.document);
    const blocks = Array.isArray(document.text_blocks) ? document.text_blocks.map(object)
      : Array.isArray(result?.text_blocks) ? result.text_blocks.map(object) : [];
    const cleanBase = await saveProviderAsset(result?.base_image_url ?? document.base_image_url, "ideogram", signal);
    const text = blocks.map((block) => block.text).filter((item): item is string => typeof item === "string").join("\n");
    const layerizeId = layerizeResultId(metadata);
    return { output: cleanBase, text, blocks: { items: blocks }, metadata, ...(layerizeId && { layerize_id: layerizeId }) };
  }
  if (!items.length) throw new ImageError(502, "Ideogram returned no usable images.");
  const svg = path.startsWith("/v2/svg/");
  const images = await Promise.all(items.map((item) => saveProviderAsset(item.url, "ideogram", signal, svg)));
  return svg ? { output: images[0], files: images, asset_id: items[0]?.asset_id, metadata: { ...metadata, assets: images } }
    : { output: images[0], images, metadata };
}

const decodeImage = async (value: string) => {
  const source = await inputFile(value);
  if (!/^image\/(png|jpeg|webp)$/.test(source.mime)) throw new ImageError(400, "Use a raster image for this operation.");
  return sharp(source.bytes, { limitInputPixels: 67_108_864 });
};

const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

async function localImage(operation: ImageOperation, inputs: Record<string, unknown>) {
  const values = Object.fromEntries(normalized(operation, inputs).map(({ field, value }) => [field.id, value]));
  if (operation.path === "local:pick") {
    const image = (values.images as string[])[Number(values.index ?? 1) - 1];
    if (!image) throw new ImageError(400, "Choose an image or layer that exists.");
    return { output: image };
  }
  if (operation.path === "local:cutout") {
    const source = await decodeImage(String(values.image));
    const { data, info } = await source.toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const mask = await decodeImage(String(values.mask));
    const selected = await mask.flatten({ background: "#000000" }).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
    if (info.width !== selected.info.width || info.height !== selected.info.height) throw new ImageError(400, "The mask must match the source image dimensions.");
    for (let pixel = 0; pixel < selected.data.length; pixel++) {
      const alpha = pixel * 4 + 3;
      data[alpha] = Math.round(data[alpha] * selected.data[pixel] / 255);
    }
    const bytes = await sharp(data, { raw: info }).png().toBuffer();
    return { output: await storeAsset(bytes) };
  }
  if (operation.path === "local:export-image") {
    const source = await decodeImage(String(values.image));
    const { width, height } = await source.metadata();
    const requestedWidth = typeof values.width === "number" ? values.width : undefined;
    const requestedHeight = typeof values.height === "number" ? values.height : undefined;
    if ((requestedWidth ?? width) > width || (requestedHeight ?? height) > height) {
      throw new ImageError(400, "Connect an Upscale node to export above the original size.");
    }
    if (requestedWidth || requestedHeight) source.resize(requestedWidth, requestedHeight, { fit: "inside", withoutEnlargement: true });
    const format = values.format;
    if (format === "jpeg") return { output: await storeAsset(await source.flatten({ background: "#ffffff" }).jpeg().toBuffer()) };
    if (format === "webp") return { output: await storeAsset(await source.webp().toBuffer()) };
    return { output: await storeAsset(await source.png().toBuffer()) };
  }
  let backgroundSource = values.background;
  if (values.layout !== undefined) {
    try { backgroundSource = parseComposeLayout(values.layout).background ?? backgroundSource; }
    catch (error) { throw new ImageError(400, error instanceof Error ? error.message : "Invalid composition."); }
  }
  const background = await decodeImage(String(backgroundSource));
  const { width, height } = await background.metadata();
  if (values.layout !== undefined) {
    const layers = await renderLayerStack(values, width, height, decodeImage);
    return { output: await storeAsset(await (layers.length ? background.composite(layers) : background).png().toBuffer()) };
  }
  const layers: OverlayOptions[] = [];
  if (values.foreground) {
    const left = Number(values.x ?? 0);
    const top = Number(values.y ?? 0);
    const foreground = await decodeImage(String(values.foreground));
    const dimensions = await foreground.metadata();
    const scale = Number(values.scale_percent ?? 100) / 100;
    const placedWidth = Math.max(1, Math.round(dimensions.width * scale));
    const placedHeight = Math.max(1, Math.round(dimensions.height * scale));
    if (left + placedWidth > width || top + placedHeight > height) {
      throw new ImageError(400, "Foreground extends beyond the background. Use a larger background or adjust its position.");
    }
    if (scale !== 1) foreground.resize(placedWidth, placedHeight);
    layers.push({ input: await foreground.png().toBuffer(), left, top });
  }
  if (values.text_blocks !== undefined || values.overlays !== undefined) {
    layers.push(...await renderLayerStack(values, width, height, decodeImage));
  }
  if (typeof values.headline === "string" && values.headline.trim()) {
    const size = Number(values.text_size ?? 48);
    const text = escapeXml(values.headline);
    const overlay = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><text x="${Math.round(width * .06)}" y="${Math.round(height * .06 + size)}" font-family="sans-serif" font-weight="bold" font-size="${size}" fill="${values.text_color ?? "#ffffff"}">${text}</text></svg>`;
    layers.push({ input: Buffer.from(overlay) });
  }
  const composed = layers.length ? background.composite(layers) : background;
  return { output: await storeAsset(await composed.png().toBuffer()) };
}

export async function executeImageOperation(
  operation: ImageOperation, inputs: Record<string, unknown>, signal: AbortSignal, key?: string, context?: RunContext,
) {
  if (operation.provider === "local") return localImage(operation, inputs);
  if (!key) throw new ImageError(503, operation.provider === "ideogram"
    ? "Save your Ideogram API key using the key icon." : "Set FAL_KEY in .env.local to use fal image tools.");
  if (operation.provider === "ideogram") return runIdeogram(operation, inputs, key, signal, context);
  const values = Object.fromEntries(normalized(operation, inputs).map(({ field, value }) => [field.id, value]));
  const source = await inputFile(String(values.image));
  if (!/^image\/(png|jpeg|webp)$/.test(source.mime)) throw new ImageError(400, "Upload a raster image.");
  const imageUrl = `data:${source.mime};base64,${source.bytes.toString("base64")}`;
  if (operation.path === "fal:select") {
    const { width, height } = await sharp(source.bytes).metadata();
    const x = Math.min(width - 1, Math.floor(width * Number(values.x_percent) / 100));
    const y = Math.min(height - 1, Math.floor(height * Number(values.y_percent) / 100));
    const result = await providerJson("https://fal.run/fal-ai/sam-3/image", key, signal, JSON.stringify({
      image_url: imageUrl, point_prompts: [{ x, y, label: 1 }], apply_mask: false,
    }), true);
    const mask = Array.isArray(result.masks) ? object(result.masks[0]).url : undefined;
    if (!mask) throw new ImageError(502, "No object found at this point. Try another point or use the brush.");
    const saved = await saveProviderAsset(mask, "fal", signal);
    const file = await inputFile(saved);
    const normalizedMask = await sharp(file.bytes).flatten({ background: "#000000" })
      .resize(width, height, { fit: "fill", kernel: "nearest" }).greyscale().threshold(128).png().toBuffer();
    return { output: await storeAsset(normalizedMask) };
  }
  const result = await providerJson("https://fal.run/fal-ai/qwen-image-layered", key, signal, JSON.stringify({
    image_url: imageUrl,
    num_layers: values.num_layers, seed: values.seed, output_format: "png",
  }), true);
  const items = Array.isArray(result.images) ? result.images.map(object) : [];
  if (!items.length) throw new ImageError(502, "fal returned no layers.");
  return { output: await Promise.all(items.map((item) => saveProviderAsset(item.url, "fal", signal))) };
}
