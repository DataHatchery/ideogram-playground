import type { NodeProps } from "@xyflow/react";
import { useContext } from "react";
import { NodeCard, NodeRuntimeContext } from "./Nodes";
import { NodeTextarea } from "./NodeTextarea";
import { useNodeInputs } from "./use-node-inputs";
import {
  IDEOGRAM_ASPECT_RATIOS,
  IDEOGRAM_MAGIC_PROMPTS,
  IDEOGRAM_RENDERING_SPEEDS,
  type IdeogramPromptConfig,
} from "../lib/ideogram-prompt";

function SelectField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="field-label">
      {label}
      <select
        className="node-select nodrag"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );
}

export default function PromptNode(node: NodeProps) {
  const { id, data } = node;
  const nodeData = data as unknown as IdeogramPromptConfig;
  const { update } = useContext(NodeRuntimeContext);
  const { connected: overrides } = useNodeInputs(id, undefined);
  const connected = new Set(Object.keys(overrides));
  return (
    <NodeCard node={node}>
      <div className="prompt-fields">
        <label className={`field-label${connected.has("prompt") ? " is-connected-field" : ""}`}>
          <span>Subject {connected.has("prompt") && <small>Connected</small>}</span>
          <NodeTextarea
            className="node-textarea compact nodrag"
            readOnly={connected.has("prompt")}
            value={nodeData.prompt}
            placeholder="A product hero image..."
            onChange={(event) => update(id, { prompt: event.target.value })}
          />
        </label>
        <label className={`field-label${connected.has("style") ? " is-connected-field" : ""}`}>
          <span>Style system {connected.has("style") && <small>Connected</small>}</span>
          <input
            className="node-input nodrag"
            readOnly={connected.has("style")}
            value={nodeData.style}
            placeholder="editorial, soft studio light"
            onChange={(event) => update(id, { style: event.target.value })}
          />
        </label>
        <label className={`field-label${connected.has("typography") ? " is-connected-field" : ""}`}>
          <span>Exact text {connected.has("typography") && <small>Connected</small>}</span>
          <input
            className="node-input nodrag"
            readOnly={connected.has("typography")}
            value={nodeData.typography}
            placeholder="Optional text to render"
            onChange={(event) => update(id, { typography: event.target.value })}
          />
        </label>
        <label className={`field-label${connected.has("negative_prompt") ? " is-connected-field" : ""}`}>
          <span>Exclude {connected.has("negative_prompt") && <small>Connected</small>}</span>
          <input
            className="node-input nodrag"
            readOnly={connected.has("negative_prompt")}
            value={nodeData.negativePrompt}
            placeholder="blurry, watermark"
            onChange={(event) => update(id, { negativePrompt: event.target.value })}
          />
        </label>
        <div className="settings-row">
          <SelectField label="Ratio" value={nodeData.aspectRatio} options={IDEOGRAM_ASPECT_RATIOS} onChange={(value) => update(id, { aspectRatio: value })} />
          <SelectField label="Speed" value={nodeData.renderingSpeed} options={IDEOGRAM_RENDERING_SPEEDS} onChange={(value) => update(id, { renderingSpeed: value })} />
          <SelectField label="Magic" value={nodeData.magicPrompt} options={IDEOGRAM_MAGIC_PROMPTS} onChange={(value) => update(id, { magicPrompt: value })} />
        </div>
      </div>
    </NodeCard>
  );
}
