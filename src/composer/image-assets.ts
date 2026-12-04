import { recordImageUpload } from "./asset-library";
import { workspaceAssetExtension } from "./media-formats";

const prefix = "/api/composer/assets/";
const assetPath = new RegExp(`^${prefix}[a-f\\d]{64}\\.(?:${workspaceAssetExtension})$`);
export const isWorkspaceAsset = (value: string) => assetPath.test(value);

export async function uploadImageAsset(file: File, record = true, signal?: AbortSignal) {
  const response = await fetch(prefix, { method: "POST", headers: { "X-Playground-Upload": "1" }, body: file, signal });
  const body = await response.json();
  if (!response.ok || typeof body.url !== "string" || !isWorkspaceAsset(body.url)) {
    throw new Error(typeof body.error === "string" ? body.error : "Could not upload the asset.");
  }
  if (record) recordImageUpload(body.url, file.name);
  return body.url as string;
}
