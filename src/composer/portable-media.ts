import { isWorkspaceAsset, uploadImageAsset } from "./image-assets";
import { parseFlow, type FlowFile } from "./flow-file";
import { object } from "./workflow-schema";
import { imageOperation } from "./image-operations";
import type { RunState } from "./graph";
import { isWorkspaceImage, type SavedImage } from "./asset-library";

const bundleType = "ideogram-playground-bundle.v1";
const maxTotal = 120_000_000;

function workspaceReferences(value: unknown, paths = new Set<string>()): Set<string> {
  if (typeof value === "string" && isWorkspaceAsset(value)) paths.add(value);
  else if (Array.isArray(value)) for (const item of value) workspaceReferences(item, paths);
  else if (value && typeof value === "object") for (const item of Object.values(value)) workspaceReferences(item, paths);
  return paths;
}

function download(contents: Blob, name: string) {
  const url = URL.createObjectURL(contents);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function readMedia(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error("A workspace asset is missing. Restore it before exporting.");
  return response.blob();
}

const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error("Could not read a workspace asset."));
  reader.readAsDataURL(blob);
});

export async function exportPortableFlow(flow: FlowFile) {
  const assets: Record<string, string> = {};
  let total = 0;
  for (const path of workspaceReferences(flow.nodes)) {
    const bytes = await readMedia(path);
    total += bytes.size;
    if (total > maxTotal) throw new Error("This flow exceeds the 120 MB bundle limit.");
    assets[path] = await dataUrl(bytes);
  }
  download(new Blob([JSON.stringify({ type: bundleType, flow, assets })], { type: "application/json" }), "ideogram-flow.bundle.json");
}

export async function importPortableFlow(file: File) {
  if (file.size > maxTotal * 1.4) throw new Error("This flow file exceeds the bundle limit.");
  const raw = await file.text();
  const bundle = object(JSON.parse(raw));
  if (bundle.type !== bundleType) return parseFlow(raw);
  const flow = parseFlow(JSON.stringify(bundle.flow));
  const assets = object(bundle.assets);
  const pending: { path: string; blob: Blob }[] = [];
  let total = 0;
  for (const path of workspaceReferences(flow.nodes)) {
    const value = assets[path];
    if (typeof value !== "string" || !/^data:[\w.+/-]+;base64,[a-z\d+/=]+$/i.test(value)) {
      throw new Error("The bundle is missing a referenced asset.");
    }
    const blob = await (await fetch(value)).blob();
    total += blob.size;
    if (blob.size > 50_000_000 || total > maxTotal) throw new Error("The bundle exceeds its media limit.");
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))]
      .map((byte) => byte.toString(16).padStart(2, "0")).join("");
    if (path.split("/").at(-1)?.split(".")[0] !== hash) throw new Error("The bundle contains an asset with the wrong checksum.");
    pending.push({ path, blob });
  }
  for (const { path, blob } of pending) {
    const name = path.split("/").at(-1)!;
    if (await uploadImageAsset(new File([blob], name, { type: blob.type })) !== path) throw new Error("Could not restore a workspace asset.");
  }
  return flow;
}

export async function exportImageResults(flow: FlowFile, results: Record<string, RunState>) {
  download(await createResultArchive(flow, results), "ideogram-results.zip");
}

export async function createResultArchive(flow: FlowFile, results: Record<string, RunState>) {
  const assets: Record<string, Uint8Array> = {};
  const deliverables = flow.nodes.filter((node) => node.data.deliverable === true);
  const candidates = deliverables.length ? deliverables : flow.nodes;
  const names = new Set<string>();
  let total = 0;
  for (const [index, node] of candidates.entries()) {
    const state = results[node.id];
    if (state?.status !== "done") continue;
    const files = Array.isArray(state.value) ? state.value : [state.value];
    for (const [position, path] of files.entries()) {
      if (typeof path !== "string" || (!(isWorkspaceAsset(path) && path.endsWith(".html")) && !isWorkspaceImage(path))) continue;
      const blob = await readMedia(path);
      total += blob.size;
      if (total > maxTotal) throw new Error("The ZIP exceeds 120 MB. Download individual results instead.");
      const id = /^row-\d+$/.test(node.id) ? node.id : `node-${index + 1}`;
      const label = typeof node.data.label === "string" ? node.data.label.toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, "").slice(0, 56) : "";
      const extension = path.split(".").at(-1);
      const stem = deliverables.length ? label || id : `${id}-${position + 1}`;
      let filename = `${stem}.${extension}`;
      for (let number = 2; names.has(filename); number++) filename = `${stem}-${number}.${extension}`;
      names.add(filename);
      assets[filename] = new Uint8Array(await blob.arrayBuffer());
    }
  }
  if (!Object.keys(assets).length) throw new Error("Run the flow to create exportable image results.");
  const { zipSync } = await import("fflate");
  return new Blob([new Uint8Array(zipSync(assets, { level: 0 }))], { type: "application/zip" });
}

export async function exportLibraryImages(images: SavedImage[]) {
  const files: Record<string, Uint8Array> = {};
  const row = (values: unknown[]) => values.map((value) => {
    const raw = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
    const safe = /^(?:\s*[=+@-]|[\t\r\n])/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replaceAll('"', '""') + '"';
  }).join(",");
  const csv = [row(["Filename", "Name", "Source", "Model", "Prompt", "Aspect ratio", "Resolution", "Seed", "Style", "Color palette"])];
  let total = 0;
  for (const [index, image] of images.entries()) {
    const blob = await readMedia(image.path);
    total += blob.size;
    if (total > maxTotal) throw new Error("The ZIP exceeds 120 MB. Download a smaller selection.");
    const filename = `image-${index + 1}.${image.path.split(".").at(-1)}`;
    files[filename] = new Uint8Array(await blob.arrayBuffer());
    const input = image.replay?.inputs;
    csv.push(row([filename, image.name, image.source, imageOperation(image.replay?.operation)?.title,
      input?.prompt ?? input?.text_prompt, input?.aspect_ratio, input?.resolution, input?.seed,
      input?.style_preset ?? input?.style_codes ?? input?.style_type, input?.color_palette]));
  }
  files["image-details.csv"] = new TextEncoder().encode(csv.join("\r\n"));
  const { zipSync } = await import("fflate");
  download(new Blob([new Uint8Array(zipSync(files, { level: 0 }))], { type: "application/zip" }), "ideogram-images.zip");
}
