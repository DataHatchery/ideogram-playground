import { useState, type FormEvent } from "react";
import { readIdeogramApiKey, writeIdeogramApiKey } from "./api-key";
import { ComposerDialog } from "./RunPanels";

export function ApiKeyDialog({ close, saved }: { close: () => void; saved: (message: string) => void }) {
  const [stored] = useState(readIdeogramApiKey);
  const [draft, setDraft] = useState(stored);
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState("");

  function save(value: string) {
    try {
      const key = writeIdeogramApiKey(value);
      saved(key ? "Ideogram API key saved in this browser" : "Ideogram API key removed");
      close();
    } catch (failure) {
      setError(failure instanceof Error && failure.name === "Error"
        ? failure.message : "Could not save the key in this browser.");
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft.trim()) save(draft);
  }

  return <ComposerDialog label="Ideogram API key" close={close}>
    <form className="api-key-form" onSubmit={submit}>
      <label className="field-label" htmlFor="ideogram-api-key">API key</label>
      <div className="api-key-field">
        <input id="ideogram-api-key" className="node-input" type={visible ? "text" : "password"}
          autoComplete="off" spellCheck={false} maxLength={500} value={draft}
          placeholder="Paste your Ideogram API key" onChange={(event) => { setDraft(event.target.value); setError(""); }} />
        <button type="button" aria-controls="ideogram-api-key" onClick={() => setVisible(!visible)}>
          {visible ? "HIDE" : "SHOW"}
        </button>
      </div>
      <p>Saved in this browser and used for Ideogram runs.</p>
      {error && <p role="alert">{error}</p>}
      <div className="api-key-actions">
        {stored && <button type="button" onClick={() => save("")}>CLEAR KEY</button>}
        <button type="submit" className="save-action" disabled={!draft.trim()}>SAVE KEY</button>
      </div>
    </form>
  </ComposerDialog>;
}
