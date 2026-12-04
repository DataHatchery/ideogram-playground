import sharp, { type OverlayOptions } from "sharp";
import { extractedTextLayers, newImageLayer, parseComposeLayout, type TextLayer } from "../src/composer/compose-layout";
import { ImageError } from "./image-assets";

const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function textOverlay(layer: TextLayer, headline: unknown, width: number, height: number) {
  const x = layer.x * width / 100;
  const y = layer.y * height / 100;
  const boxWidth = layer.width * width / 100;
  const boxHeight = layer.height * height / 100;
  const size = layer.size * width / 100;
  const align = layer.align === "center" ? "middle" : layer.align === "right" ? "end" : "start";
  const left = x + (align === "middle" ? boxWidth / 2 : align === "end" ? boxWidth : 0);
  const value = layer.bindHeadline ? String(headline ?? "") : layer.text;
  const lines = value.split(/\r?\n/).map((line, index) =>
    `<tspan x="${left}" y="${y + size * (.85 + index * layer.lineHeight)}">${escapeXml(line)}</tspan>`).join("");
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs><clipPath id="box"><rect x="${x}" y="${y}" width="${boxWidth}" height="${boxHeight}"/></clipPath></defs>
    <g transform="rotate(${layer.angle} ${x} ${y})" clip-path="url(#box)">
      <text font-family="${layer.family}" font-size="${size}" font-weight="${layer.bold ? "bold" : "normal"}"
        font-style="${layer.italic ? "italic" : "normal"}" text-decoration="${[layer.underline && "underline", layer.strike && "line-through"].filter(Boolean).join(" ") || "none"}" fill="${layer.color}" text-anchor="${align}" opacity="${layer.opacity / 100}">${lines}</text>
    </g></svg>`);
}

export async function renderLayerStack(
  values: Record<string, unknown>, width: number, height: number, decodeImage: (value: string) => Promise<ReturnType<typeof sharp>>,
): Promise<OverlayOptions[]> {
  const images = Array.isArray(values.overlays) ? values.overlays : [];
  let layers;
  try { layers = values.layout === undefined
    ? [...images.map((_, index) => newImageLayer(index)), ...extractedTextLayers(values.text_blocks, width, height)].slice(0, 20)
    : parseComposeLayout(values.layout).layers; }
  catch (error) { throw new ImageError(400, error instanceof Error ? error.message : "Invalid composition."); }
  const rendered: OverlayOptions[] = [];
  for (const layer of layers) {
    if (layer.opacity === 0) continue;
    if (layer.kind === "text") {
      rendered.push({ input: textOverlay(layer, values.headline, width, height) });
      continue;
    }
    const asset = layer.source === "foreground" ? values.foreground
      : typeof layer.source === "number" ? images[layer.source] : layer.source;
    if (typeof asset !== "string" || !asset) throw new ImageError(400, `Connect or upload the image for “${layer.name}”.`);
    const left = Math.round(layer.x * width / 100);
    const top = Math.round(layer.y * height / 100);
    if (left >= width || top >= height) continue;
    const boxWidth = Math.max(1, Math.round(layer.width * width / 100));
    const boxHeight = Math.max(1, Math.round(layer.height * height / 100));
    const image = await decodeImage(asset);
    const natural = await image.metadata();
    if (natural.width !== boxWidth || natural.height !== boxHeight) {
      image.resize(boxWidth, boxHeight, { fit: layer.fit, background: "#00000000" });
    }
    let bytes = await image.png().toBuffer();
    if (left + boxWidth > width || top + boxHeight > height || layer.opacity !== 100) {
      const adjust = sharp(bytes).extract({
        left: 0, top: 0, width: Math.min(boxWidth, width - left), height: Math.min(boxHeight, height - top),
      });
      const { data, info } = await adjust.toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      for (let index = 3; index < data.length; index += 4) data[index] = Math.round(data[index] * layer.opacity / 100);
      bytes = await sharp(data, { raw: info }).png().toBuffer();
    }
    rendered.push({ input: bytes, left, top });
  }
  return rendered;
}
