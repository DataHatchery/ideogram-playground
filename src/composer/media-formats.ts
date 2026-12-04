export const standardImageAccept = "image/png,image/jpeg,image/webp";
export const extendedImageAccept = `${standardImageAccept},.heif,.heic,.avif,.gif,.bmp,.tif,.tiff,.mpo`;
export const workspaceImageExtension = "png|jpg|webp|heif|avif|gif|bmp|tiff|svg";
export const workspaceAssetExtension = `${workspaceImageExtension}|ttf|otf|woff2?|html`;
const workspaceImagePath = new RegExp(`^/api/composer/assets/[a-f\\d]{64}\\.(?:${workspaceImageExtension})$`);
export const isWorkspaceImage = (path: unknown): path is string => typeof path === "string" && workspaceImagePath.test(path);

export function acceptsExtendedImages(path: string) {
  return path === "/v2/tool/ghost-mannequin" || path.startsWith("/v2/image/replace-background/") ||
    path.startsWith("/v2/image/upscale/") || path.startsWith("/v2/design/layerize/");
}
