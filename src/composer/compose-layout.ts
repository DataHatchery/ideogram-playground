export type LayerBox = {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  locked?: true;
};
export type ImageLayer = LayerBox & { kind: "image"; source: string | number; fit: "contain" | "cover" };
export type TextLayer = LayerBox & {
  kind: "text"; text: string; bindHeadline?: true; size: number; color: string;
  family: string; align: "left" | "center" | "right"; bold: boolean; italic: boolean; underline?: true; strike?: true; angle: number; lineHeight: number;
};
export type ComposeLayer = ImageLayer | TextLayer;
export type ComposeLayout = { layers: ComposeLayer[]; background?: string };

const rasterAsset = /^\/api\/composer\/assets\/[a-f0-9]{64}\.(?:png|jpg|webp)$/;

const number = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
export const fontFamilies = ["sans-serif", "serif", "monospace", "Arial", "Georgia", "Helvetica", "Verdana", "Times New Roman", "Courier New", "Avenir", "Baskerville", "Didot", "Futura", "Gill Sans", "Palatino", "Trebuchet MS"];
export const validFont = (font: unknown): font is string => typeof font === "string" && /^[\p{L}\d -]{1,64}$/u.test(font);

export function parseComposeLayout(value: unknown): ComposeLayout {
  const { layers, background } = record(value);
  if (background !== undefined && (typeof background !== "string" || !rasterAsset.test(background))) throw new Error("Invalid version background.");
  if (!Array.isArray(layers) || layers.length > 20) throw new Error("A composition supports up to 20 layers.");
  const ids = new Set<string>();
  return { ...(typeof background === "string" && { background }), layers: layers.map((raw) => {
    const item = record(raw);
    if (typeof item.id !== "string" || !/^[\w-]{1,80}$/.test(item.id) || ids.has(item.id) ||
        typeof item.name !== "string" || item.name.length > 100 ||
        !number(item.x, 0, 100) || !number(item.y, 0, 100) ||
        !number(item.width, .1, 100) || !number(item.height, .1, 100) || !number(item.opacity, 0, 100)) {
      throw new Error("Invalid layer position, size, or opacity.");
    }
    ids.add(item.id);
    const box: LayerBox = {
      id: item.id, name: item.name, ...(item.locked === true && { locked: true as const }), x: item.x as number, y: item.y as number,
      width: item.width as number, height: item.height as number, opacity: item.opacity as number,
    };
    const source = item.source;
    const validSource = typeof source === "string"
      ? source === "foreground" || rasterAsset.test(source)
      : typeof source === "number" && Number.isInteger(source) && number(source, 0, 19);
    if (item.kind === "image" && validSource &&
        (item.fit === "contain" || item.fit === "cover")) {
      return { ...box, kind: "image", source: item.source as ImageLayer["source"], fit: item.fit };
    }
    if (item.kind === "text" && typeof item.text === "string" && item.text.length <= 2000 &&
        number(item.size, .5, 100) && validFont(item.family) && typeof item.color === "string" && /^#[a-f\d]{6}$/i.test(item.color) &&
        (item.align === "left" || item.align === "center" || item.align === "right") && number(item.angle, -180, 180)) {
      return { ...box, kind: "text", text: item.text, ...(item.bindHeadline === true && { bindHeadline: true as const }),
        size: item.size as number, color: item.color, family: item.family, align: item.align, angle: item.angle as number,
        bold: item.bold === true, italic: item.italic === true,
        ...(item.underline === true && { underline: true as const }), ...(item.strike === true && { strike: true as const }), lineHeight: number(item.lineHeight, .5, 3) ? item.lineHeight as number : 1.15 };
    }
    throw new Error("Invalid layer settings.");
  }) };
}

export function newTextLayer(text = "Your text"): TextLayer {
  return { id: crypto.randomUUID(), kind: "text", name: "Text", text, x: 6, y: 6, width: 88, height: 30,
    opacity: 100, size: 6, color: "#ffffff", family: "sans-serif", align: "left", bold: true, italic: false, angle: 0, lineHeight: 1.15 };
}

export function newImageLayer(source: ImageLayer["source"], width = 100, height = 100): ImageLayer {
  return { id: crypto.randomUUID(), kind: "image", name: typeof source === "number" ? `Image ${source + 1}` : source === "foreground" ? "Foreground" : "Image",
    source, x: 0, y: 0, width, height, opacity: 100, fit: "contain" };
}

export function extractedTextLayers(value: unknown, width: number, height: number): TextLayer[] {
  const items = record(value).items;
  if (!Array.isArray(items)) return [];
  const clamp = (value: unknown, ratio: number, fallback: number, min: number, max: number) => {
    const numeric = typeof value === "number" && Number.isFinite(value) ? value * ratio : fallback;
    return Math.max(min, Math.min(max, numeric));
  };
  return items.slice(0, 20).flatMap((raw): TextLayer[] => {
    const block = record(raw);
    if (typeof block.text !== "string" || !block.text.trim()) return [];
    const formatting = Array.isArray(block.formatting) ? block.formatting : [];
    const coerce = (input: unknown) => typeof input === "string" && input.trim() ? Number(input) : input;
    return [{ ...newTextLayer(block.text.slice(0, 2000)), name: block.text.slice(0, 48),
      x: clamp(block.x, 100 / width, 6, 0, 100), y: clamp(block.y, 100 / height, 6, 0, 100),
      width: clamp(block.width, 100 / width, 88, .1, 100), height: clamp(block.height, 100 / height, 30, .1, 100),
      size: clamp(block.font_size, 400 / (3 * width), 6, .5, 100), angle: clamp(coerce(block.angle), 1, 0, -180, 180),
      lineHeight: clamp(coerce(block.line_height), 1, 1.15, .5, 3),
      family: validFont(block.font_name) ? block.font_name : "sans-serif",
      color: typeof block.color === "string" && /^#[a-f\d]{6}$/i.test(block.color) ? block.color : "#ffffff",
      align: block.alignment === "center" || block.alignment === "right" ? block.alignment : "left",
      bold: formatting.includes("bold"), italic: formatting.includes("italic"),
      ...(formatting.includes("underline") && { underline: true as const }), ...(formatting.includes("strikethrough") && { strike: true as const }),
    }];
  });
}
