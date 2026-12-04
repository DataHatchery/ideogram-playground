import { useRef, useState } from "react";
import { ArrowUpRight, InfoCircle } from "iconoir-react";
import { ComposerDialog } from "./RunPanels";

export function ProjectCredits() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  return <>
    <button ref={trigger} type="button" title="Credits" aria-label="Credits" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <InfoCircle aria-hidden="true" width={20} height={20} />
      <span>Credits</span>
    </button>
    {open && <ComposerDialog label="Credits" className="project-credits" close={close}>
      <nav aria-label="Project links">
        <a href="https://ideogram.datahatchery.com/" target="_blank" rel="noopener noreferrer">
          Ideogram.ai Playground <ArrowUpRight aria-hidden="true" width={14} height={14} />
        </a>
        <a href="https://datahatchery.com/blog/moe/posts/ideogram-ai-hackathon/" target="_blank" rel="noopener noreferrer">
          Read the blog post <ArrowUpRight aria-hidden="true" width={14} height={14} />
        </a>
        <a href="https://github.com/DataHatchery/ideogram-playground" target="_blank" rel="noopener noreferrer">
          View on GitHub <ArrowUpRight aria-hidden="true" width={14} height={14} />
        </a>
      </nav>
    </ComposerDialog>}
  </>;
}
