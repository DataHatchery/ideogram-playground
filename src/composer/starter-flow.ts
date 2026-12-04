import { libraryVersion, storageKey, type FlowFile } from "./flow-file";
import { colors } from "./graph";
import { uploadImageAsset } from "./image-assets";

const starterImageUrl = new URL("./starter-result.webp", import.meta.url).href;
const operation = "/v2/image/generate/ideogram-4-6";
const prompt = "A frosted mandarin soda bottle labeled “CITRUS CLUB” on a sunlit peach stone plinth, with a deep cobalt backdrop. Crisp editorial product photography.";
const inputs = { size: "1024x1024", quality: "medium", num_images: 1, seed: 731126 };

function starterFlow(image?: string): FlowFile {
  return {
    title: "Citrus Club",
    nodes: [
      { id: "starter-prompt", type: "inputNode", position: { x: 0, y: 0 },
        data: { label: "Text Prompt", primitive: "text", value: prompt } },
      { id: "starter-generate", type: "imageOperationNode", position: { x: 440, y: 0 },
        data: { label: "Generate Image", operation, inputs, ...(image && { pinResult: true, pinnedImage: image }) } },
      { id: "starter-result", type: "outputNode", position: { x: 880, y: 0 },
        data: { label: "Result" } },
    ],
    edges: [
      { id: "starter-prompt-to-generate", source: "starter-prompt", sourceHandle: "output",
        target: "starter-generate", targetHandle: "prompt",
        style: { stroke: colors.text, strokeWidth: 3, strokeDasharray: "6 6" } },
      { id: "starter-generate-to-result", source: "starter-generate", sourceHandle: "output",
        target: "starter-result", targetHandle: "input",
        style: { stroke: colors.image, strokeWidth: 3, strokeDasharray: "6 6" } },
    ],
  };
}

export async function prepareStarterFlow(): Promise<FlowFile> {
  try {
    if (libraryVersion() || localStorage.getItem(storageKey)) return starterFlow();
    const signal = AbortSignal.timeout(5000);
    const response = await fetch(starterImageUrl, { signal });
    if (response.ok) {
      const file = new File([await response.blob()], "citrus-club.webp", { type: "image/webp" });
      return starterFlow(await uploadImageAsset(file, false, signal));
    }
  } catch {
    // The starter is still runnable if its bundled preview is unavailable.
  }
  return starterFlow();
}
