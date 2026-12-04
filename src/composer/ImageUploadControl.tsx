import { CloudUpload, InfoCircle, RefreshDouble, Trash, Upload } from "iconoir-react";
import { useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ComposerDialog } from "./RunPanels";
import { useImageLibrary } from "./asset-library";

export function AttachmentDetails({ src, fallback, size, id }: {
  src: string; fallback: string; size?: { width: number; height: number }; id: string;
}) {
  const { images } = useImageLibrary();
  const saved = images.find((image) => image.path === src);
  const format = (/^data:image\/([\w+-]+)/i.exec(src)?.[1] ?? /\.([a-z]+)(?:[?#].*)?$/i.exec(src)?.[1])?.toUpperCase();
  const filename = saved?.source === "upload" ? saved.name : fallback;
  return <dl id={id} className="image-attachment-details">
      {saved && <div><dt>Type</dt><dd>{saved.source === "upload" ? "Upload" : "Generation"}</dd></div>}
      {size && <div><dt>Aspect ratio</dt><dd>{(size.width / size.height).toFixed(2)}:1</dd></div>}
      {format && <div><dt>Format</dt><dd>{format === "JPG" ? "JPEG" : format}</dd></div>}
      {size && <div><dt>Resolution</dt><dd>{size.width} × {size.height}</dd></div>}
      <div><dt>Name</dt><dd>{filename}</dd></div>
    </dl>;
}

type Props = {
  value?: string | string[];
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  label?: string;
  hint?: string;
  name?: string;
  attachment?: "mask";
  leadingAction?: ReactNode;
  onUpload?: (files: File[]) => void | Promise<void>;
  onClear?: () => void;
};

const imageExtensions = /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif|tif|tiff)(?:[?#].*)?$/i;
const imageMimes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/bmp", "image/avif", "image/heif", "image/tiff"]);

function valuesOf(value: Props["value"]) {
  return (Array.isArray(value) ? value : value ? [value] : []).filter((item): item is string => Boolean(item));
}

function isAcceptedImage(file: File) {
  return imageMimes.has(file.type) || imageExtensions.test(file.name);
}

export function ImageUploadControl({ value, accept = "image/png,image/jpeg,image/webp", multiple = false,
  disabled = false, label = "Upload image", hint = "PNG, JPEG or WebP · up to 50 MB", name, attachment, leadingAction, onUpload, onClear }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState<number>();
  const [infoOpen, setInfoOpen] = useState(false);
  const detailsId = useId();
  const [thumbnailSize, setThumbnailSize] = useState<{ src: string; width: number; height: number }>();
  const items = valuesOf(value);
  const first = items[0];
  const displayName = name || (first?.startsWith("/api/composer/assets/") ? "Workspace image" : first?.split("/").at(-1)) || "Image ready";

  function choose() {
    if (!disabled) input.current?.click();
  }

  function receive(files: File[]) {
    if (disabled || !onUpload) return;
    const images = files.filter(isAcceptedImage);
    if (images.length) void onUpload(multiple ? images : images.slice(0, 1));
    setDragging(false);
  }

  function drop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    event.stopPropagation();
    receive(Array.from(event.dataTransfer.files));
  }

  if (items.length) {
    return <div className={`image-upload-control nodrag is-filled${dragging ? " is-dragging" : ""}`}
      onDragEnter={(event) => { event.preventDefault(); if (onUpload && !disabled) setDragging(true); }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => setDragging(false)} onDrop={drop}>
      <button type="button" className="image-upload-preview" aria-haspopup="dialog" aria-label="Preview attached image"
        title="Preview attached image" onClick={() => setPreview(0)}>
        <img src={first} alt="" draggable={false} onLoad={({ currentTarget }) => setThumbnailSize({
          src: first, width: currentTarget.naturalWidth, height: currentTarget.naturalHeight,
        })} />
        {items.length > 1 && <b>{items.length}</b>}
      </button>
      <div className="image-upload-meta">
        <button type="button" className="image-upload-info" aria-label="Image information" title="Image information"
          aria-expanded={infoOpen} aria-controls={detailsId} onClick={() => setInfoOpen(!infoOpen)}><InfoCircle aria-hidden="true" /></button>
        <strong>{items.length > 1 ? `${items.length} images` : displayName}</strong>
      </div>
      {infoOpen && <AttachmentDetails id={detailsId} src={first} fallback={displayName}
        size={thumbnailSize?.src === first ? thumbnailSize : undefined} />}
      {(leadingAction || onUpload || onClear) && <div className="image-upload-actions">
        {leadingAction}
        {onUpload && <button type="button" className="image-upload-action" disabled={disabled} onClick={choose}>
          <RefreshDouble aria-hidden="true" /> {attachment === "mask" ? "Replace mask" : "Replace"}
        </button>}
        {onClear && <button type="button" className="image-upload-action is-danger" disabled={disabled} onClick={onClear}>
          <Trash aria-hidden="true" /> {attachment === "mask" ? "Remove mask" : "Remove"}
        </button>}
      </div>}
      {onUpload && <input ref={input} hidden type="file" accept={accept} multiple={multiple} disabled={disabled}
        onChange={(event) => { receive(Array.from(event.target.files ?? [])); event.target.value = ""; }} />}
      {preview !== undefined && items[preview] && <ComposerDialog label={items.length === 1 ? displayName : "Attached images"}
        className="image-preview-dialog" close={() => setPreview(undefined)}>
        <img src={items[preview]} alt={items.length === 1 ? displayName : `Attached image ${preview + 1}`} />
        {items.length > 1 && <div className="result-navigation">
          <button type="button" disabled={preview === 0} onClick={() => setPreview(preview - 1)}>Previous</button>
          <span aria-live="polite">{preview + 1} / {items.length}</span>
          <button type="button" disabled={preview === items.length - 1} onClick={() => setPreview(preview + 1)}>Next</button>
        </div>}
      </ComposerDialog>}
    </div>;
  }

  if (!onUpload) return null;
  return <div className={`image-upload-control nodrag${dragging ? " is-dragging" : ""}`}>
    {leadingAction}
    <button type="button" className="image-dropzone" disabled={disabled} onClick={choose}
      onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false); }}
      onDrop={drop}>
      <span className="image-dropzone-icon"><CloudUpload aria-hidden="true" /></span>
      <span className="image-dropzone-copy"><strong>{label}</strong><small>{hint}</small><small>Drop an image here or choose a file</small></span>
      <Upload aria-hidden="true" />
    </button>
    <input ref={input} hidden type="file" accept={accept} multiple={multiple} disabled={disabled}
      onChange={(event) => { receive(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
  </div>;
}
