export const IDEOGRAM_ASPECT_RATIOS = [
  "1x1",
  "16x9",
  "9x16",
  "4x3",
  "3x4",
  "3x2",
  "2x3",
  "16x10",
  "10x16",
] as const;

export const IDEOGRAM_RENDERING_SPEEDS = [
  "TURBO",
  "DEFAULT",
  "QUALITY",
] as const;

export const IDEOGRAM_MAGIC_PROMPTS = ["AUTO", "ON", "OFF"] as const;

export type IdeogramAspectRatio = (typeof IDEOGRAM_ASPECT_RATIOS)[number];
export type IdeogramRenderingSpeed = (typeof IDEOGRAM_RENDERING_SPEEDS)[number];
export type IdeogramMagicPrompt = (typeof IDEOGRAM_MAGIC_PROMPTS)[number];

export type IdeogramPromptConfig = {
  prompt: string;
  style: string;
  typography: string;
  negativePrompt: string;
  aspectRatio: IdeogramAspectRatio;
  renderingSpeed: IdeogramRenderingSpeed;
  magicPrompt: IdeogramMagicPrompt;
};

export type IdeogramPromptOutputs = {
  prompt: string;
  negative_prompt: string;
  aspect_ratio: IdeogramAspectRatio;
  rendering_speed: IdeogramRenderingSpeed;
  magic_prompt: IdeogramMagicPrompt;
};

export function buildIdeogramPrompt(config: IdeogramPromptConfig): string {
  const subject = config.prompt.trim();
  const style = config.style.trim();
  const typography = config.typography.trim();

  return [
    subject,
    style && `Visual style: ${style}.`,
    typography && `Render this exact text clearly: ${JSON.stringify(typography)}.`,
  ].filter(Boolean).join("\n");
}

export function buildIdeogramPromptOutputs(
  config: IdeogramPromptConfig,
): IdeogramPromptOutputs {
  return {
    prompt: buildIdeogramPrompt(config),
    negative_prompt: config.negativePrompt.trim(),
    aspect_ratio: config.aspectRatio,
    rendering_speed: config.renderingSpeed,
    magic_prompt: config.magicPrompt,
  };
}
