import { useEffect, useRef, useState } from "react";
import { imageNodeCatalog, type CatalogEntry } from "./graph";
import { NodeIcon } from "./NodeIcon";

export default function NodePicker({ onChoose, onClose }: {
  onChoose: (entry: CatalogEntry) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = imageNodeCatalog.filter((entry) => {
    const keywords = entry.type === "imageOperationNode" && String(entry.data.operation).startsWith("/") ? " ideogram" : "";
    const searchable = (entry.label + keywords).toLowerCase();
    return words.every((word) => searchable.includes(word));
  });
  return (
    <dialog ref={dialog} className="node-picker" aria-label="Add Node" onCancel={(event) => {
      event.preventDefault();
      onClose();
    }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section>
        <input autoFocus aria-label="Search nodes" placeholder="Search for a node…" className="node-input" value={query}
          onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
            if (event.key === "Enter" && matches[0]) onChoose(matches[0]);
          }} />
        <div className="node-picker-items">
          {[...new Set(matches.map((entry) => entry.group))].map((group) => {
            const items = matches.filter((entry) => entry.group === group);
            return items.length > 0 && <div key={group}>
              <h2>{group}</h2>
              {items.map((entry) => <button key={entry.label} type="button" onClick={() => onChoose(entry)}>
                <NodeIcon type={entry.type} data={entry.data} />
                <span>{entry.label}</span>
              </button>)}
            </div>;
          })}
          {matches.length === 0 && <p>No matching nodes.</p>}
        </div>
      </section>
    </dialog>
  );
}
