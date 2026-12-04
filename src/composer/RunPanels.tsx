import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Xmark } from "iconoir-react";
import type { RunLog } from "./run-history";

export function ComposerPanel({ title, label, close, children }: {
  title: string; label: string; close: () => void; children: ReactNode;
}) {
  return <aside className="flows-panel" aria-label={label}>
    <header><strong>{title}</strong><button type="button" aria-label={`Close ${title.toLowerCase()}`} onClick={close}>×</button></header>
    {children}
  </aside>;
}

export function ComposerDialog({ label, children, close, className = "" }: {
  label: string; children: ReactNode; close: () => void; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return createPortal(<dialog ref={dialog} className={`node-picker composer-dialog ${className}`} aria-label={label}
    onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section>
      <header><strong>{label}</strong><button type="button" aria-label={`Close ${label}`} onClick={close}><Xmark aria-hidden="true" /></button></header>
      {children}
    </section>
  </dialog>, document.body);
}

export function HistoryPanel({ history, close, archive }: {
  history: RunLog[]; close: () => void; archive: (id?: string) => void;
}) {
  const [selected, setSelected] = useState<RunLog>();
  return <ComposerPanel title="HISTORY" label="Run history" close={close}>
    {history.length === 0 && <p>No local runs yet.</p>}
    {history.map((run) => <div className="run-entry" key={run.id}>
      <strong>{run.title}</strong><span>{run.outcome}</span>
      <time dateTime={run.date}>{new Date(run.date).toLocaleString()}</time>
      <div className="panel-actions">
        <button type="button" onClick={() => setSelected(run)}>Details</button>
        <button type="button" onClick={() => archive(run.id)}>Archive</button>
      </div>
    </div>)}
    {history.length > 0 && <button type="button" className="flow-item" onClick={() => {
      if (window.confirm("Archive all local run summaries?")) archive();
    }}>Archive all</button>}
    {selected && <ComposerDialog label="Run details" close={() => setSelected(undefined)}>
      <p>{selected.title} · {selected.outcome}</p>
      {selected.durationMs !== undefined && <p>Duration: {(selected.durationMs / 1000).toFixed(2)} s</p>}
      {Array.isArray(selected.nodes) && selected.nodes.map((node, index) => <div className="run-entry" key={index}>
        <strong>{node.label}</strong><span>{node.status}</span>{node.message && <span>{node.message}</span>}
      </div>)}
    </ComposerDialog>}
  </ComposerPanel>;
}
