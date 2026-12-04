import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { workspaceAssetExtension } from "../src/composer/media-formats";

export const assetPrefix = "/api/composer/assets/";
const assetName = new RegExp(`^[a-f0-9]{64}\\.(${workspaceAssetExtension})$`);
const mime = {
  png: "image/png", jpg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml",
  heif: "image/heif", avif: "image/avif", gif: "image/gif", bmp: "image/bmp", tiff: "image/tiff",
  ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2", html: "text/html",
} as const;
type Extension = keyof typeof mime;
const project = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
const dataRoot = process.env.IDEOGRAM_PLAYGROUND_DATA_DIR?.trim() || resolve(homedir(), ".ideogram-playground");
const directory = resolve(dataRoot, project, "assets");
export const mediaLimit = 50_000_000;

export class ImageError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function extension(bytes: Buffer, allowSvg: boolean): Extension {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "jpg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "gif";
  if (bytes.toString("ascii", 0, 2) === "BM") return "bmp";
  if (/^(49492a00|4d4d002a|49492b00|4d4d002b)$/.test(bytes.toString("hex", 0, 4))) return "tiff";
  if (bytes.toString("ascii", 4, 8) === "ftyp") {
    const brands = bytes.toString("ascii", 8, Math.min(bytes.readUInt32BE(0), 64));
    if (/avif|avis/.test(brands)) return "avif";
    if (/heic|heix|hevc|hevx|mif1|msf1/.test(brands)) return "heif";
  }
  if (bytes.toString("ascii", 0, 4) === "OTTO") return "otf";
  if (bytes.toString("ascii", 0, 4) === "wOF2") return "woff2";
  if (bytes.toString("ascii", 0, 4) === "wOFF") return "woff";
  if (bytes.subarray(0, 4).toString("hex") === "00010000") return "ttf";
  if (allowSvg && /^(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(bytes.toString("utf8", 0, 1024).trimStart())) return "svg";
  throw new ImageError(415, "Use a supported image or font file.");
}

export async function storeAsset(bytes: Buffer, allowSvg = false) {
  return storeTypedAsset(bytes, extension(bytes, allowSvg));
}

export async function storeHtml(bytes: Buffer) {
  if (!/^\s*(?:<!doctype html\b|<html[\s>])/i.test(bytes.toString("utf8", 0, 1024))) {
    throw new ImageError(415, "The design export did not contain HTML.");
  }
  return storeTypedAsset(bytes, "html");
}

async function storeTypedAsset(bytes: Buffer, ext: Extension) {
  if (!bytes.length || bytes.length > mediaLimit) throw new ImageError(413, "Asset exceeds the local size limit.");
  const id = createHash("sha256").update(bytes).digest("hex") + "." + ext;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try { await writeFile(resolve(directory, id), bytes, { flag: "wx", mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return assetPrefix + id;
}

export async function readAsset(id: string) {
  const match = assetName.exec(id);
  if (!match) throw new ImageError(404, "Asset not found.");
  let bytes: Buffer;
  try { bytes = await readFile(resolve(directory, id)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new ImageError(404, "This local asset is missing. Upload it again.");
    throw error;
  }
  return { bytes, mime: mime[match[1] as Extension], name: id };
}

export async function inputFile(value: string) {
  if (value.startsWith(assetPrefix)) return readAsset(value.slice(assetPrefix.length));
  const data = /^data:image\/(?:png|jpeg|webp);base64,([a-z\d+/=]+)$/i.exec(value);
  if (!data) throw new ImageError(400, "Upload this image or connect a workspace asset. File inputs require local media.");
  const bytes = Buffer.from(data[1], "base64");
  const ext = extension(bytes, false);
  return { bytes, mime: mime[ext], name: "image." + ext };
}

export async function boundedBytes(response: Response) {
  if (!response.body) throw new ImageError(502, "Provider returned an empty file.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      if (size > mediaLimit) throw new ImageError(413, "Provider file exceeds the local size limit.");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

export async function saveProviderAsset(value: unknown, provider: "ideogram" | "fal", signal: AbortSignal, svg = false) {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : undefined;
  const hosts = provider === "ideogram" ? ["ideogram.ai"] : ["fal.media", "fal.ai"];
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      !hosts.some((host) => url.hostname === host || url.hostname.endsWith("." + host))) {
    throw new ImageError(502, "Provider returned an unrecognized asset URL.");
  }
  const response = await fetch(url, { signal, redirect: "error" });
  if (!response.ok) throw new ImageError(502, "Could not save the provider image.");
  return storeAsset(await boundedBytes(response), svg);
}
