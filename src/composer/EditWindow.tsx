import { useRef, useState, type PointerEvent } from "react";
import { ComposerDialog } from "./RunPanels";
import { editWindowError, type EditRegion } from "./edit-window";
import { useNodeInputs } from "./use-node-inputs";

type Point = { x: number; y: number };
type Bounds = { left: number; top: number; right: number; bottom: number };

export function EditWindow({ id, model, settings, save }: { id: string; model: string; settings: unknown; save: (value: string) => void }) {
  const { values } = useNodeInputs(id, settings);
  const [open, setOpen] = useState(false);
  const [bounds, setBounds] = useState<Bounds>();
  const [error, setError] = useState("");
  const start = useRef<Point | undefined>(undefined);
  const img = useRef<HTMLImageElement>(null);
  const source = typeof values.image === "string" ? values.image : undefined;

  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) };
  }
  function move(event: PointerEvent<HTMLDivElement>) {
    const from = start.current;
    if (!from) return;
    const to = point(event);
    setBounds({ left: Math.min(from.x, to.x), top: Math.min(from.y, to.y),
      right: Math.max(from.x, to.x), bottom: Math.max(from.y, to.y) });
  }
  function apply() {
    if (!img.current || !bounds) return;
    const { naturalWidth: width, naturalHeight: height } = img.current;
    const region: EditRegion = [Math.round(bounds.top * height), Math.round(bounds.left * width),
      Math.round(bounds.bottom * height), Math.round(bounds.right * width)];
    const issue = editWindowError(region, { width, height }, model, values.quality);
    if (issue) {
      setError(issue);
      return;
    }
    save(region.join(","));
    setOpen(false);
  }
  return <>
    <button className="node-input nodrag" type="button" onClick={() => { setBounds(undefined); setError(""); setOpen(true); }}>Draw edit window</button>
    {open && <ComposerDialog label="Edit window" className="layer-editor-dialog" close={() => setOpen(false)}>
      <p>Drag a rectangle over the area to edit.</p>
      {source ? <div className="edit-window-stage" onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = point(event);
        move(event);
      }} onPointerMove={move} onPointerUp={(event) => { move(event); start.current = undefined; }}
      onLostPointerCapture={() => { start.current = undefined; }}>
        <img ref={img} src={source} alt="Source for edit window" draggable={false} />
        {bounds && <div className="edit-window-box" style={{ left: `${bounds.left * 100}%`, top: `${bounds.top * 100}%`,
          width: `${(bounds.right - bounds.left) * 100}%`, height: `${(bounds.bottom - bounds.top) * 100}%` }} />}
      </div> : <p>Upload an image or run its upstream node first.</p>}
      {error && <p role="alert">{error}</p>}
      <button type="button" disabled={!bounds} onClick={apply}>Use window</button>
    </ComposerDialog>}
  </>;
}
