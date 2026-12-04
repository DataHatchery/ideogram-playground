import type { NodePrice } from "./PriceQuote";

// Hosted API list rates in USD micros. https://ideogram.ai/pricing/?pricing_tab=api
const standard = { very_low: 8_000, low: 30_000, medium: 60_000, high: 100_000 };
const standard4k = { low: 60_000, medium: 120_000, high: 200_000 };
const editing = { ...standard, high: 220_000 };
const editing4k = { low: 60_000, medium: 200_000, high: 600_000 };

// Ideogram's token-based examples for a short prompt and one GPT Image 2.5 output.
const gpt25Examples: Record<string, readonly [number, number, number]> = {
  "1024x1024": [6_900, 14_200, 53_700],
  "1024x1536": [5_800, 11_300, 42_200],
  "1536x1024": [5_800, 11_300, 42_200],
  "2048x2048": [13_000, 27_800, 108_100],
};

const gpt2Examples: Record<string, readonly [number, number, number]> = {
  "1024x1024": [6_900, 53_700, 211_800],
  "1024x1536": [5_800, 42_200, 165_700],
  "1536x1024": [5_800, 42_200, 165_700],
  "2048x2048": [13_000, 108_100, 429_200],
};

export function gptImageExamplePrice(inputs: Record<string, unknown>, unresolved: string[], baseModel = false,
  replaceBackground = false): NodePrice | undefined {
  if (unresolved.some((id) => id !== "prompt")) return;
  const resolution = inputs.resolution;
  const quality = inputs.quality === "auto" || inputs.quality === undefined ? "high" : inputs.quality;
  const tier = ["low", "medium", "high"].indexOf(String(quality));
  const count = inputs.num_images ?? 1;
  const examples = baseModel ? gpt2Examples : gpt25Examples;
  const rows = resolution === undefined || resolution === "" ? Object.values(examples)
    : typeof resolution === "string" && Object.hasOwn(examples, resolution) ? [examples[resolution]] : [];
  if (!rows.length || tier < 0 || typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 8) return;
  if (replaceBackground && typeof inputs.image !== "string") return;
  const references = replaceBackground ? 1 : Array.isArray(inputs.images) ? inputs.images.length : Number(Boolean(inputs.images));
  const costs = rows.flatMap((row) => baseModel && !replaceBackground ? row : [row[tier]])
    .map((value) => value * count + 8_192 * references);
  const micros = Math.min(...costs);
  const high = Math.max(...costs);
  return { kind: "priced", micros, estimated: true, example: true, exampleHigh: high > micros ? high : undefined };
}

