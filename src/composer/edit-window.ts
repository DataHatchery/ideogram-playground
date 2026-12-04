export type EditRegion = readonly [top: number, left: number, bottom: number, right: number];

export function parseEditRegion(value: unknown): EditRegion | undefined {
  if (typeof value !== "string" || !/^\d+,\d+,\d+,\d+$/.test(value)) return;
  const [top, left, bottom, right] = value.split(",").map(Number);
  return [top, left, bottom, right];
}

export function editWindowError(region: EditRegion, image: { width: number; height: number }, model: string, quality: unknown) {
  const [top, left, bottom, right] = region;
  if (top < 0 || left < 0 || bottom > image.height || right > image.width) return "The edit window must fit inside the source image.";
  const width = right - left;
  const height = bottom - top;
  const longest = Math.max(width, height);
  const shortest = Math.min(width, height);
  if (shortest < 256 || longest > shortest * 6) return "The edit window needs at least 256 px on each side and an aspect ratio between 1:6 and 6:1.";
  const veryLow46 = model.endsWith("/ideogram-4-6") && quality === "very_low";
  const limit = model.endsWith("/ideogram-4-5") || veryLow46 ? 2048 : 4096;
  if (width * height > limit ** 2) return `The edit window exceeds this model and quality’s ${limit} × ${limit} pixel area limit.`;
  if (veryLow46 && longest > 4608) return "At very low quality, each side of the edit window must be 4,608 px or shorter.";
}
