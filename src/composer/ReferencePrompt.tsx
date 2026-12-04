import { useRef, useState } from "react";
import { useImageLibrary } from "./asset-library";
import { LibraryButton } from "./LibraryButton";
import { NodeTextarea } from "./NodeTextarea";

export function ReferencePrompt({ prompt, paths, maximum, limit, change, attach, issue }: {
  prompt: string; paths: string[]; maximum: number; limit?: number; change: (prompt: string) => void;
  attach?: (prompt: string, paths: string[]) => void; issue?: string;
}) {
  const library = useImageLibrary();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const match = prompt.slice(0, cursor).match(/(?:^|\s)@([\p{L}\d_-]*)$/u);
  const query = match?.[1].toLowerCase() ?? "";
  const choices = paths.slice(0, maximum).map((path, index) => ({
    path, index, label: library.images.find((image) => image.path === path)?.name ?? `Source image ${index + 1}`,
  })).filter((item) => !query || item.label.toLowerCase().includes(query) || `img_${item.index + 1}`.includes(query));
  const show = open && Boolean(match);
  function insert(index: number, asset?: string) {
    const tag = `@img_${index + 1} `;
    const start = show && match ? cursor - match[1].length - 1 : editor.current?.selectionStart ?? prompt.length;
    const end = show ? cursor : editor.current?.selectionEnd ?? start;
    const value = prompt.slice(0, start) + tag + prompt.slice(end);
    if (limit && value.length > limit) return;
    if (asset && attach) attach(value, [...paths, asset]);
    else change(value);
    setOpen(false);
    requestAnimationFrame(() => { editor.current?.focus(); editor.current?.setSelectionRange(start + tag.length, start + tag.length); });
  }
  return <>
    <NodeTextarea ref={editor} aria-label="Prompt" aria-invalid={Boolean(issue)} maxLength={limit}
      className="node-textarea compact nodrag nowheel" value={prompt}
      onBlur={(event) => { if (!event.relatedTarget?.closest(".reference-options")) setOpen(false); }}
      onChange={(event) => { setCursor(event.target.selectionStart); setOpen(true); setHighlight(0); change(event.target.value); }}
      onKeyDown={(event) => {
        if (!show) return;
        if (event.key === "Escape") { event.stopPropagation(); setOpen(false); }
        if (!choices.length) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setHighlight((index) => (index + choices.length + (event.key === "ArrowDown" ? 1 : -1)) % choices.length);
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault(); insert(choices[highlight % choices.length].index);
        }
      }} />
    {show && <div className="reference-options nodrag nowheel" aria-label="Mention a reference">
      {choices.map(({ index, label, path }, position) => <button key={index} type="button" className="node-input"
        aria-pressed={position === highlight} onMouseDown={(event) => event.preventDefault()} onClick={() => insert(index)}>
        <img src={path} alt="" /> <span>{label} · @img_{index + 1}</span>
      </button>)}
      {attach && paths.length < maximum && <LibraryButton label="Attach and mention library image" maximum={1} rasterOnly
        pick={([image]) => {
          const index = paths.indexOf(image.path);
          if (index >= 0) insert(index);
          else insert(paths.length, image.path);
        }} />}
      {choices.length === 0 && !attach && <span className="node-description">No active references match.</span>}
    </div>}
    {issue && <span className="node-error" role="alert">{issue}</span>}
  </>;
}