export function publishedImagePrice(path: string, inputs: Record<string, unknown>, unresolved: string[]): NodePrice | undefined {
  const fixed = (micros: number, ceiling?: number): NodePrice =>
    ({ kind: "priced", micros, estimated: true, ceiling, published: true });
  if (path === "/v2/tool/ad-resizer") {
    // API pricing examples for one source image, one short prompt, and one output.
    if ((inputs.num_images ?? 1) !== 1 || unresolved.some((field) => field !== "image")) return;
    const resolution = /^(\d+)x(\d+)$/.exec(String(inputs.resolution));
    const quality = ["low", "medium", "high"].indexOf(String(inputs.quality));
    if (!resolution || quality < 0) return;
    const pixels = Number(resolution[1]) * Number(resolution[2]);
    const examples = [
      [1024 ** 2, 15_100, 22_400, 61_900],
      [1024 * 1536, 14_000, 19_500, 50_400],
      [2048 ** 2, 21_200, 36_000, 116_300],
    ];
    const upper = examples.findIndex(([area]) => area >= pixels);
    if (upper < 0 || pixels < examples[0][0]) return;
    const high = examples[upper];
    const low = pixels === high[0] ? high : examples[upper - 1];
    const rates = [low[quality + 1], high[quality + 1]];
    const micros = Math.min(...rates);
    const exampleHigh = Math.max(...rates);
    return { kind: "priced", micros, estimated: true, example: true, exampleHigh };
  }
  if (path === "/v2/image/describe/ideogram-3" || path === "/v2/image/describe/ideogram-4" ||
      path === "/v2/image/remove-background/ideogram-1") return fixed(10_000);
  // fal publishes these per decomposition and per segmentation request.
  if (path === "fal:split") return fixed(50_000);
  if (path === "fal:select") return fixed(5_000);
  if (path === "/v2/design/layerize/ideogram-3") return fixed(90_000);
  if (path === "/v2/svg/vectorize/ideogram-vector-1") return fixed(100_000);

  const quantity = inputs.num_images ?? 1;
  if (unresolved.includes("num_images") || typeof quantity !== "number" ||
      !Number.isInteger(quantity) || quantity < 1 || quantity > 8) return;
  const hasImages = (field: string) => (Array.isArray(inputs[field]) ? inputs[field].length > 0 : Boolean(inputs[field])) ||
    unresolved.some((handle) => handle === field || handle.startsWith(field + ":"));

  if (path === "/v2/image/generate/p-image-ideogram" && !unresolved.includes("quality")) {
    const rates: Record<string, number> = { very_low: 3_000, low: 7_500, medium: 10_000, high: 15_000, very_high: 33_000 };
    const unit = rates[String(inputs.quality ?? "medium")];
    if (typeof unit !== "number") return;
    const resolution = inputs.resolution;
    if (resolution === "1k") return fixed(unit * quantity);
    if (resolution === "2k") return fixed(unit * quantity * 2);
    if (resolution === undefined) return fixed(unit * quantity, unit * quantity * 2);
  }

  const nano = /^\/v2\/image\/generate\/nano-banana-(2|pro)$/.exec(path);
  if (nano && !unresolved.includes("resolution_tier")) {
    const rates = nano[1] === "2" ? [67_200, 100_800, 151_200] : [134_400, 134_400, 240_000];
    const unit = rates[["1K", "2K", "4K"].indexOf(String(inputs.resolution_tier ?? "1K"))];
    if (unit !== undefined) return fixed(unit * quantity);
  }

  if (path === "/v2/svg/generate/ideogram-vector-1" && !unresolved.includes("quality")) {
    const high = hasImages("images") || hasImages("image_asset_identifiers") ? 320_000 : 200_000;
    const rate: Record<string, number> = { low: 130_000, medium: 160_000, high };
    const unit = rate[String(inputs.quality ?? "medium")];
    if (typeof unit === "number") return fixed(unit * quantity);
  }

  const legacy = /^\/v2\/image\/(generate|remix|inpaint|reframe|replace-background)\/(ideogram-(?:4|3|2a|2)(?:-character|-custom-model|-transparent)?)$/.exec(path);
  if (legacy && !unresolved.some((handle) => ["rendering_speed", "upscale_factor", "output_resolution"].includes(handle))) {
    const rates: Record<string, readonly (number | undefined)[]> = {
      "ideogram-4": [30_000, 60_000, 100_000],
      "ideogram-4-custom-model": [60_000, 120_000, 200_000],
      "ideogram-4-transparent": [30_000, 60_000, 100_000],
      "ideogram-3": [30_000, 60_000, 90_000],
      "ideogram-3-character": [100_000, 150_000, 200_000],
      "ideogram-3-custom-model": [60_000, 120_000, 180_000],
      "ideogram-3-transparent": [40_000, 70_000, 100_000],
      "ideogram-2a": [25_000, 40_000],
      "ideogram-2": [50_000, 80_000],
    };
    const model = legacy[2];
    const speed = inputs.rendering_speed ?? (model.endsWith("-custom-model") ? undefined : "default");
    const unit = rates[model]?.[["turbo", "default", "quality"].indexOf(String(speed))];
    if (unit === undefined) return;
    const surcharge = model === "ideogram-3-transparent"
      ? (inputs.upscale_factor === "x4" ? 160_000 : inputs.upscale_factor === "x2" ? 120_000 : 0)
      : model === "ideogram-4-transparent"
        ? (inputs.output_resolution === "8k" ? 320_000 : inputs.output_resolution === "4k" ? 160_000 : 0)
        : 0;
    return fixed((unit + surcharge) * quantity);
  }

  const model = /^\/v2\/image\/(generate|precise-edit|remix)\/ideogram-4-([56])$/.exec(path);
  if (!model || unresolved.some((handle) => ["quality", "size"].includes(handle))) return;
  const precise = model[1] === "precise-edit";
  const remix = model[1] === "remix";
  const is46 = model[2] === "6";
  // The published 4.6 table gives Generate and Precise Edit rates.
  if (remix && is46) return;
  const hasSource = precise || (remix
    ? hasImages("reference_images") || hasImages("reference_image_asset_identifiers")
    : hasImages("images"));
  const quality = String(inputs.quality ?? (remix || (!is46 && !hasSource) ? "high" : "medium"));
  const baseRates: Record<string, number> = hasSource ? editing : standard;
  const highRates: Record<string, number> = hasSource ? editing4k : standard4k;
  const base = baseRates[quality];
  const high = highRates[quality];
  if (!Object.hasOwn(baseRates, quality) || (!hasSource && !is46 && quality === "very_low")) return;
  if (!is46) return fixed(base * quantity);
  // Precise Edit bills from the full input image, even with an explicit context window.
  // Without a live quote, both source-size tiers are possible.
  if (precise) return fixed(base * quantity, high ? high * quantity : undefined);
  const size = String(inputs.size ?? "auto");
  const dimensions = /^(\d+)x(\d+)$/.exec(size);
  const pixels = dimensions ? Number(dimensions[1]) * Number(dimensions[2]) : undefined;
  const uses4k = size === "auto_4k" || (pixels !== undefined && pixels > 2048 ** 2);
  if (uses4k) return high ? fixed(high * quantity) : undefined;
  const unknownSize = pixels === undefined && (size === "source" || Boolean(inputs.mask) || unresolved.includes("mask"));
  return fixed(base * quantity, unknownSize && high ? high * quantity : undefined);
}
