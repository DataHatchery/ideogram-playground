import {
  AppWindow, ArrowUnion, ChatBubble, CheckCircle, CheckSquare, Code, CollageFrame, ColorFilter,
  Combine, ControlSlider, Cut, DesignNib, Download, EditPencil, EmptyPage, Erase, FramePlusIn, FrameSelect, FrameTool,
  Intersect, ListSelect, MagicWand, MaskSquare, MediaImage, MediaImageList, MediaImagePlus, MediaImageXmark,
  MediaVideo, MultiplePages, MusicDoubleNote, Number1Square, PageEdit, ScaleFrameEnlarge,
  RulerArrows, SelectiveTool, Shirt, SvgFormat, Text, TextBox, TextMagnifyingGlass, TextSquare,
} from "iconoir-react";
import { primitives, type Primitive } from "./graph";
import { imageOperation } from "./image-operations";

const imageIcons: Record<string, typeof MediaImage> = {
  "Generate Image": MediaImagePlus,
  "Precise Edit": EditPencil,
  Remix: ArrowUnion,
  Inpaint: FrameTool,
  "Reframe / Extend": FramePlusIn,
  Upscale: ScaleFrameEnlarge,
  "Replace Background": MediaImageList,
  "Remove Background": MediaImageXmark,
  "Remove Object": Erase,
  "Describe Image": TextMagnifyingGlass,
  "Extract Text Layers": TextSquare,
  "Generate SVG": SvgFormat,
  "Vectorize Image": DesignNib,
  "Ad Resizer": RulerArrows,
  Colorways: ColorFilter,
  "Ghost Mannequin": Shirt,
  "Material Swap": Intersect,
  "Extract Reference Logos": FrameSelect,
  "Expand Prompt": MagicWand,
  "Download Layerize HTML": Code,
  "Split Image into Layers": MultiplePages,
  "Select Object": SelectiveTool,
  "Pick Image / Layer": ListSelect,
  "Compose Layers": CollageFrame,
  "Cut Out with Mask": Cut,
  "Export Image": Download,
};

const inputIcons: Record<Primitive, typeof MediaImage> = {
  text: Text,
  number: Number1Square,
  image: MediaImage,
  slider: ControlSlider,
  checkbox: CheckSquare,
  video: MediaVideo,
  audio: MusicDoubleNote,
};

const utilityIcons: Record<string, typeof MediaImage> = {
  ideogramPromptNode: PageEdit,
  combineTextNode: TextBox,
  combineImagesNode: Combine,
  outputNode: CheckCircle,
  comment: ChatBubble,
  workflowNode: AppWindow,
  replaceAudioNode: MusicDoubleNote,
};

export function NodeIcon({ type, data }: { type?: string; data: Record<string, unknown> }) {
  const operation = type === "imageOperationNode" ? imageOperation(data.operation) : undefined;
  const primitive = type === "inputNode" ? primitives.find((item) => item === data.primitive) ?? "text" : "text";
  const Icon = operation ? imageIcons[operation.family] ?? MediaImage
    : type === "inputNode" ? data.mask === true ? MaskSquare : inputIcons[primitive]
      : utilityIcons[type ?? ""] ?? EmptyPage;
  return <Icon className="node-icon" aria-hidden="true" focusable="false" />;
}
