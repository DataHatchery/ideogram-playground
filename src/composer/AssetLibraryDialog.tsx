import { useState } from "react";
import { ComposerDialog } from "./RunPanels";
import {
  collectionMoveTargets, moveCollection, pinCollection, removeCharacter, removeCollection, removeFromCollection, saveCharacter, saveCollection,
  toggleFavorite, useImageLibrary, type SavedImage,
} from "./asset-library";
import type { ReplaySettings } from "./graph";
import { uploadImageAsset } from "./image-assets";
import { ImageUploadControl } from "./ImageUploadControl";

type Character = ReturnType<typeof useImageLibrary>["characters"][number];
type Props = { close: () => void; pick?: (images: SavedImage[]) => void; maximum?: number; editArea?: (asset: string) => void; recreate?: (settings: ReplaySettings) => void;
  rasterOnly?: boolean; extended?: boolean; useCharacter?: (character: Character) => void };
const raster = (path: string, extended = false) => extended ? !path.endsWith(".svg") : /\.(png|jpg|webp)$/.test(path);

export default function AssetLibraryDialog({ close, pick, editArea, recreate, maximum = 250, rasterOnly = false, extended = false, useCharacter }: Props) {
  const library = useImageLibrary();
  const [section, setSection] = useState("all");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [destination, setDestination] = useState("");
  const [character, setCharacter] = useState<Character>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const collection = library.collections.find((item) => item.id === section);
  const collections = [...library.collections].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  function collectionTrail(id: string) {
    const names: string[] = [];
    const seen = new Set<string>();
    let current = collections.find((item) => item.id === id);
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      names.unshift(current.name);
      const parent = current.parentId;
      current = collections.find((item) => item.id === parent);
    }
    return names;
  }
  const visible = library.images.filter((image) => (!rasterOnly || raster(image.path, extended)) &&
    (section === "all" || section === image.source || (section === "favorites" && image.favorite) ||
      collection?.images.includes(image.path)) && image.name.toLowerCase().includes(query.trim().toLowerCase()));
  const chosen = selected.flatMap((path) => {
    const image = library.images.find((item) => item.path === path);
    return image ? [image] : [];
  });

  function act(action: () => void) {
    try { action(); setError(""); }
    catch { setError("The image library could not be saved in this browser."); }
  }

  async function upload(files: File[], receive?: (path: string) => void) {
    if (!files.length) return;
    setBusy(true);
    setError("");
    try {
      const paths = [];
      for (const file of files) paths.push(await uploadImageAsset(file));
      if (receive) receive(paths[0]);
      else if (collection) saveCollection(collection.name, paths, collection.id);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Upload failed."); }
    finally { setBusy(false); }
  }

  async function downloadImages(images: SavedImage[]) {
    setBusy(true);
    setError("");
    try { await (await import("./portable-media")).exportLibraryImages(images); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "Could not download the images."); }
    finally { setBusy(false); }
  }

  function toggle(path: string) {
    setSelected((current) => current.includes(path) ? current.filter((item) => item !== path)
      : maximum === 1 ? [path] : current.length < maximum ? [...current, path] : current);
  }

  if (useCharacter) return <ComposerDialog label="Choose a saved character" className="asset-library-dialog" close={close}>
    {library.characters.length === 0 && <p>Create a character in Image library to reuse it here.</p>}
    <div className="asset-grid">{library.characters.map((item) =>
      <button className="asset-tile" key={item.id} type="button" onClick={() => { useCharacter(item); close(); }}>
        <img src={item.image} alt="" loading="lazy" /><span>{item.name}</span>
      </button>)}</div>
  </ComposerDialog>;

  return <ComposerDialog label={pick ? "Choose images from library" : "Image library"} className="asset-library-dialog" close={close}>
    <div className="asset-toolbar">
      <select className="node-select" aria-label="Library section" value={section} onChange={(event) => {
        setSection(event.target.value); setSelected([]); setName(""); setCharacter(undefined);
      }}>
        <option value="all">All images</option><option value="generation">Generations</option>
        <option value="upload">Uploads</option><option value="favorites">Favorites</option>
        {!pick && <option value="characters">Characters</option>}
        {collections.length > 0 && <optgroup label="Collections">{collections.map((item) =>
          <option key={item.id} value={item.id}>{item.pinned ? "★ " : ""}{collectionTrail(item.id).join(" / ")}</option>)}</optgroup>}
      </select>
      {section !== "characters" && <input className="node-input" aria-label="Search images" placeholder="Search images…"
        value={query} onChange={(event) => setQuery(event.target.value)} />}
      {!pick && section !== "characters" && <ImageUploadControl multiple disabled={busy} label="Upload to image library"
        onUpload={(files) => upload(files)} />}
    </div>
    {section === "characters" ? <>
      <button type="button" onClick={() => setCharacter({ id: crypto.randomUUID(), name: "", image: "" })}>Create character</button>
      {character && <div className="asset-toolbar">
        <input className="node-input" aria-label="Character name" placeholder="Character name" maxLength={64}
          value={character.name} onChange={(event) => setCharacter({ ...character, name: event.target.value })} />
        <select className="node-select" aria-label="Character reference" value={character.image}
          onChange={(event) => setCharacter({ ...character, image: event.target.value, mask: undefined })}>
          <option value="">Choose an image…</option>
          {library.images.filter((image) => raster(image.path)).map((image) =>
            <option key={image.path} value={image.path}>{image.name}</option>)}
        </select>
        <ImageUploadControl value={character.image || undefined} name="Reference image" disabled={busy} label="Upload character image"
          onClear={() => setCharacter({ ...character, image: "", mask: undefined })}
          onUpload={(files) => upload(files, (image) => setCharacter((current) =>
            current?.id === character.id ? { ...current, image, mask: undefined } : current))} />
        {character.image && <div className="field-label">Optional preservation mask
          <ImageUploadControl value={character.mask} name="Preservation mask" disabled={busy} label="Upload preservation mask"
            onClear={() => setCharacter({ ...character, mask: undefined })}
            onUpload={(files) => upload(files, (mask) => setCharacter((current) =>
              current?.id === character.id ? { ...current, mask } : current))} />
        </div>}
        <button type="button" disabled={busy || !character.name.trim() || !character.image}
          onClick={() => act(() => { saveCharacter({ ...character, name: character.name.trim() }); setCharacter(undefined); })}>Save character</button>
        <button type="button" onClick={() => setCharacter(undefined)}>Cancel</button>
      </div>}
      <div className="asset-grid">{library.characters.map((item) =>
        <article key={item.id} className="asset-tile">
          <img src={item.image} alt="" loading="lazy" /><span>{item.name}</span>
          <div className="panel-actions">
            <button type="button" onClick={() => setCharacter(item)}>Edit</button>
            <button type="button" onClick={() => act(() => removeCharacter(item.id))}>Remove</button>
          </div>
        </article>)}</div>
    </> : <>
      <div className="asset-toolbar">
        {!pick && <>
          <input className="node-input" aria-label="Collection name" placeholder="Collection name" maxLength={64}
            value={name} onChange={(event) => setName(event.target.value)} />
          <button type="button" disabled={!name.trim()} onClick={() =>
            act(() => { saveCollection(name.trim(), selected); setName(""); })}>Create collection</button>
          {collection && <>
            <button type="button" disabled={!name.trim() || collectionTrail(collection.id).length >= 10} onClick={() =>
              act(() => { saveCollection(name.trim(), selected, undefined, collection.id); setName(""); })}>Create subcollection</button>
            <button type="button" disabled={!name.trim()} onClick={() => act(() => { saveCollection(name.trim(), [], collection.id); setName(""); })}>Rename collection</button>
            <button type="button" onClick={() => act(() => pinCollection(collection.id))}>{collection.pinned ? "Unpin collection" : "Pin collection"}</button>
            <label className="field-label">Collection location
              <select className="node-select" value={collection.parentId ?? ""} onChange={(event) => {
                const parent = event.target.value;
                act(() => moveCollection(collection.id, parent || undefined));
              }}>
                <option value="">Top level</option>
                {collectionMoveTargets(collections, collection.id).map((item) =>
                  <option key={item.id} value={item.id}>{collectionTrail(item.id).join(" / ")}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => act(() => { removeCollection(collection.id); setSection("all"); })}>Remove collection</button>
          </>}
          {collection && chosen.length === 0 && <button type="button" disabled={busy || !collection.images.length}
            onClick={() => void downloadImages(library.images.filter((image) => collection.images.includes(image.path)))}>Download collection ZIP</button>}
          {chosen.length > 0 && <>
            <button type="button" disabled={busy} onClick={() => void downloadImages(chosen)}>Download selected ZIP</button>
            {library.collections.length > 0 && <>
              <select className="node-select" aria-label="Collection destination" value={destination} onChange={(event) => setDestination(event.target.value)}>
                <option value="">Choose collection…</option>
                {collections.map((item) => <option key={item.id} value={item.id}>{collectionTrail(item.id).join(" / ")}</option>)}
              </select>
              <button type="button" disabled={!destination} onClick={() => act(() => {
                const target = library.collections.find((item) => item.id === destination);
                if (target) saveCollection(target.name, selected, target.id);
                setSelected([]);
              })}>Add selected</button>
            </>}
            {collection && <button type="button" onClick={() => act(() => {
              removeFromCollection(collection.id, selected); setSelected([]);
            })}>Remove selected from collection</button>}
          </>}
        </>}
      </div>
      {visible.length === 0 && <p>No images in this view.</p>}
      <div className="asset-grid">{visible.map((image) =>
        <article key={image.path} className="asset-tile">
          <button type="button" aria-pressed={selected.includes(image.path)} onClick={() => toggle(image.path)}>
            <img src={image.path} alt="" loading="lazy" /><span>{image.name}</span>
          </button>
          {!pick && <div className="panel-actions">
            <button type="button" aria-pressed={Boolean(image.favorite)} onClick={() => act(() => toggleFavorite(image.path))}>Favorite</button>
            {editArea && raster(image.path) && <button type="button" onClick={() => editArea(image.path)}>Edit area</button>}
            {image.replay && recreate && <button type="button" onClick={() => recreate(image.replay!)}>Recreate</button>}
            <a href={image.path} download={image.path.split("/").at(-1)}>Download</a>
          </div>}
        </article>)}</div>
      {pick && <div className="asset-picker-actions">
        <button type="button" disabled={!chosen.length} onClick={() => { pick(chosen); close(); }}>
          Use selected ({chosen.length})
        </button>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
  </ComposerDialog>;
}
